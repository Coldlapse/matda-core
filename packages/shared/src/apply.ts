import { cellEquals, type Cell } from "./cell.js";
import { DomainError } from "./errors.js";
import type { Op } from "./ops.js";
import type { ColId, RowState, SheetState, WorkbookState } from "./state.js";

/**
 * Pure reducer: state + op -> new state. Shared by server, client and merge engine so that
 * all three agree on what an op means. Never mutates its input.
 *
 * Strict by design: an op that does not fit the current state throws instead of being
 * "best effort" applied. Silent partial application is how accounting data rots.
 */
export function applyOp(state: WorkbookState, op: Op): WorkbookState {
  if (op.type === "sheet.meta") return state; // history only (the sheet may be gone)
  const sheet = state.sheets[op.sheetId];
  if (!sheet) throw new DomainError("SHEET_NOT_FOUND", { sheetId: op.sheetId });
  // Views live outside WorkbookState (SnapshotLayout, column widths).
  if (op.type === "sheet.view" || op.type === "image.add" || op.type === "image.move" || op.type === "image.delete") return state;
  const row = sheet.rows[op.rowId];
  const ctx = { sheetId: op.sheetId, rowId: op.rowId };

  let next: RowState;
  switch (op.type) {
    case "row.insert": {
      if (row) throw new DomainError("ROW_EXISTS", ctx);
      next = { orderKey: op.orderKey, deleted: false, cells: {} };
      break;
    }
    case "row.delete": {
      if (!row) throw new DomainError("ROW_NOT_FOUND", ctx);
      if (row.deleted) throw new DomainError("ROW_DELETED", ctx);
      next = { ...row, deleted: true };
      break;
    }
    case "row.restore": {
      if (!row) throw new DomainError("ROW_NOT_FOUND", ctx);
      if (!row.deleted) throw new DomainError("ROW_NOT_DELETED", ctx);
      next = { ...row, deleted: false };
      break;
    }
    case "row.move": {
      if (!row) throw new DomainError("ROW_NOT_FOUND", ctx);
      if (row.deleted) throw new DomainError("ROW_DELETED", ctx);
      if (row.orderKey !== op.before) throw new DomainError("STALE_BEFORE", { ...ctx, field: "orderKey" });
      next = { ...row, orderKey: op.after };
      break;
    }
    case "cell.format": {
      // Formats live outside WorkbookState (SnapshotLayout); the row must still be there.
      // rowId "" = the header row (its style is kept on the column; the column is checked by the server).
      if (op.rowId === "") return state;
      if (!row) throw new DomainError("ROW_NOT_FOUND", ctx);
      if (row.deleted) throw new DomainError("ROW_DELETED", ctx);
      return state;
    }
    case "cell.set": {
      if (!row) throw new DomainError("ROW_NOT_FOUND", ctx);
      if (row.deleted) throw new DomainError("ROW_DELETED", ctx);
      const current = row.cells[op.colId];
      if (!cellEquals(current, op.before)) throw new DomainError("STALE_BEFORE", { ...ctx, colId: op.colId });
      next = { ...row, cells: setCell(row.cells, op.colId, op.after) };
      break;
    }
  }

  const nextSheet: SheetState = { rows: { ...sheet.rows, [op.rowId]: next } };
  return { sheets: { ...state.sheets, [op.sheetId]: nextSheet } };
}

export function applyOps(state: WorkbookState, ops: readonly Op[]): WorkbookState {
  return ops.reduce(applyOp, state);
}

function setCell(cells: Readonly<Record<ColId, Cell>>, colId: ColId, cell: Cell | null): Record<ColId, Cell> {
  const out = { ...cells };
  if (cell === null) delete out[colId];
  else out[colId] = cell;
  return out;
}
