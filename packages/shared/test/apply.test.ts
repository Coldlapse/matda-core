import { describe, expect, it } from "vitest";
import { applyOp, applyOps, canonicalDecimal, DomainError, isIsoDate, num, OpSchema, type WorkbookState } from "../src/index.js";

const empty: WorkbookState = { sheets: { s1: { rows: {} } } };

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    throw e;
  }
  return undefined;
}

describe("canonicalDecimal", () => {
  it.each([
    ["1234.56", "1234.56"],
    ["001.500", "1.5"],
    ["+3", "3"],
    ["-0.00", "0"],
    ["20017.800000000003", "20017.800000000003"],
    ["-12.0", "-12"],
  ])("%s -> %s", (input, out) => expect(canonicalDecimal(input)).toBe(out));

  it("rejects floats in exponent form and garbage", () => {
    expect(codeOf(() => canonicalDecimal("1e5"))).toBe("INVALID_INPUT");
    expect(codeOf(() => canonicalDecimal("12,5"))).toBe("INVALID_INPUT");
  });
});

describe("isIsoDate", () => {
  it("accepts real dates only", () => {
    expect(isIsoDate("2026-01-14")).toBe(true);
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("14-1-2026")).toBe(false);
  });
});

describe("applyOp", () => {
  const withRow = applyOp(empty, { type: "row.insert", sheetId: "s1", rowId: "r1", orderKey: "a0" });

  it("does not mutate input", () => {
    expect(empty.sheets.s1!.rows).toEqual({});
  });

  it("sets a cell when before matches", () => {
    const s = applyOp(withRow, { type: "cell.set", sheetId: "s1", rowId: "r1", colId: "c1", before: null, after: num("10") });
    expect(s.sheets.s1!.rows.r1!.cells.c1).toEqual(num("10"));
  });

  it("rejects stale before (audit log must not lie)", () => {
    const s = applyOp(withRow, { type: "cell.set", sheetId: "s1", rowId: "r1", colId: "c1", before: null, after: num("10") });
    expect(codeOf(() => applyOp(s, { type: "cell.set", sheetId: "s1", rowId: "r1", colId: "c1", before: null, after: num("11") }))).toBe(
      "STALE_BEFORE",
    );
  });

  it("keeps cells on delete (tombstone) and restores them", () => {
    const s = applyOps(withRow, [
      { type: "cell.set", sheetId: "s1", rowId: "r1", colId: "c1", before: null, after: num("10") },
      { type: "row.delete", sheetId: "s1", rowId: "r1" },
    ]);
    expect(s.sheets.s1!.rows.r1!.deleted).toBe(true);
    expect(codeOf(() => applyOp(s, { type: "cell.set", sheetId: "s1", rowId: "r1", colId: "c1", before: num("10"), after: null }))).toBe(
      "ROW_DELETED",
    );
    const r = applyOp(s, { type: "row.restore", sheetId: "s1", rowId: "r1" });
    expect(r.sheets.s1!.rows.r1!.cells.c1).toEqual(num("10"));
  });

  it("rejects numbers the DB column would silently round", () => {
    const cell = (n: string) => ({ type: "cell.set", sheetId: "s1", rowId: "r1", colId: "c1", before: null, after: { value: { kind: "num", num: n }, formula: null } });
    expect(OpSchema.safeParse(cell("20017.8")).success).toBe(true);
    expect(OpSchema.safeParse(cell("20017.800000000003")).success).toBe(false);
    expect(OpSchema.safeParse(cell("123456789012345")).success).toBe(false);
  });

  it("validates ops at the boundary", () => {
    const bad = { type: "cell.set", sheetId: "s1", rowId: "r1", colId: "c1", before: null, after: { value: { kind: "num", num: "1.50" }, formula: null } };
    expect(OpSchema.safeParse(bad).success).toBe(false);
  });
});
