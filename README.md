# matda-core

The pure core of [Matda](https://matda.app): a collaborative accounting ledger that keeps the Excel workbook a team already uses, and adds per-sheet permissions, a cell-level audit trail, and offline editing that is merged back row by row.

This repository holds the two packages with no I/O: the operation model and the offline merge engine. The server, web client, desktop app, and infrastructure are not included. Try the product at **[demo.matda.app](https://demo.matda.app)** (synthetic data, reset every 6 hours).

Matda is in production at a company in Mexico, running its USD/MXN ledgers and monthly closings since 2026-11-30.

> **About this repository.** This code is published so the design and tests can be read alongside the Matda project. It is not maintained as a library, and copying or reusing it is not recommended. No license is granted; all rights reserved.

## Packages

| Package | What it is |
|---|---|
| `packages/shared` | Operation schema (zod), the reducer that applies ops to workbook state, the cell value model, the realtime protocol schema, and the formula sheet-reference scanner used for permission masking. Shared by the client, the server, and the merge engine, so all three judge an op the same way. |
| `packages/merge` | 3-way merge (base / mine / theirs) for offline edits. Pure function: no I/O, no clock, no randomness. |

## Design decisions

**Cells, not files; rows and columns have permanent ids.** A workbook is stored as cell records. Rows and columns get UUIDs, and their order is a separate key. If someone deletes 30 rows offline while someone else edits row 47 online, "row 47" still means the same invoice when the edits meet. A1 coordinates would silently point at a different row.

**One append-only operation log.** Every change is an op carrying `before` and `after`. That single log serves several requirements at once:
- the audit trail ("what was erased")
- point-in-time views (apply ops in reverse)
- offline sync (sent as is, applied exactly once per client sequence)
- conflict detection
- a logical backup

In the full system the app's database role can only `INSERT` into it.

**Optimistic concurrency by `before`, not by version number.** The server compares each op's `before` with the current value. An edit to an unrelated cell never rejects yours. The same check guarantees the audit log's "previous value" is the real previous value.

**CRDT considered and rejected.** The requirement was that the person merging sees each conflict and chooses, one row at a time. CRDTs exist to converge without asking, and on money a silent last-writer-wins is the wrong default. The merge here is git-style 3-way: different cells of the same row merge automatically; the same cell is a conflict the user must decide. A conflicting row is decided as a unit, so a row never ends up with a subtotal from one side and a total from the other.

**Formulas cannot leak hidden sheets.** `sheetRefsInFormula` finds every sheet a formula reads, and malformed references are flagged rather than ignored. Clients get only the computed value of a formula that reads a sheet they cannot see. Non-admins cannot write a formula that reads such a sheet. Without that, one write permission could be used to read a hidden sheet one cell at a time.

## Tests

```bash
pnpm install
pnpm test        # vitest: unit + fast-check property tests (3,000 runs per property)
pnpm typecheck
pnpm mutants     # plants 8 realistic bugs in the merge engine; the suite must catch every one
```

The property tests were checked by mutation. In the first version, all 29 tests passed, yet one of six planted bugs passed the whole suite. Two more slipped past every property test: "the server's deleted row comes back" and "a row the other side edited is deleted". The missing invariants were added; all 8 mutants are now caught.

Requires Node 22+ and pnpm 10.
