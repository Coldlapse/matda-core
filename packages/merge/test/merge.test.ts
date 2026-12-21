import { describe, expect, it } from "vitest";
import { applyOps, DomainError, num, str, type Cell, type Op, type WorkbookState } from "@matda/shared";
import { planMerge, resolveMerge } from "../src/index.js";

// Synthetic data only: an invoice row with subtotal / iva (16%) / total. Names and values are made up.
const set = (rowId: string, colId: string, before: Cell | null, after: Cell | null): Op => ({
  type: "cell.set",
  sheetId: "sales",
  rowId,
  colId,
  before,
  after,
});

const base: WorkbookState = {
  sheets: {
    sales: {
      rows: {
        inv47: {
          orderKey: "a0",
          deleted: false,
          cells: { status: str("PENDING"), subtotal: num("100"), iva: num("16"), total: num("116") },
        },
        inv48: { orderKey: "a1", deleted: false, cells: { status: str("OPEN"), subtotal: num("50") } },
      },
    },
  },
};

// Offline: I mark inv47 paid and correct the amount (subtotal, iva, total together).
const mine = applyOps(base, [
  set("inv47", "status", str("PENDING"), str("PAID")),
  set("inv47", "subtotal", num("100"), num("200")),
  set("inv47", "iva", num("16"), num("32")),
  set("inv47", "total", num("116"), num("232")),
  set("inv48", "status", str("OPEN"), str("PAID")),
]);

// Meanwhile on the server someone edits inv47's subtotal only.
const theirs = applyOps(base, [set("inv47", "subtotal", num("100"), num("101"))]);

describe("§5.4 invoice example", () => {
  it("row mode: inv47 is one atomic conflict, inv48 auto-merges", () => {
    const plan = planMerge(base, mine, theirs, { sessionId: "m1" });
    expect(plan.conflicts.map((c) => c.id)).toEqual(["sales/inv47"]);
    expect(plan.conflicts[0]!.columns.map((c) => c.colId)).toEqual(["iva", "status", "subtotal", "total"]);
    expect(plan.autoOps).toEqual([{ ...set("inv48", "status", str("OPEN"), str("PAID")), meta: { resolvedFrom: "m1", offline: true } }]);
  });

  it("choosing theirs drops ALL my changes to the row, so the row stays consistent", () => {
    const plan = planMerge(base, mine, theirs, { sessionId: "m1" });
    const out = applyOps(theirs, resolveMerge(plan, [{ conflictId: "sales/inv47", choice: "theirs" }]));
    const row = out.sheets.sales!.rows.inv47!.cells;
    // Not PAID: status was my change on a conflicting row; it is not auto-applied.
    expect(row).toEqual({ status: str("PENDING"), subtotal: num("101"), iva: num("16"), total: num("116") });
    expect(out.sheets.sales!.rows.inv48!.cells.status).toEqual(str("PAID"));
  });

  it("choosing mine applies my whole row on top of theirs, with correct before values", () => {
    const plan = planMerge(base, mine, theirs, { sessionId: "m1" });
    const ops = resolveMerge(plan, [{ conflictId: "sales/inv47", choice: "mine" }]);
    const subtotalOp = ops.find((o) => o.type === "cell.set" && o.colId === "subtotal");
    expect(subtotalOp).toMatchObject({ before: num("101"), after: num("200") });
    const out = applyOps(theirs, ops);
    expect(out.sheets.sales!.rows.inv47!.cells).toEqual(mine.sheets.sales!.rows.inv47!.cells);
  });

  it("cell mode finds the same conflict here (subtotal changed on both sides)", () => {
    const plan = planMerge(base, mine, theirs, { sessionId: "m1", granularity: "cell" });
    expect(plan.conflicts.map((c) => c.id)).toEqual(["sales/inv47"]);
  });

  it("different cells of one row: row mode asks, cell mode merges silently", () => {
    const m = applyOps(base, [set("inv48", "status", str("OPEN"), str("PAID"))]);
    const t = applyOps(base, [set("inv48", "subtotal", num("50"), num("60"))]);
    expect(planMerge(base, m, t, { sessionId: "x" }).conflicts.map((c) => c.id)).toEqual(["sales/inv48"]);
    expect(planMerge(base, m, t, { sessionId: "x", granularity: "cell" }).conflicts).toEqual([]);
  });

  it("refuses to commit with an undecided conflict", () => {
    const plan = planMerge(base, mine, theirs, { sessionId: "m1" });
    expect(() => resolveMerge(plan, [])).toThrow(DomainError);
  });
});

describe("row-level cases", () => {
  it("they deleted a row I edited -> conflict; mine restores it", () => {
    const t = applyOps(base, [{ type: "row.delete", sheetId: "sales", rowId: "inv48" }]);
    const m = applyOps(base, [set("inv48", "subtotal", num("50"), num("55"))]);
    const plan = planMerge(base, m, t, { sessionId: "m2" });
    expect(plan.conflicts).toMatchObject([{ id: "sales/inv48", kind: "theirsDeleted" }]);
    const out = applyOps(t, resolveMerge(plan, [{ conflictId: "sales/inv48", choice: "mine" }]));
    expect(out.sheets.sales!.rows.inv48).toMatchObject({ deleted: false, cells: { subtotal: num("55") } });
  });

  it("I deleted a row they edited -> conflict; theirs keeps it", () => {
    const t = applyOps(base, [set("inv48", "subtotal", num("50"), num("55"))]);
    const m = applyOps(base, [{ type: "row.delete", sheetId: "sales", rowId: "inv48" }]);
    const plan = planMerge(base, m, t, { sessionId: "m3" });
    expect(plan.conflicts).toMatchObject([{ id: "sales/inv48", kind: "mineDeleted" }]);
    const out = applyOps(t, resolveMerge(plan, [{ conflictId: "sales/inv48", choice: "theirs" }]));
    expect(out.sheets.sales!.rows.inv48!.deleted).toBe(false);
  });

  it("rows inserted on both sides never conflict (different permanent ids)", () => {
    const ins = (rowId: string, orderKey: string): Op => ({ type: "row.insert", sheetId: "sales", rowId, orderKey });
    const m = applyOps(base, [ins("mineNew", "a2"), set("mineNew", "status", null, str("OPEN"))]);
    const t = applyOps(base, [ins("theirNew", "a2")]);
    const plan = planMerge(base, m, t, { sessionId: "m4" });
    expect(plan.conflicts).toEqual([]);
    const out = applyOps(t, resolveMerge(plan, []));
    expect(Object.keys(out.sheets.sales!.rows).sort()).toEqual(["inv47", "inv48", "mineNew", "theirNew"]);
  });
});
