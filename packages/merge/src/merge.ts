import {
  cellEquals,
  DomainError,
  isAlive,
  type Cell,
  type ColId,
  type Op,
  type RowId,
  type RowState,
  type SheetId,
  type WorkbookState,
} from "@matda/shared";

/**
 * 3-way merge for offline edits (requirements 4, 4.1). Pure: no I/O, no clock, no randomness.
 *
 *   base   = last synced state (client keeps it in IndexedDB)
 *   mine   = base + my offline ops
 *   theirs = current server state
 *
 * Output ops are meant to be applied on top of `theirs`. History is never rewritten.
 *
 * Unit of decision is the ROW (an invoice line). A conflicting row is atomic: either all of my
 * changes to that row are applied, or none. Auto-applying "my only" cells inside a conflicting
 * row would let the user end up with subtotal from theirs and iva/total from mine, i.e. a row
 * where subtotal + iva != total. Cell-by-cell override exists, but only as an explicit choice.
 */

export type Granularity = "row" | "cell";

export interface MergeOptions {
  /** Caller-supplied id, recorded on every produced op as meta.resolvedFrom. */
  readonly sessionId: string;
  /**
   * When is a row a conflict?
   *  - "row"  (default): both sides changed the same row, even in different cells.
   *  - "cell": both sides changed the same cell to different values.
   * "row" asks more often but never silently combines two people's edits of one invoice line.
   */
  readonly granularity?: Granularity;
}

export interface ColumnDiff {
  readonly colId: ColId;
  readonly base: Cell | null;
  readonly mine: Cell | null;
  readonly theirs: Cell | null;
  readonly mineChanged: boolean;
  readonly theirsChanged: boolean;
}

export type ConflictKind =
  /** Both sides changed the row's cells. */
  | "cells"
  /** I deleted the row, they edited it. */
  | "mineDeleted"
  /** They deleted the row, I edited it. */
  | "theirsDeleted";

export interface RowConflict {
  readonly id: string;
  readonly sheetId: SheetId;
  readonly rowId: RowId;
  readonly kind: ConflictKind;
  /** Columns changed on either side, in column-id order. The UI shows the full row around these. */
  readonly columns: readonly ColumnDiff[];
  /** My reorder of this row, applied only if my side wins. */
  readonly move: { readonly before: string; readonly after: string } | null;
}

export interface MergeNote {
  readonly sheetId: SheetId;
  readonly rowId: RowId;
  /** Both sides reordered the row differently. Order is not accounting data, so theirs wins without a prompt. */
  readonly reason: "order-theirs-wins";
}

export interface MergePlan {
  readonly sessionId: string;
  /** Changes that need no question. */
  readonly autoOps: readonly Op[];
  readonly conflicts: readonly RowConflict[];
  readonly notes: readonly MergeNote[];
}

export type Decision =
  | { readonly conflictId: string; readonly choice: "mine" | "theirs" }
  | { readonly conflictId: string; readonly choice: "cells"; readonly cells: Readonly<Record<ColId, "mine" | "theirs">> };

/** Compute what can be merged automatically and which rows need a human. Commits nothing. */
export function planMerge(
  base: WorkbookState,
  mine: WorkbookState,
  theirs: WorkbookState,
  options: MergeOptions,
): MergePlan {
  const granularity = options.granularity ?? "row";
  const meta = { resolvedFrom: options.sessionId, offline: true };
  const autoOps: Op[] = [];
  const conflicts: RowConflict[] = [];
  const notes: MergeNote[] = [];

  for (const sheetId of sortedKeys(base.sheets, mine.sheets)) {
    const bs = base.sheets[sheetId];
    const ms = mine.sheets[sheetId];
    const ts = theirs.sheets[sheetId];
    if (!bs || !ms || !ts) {
      // v0: sheet create/delete is not part of offline merge yet.
      throw new DomainError("UNSUPPORTED", { sheetId, reason: "sheet set differs" });
    }

    for (const rowId of sortedKeys(bs.rows, ms.rows, ts.rows)) {
      const m = ms.rows[rowId];
      const t = ts.rows[rowId];
      let b = bs.rows[rowId];

      if (!b) {
        if (!m) continue; // new on their side only
        if (!t) {
          // New on my side only.
          if (m.deleted) continue; // inserted and deleted while offline: nothing to send
          autoOps.push({ type: "row.insert", sheetId, rowId, orderKey: m.orderKey, meta });
          for (const colId of Object.keys(m.cells).sort()) {
            autoOps.push({ type: "cell.set", sheetId, rowId, colId, before: null, after: m.cells[colId]!, meta });
          }
          continue;
        }
        // Same new id on both sides (e.g. an op that reached the server before we went offline).
        // Compare against an empty tombstone.
        b = { orderKey: t.orderKey, deleted: true, cells: {} };
      }
      if (!m || !t) throw new DomainError("INVALID_INPUT", { sheetId, rowId, reason: "row vanished" });

      const row = diffRow(b, m, t);
      const move = moveIntent(b, m, t);
      if (move === "both") notes.push({ sheetId, rowId, reason: "order-theirs-wins" });
      const myMove = move === "both" ? null : move;

      if (!row.mineTouched) {
        if (myMove && isAlive(m) && isAlive(t)) autoOps.push({ type: "row.move", sheetId, rowId, ...myMove, meta });
        continue;
      }

      const aliveM = isAlive(m);
      const aliveT = isAlive(t);

      if (!aliveM && !aliveT) continue; // both ended deleted

      let kind: ConflictKind | null = null;
      if (aliveM && aliveT) {
        const conflict =
          granularity === "row"
            ? row.mineEff.length > 0 && row.theirsEff.length > 0
            : row.mineEff.some((c) => row.theirsEff.includes(c));
        if (conflict) kind = "cells";
      } else if (aliveM && !aliveT) {
        if (row.theirsTouched) kind = "theirsDeleted";
      } else if (row.theirsTouched) {
        kind = "mineDeleted";
      }

      if (kind) {
        conflicts.push({ id: `${sheetId}/${rowId}`, sheetId, rowId, kind, columns: row.columns, move: myMove });
        continue;
      }

      // No conflict: apply my side of this row.
      if (!aliveM) {
        autoOps.push({ type: "row.delete", sheetId, rowId, meta });
        continue;
      }
      if (!aliveT) autoOps.push({ type: "row.restore", sheetId, rowId, meta });
      for (const colId of row.mineEff) {
        autoOps.push({ type: "cell.set", sheetId, rowId, colId, before: t.cells[colId] ?? null, after: m.cells[colId] ?? null, meta });
      }
      if (myMove) autoOps.push({ type: "row.move", sheetId, rowId, ...myMove, meta });
    }
  }

  return { sessionId: options.sessionId, autoOps, conflicts, notes };
}

/**
 * Turn a plan plus one decision per conflicting row into ops to submit on top of `theirs`.
 * Every conflict must be decided; "skip for now" is a UI state, not a commit.
 */
export function resolveMerge(plan: MergePlan, decisions: readonly Decision[]): Op[] {
  const byId = new Map<string, Decision>();
  const known = new Set(plan.conflicts.map((c) => c.id));
  for (const d of decisions) {
    if (!known.has(d.conflictId)) throw new DomainError("INVALID_DECISION", { conflictId: d.conflictId, reason: "unknown" });
    if (byId.has(d.conflictId)) throw new DomainError("INVALID_DECISION", { conflictId: d.conflictId, reason: "duplicate" });
    byId.set(d.conflictId, d);
  }
  const missing = plan.conflicts.filter((c) => !byId.has(c.id)).map((c) => c.id);
  if (missing.length > 0) throw new DomainError("UNRESOLVED_CONFLICTS", { conflictIds: missing });

  const meta = { resolvedFrom: plan.sessionId, offline: true };
  const ops: Op[] = [...plan.autoOps];

  for (const c of plan.conflicts) {
    const d = byId.get(c.id)!;
    const { sheetId, rowId } = c;
    if (d.choice === "theirs") continue;

    if (d.choice === "cells" && c.kind !== "cells") {
      throw new DomainError("INVALID_DECISION", { conflictId: c.id, reason: "cell choice needs a cells conflict" });
    }

    if (c.kind === "mineDeleted") {
      ops.push({ type: "row.delete", sheetId, rowId, meta });
      continue;
    }
    if (c.kind === "theirsDeleted") ops.push({ type: "row.restore", sheetId, rowId, meta });

    const takeMine = (colId: ColId): boolean =>
      d.choice === "mine" || (d.choice === "cells" && d.cells[colId] === "mine");

    for (const col of c.columns) {
      if (!col.mineChanged || cellEquals(col.mine, col.theirs) || !takeMine(col.colId)) continue;
      ops.push({ type: "cell.set", sheetId, rowId, colId: col.colId, before: col.theirs, after: col.mine, meta });
    }
    if (c.move) ops.push({ type: "row.move", sheetId, rowId, ...c.move, meta });
  }
  return ops;
}

// ── internals ───────────────────────────────────────────────────────────────

interface RowDiff {
  columns: ColumnDiff[];
  /** I changed something that is not just order: aliveness or a cell. */
  mineTouched: boolean;
  theirsTouched: boolean;
  /** Columns each side changed, minus those where both ended equal (converged). */
  mineEff: ColId[];
  theirsEff: ColId[];
}

function diffRow(b: RowState, m: RowState, t: RowState): RowDiff {
  const columns: ColumnDiff[] = [];
  const mineEff: ColId[] = [];
  const theirsEff: ColId[] = [];
  let mineCells = false;
  let theirsCells = false;

  for (const colId of sortedKeys(b.cells, m.cells, t.cells)) {
    const base = b.cells[colId] ?? null;
    const mine = m.cells[colId] ?? null;
    const theirs = t.cells[colId] ?? null;
    const mineChanged = !cellEquals(base, mine);
    const theirsChanged = !cellEquals(base, theirs);
    if (!mineChanged && !theirsChanged) continue;
    columns.push({ colId, base, mine, theirs, mineChanged, theirsChanged });
    mineCells ||= mineChanged;
    theirsCells ||= theirsChanged;
    const converged = cellEquals(mine, theirs);
    if (mineChanged && !converged) mineEff.push(colId);
    if (theirsChanged && !converged) theirsEff.push(colId);
  }

  return {
    columns,
    mineTouched: isAlive(b) !== isAlive(m) || mineCells,
    theirsTouched: isAlive(b) !== isAlive(t) || theirsCells,
    mineEff,
    theirsEff,
  };
}

function moveIntent(b: RowState, m: RowState, t: RowState): { before: string; after: string } | "both" | null {
  if (m.orderKey === b.orderKey) return null;
  if (t.orderKey === b.orderKey) return { before: t.orderKey, after: m.orderKey };
  return t.orderKey === m.orderKey ? null : "both";
}

function sortedKeys(...objs: ReadonlyArray<Readonly<Record<string, unknown>>>): string[] {
  const keys = new Set<string>();
  for (const o of objs) for (const k of Object.keys(o)) keys.add(k);
  return [...keys].sort();
}
