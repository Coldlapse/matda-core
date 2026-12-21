import { z } from "zod";
import { DomainError } from "./errors.js";

/**
 * Money and every other number is stored as a canonical decimal string, never as a JS float.
 * The source workbook already contains values like 20017.800000000003.
 *
 * Canonical form: optional "-", integer part without leading zeros, fraction without trailing
 * zeros, no "-0". Two numbers are equal iff their canonical strings are equal.
 */
const CANONICAL_DECIMAL = /^-?(0|[1-9]\d*)(\.\d*[1-9])?$/;
const LOOSE_DECIMAL = /^([+-])?(\d+)(?:\.(\d+))?$/;

export function canonicalDecimal(input: string): string {
  const m = LOOSE_DECIMAL.exec(input.trim());
  if (!m) throw new DomainError("INVALID_INPUT", { decimal: input });
  const sign = m[1] === "-" ? "-" : "";
  const int = (m[2] ?? "0").replace(/^0+(?=\d)/, "");
  const frac = (m[3] ?? "").replace(/0+$/, "");
  const body = frac ? `${int}.${frac}` : int;
  return body === "0" ? "0" : sign + body;
}

export function isCanonicalDecimal(s: string): boolean {
  return CANONICAL_DECIMAL.test(s) && s !== "-0";
}

/**
 * Max fraction digits a stored number may have. Matches the DB column numeric(20,6).
 * Postgres would ROUND extra digits silently; we reject them instead, so the value a client
 * computed with is exactly the value stored. Rounding (e.g. 20017.800000000003 -> 20017.8)
 * is an explicit step in import/migration, never an accident of storage.
 */
export const MAX_SCALE = 6;
export const MAX_INT_DIGITS = 14;

export function fitsStorage(s: string): boolean {
  const [int = "", frac = ""] = s.replace(/^-/, "").split(".");
  return int.length <= MAX_INT_DIGITS && frac.length <= MAX_SCALE;
}

/** Calendar date without time zone, ISO 8601. Display format is a per-locale concern. */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDate(s: string): boolean {
  const m = ISO_DATE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

export const CellValueSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("num"),
    num: z.string().refine(isCanonicalDecimal, "non-canonical decimal").refine(fitsStorage, "exceeds numeric(20,6)"),
  }),
  z.object({ kind: z.literal("str"), str: z.string() }),
  z.object({ kind: z.literal("bool"), bool: z.boolean() }),
  z.object({ kind: z.literal("date"), date: z.string().refine(isIsoDate, "invalid ISO date") }),
]);
export type CellValue = z.infer<typeof CellValueSchema>;

/**
 * A non-empty cell. An empty cell is represented by absence (undefined / null), not by a value.
 * `formula` is stored with English function names and comma separators only.
 */
export const CellSchema = z.object({
  value: CellValueSchema,
  formula: z.string().nullable(),
});
export type Cell = z.infer<typeof CellSchema>;

export function valueEquals(a: CellValue, b: CellValue): boolean {
  switch (a.kind) {
    case "num":
      return b.kind === "num" && a.num === b.num;
    case "str":
      return b.kind === "str" && a.str === b.str;
    case "bool":
      return b.kind === "bool" && a.bool === b.bool;
    case "date":
      return b.kind === "date" && a.date === b.date;
  }
}

/**
 * Content equality. For formula cells the formula IS the content: the value is derived and is
 * rewritten by server recalculation (D5) without an op, so comparing it would turn every
 * recalculation into a false "someone changed this cell first" conflict.
 */
export function cellEquals(a: Cell | null | undefined, b: Cell | null | undefined): boolean {
  if (a == null || b == null) return a == null && b == null;
  if (a.formula || b.formula) return a.formula === b.formula;
  return valueEquals(a.value, b.value);
}

export const num = (n: string): Cell => ({ value: { kind: "num", num: canonicalDecimal(n) }, formula: null });
export const str = (s: string): Cell => ({ value: { kind: "str", str: s }, formula: null });
