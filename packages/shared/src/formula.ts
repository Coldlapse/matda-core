/**
 * Which sheets does a formula reference? Used for:
 *  - masking: a formula that references a sheet the viewer cannot read is sent as value only (§4.4)
 *  - commit check: a non-admin may not write a formula referencing a sheet they cannot read
 *    (otherwise the server-computed value would leak that sheet)
 *  - cell_dependencies
 *
 * Handles Excel syntax: 'Quoted Name'!A1 (with '' as an escaped quote), Unquoted!A1, and ignores
 * text inside "string literals". Names are returned as written, case preserved; compare
 * case-insensitively like Excel does.
 */
/**
 * Returned for a "!" that is not part of a well-formed sheet reference (e.g. =detail+!A2, where Excel
 * would require quotes). It never matches a real sheet, so such formulas are treated as referencing
 * an unknown sheet: masked for viewers, rejected for non-admin writers. Conservative on purpose.
 */
export const UNPARSED_REF = "!";

export function sheetRefsInFormula(formula: string): string[] {
  const out: string[] = [];
  let i = 0;
  const s = formula;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === '"') {
      // string literal, "" is an escaped quote
      i++;
      while (i < s.length) {
        if (s[i] === '"' && s[i + 1] === '"') i += 2;
        else if (s[i] === '"') {
          i++;
          break;
        } else i++;
      }
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      let name = "";
      while (j < s.length) {
        if (s[j] === "'" && s[j + 1] === "'") {
          name += "'";
          j += 2;
        } else if (s[j] === "'") break;
        else name += s[j++];
      }
      if (s[j] === "'" && s[j + 1] === "!") {
        out.push(name);
        i = j + 2;
        continue;
      }
      i = j + 1;
      continue;
    }
    const m = /^[A-Za-z_À-￿][A-Za-z0-9_.À-￿]*!/.exec(s.slice(i));
    if (m && (i === 0 || !/[A-Za-z0-9_.À-￿]/.test(s[i - 1]!))) {
      out.push(m[0].slice(0, -1));
      i += m[0].length;
      continue;
    }
    if (ch === "!") out.push(UNPARSED_REF);
    i++;
  }
  return [...new Set(out)];
}

/** Resolve referenced names to sheet ids (case-insensitive). Unknown names map to null. */
export function resolveSheetRefs(formula: string, sheetsByName: ReadonlyMap<string, string>): Array<{ name: string; sheetId: string | null }> {
  return sheetRefsInFormula(formula).map((name) => ({ name, sheetId: sheetsByName.get(name.toLowerCase()) ?? null }));
}

/**
 * A formula is visible to a viewer only if every sheet it references is readable by them.
 * Unknown sheet names count as unreadable: a sheet created later under that name must not leak.
 */
export function formulaVisible(formula: string, sheetsByName: ReadonlyMap<string, string>, readable: ReadonlySet<string>): boolean {
  return resolveSheetRefs(formula, sheetsByName).every((r) => r.sheetId !== null && readable.has(r.sheetId));
}
