import type { Cell } from "./cell.js";
import { isAlive, type WorkbookState } from "./state.js";

/**
 * The grid layout shared by the browser (what the user sees and types A1 formulas against) and the
 * server (headless formula recalculation). They MUST agree, or A1 references point at different cells.
 *   row 0      = column headers
 *   row i + 1  = i-th alive row in orderKey order
 *   column j   = j-th column in orderKey order
 */
export interface GridCell {
  v?: string | number | boolean | null;
  f?: string | null;
  /** Display format. "date": v is a serial day number shown as yyyy-mm-dd (as Excel stores dates). */
  fmt?: "date";
  /** Imported formatting: index into SnapshotLayout.styles (set by the client, never by buildGrid). */
  s?: number;
  /** Imported partly formatted text (client only), shown while v is still exactly rt.text. */
  rt?: { text: string; runs: Array<{ st: number; ed: number; ts: Record<string, unknown> }> };
}

export interface GridSheet {
  id: string;
  columns: ReadonlyArray<{ id: string; header: string; orderKey: string }>;
}

const byKey = <T extends { orderKey: string }>(a: T, b: T) => (a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : 0);

export function rowOrder(state: WorkbookState, sheetId: string): Array<{ id: string; orderKey: string }> {
  const rows = state.sheets[sheetId]?.rows ?? {};
  return Object.entries(rows)
    .filter(([, r]) => isAlive(r))
    .map(([id, r]) => ({ id, orderKey: r.orderKey }))
    .sort(byKey);
}

export function sortedColumns<T extends { orderKey: string }>(cols: readonly T[]): T[] {
  return [...cols].sort(byKey);
}

export function toGrid(c: Cell | undefined): GridCell {
  if (!c) return { v: null };
  if (c.formula) return c.value.kind === "date" ? { f: c.formula, fmt: "date" } : { f: c.formula };
  const v = c.value;
  switch (v.kind) {
    case "num":
      return { v: Number(v.num) }; // display only; the stored value stays the exact decimal string
    case "str":
      return { v: v.str };
    case "bool":
      return { v: v.bool };
    case "date":
      // A serial number, not the ISO text: as text, the engine flags "Number stored as text" and its
      // "Convert to Number" fix reverts on reload; as a number, date arithmetic works like in Excel.
      return { v: isoDateToSerial(v.date), fmt: "date" };
  }
}

/** ISO date -> Excel/Univer serial day number (epoch 1899-12-30, Excel's 1900 leap-year bug included). */
export function isoDateToSerial(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000);
}

/** Serial day number -> ISO date, or null if not a whole day in 1900-01-01..9999-12-31. */
export function serialToIsoDate(serial: number): string | null {
  if (!Number.isInteger(serial) || serial < 1 || serial > 2958465) return null;
  return new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000).toISOString().slice(0, 10);
}

export function buildGrid(state: WorkbookState, sheet: GridSheet): GridCell[][] {
  const cols = sortedColumns(sheet.columns);
  const out: GridCell[][] = [cols.map((c) => ({ v: c.header }))];
  for (const r of rowOrder(state, sheet.id)) {
    const cells = state.sheets[sheet.id]!.rows[r.id]!.cells;
    out.push(cols.map((c) => toGrid(cells[c.id])));
  }
  return out;
}

/** Grid position of every data cell: used to map recalculated values back to (rowId, colId). */
export function gridIndex(state: WorkbookState, sheet: GridSheet): { rows: string[]; cols: string[] } {
  return { rows: rowOrder(state, sheet.id).map((r) => r.id), cols: sortedColumns(sheet.columns).map((c) => c.id) };
}
