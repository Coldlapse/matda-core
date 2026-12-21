import type { Cell } from "./cell.js";

export type SheetId = string;
export type RowId = string;
export type ColId = string;

/**
 * Rows have permanent ids (decision D4). Position is `orderKey` (fractional index), never A1.
 * Deleted rows are kept as tombstones together with their cells, so a delete can be audited
 * and restored.
 */
export interface RowState {
  readonly orderKey: string;
  readonly deleted: boolean;
  readonly cells: Readonly<Record<ColId, Cell>>;
}

export interface SheetState {
  readonly rows: Readonly<Record<RowId, RowState>>;
}

/** In-memory view of a workbook at one revision. Server, client and merge all use this shape. */
export interface WorkbookState {
  readonly sheets: Readonly<Record<SheetId, SheetState>>;
}

export const isAlive = (row: RowState | undefined): row is RowState => row !== undefined && !row.deleted;
