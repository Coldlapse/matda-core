import { describe, expect, it } from "vitest";
import { formulaVisible, sheetRefsInFormula } from "../src/index.js";

describe("sheetRefsInFormula", () => {
  it.each([
    ["=SUM('Detail+'!D2:D361)", ["Detail+"]],
    ["=SUM(A1:A3)", []],
    ["=Sales!B2+Costs!C3+Sales!B3", ["Sales", "Costs"]],
    ["='It''s'!A1", ["It's"]],
    ['="Sales!A1 is text"&Costs!A1', ["Costs"]],
    ["=SUM('Summary 2026'!A:A)/Summary!E3", ["Summary 2026", "Summary"]],
    ["=Ventas.MX!A1", ["Ventas.MX"]],
    ["=시트1!A1", ["시트1"]],
    ["=detail+!A2", ["!"]], // invalid unquoted name: flagged, never silently ignored
    ["=A1+Costs!B2", ["Costs"]],
  ])("%s -> %j", (f, refs) => expect(sheetRefsInFormula(f)).toEqual(refs));
});

describe("formulaVisible", () => {
  const byName = new Map([["sales", "s1"], ["costs", "s2"]]);
  it("visible only if every referenced sheet is readable; unknown names are not", () => {
    expect(formulaVisible("=SUM(A1:A2)", byName, new Set())).toBe(true);
    expect(formulaVisible("=Sales!A1", byName, new Set(["s1"]))).toBe(true);
    expect(formulaVisible("=sales!A1+Costs!A1", byName, new Set(["s1"]))).toBe(false);
    expect(formulaVisible("=Future!A1", byName, new Set(["s1", "s2"]))).toBe(false);
  });
});
