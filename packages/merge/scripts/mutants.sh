#!/usr/bin/env bash
# Hand-written mutation check for the merge engine.
# Each mutant plants one realistic bug; the test suite must fail for every one of them.
# Usage (repo root): bash packages/merge/scripts/mutants.sh
set -u
F=packages/merge/src/merge.ts
BACKUP="$(mktemp)"
cp "$F" "$BACKUP"
trap 'cp "$BACKUP" "$F"; rm -f "$BACKUP"' EXIT

killed=0; survived=0
mutant() { # name, sed expression, marker that must appear after the edit
  cp "$BACKUP" "$F"
  sed -i "$2" "$F"
  if ! grep -q "$3" "$F"; then echo "SETUP-FAIL  $1 (sed did not apply)"; survived=$((survived+1)); return; fi
  if MERGE_PROP_RUNS=1000 pnpm -s vitest run packages/merge >/dev/null 2>&1; then
    echo "SURVIVED    $1"; survived=$((survived+1))
  else
    echo "killed      $1"; killed=$((killed+1))
  fi
}

mutant "cell.set before uses base instead of theirs" \
  's/before: col.theirs, after: col.mine/before: col.base, after: col.mine/' "before: col.base"
mutant "auto-apply my-only cells inside a conflicting row" \
  's/if (d.choice === "theirs") continue;/if (d.choice === "theirs") { for (const col of c.columns) if (c.kind === "cells" \&\& col.mineChanged \&\& !col.theirsChanged) ops.push({ type: "cell.set", sheetId, rowId, colId: col.colId, before: col.theirs, after: col.mine, meta }); continue; }/' \
  "col.mineChanged && !col.theirsChanged"
mutant "no convergence check" \
  's/const converged = cellEquals(mine, theirs);/const converged = false;/' "converged = false"
mutant "their delete vs my edit is not a conflict" \
  's/if (row.theirsTouched) kind = "theirsDeleted";/if (false) kind = "theirsDeleted";/' "if (false)"
mutant "my delete vs their edit is not a conflict" \
  's/} else if (row.theirsTouched) {/} else if (false) {/' "else if (false)"
mutant "row mode behaves like cell mode" \
  's/? row.mineEff.length > 0 \&\& row.theirsEff.length > 0/? row.mineEff.some((c) => row.theirsEff.includes(c))/' "? row.mineEff.some"
mutant "my move overrides their move" \
  's/return t.orderKey === m.orderKey ? null : "both";/return { before: t.orderKey, after: m.orderKey };/' "return { before: t.orderKey, after: m.orderKey };"
mutant "inserted-then-deleted offline row is still sent" \
  's/if (m.deleted) continue; \/\/ inserted and deleted/if (false) continue; \/\/ inserted and deleted/' "if (false) continue; // inserted"

echo "killed=$killed survived=$survived"
[ "$survived" -eq 0 ]
