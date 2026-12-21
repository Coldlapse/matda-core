import { z } from "zod";
import { CellSchema } from "./cell.js";

/**
 * Operation drafts: what a client (or the merge engine) proposes.
 * The sync layer adds client_id / client_seq / base_rev, the server adds server_rev / actor.
 *
 * Every mutating op carries `before`. The reducer rejects an op whose `before` does not match
 * the current state, so the audit log can never record a wrong "before" (requirement 3).
 *
 * v0 scope: cells and rows. Column and sheet structure ops come later.
 * cell.format (2026-12-03): a cell's formatting, separate from its value. Formats are last-writer-wins
 * (2026-12-03): the server does not reject a stale `before`, it logs the real one instead.
 */
const Ids = { sheetId: z.string().min(1), rowId: z.string().min(1) };

const MetaSchema = z
  .object({
    /** Merge session that produced this op (requirement 4.1 audit trail). */
    resolvedFrom: z.string().optional(),
    offline: z.boolean().optional(),
    /**
     * Server revision the offline draft started from. With resolvedFrom, it lets the server enforce
     * "a User cannot override what an Owner/Admin wrote meanwhile" (merge rule, 2026-11-21).
     */
    draftBaseRev: z.string().regex(/^\d{1,19}$/).optional(),
    /** 2026-12-15: what made the op when not a person typing it (e.g. "daily-finish", "project-close"). */
    source: z.string().max(40).optional(),
    /**
     * 2026-12-15: ops made by one app action, shown in the history as one folded line under this label
     * ("FINISH PROJECT (EPL11L)"); the same id across workbooks when one action changes several.
     */
    batch: z.object({ id: z.string().uuid(), label: z.string().min(1).max(120) }).optional(),
  })
  .optional();

/** A resolved cell style (Univer IStyleData: bl, it, ul, st, ff, fs, cl, bg, bd, ht, vt, tb, tr, n …). */
export const StyleSchema = z
  .record(z.string(), z.unknown())
  .refine((s) => JSON.stringify(s).length <= 4000, { message: "style too large" });

/** Inclusive rectangle by row / column ids ("" = the header row), as in layout.ts IdRange. */
const IdRangeSchema = z.object({ r1: z.string().max(64), r2: z.string().max(64), c1: z.string().min(1).max(64), c2: z.string().min(1).max(64) });

/**
 * Part of a sheet's view (2026-12-03): only the entries that changed.
 * cols by column id (w = width px, null = default; hd = hidden), rows by row id ("" = the header row;
 * h = height px, null = default; hd = hidden), freeze = frozen rows / columns.
 */
export const SheetViewPatchSchema = z.object({
  cols: z.record(z.string(), z.object({ w: z.number().min(0).max(2000).nullable().optional(), hd: z.boolean().optional() })).optional(),
  rows: z.record(z.string(), z.object({ h: z.number().min(0).max(2000).nullable().optional(), hd: z.boolean().optional() })).optional(),
  freeze: z.object({ rows: z.number().int().min(0).max(1000), cols: z.number().int().min(0).max(200) }).optional(),
  /** the sheet's whole merge list / conditional-format list, when it changed (Dev / Owner). */
  merges: z.array(IdRangeSchema).max(5000).optional(),
  cf: z
    .array(z.object({ ranges: z.array(IdRangeSchema).min(1).max(200), stopIfTrue: z.boolean(), rule: z.record(z.string(), z.unknown()) }))
    .max(500)
    .refine((l) => JSON.stringify(l).length <= 200_000, { message: "conditional formats too large" })
    .optional(),
});
export type SheetViewPatch = z.infer<typeof SheetViewPatchSchema>;

/** Where a picture sits: top-left cell by ids ("" = header row), pixel offset into it, size. */
export const PictureAtSchema = z.object({
  rowId: z.string(),
  colId: z.string().min(1),
  dx: z.number().min(0).max(100000),
  dy: z.number().min(0).max(100000),
  w: z.number().min(1).max(20000),
  h: z.number().min(1).max(20000),
});
export type PictureAt = z.infer<typeof PictureAtSchema>;

export const OpSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("cell.set"),
    ...Ids,
    colId: z.string().min(1),
    before: CellSchema.nullable(),
    after: CellSchema.nullable(),
    meta: MetaSchema,
  }),
  z.object({
    type: z.literal("cell.format"),
    sheetId: z.string().min(1),
    /** "" = the header row (its style is kept on the column). */
    rowId: z.string(),
    colId: z.string().min(1),
    before: StyleSchema.nullable(),
    after: StyleSchema.nullable(),
    meta: MetaSchema,
  }),
  // Sheet-level: rowId is "" (no row). Dev / Owner only, saved from the "change sheet view" switch.
  z.object({ type: z.literal("sheet.view"), sheetId: z.string().min(1), rowId: z.literal(""), before: SheetViewPatchSchema, after: SheetViewPatchSchema, meta: MetaSchema }),
  // Pictures (2026-12-03): the bytes are uploaded first (hidden); these ops place, move and remove.
  z.object({ type: z.literal("image.add"), sheetId: z.string().min(1), rowId: z.literal(""), imageId: z.string().uuid(), at: PictureAtSchema, meta: MetaSchema }),
  z.object({ type: z.literal("image.move"), sheetId: z.string().min(1), rowId: z.literal(""), imageId: z.string().uuid(), before: PictureAtSchema.nullable(), after: PictureAtSchema, meta: MetaSchema }),
  z.object({ type: z.literal("image.delete"), sheetId: z.string().min(1), rowId: z.literal(""), imageId: z.string().uuid(), before: PictureAtSchema.nullable(), meta: MetaSchema }),
  z.object({ type: z.literal("row.insert"), ...Ids, orderKey: z.string().min(1), meta: MetaSchema }),
  // 2026-12-15: sheets added / renamed / moved / deleted, written by the server only (history; changes no cell).
  // before / after: the name (add: after, delete: before, rename: both), or the position "3/10" (move).
  z.object({
    type: z.literal("sheet.meta"),
    sheetId: z.string().min(1),
    rowId: z.literal(""),
    action: z.enum(["add", "rename", "move", "delete"]),
    name: z.string().max(64),
    before: z.string().max(64).nullable(),
    after: z.string().max(64).nullable(),
    meta: MetaSchema,
  }),
  z.object({ type: z.literal("row.delete"), ...Ids, meta: MetaSchema }),
  z.object({ type: z.literal("row.restore"), ...Ids, meta: MetaSchema }),
  z.object({
    type: z.literal("row.move"),
    ...Ids,
    before: z.string().min(1),
    after: z.string().min(1),
    meta: MetaSchema,
  }),
]);

export type Op = z.infer<typeof OpSchema>;
export type OpType = Op["type"];
