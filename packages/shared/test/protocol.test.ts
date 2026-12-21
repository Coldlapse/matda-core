import { describe, expect, it } from "vitest";
import { ClientMessageSchema } from "../src/protocol.js";

// CLOSURE copies get ids from md5(old id || workbook id) (closure.ts derivedId): right shape, but not
// RFC version/variant bits. Rejecting them closed the socket on every PRESENCE in a copied sheet (2026-12-02).
const derived = "40309649-3c1e-156d-7bc4-f7932ee1e845";

describe("ClientMessageSchema ids", () => {
  it("accepts ids derived for CLOSURE copies", () => {
    const m = { type: "PRESENCE", sheetId: derived, rowId: derived, colId: derived, editing: false };
    expect(ClientMessageSchema.safeParse(m).success).toBe(true);
    expect(ClientMessageSchema.safeParse({ type: "HELLO", workbookId: derived, lastSyncedRev: "0" }).success).toBe(true);
  });
  it("still rejects a value that is not an id", () => {
    expect(ClientMessageSchema.safeParse({ type: "PRESENCE", sheetId: "x", rowId: null, colId: null, editing: false }).success).toBe(false);
  });
});
