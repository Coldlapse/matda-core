import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  applyOp,
  applyOps,
  cellEquals,
  isAlive,
  num,
  str,
  type Cell,
  type Op,
  type RowState,
  type WorkbookState,
} from "@matda/shared";
import { planMerge, resolveMerge, type Decision, type MergePlan } from "../src/index.js";

/**
 * Property-based tests: random base state, random offline edit script (mine), random concurrent
 * server edit script (theirs), random user decisions. Small id/value pools on purpose, so that
 * collisions (same row, same cell, same value) happen often.
 */

const RUNS = Number(process.env.MERGE_PROP_RUNS ?? 3000);
const SHEET = "s1";
const ROWS = ["r0", "r1", "r2", "r3"];
const COLS = ["c0", "c1", "c2"];
const KEYS = ["a", "b", "c", "d"];
const VALUES: Cell[] = [num("1"), num("2"), str("x"), { value: { kind: "num", num: "1" }, formula: "=SUM(A1:A2)" }];

const arbRow: fc.Arbitrary<RowState> = fc.record({
  orderKey: fc.constantFrom(...KEYS),
  deleted: fc.boolean(),
  cells: fc.tuple(...COLS.map(() => fc.option(fc.constantFrom(...VALUES), { nil: undefined }))).map((vals) => {
    const cells: Record<string, Cell> = {};
    vals.forEach((v, i) => {
      if (v) cells[COLS[i]!] = v;
    });
    return cells;
  }),
});

const arbBase: fc.Arbitrary<WorkbookState> = fc
  .tuple(...ROWS.map(() => arbRow))
  .map((rows) => ({ sheets: { [SHEET]: { rows: Object.fromEntries(rows.map((r, i) => [ROWS[i]!, r])) } } }));

type Cmd =
  | { k: "set"; row: number; col: number; val: number }
  | { k: "del"; row: number }
  | { k: "restore"; row: number }
  | { k: "move"; row: number; key: string }
  | { k: "ins"; key: string };

const arbCmd: fc.Arbitrary<Cmd> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ k: fc.constant("set" as const), row: fc.nat(9), col: fc.nat(COLS.length - 1), val: fc.integer({ min: -1, max: VALUES.length - 1 }) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("del" as const), row: fc.nat(9) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("restore" as const), row: fc.nat(9) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("move" as const), row: fc.nat(9), key: fc.constantFrom(...KEYS) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("ins" as const), key: fc.constantFrom(...KEYS) }) },
);
const arbScript = fc.array(arbCmd, { maxLength: 10 });

/** Turn commands into valid ops against the evolving state (invalid commands are skipped). */
function run(state: WorkbookState, cmds: readonly Cmd[], prefix: string): WorkbookState {
  let s = state;
  let n = 0;
  for (const c of cmds) {
    const ids = Object.keys(s.sheets[SHEET]!.rows).sort();
    const rowId = "row" in c ? ids[c.row % ids.length]! : `${prefix}${n++}`;
    const row = s.sheets[SHEET]!.rows[rowId];
    let op: Op | null = null;
    switch (c.k) {
      case "set":
        if (isAlive(row)) {
          const colId = COLS[c.col]!;
          op = { type: "cell.set", sheetId: SHEET, rowId, colId, before: row.cells[colId] ?? null, after: c.val < 0 ? null : VALUES[c.val]! };
        }
        break;
      case "del":
        if (isAlive(row)) op = { type: "row.delete", sheetId: SHEET, rowId };
        break;
      case "restore":
        if (row?.deleted) op = { type: "row.restore", sheetId: SHEET, rowId };
        break;
      case "move":
        if (isAlive(row) && row.orderKey !== c.key) op = { type: "row.move", sheetId: SHEET, rowId, before: row.orderKey, after: c.key };
        break;
      case "ins":
        op = { type: "row.insert", sheetId: SHEET, rowId, orderKey: c.key };
        break;
    }
    if (op) s = applyOp(s, op);
  }
  return s;
}

const arbChoices = fc.array(fc.nat(2), { minLength: 1, maxLength: 16 });

function decide(plan: MergePlan, choices: readonly number[], force?: "mine" | "theirs"): Decision[] {
  return plan.conflicts.map((c, i) => {
    if (force) return { conflictId: c.id, choice: force };
    const pick = choices[i % choices.length]!;
    if (pick === 2 && c.kind === "cells") {
      const cells = Object.fromEntries(c.columns.map((col, j) => [col.colId, (pick + j) % 2 === 0 ? "mine" : "theirs"] as const));
      return { conflictId: c.id, choice: "cells", cells };
    }
    return { conflictId: c.id, choice: pick === 0 ? "mine" : "theirs" };
  });
}

/** Alive rows only, with order and cells. Tombstone contents are not user-visible state. */
function aliveView(s: WorkbookState) {
  const out: Record<string, { orderKey: string; cells: Readonly<Record<string, Cell>> }> = {};
  for (const [id, r] of Object.entries(s.sheets[SHEET]!.rows)) if (!r.deleted) out[id] = { orderKey: r.orderKey, cells: r.cells };
  return out;
}

const scenario = fc.record({ base: arbBase, mineCmds: arbScript, theirsCmds: arbScript, choices: arbChoices, cellMode: fc.boolean() });

function build(x: { base: WorkbookState; mineCmds: Cmd[]; theirsCmds: Cmd[]; cellMode: boolean }) {
  const mine = run(x.base, x.mineCmds, "m");
  const theirs = run(x.base, x.theirsCmds, "t");
  const plan = planMerge(x.base, mine, theirs, { sessionId: "p", granularity: x.cellMode ? "cell" : "row" });
  return { mine, theirs, plan };
}

describe("merge properties", () => {
  it("P1 resolved ops always apply cleanly on theirs (every `before` is correct)", () => {
    fc.assert(
      fc.property(scenario, (x) => {
        const { theirs, plan } = build(x);
        applyOps(theirs, resolveMerge(plan, decide(plan, x.choices)));
      }),
      { numRuns: RUNS },
    );
  });

  it("P2 no server changes -> no conflicts, result equals my offline state", () => {
    fc.assert(
      fc.property(arbBase, arbScript, fc.boolean(), (base, cmds, cellMode) => {
        const mine = run(base, cmds, "m");
        const plan = planMerge(base, mine, base, { sessionId: "p", granularity: cellMode ? "cell" : "row" });
        expect(plan.conflicts).toEqual([]);
        expect(aliveView(applyOps(base, resolveMerge(plan, [])))).toEqual(aliveView(mine));
      }),
      { numRuns: RUNS },
    );
  });

  it("P3 no offline changes -> nothing to send", () => {
    fc.assert(
      fc.property(arbBase, arbScript, (base, cmds) => {
        const theirs = run(base, cmds, "t");
        const plan = planMerge(base, base, theirs, { sessionId: "p" });
        expect(plan.autoOps).toEqual([]);
        expect(plan.conflicts).toEqual([]);
      }),
      { numRuns: RUNS },
    );
  });

  it("P4 identical edits on both sides -> nothing to send", () => {
    fc.assert(
      fc.property(arbBase, arbScript, (base, cmds) => {
        const x = run(base, cmds, "same");
        const plan = planMerge(base, x, x, { sessionId: "p" });
        expect(plan.autoOps).toEqual([]);
        expect(plan.conflicts).toEqual([]);
      }),
      { numRuns: RUNS },
    );
  });

  it("P5 all-theirs keeps every conflicting row exactly as on the server", () => {
    fc.assert(
      fc.property(scenario, (x) => {
        const { theirs, plan } = build(x);
        const out = applyOps(theirs, resolveMerge(plan, decide(plan, x.choices, "theirs")));
        for (const c of plan.conflicts) {
          const t = theirs.sheets[SHEET]!.rows[c.rowId]!;
          const o = out.sheets[SHEET]!.rows[c.rowId]!;
          expect(o.deleted).toBe(t.deleted);
          expect(o.cells).toEqual(t.cells);
        }
      }),
      { numRuns: RUNS },
    );
  });

  it("P6 all-mine: my changed cells win, cells only they changed survive", () => {
    fc.assert(
      fc.property(scenario, (x) => {
        const { mine, theirs, plan } = build(x);
        const out = applyOps(theirs, resolveMerge(plan, decide(plan, x.choices, "mine")));
        const bRows = x.base.sheets[SHEET]!.rows;
        for (const [rowId, o] of Object.entries(out.sheets[SHEET]!.rows)) {
          const m = mine.sheets[SHEET]!.rows[rowId];
          const t = theirs.sheets[SHEET]!.rows[rowId];
          const b = bRows[rowId];
          if (!m || !t) continue; // only one side has this row
          const bb: RowState = b ?? { orderKey: t.orderKey, deleted: true, cells: {} };
          const mineCell = (c: string) => !cellEquals(bb.cells[c], m.cells[c]);
          const mineTouched = isAlive(bb) !== isAlive(m) || COLS.some(mineCell);
          expect(!o.deleted).toBe(mineTouched ? isAlive(m) : isAlive(t));
          if (o.deleted) continue;
          for (const c of COLS) {
            const expected = mineCell(c) ? m.cells[c] : t.cells[c];
            expect(cellEquals(o.cells[c], expected)).toBe(true);
          }
        }
      }),
      { numRuns: RUNS },
    );
  });

  it("P7 a conflicting row is atomic: with mine/theirs choices, my row changes land all or nothing", () => {
    fc.assert(
      fc.property(scenario, (x) => {
        const { theirs, plan } = build(x);
        const decisions = decide(plan, x.choices).map((d) => (d.choice === "cells" ? { conflictId: d.conflictId, choice: "mine" as const } : d));
        const out = applyOps(theirs, resolveMerge(plan, decisions));
        for (const c of plan.conflicts) {
          if (c.kind !== "cells") continue;
          const o = out.sheets[SHEET]!.rows[c.rowId]!;
          const mineCols = c.columns.filter((col) => col.mineChanged && !cellEquals(col.mine, col.theirs));
          const landed = mineCols.filter((col) => cellEquals(o.cells[col.colId], col.mine)).length;
          expect(landed === 0 || landed === mineCols.length).toBe(true);
        }
      }),
      { numRuns: RUNS },
    );
  });

  it("P9 server changes are never lost without a question (all-theirs keeps every server-side change)", () => {
    fc.assert(
      fc.property(scenario, (x) => {
        const { theirs, plan } = build(x);
        const out = applyOps(theirs, resolveMerge(plan, decide(plan, x.choices, "theirs")));
        for (const [rowId, b] of Object.entries(x.base.sheets[SHEET]!.rows)) {
          const t = theirs.sheets[SHEET]!.rows[rowId]!;
          const o = out.sheets[SHEET]!.rows[rowId]!;
          const theirsCells = COLS.filter((c) => !cellEquals(b.cells[c], t.cells[c]));
          // If the server touched the row at all, its aliveness must survive (no silent delete or restore).
          if (isAlive(b) !== isAlive(t) || theirsCells.length > 0) expect(isAlive(o)).toBe(isAlive(t));
          if (!isAlive(o) || !isAlive(t)) continue;
          for (const c of theirsCells) expect(cellEquals(o.cells[c], t.cells[c])).toBe(true);
        }
      }),
      { numRuns: RUNS },
    );
  });

  it("P10 row mode: both sides changing one alive row (different values left) is always a conflict", () => {
    fc.assert(
      fc.property(arbBase, arbScript, arbScript, (base, mc, tc) => {
        const mine = run(base, mc, "m");
        const theirs = run(base, tc, "t");
        const ids = new Set(planMerge(base, mine, theirs, { sessionId: "p" }).conflicts.map((c) => c.id));
        for (const [rowId, b] of Object.entries(base.sheets[SHEET]!.rows)) {
          const m = mine.sheets[SHEET]!.rows[rowId]!;
          const t = theirs.sheets[SHEET]!.rows[rowId]!;
          if (!isAlive(m) || !isAlive(t)) continue;
          const diverged = (c: string) => !cellEquals(m.cells[c], t.cells[c]);
          const mineEff = COLS.some((c) => !cellEquals(b.cells[c], m.cells[c]) && diverged(c));
          const theirsEff = COLS.some((c) => !cellEquals(b.cells[c], t.cells[c]) && diverged(c));
          expect(ids.has(`${SHEET}/${rowId}`)).toBe(mineEff && theirsEff);
        }
      }),
      { numRuns: RUNS },
    );
  });

  it("P8 cell-mode conflicts are a subset of row-mode conflicts", () => {
    fc.assert(
      fc.property(arbBase, arbScript, arbScript, (base, mc, tc) => {
        const mine = run(base, mc, "m");
        const theirs = run(base, tc, "t");
        const rowIds = new Set(planMerge(base, mine, theirs, { sessionId: "p", granularity: "row" }).conflicts.map((c) => c.id));
        for (const c of planMerge(base, mine, theirs, { sessionId: "p", granularity: "cell" }).conflicts) {
          expect(rowIds.has(c.id)).toBe(true);
        }
      }),
      { numRuns: RUNS },
    );
  });
});
