import { z } from "zod";
import type { CellValue } from "./cell.js";
import { OpSchema } from "./ops.js";

/**
 * WebSocket sync protocol. Shared by server and client.
 * Revisions are bigint on both ends and travel as decimal strings in JSON.
 *
 * Auth is a message, not a cookie or URL parameter: tokens stay out of URLs/logs, and a
 * cross-site page cannot ride on the user's cookies to open an authenticated socket.
 */
export const RevString = z.string().regex(/^(0|[1-9]\d*)$/);

export const ClientMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("AUTH"), token: z.string().min(1) }),
  z.object({ type: z.literal("HELLO"), workbookId: z.guid(), lastSyncedRev: RevString }),
  z.object({
    type: z.literal("SUBMIT_OPS"),
    clientId: z.guid(),
    ops: z
      .array(z.object({ clientSeq: z.number().int().nonnegative(), baseRev: RevString, op: z.unknown() }))
      .min(1)
      .max(2000),
  }),
  z.object({ type: z.literal("PING") }),
  /**
   * Where I am (presence). Ephemeral: never stored. Positions are permanent ids, not A1, so they
   * survive row inserts. rowId/colId null = on the sheet but not on a data cell (header, empty area).
   */
  z.object({
    type: z.literal("PRESENCE"),
    sheetId: z.guid().nullable(),
    rowId: z.guid().nullable(),
    colId: z.guid().nullable(),
    editing: z.boolean(),
  }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

export const LoggedOpSchema = z.object({ serverRev: RevString, actorId: z.string(), op: OpSchema });
export type LoggedOp = z.infer<typeof LoggedOpSchema>;

/** [sheetId, rowId, colId] of a formula cell sent as value only (references a sheet the viewer cannot read). */
export type MaskedRef = [string, string, string];

export type ServerMessage =
  | { type: "AUTH_OK"; userId: string }
  | { type: "SYNC_DELTA"; workbookId: string; ops: LoggedOp[]; currentRev: string; readableSheetIds: string[]; masked: MaskedRef[] }
  | { type: "ACK"; acks: Array<{ clientSeq: number; serverRev: string }>; currentRev: string }
  | { type: "REJECT"; clientSeq: number | null; code: string; details: Record<string, unknown> }
  | { type: "BROADCAST"; ops: LoggedOp[]; currentRev: string; masked: MaskedRef[] }
  /** Server-recalculated formula values (D5). Not ops: derived data, not in the op log. */
  | { type: "VALUES"; cells: Array<{ sheetId: string; rowId: string; colId: string; value: CellValue }> }
  | { type: "ERROR"; code: string }
  /** Everyone else in this workbook that the viewer may know about (only peers on sheets the viewer can read). */
  | { type: "PRESENCE"; peers: Peer[] }
  /** The user's rights in this workbook changed (granted, revoked, read<->write, admin). Reload. */
  | { type: "PERMISSION_CHANGED"; readableSheetIds: string[] }
  /** 2026-12-15: sheets were added or renamed (Project Manager): load the workbook again. */
  | { type: "STRUCTURE_CHANGED" }
  | { type: "PONG" };

/** WebSocket close codes in the private range. */
export const CLOSE = {
  UNAUTHENTICATED: 4401,
  TOKEN_EXPIRED: 4402,
  PROTOCOL: 4400,
} as const;

export interface Peer {
  /** One entry per connection (a user with two tabs appears twice). */
  connId: string;
  userId: string;
  name: string;
  /** Stable per user, derived from the user id. */
  color: string;
  sheetId: string;
  rowId: string | null;
  colId: string | null;
  editing: boolean;
}

/**
 * User colours (2026-11-30): each user has a stored colour (users.color), given at creation as the colour
 * fewest active users have (so nobody shares one until there are more people than colours); admins can
 * change it. Twelve colours that stay apart on white and dark backgrounds.
 */
export const USER_COLORS = ["#e5484d", "#2f6fde", "#30a46c", "#f76b15", "#8e4ec6", "#12a594", "#d6409f", "#ad7f58", "#0b7fab", "#c2410c", "#4d7c0f", "#6e56cf"] as const;

/** The colour fewest of `used` have, first in palette order on a tie. */
export function leastUsedColor(used: readonly string[]): string {
  const n = new Map<string, number>(USER_COLORS.map((c) => [c, 0]));
  for (const c of used) if (n.has(c)) n.set(c, n.get(c)! + 1);
  let best: string = USER_COLORS[0];
  for (const c of USER_COLORS) if (n.get(c)! < n.get(best)!) best = c;
  return best;
}

/** Fallback only, for a user row without a stored colour. */
export function peerColor(userId: string): string {
  let h = 0;
  for (let i = 0; i < userId.length; i++) h = (h * 31 + userId.charCodeAt(i)) >>> 0;
  return USER_COLORS[h % USER_COLORS.length]!;
}
