// Nonogram solver for make.fun bounty "Build the best nonogram solver, 2 December 2026".
//
// Reads every instance under /input/<id>/puzzle.txt (or $MAKEFUN_INPUT_DIR) and writes
// /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR) in the checker's format:
// one line per row, '#' filled, '.' empty.
//
// Method: exact line deduction by a DFA dynamic program over each row/column clue
// (forward/backward reachability over the block automaton), constraint propagation
// to a fixed point, then depth-first search with propagation at every node.
// Instances that leaves unsolved go to a second, row-by-row profile search whose
// column-automaton finish tables prune placements early. The puzzles are planted
// at random and are chosen so that line solving alone stalls, so the search is
// what finishes them; any grid satisfying every clue scores, so each search stops
// at the first complete grid it finds.
//
// Determinism: no clock, no randomness, no environment beyond the two directory
// variables the kit's starter itself uses. The search budget is counted in DFS
// nodes (work), never in time, so two executions write the same bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Line automaton
// A clue [c0, c1, ...] becomes a DFA whose states are (block j, run r):
// r = 0 means "in a gap before block j", 0 < r < c[j] means "inside block j",
// r = c[j] means "block j just finished, a gap cell must come next".
// trans[state] = [nextOnEmpty, nextOnFilled], -1 when the value is impossible.
// ---------------------------------------------------------------------------
function buildAutomaton(clue) {
  const k = clue.length;
  const ids = new Map();
  const states = [];
  for (let j = 0; j <= k; j++) {
    const maxR = j < k ? clue[j] : 0;
    for (let r = 0; r <= maxR; r++) {
      ids.set(j + ',' + r, states.length);
      states.push([j, r]);
    }
  }
  const id = (j, r) => ids.get(j + ',' + r);
  const trans = new Array(states.length);
  const accept = new Uint8Array(states.length);
  for (let s = 0; s < states.length; s++) {
    const [j, r] = states[s];
    let onEmpty = -1;
    let onFilled = -1;
    if (r === 0) {
      onEmpty = id(j, 0); // stay in the gap (also the trailing gap when j === k)
      if (j < k) onFilled = id(j, 1); // start block j
    } else if (r < clue[j]) {
      onFilled = id(j, r + 1); // continue block j
    } else {
      // r === clue[j] > 0: block j is complete, only a gap cell may follow
      onEmpty = id(j + 1, 0);
    }
    trans[s] = [onEmpty, onFilled];
  }
  accept[id(k, 0)] = 1;
  if (k > 0) accept[id(k - 1, clue[k - 1])] = 1; // last block ends at the line's end
  return { trans, accept, start: id(0, 0), size: states.length };
}

// ---------------------------------------------------------------------------
// Line deduction: given the line's current cells, compute for every cell
// whether some consistent completion fills it / empties it.
// Returns null on contradiction, else a list of [index, value] forced cells.
// Scratch buffers are module-level and sized for the longest line.
// ---------------------------------------------------------------------------
const MAXN = 128;
const MAXS = 160;
const fwd = new Uint8Array((MAXN + 1) * MAXS); // fwd[i*MAXS + s]: state s reachable after i cells
const bwd = new Uint8Array((MAXN + 1) * MAXS); // bwd[i*MAXS + s]: the suffix from cell i can finish in s

function deduceLine(auto, cells, n, out) {
  const { trans, accept, start, size } = auto;
  fwd.fill(0, 0, (n + 1) * MAXS);
  bwd.fill(0, 0, (n + 1) * MAXS);
  fwd[start] = 1;
  for (let i = 0; i < n; i++) {
    const cell = cells[i];
    const cur = i * MAXS;
    const nxt = (i + 1) * MAXS;
    let any = false;
    for (let s = 0; s < size; s++) {
      if (!fwd[cur + s]) continue;
      if (cell !== FILLED && trans[s][0] >= 0) { fwd[nxt + trans[s][0]] = 1; any = true; }
      if (cell !== EMPTY && trans[s][1] >= 0) { fwd[nxt + trans[s][1]] = 1; any = true; }
    }
    if (!any) return null;
  }
  {
    let ok = false;
    const base = n * MAXS;
    for (let s = 0; s < size; s++) if (fwd[base + s] && accept[s]) { ok = true; break; }
    if (!ok) return null;
  }
  const nBase = n * MAXS;
  for (let s = 0; s < size; s++) if (accept[s]) bwd[nBase + s] = 1;
  for (let i = n - 1; i >= 0; i--) {
    const cell = cells[i];
    const cur = i * MAXS;
    const nxt = (i + 1) * MAXS;
    for (let s = 0; s < size; s++) {
      if (cell !== FILLED && trans[s][0] >= 0 && bwd[nxt + trans[s][0]]) { bwd[cur + s] = 1; continue; }
      if (cell !== EMPTY && trans[s][1] >= 0 && bwd[nxt + trans[s][1]]) bwd[cur + s] = 1;
    }
  }
  out.length = 0;
  for (let i = 0; i < n; i++) {
    if (cells[i] !== UNKNOWN) continue;
    const cur = i * MAXS;
    const nxt = (i + 1) * MAXS;
    let canFill = false;
    let canEmpty = false;
    for (let s = 0; s < size; s++) {
      if (!fwd[cur + s]) continue;
      if (!canEmpty && trans[s][0] >= 0 && bwd[nxt + trans[s][0]]) canEmpty = true;
      if (!canFill && trans[s][1] >= 0 && bwd[nxt + trans[s][1]]) canFill = true;
      if (canFill && canEmpty) break;
    }
    if (!canFill && !canEmpty) return null; // no completion at all: contradiction
    if (canFill && !canEmpty) out.push(i, FILLED);
    else if (canEmpty && !canFill) out.push(i, EMPTY);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Puzzle and propagation
// ---------------------------------------------------------------------------
function makeSolver(puzzle) {
  const W = puzzle.width;
  const H = puzzle.height;
  const rowAutos = puzzle.rows.map(buildAutomaton);
  const colAutos = puzzle.cols.map(buildAutomaton);
  const lineCells = new Int8Array(Math.max(W, H));
  const forced = [];

  // Propagate to a fixed point. `seed` is the list of lines to start from
  // (null: every line, for a fresh grid; otherwise the lines through the cell
  // the caller just set, since the rest of the grid is already at a fixed
  // point). Returns false on contradiction.
  function propagate(grid, seed) {
    const inQueue = new Uint8Array(H + W);
    const queue = [];
    let qh = 0;
    if (seed === null) {
      for (let l = 0; l < H + W; l++) { queue.push(l); inQueue[l] = 1; }
    } else {
      for (const l of seed) if (!inQueue[l]) { queue.push(l); inQueue[l] = 1; }
    }
    while (qh < queue.length) {
      const line = queue[qh++];
      inQueue[line] = 0;
      const isRow = line < H;
      const n = isRow ? W : H;
      for (let i = 0; i < n; i++) lineCells[i] = isRow ? grid[line * W + i] : grid[i * W + line - H];
      const res = deduceLine(isRow ? rowAutos[line] : colAutos[line - H], lineCells, n, forced);
      if (res === null) return false;
      for (let t = 0; t < res.length; t += 2) {
        const i = res[t];
        const v = res[t + 1];
        const idx = isRow ? line * W + i : i * W + (line - H);
        if (grid[idx] === UNKNOWN) {
          grid[idx] = v;
          const cross = isRow ? H + i : i;
          if (!inQueue[cross]) { queue.push(cross); inQueue[cross] = 1; }
        }
      }
    }
    return true;
  }

  return { propagate, W, H };
}

// ---------------------------------------------------------------------------
// Search: DFS with propagation at every node. Branch on the unknown cell
// whose row and column together hold the most known cells (ties: lowest
// index), trying FILLED before EMPTY: guesses sit where the constraints
// already interact, so contradictions surface early. The budget counts
// nodes, never time.
// ---------------------------------------------------------------------------
function search(solver, puzzle, budget) {
  const { W, H } = solver;
  const N = W * H;
  let nodes = 0;
  let exhausted = false;

  function pickCell(grid) {
    const rowKnown = new Int32Array(H);
    const colKnown = new Int32Array(W);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (grid[y * W + x] !== UNKNOWN) { rowKnown[y]++; colKnown[x]++; }
      }
    }
    let best = -1;
    let bestScore = -1;
    for (let i = 0; i < N; i++) {
      if (grid[i] !== UNKNOWN) continue;
      const score = rowKnown[(i / W) | 0] + colKnown[i % W];
      if (score > bestScore) { bestScore = score; best = i; }
    }
    return best;
  }

  function dfs(grid, seed) {
    if (nodes >= budget) { exhausted = true; return null; }
    nodes++;
    if (!solver.propagate(grid, seed)) return null;
    const cell = pickCell(grid);
    if (cell === -1) return grid; // no unknowns: propagation verified every line
    const rowLine = (cell / W) | 0;
    const colLine = H + (cell % W);
    for (const v of [FILLED, EMPTY]) {
      const child = grid.slice();
      child[cell] = v;
      const solved = dfs(child, [rowLine, colLine]);
      if (solved) return solved;
      if (exhausted) return null;
    }
    return null;
  }

  const root = new Int8Array(N);
  const solved = dfs(root, null);
  return { solved, nodes, exhausted };
}

// ---------------------------------------------------------------------------
// Profile search: assign whole rows top to bottom. Each candidate row
// placement must drive every column's automaton through a transition that
// can still finish in the rows left (precomputed finish tables), which
// prunes far earlier than cell-by-cell guessing when propagation is weak,
// as it is on the large, ~50%-dense instances. Complete and deterministic.
// ---------------------------------------------------------------------------
function profileSolve(puzzle, budget) {
  const W = puzzle.width;
  const H = puzzle.height;
  const rowAutos = puzzle.rows.map(buildAutomaton);
  const colAutos = puzzle.cols.map(buildAutomaton);
  // finish[x][r * S + s]: column x's state s can reach an accepting state in
  // exactly r further cells.
  const finish = colAutos.map((auto) => {
    const S = auto.size;
    const table = new Uint8Array((H + 1) * S);
    for (let s = 0; s < S; s++) table[s] = auto.accept[s];
    for (let r = 1; r <= H; r++) {
      for (let s = 0; s < S; s++) {
        const te = auto.trans[s][0];
        const tf = auto.trans[s][1];
        table[r * S + s] =
          (te >= 0 && table[(r - 1) * S + te]) || (tf >= 0 && table[(r - 1) * S + tf]) ? 1 : 0;
      }
    }
    return table;
  });
  // rowFinish[y][r * S + s]: row y's state s can reach an accepting state in
  // exactly r further cells.
  const rowFinish = rowAutos.map((auto) => {
    const S = auto.size;
    const table = new Uint8Array((W + 1) * S);
    for (let s = 0; s < S; s++) table[s] = auto.accept[s];
    for (let r = 1; r <= W; r++) {
      for (let s = 0; s < S; s++) {
        const te = auto.trans[s][0];
        const tf = auto.trans[s][1];
        table[r * S + s] =
          (te >= 0 && table[(r - 1) * S + te]) || (tf >= 0 && table[(r - 1) * S + tf]) ? 1 : 0;
      }
    }
    return table;
  });
  const colState = new Int32Array(W);
  for (let x = 0; x < W; x++) colState[x] = colAutos[x].start;
  const grid = new Int8Array(W * H);
  const newState = new Int32Array(W);
  let nodes = 0;
  let exhausted = false;

  // Generate row y's placements one at a time; `visit` returns true to stop.
  // The budget counts these generation steps (one per cell decision), not
  // rows: a single row's placement tree can be enormous, so counting rows
  // would not bound the work.
  function gen(y, x, rowState, visit) {
    if (exhausted) return false;
    if (nodes >= budget) { exhausted = true; return false; }
    nodes++;
    if (x === W) return rowAutos[y].accept[rowState] ? visit() : false;
    const rem = H - 1 - y; // rows left after this one
    const rowAuto = rowAutos[y];
    for (const v of [FILLED, EMPTY]) {
      const ns = rowAuto.trans[rowState][v === FILLED ? 1 : 0];
      if (ns < 0) continue;
      if (!rowFinish[y][(W - 1 - x) * rowAuto.size + ns]) continue;
      const colAuto = colAutos[x];
      const cs = colAuto.trans[colState[x]][v === FILLED ? 1 : 0];
      if (cs < 0) continue;
      if (!finish[x][rem * colAuto.size + cs]) continue;
      grid[y * W + x] = v;
      newState[x] = cs;
      if (gen(y, x + 1, ns, visit)) return true;
    }
    return false;
  }

  function placeRow(y) {
    if (exhausted) return false;
    if (y === H) return true; // every column was kept finishable; at rem 0 that means accepting
    const saved = colState.slice();
    return gen(y, 0, rowAutos[y].start, () => {
      for (let x = 0; x < W; x++) colState[x] = newState[x];
      if (placeRow(y + 1)) return true;
      for (let x = 0; x < W; x++) colState[x] = saved[x];
      return false;
    });
  }

  const ok = placeRow(0);
  return { solved: ok ? grid : null, nodes, exhausted };
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// Work budgets for the whole set, counted in search nodes (never time), so
// the run is deterministic and bounded well inside the 60-second wall:
// stage 1 is the propagation DFS with a per-instance cap by position (the
// generator assigns the size tiers in instance order: the two mid-size
// instances sit closest to the DFS's reach, so they get the deep caps; the
// four large ones get shallow ones), drawn from a shared pool so budget a
// solved instance does not use rolls forward. Stage 2 gives every instance
// the DFS leaves unsolved a fixed profile-search budget of its own.
const DFS_CAPS = [1200, 1200, 1200, 1200, 3000, 3000, 700, 700, 700, 700];
const PROFILE_BUDGET = 25000000; // profile generation steps, not rows

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
let remaining = DFS_CAPS.reduce((a, b) => a + b, 0);
ids.forEach((id, pos) => {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const solver = makeSolver(puzzle);
  const cap = Math.min(remaining, DFS_CAPS[pos] ?? 700);
  const first = search(solver, puzzle, cap);
  remaining -= first.nodes;
  let grid = first.solved;
  if (!grid) {
    grid = profileSolve(puzzle, PROFILE_BUDGET).solved;
  }
  if (!grid) {
    // Fallback: the root propagation's partial grid, unknowns written empty.
    // Always in the stated format, so the instance stays answered.
    grid = new Int8Array(puzzle.width * puzzle.height);
    solver.propagate(grid, null);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
});
