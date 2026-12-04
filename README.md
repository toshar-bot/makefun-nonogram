# Nonogram solver — make.fun bounty entry

Entry for make.fun's **“Build the best nonogram solver, 2 December 2026”**
(`nonogram-solver-01-run-20261202`, $150, deadline 2026-12-04T12:00:00Z).

`main.ts` is the whole entry: a single dependency-free Node program (plain
JavaScript in a `.ts` file, so Node 22's type stripping runs it as-is). It
reads every instance under `/input/<id>/puzzle.txt` (or `$MAKEFUN_INPUT_DIR`)
and writes `/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`) in the
checker's format — one line per row, `#` filled, `.` empty.

## How it solves

1. **Exact line deduction.** Each row/column clue becomes a DFA over block
   placements; a forward/backward reachability DP over the automaton finds
   the cells every consistent completion agrees on. Rows and columns are
   propagated to a fixed point.
2. **Propagation DFS.** Depth-first search with propagation at every node,
   branching on the unknown cell whose row and column hold the most known
   cells. This finishes the small and mid-size instances.
3. **Profile search.** Instances the DFS leaves unsolved go to a row-by-row
   search whose per-column “can still finish in the rows left” tables prune
   placements early.
4. **Fallback.** Anything still unsolved is answered with the propagation
   fixed point's partial grid (unknowns empty) — always in the stated
   format, so the instance stays answered.

The generator plants grids at random (density ≈ 0.49–0.66 by tier) and keeps
only puzzles line solving alone cannot finish, so the searches in stages 2–3
are what earn the points; any grid satisfying every clue scores, and the
searches stop at the first one found.

## Determinism and the 60-second wall

No clock, no randomness, no environment beyond the two directory variables
the kit's starter itself uses. All budgets are counted in search work
(DFS nodes, profile generation steps), never in time, so two executions
write byte-identical outputs, and the total work is bounded to finish well
inside the 60-second wall (about 10 s for the practice set on one core).

## Verified results

- Practice set (in the kit): **score 500,000 / 1,000,000** — 5 of 10
  instances solved (i001–i004, i006), all 10 answered, `passed = 1`,
  graded with the kit's own scorer (`program/scorer/score.ts`).
  The house baseline line-guess 1.0.0 scores 200,000 on the same set.
- Three fresh sets drawn with the generator's tier spec (same sizes and
  densities, line-solvable draws rejected with the kit's `lineSolve`):
  5/10, 4/10 and 4/10 solved, 13–18 s per set.
- Two consecutive runs on the practice set produce byte-identical outputs.

## Repository layout for the entry

- `main.ts` — the program (this is the file the grader runs: `node /bot/main.ts`)
- `LICENSE` — MIT (the kit starter's file, verbatim)
- `README.md` — this file

Total is far below the 1 MiB repository cap.
