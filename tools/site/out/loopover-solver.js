// Generated from loopover-solver.jsx by tools/site/solvers.mjs. Don't edit it.
// Loopover Solver: finds a move sequence that solves any reachable Loopover
// grid.
//
// Small boards (up to ten tiles: 2×2 through 3×3, 2×5 and 5×2) get a provably
// shortest answer from a bidirectional breadth-first search — one frontier
// growing from the position, one from the solved grid, expanding whichever is
// smaller until they meet. Nothing is shipped as a lookup table; the search is
// run fresh each time, which takes a few milliseconds on the smallest boards
// and under a second on the largest of them.
//
// Everything bigger falls back to the layer method: row-by-row insertion
// (paired column moves restore the rows already solved) for everything except
// the last row and last column, then the remaining L-shape is solved with a
// D R U L commutator 3-cycle, set up by a breadth-first search over the three
// tracked tiles, with a parity fix when the L is left in an odd permutation.
// The method is then rerun on shifted, mirrored and transposed copies of the
// grid and the shortest replay-checked answer is kept, which trims about a
// quarter of the moves but is still not an optimal search. How many copies get
// tried is capped by work done, not by a clock, so the same scramble gives the
// same answer on a slow phone and a fast desktop.
//
// The end state does not have to be solved order. Any arrangement of the same
// tiles can be set as the goal, and the whole search aims at it: the board is
// renamed so that every tile carries the square it belongs on in the goal
// (goal⁻¹ ∘ start), which is solved exactly when the real board reaches the
// goal, so every method above — the exact search included — works unchanged and
// stays optimal.
//
// Hand-entered positions are screened first by a permutation-parity
// reachability test, since an odd-by-odd grid can only produce even
// permutations.
//
// The solve runs in /tools/loopover-worker.js, which loads this same file, so
// everything above the UI section must stay free of DOM and React use.

const {
  useState,
  useMemo,
  useCallback,
  useEffect,
  useRef
} = React;
// Guarded so the solver can also be loaded in Node and in the worker.
const Kit = typeof window !== "undefined" && window.createToolKit ? window.createToolKit(React) : null;
const MIN_DIM = 2;
const MAX_DIM = 12;

// Boards with at most this many tiles are solved exactly. Ten is where the
// bidirectional search still finishes well inside a second: 2×5 has 3.6M
// positions, a diameter of 13, and its very worst positions take about a third
// of a second. Twelve tiles (3×4) is 133 times bigger and takes seconds.
const OPTIMAL_MAX_TILES = 10;
// Safety net on the exact search: 2×5 is the largest board it runs on and has
// 3,628,800 positions, so this can never be reached by a legitimate search.
const OPTIMAL_NODE_CAP = 6000000;

// What the shortening pass may spend, counted in moves emitted across all the
// symmetric copies it tries. A work cap rather than a clock, so the answer does
// not depend on the machine. 260k covers every symmetry up to 6×6 and still
// gets through roughly 40 of them on a 12×12.
const SHORTEN_WORK_CAP = 260000;
// Without a worker the search shares the page's thread, so it gets a fraction.
const MAIN_THREAD_WORK_CAP = 45000;

// Letters only make sense while the alphabet lasts: A–Y on the usual 5×5.
const MAX_LETTER_TILES = 26;

// ---------------------------------------------------------------------
// moves
// ---------------------------------------------------------------------

function solvedGrid(rows, cols) {
  const g = new Array(rows * cols);
  for (let i = 0; i < rows * cols; i++) g[i] = i;
  return g;
}
function isSolved(g) {
  for (let i = 0; i < g.length; i++) if (g[i] !== i) return false;
  return true;
}
function sameGrid(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// ---- the end state ----

// A goal is any arrangement of the same tiles. Renaming every tile after the
// square it belongs on in the goal turns "reach the goal" into "reach solved
// order", so every solver below only ever has to do the one job. This is
// goal⁻¹ ∘ start: the moves that solve the renamed board are exactly the moves
// that take the real board to the goal, and a shortest one stays shortest,
// because renaming the tiles does not change which moves exist.
function relabelToGoal(grid, goal) {
  if (!goal) return Array.from(grid);
  const home = new Array(goal.length);
  for (let i = 0; i < goal.length; i++) home[goal[i]] = i;
  const out = new Array(grid.length);
  for (let i = 0; i < grid.length; i++) out[i] = home[grid[i]];
  return out;
}

// A goal has to be a rearrangement of the same tiles: every value exactly once.
// Returns a message saying what is wrong, or null when it is fine. This is a
// fix-it-yourself check, not the "impossible" one.
function goalError(rows, cols, goal, labelOf) {
  const n = rows * cols;
  const name = labelOf || (v => String(v + 1));
  if (!goal || goal.length !== n) return "The goal must have " + n + " squares, one for every tile.";
  const count = new Array(n).fill(0);
  for (const v of goal) {
    if (!Number.isInteger(v) || v < 0 || v >= n) return "The goal has a square that is not one of the " + n + " tiles.";
    count[v]++;
  }
  let dup = -1,
    miss = -1;
  for (let i = 0; i < n; i++) {
    if (count[i] > 1 && dup < 0) dup = i;
    if (count[i] === 0 && miss < 0) miss = i;
  }
  if (dup < 0 && miss < 0) return null;
  const bits = [];
  if (dup >= 0) bits.push("tile " + name(dup) + " appears " + count[dup] + " times");
  if (miss >= 0) bits.push("tile " + name(miss) + " is missing");
  return "The goal must use every tile exactly once, but " + bits.join(" and ") + ".";
}

// R/L rotate a row, D/U rotate a column; line is 0-based.
function applyMove(g, rows, cols, mv) {
  const out = g.slice();
  if (mv.t === "R" || mv.t === "L") {
    const d = mv.t === "R" ? 1 : cols - 1;
    for (let c = 0; c < cols; c++) out[mv.line * cols + (c + d) % cols] = g[mv.line * cols + c];
  } else {
    const d = mv.t === "D" ? 1 : rows - 1;
    for (let r = 0; r < rows; r++) out[(r + d) % rows * cols + mv.line] = g[r * cols + mv.line];
  }
  return out;
}
function applyMoves(g, rows, cols, moves) {
  let cur = g;
  for (const mv of moves) cur = applyMove(cur, rows, cols, mv);
  return cur;
}

// Inside the solver a move is one small integer — the type in the high bits,
// the line in the low five — rather than an object. A single 12×12 solve emits
// well over a hundred thousand moves across the copies it tries, and collecting
// that many little objects costs more than the search itself. Only the answer
// that leaves the solver is turned back into { t, line }.
const MOVE_TYPES = ["R", "L", "D", "U"];
const MOVE_CODE = {
  R: 0,
  L: 32,
  D: 64,
  U: 96
};
const INV_TYPE = {
  R: "L",
  L: "R",
  D: "U",
  U: "D"
};
const codeOf = (t, line) => MOVE_CODE[t] + line;
const codeMove = code => ({
  t: MOVE_TYPES[code >> 5],
  line: code & 31
});
const codesToMoves = codes => codes.map(codeMove);
const movesToCodes = moves => moves.map(m => MOVE_CODE[m.t] + m.line);

// The same rotation done in place, touching only the line that moves. The
// solver runs this millions of times across the symmetric copies, so it must
// not copy the whole grid the way applyMove does.
function rotateByCode(g, rows, cols, code, scratch) {
  const ty = code >> 5;
  const line = code & 31;
  if (ty < 2) {
    const base = line * cols;
    const d = ty === 0 ? 1 : cols - 1;
    for (let c = 0; c < cols; c++) scratch[(c + d) % cols] = g[base + c];
    for (let c = 0; c < cols; c++) g[base + c] = scratch[c];
  } else {
    const d = ty === 2 ? 1 : rows - 1;
    for (let r = 0; r < rows; r++) scratch[(r + d) % rows] = g[r * cols + line];
    for (let r = 0; r < rows; r++) g[r * cols + line] = scratch[r];
  }
}

// Replays a sequence on a copy of `start` and says whether it ends solved.
function replayCodes(rows, cols, start, codes) {
  const n = rows * cols;
  const g = Int32Array.from(start);
  const scratch = new Int32Array(Math.max(rows, cols));
  for (let i = 0; i < codes.length; i++) rotateByCode(g, rows, cols, codes[i], scratch);
  for (let i = 0; i < n; i++) if (g[i] !== i) return false;
  return true;
}
function replaySolves(rows, cols, start, moves) {
  return replayCodes(rows, cols, start, movesToCodes(moves));
}
function invertMove(mv) {
  return {
    t: INV_TYPE[mv.t],
    line: mv.line
  };
}
function moveName(mv) {
  return mv.t + (mv.line + 1);
}

// Fold runs of moves on the same line into the shortest equivalent run: three
// rights along a row of four become one left, and a full turn vanishes. A run
// that vanishes can join its neighbours into a new run, so this repeats until
// nothing more folds.
function collapseCodes(codes, rows, cols) {
  let cur = codes;
  for (let pass = 0; pass < 8; pass++) {
    const out = [];
    let axis = -1,
      line = -1,
      delta = 0;
    // axis 0 is a row (R/L), axis 1 a column (D/U)
    const emit = (a, l, d) => {
      if (a === -1) return;
      const len = a === 0 ? cols : rows;
      const n = (d % len + len) % len;
      if (n === 0) return;
      let code, count;
      if (n <= len - n) {
        code = codeOf(a === 0 ? "R" : "D", l);
        count = n;
      } else {
        code = codeOf(a === 0 ? "L" : "U", l);
        count = len - n;
      }
      for (let i = 0; i < count; i++) out.push(code);
    };
    for (let i = 0; i < cur.length; i++) {
      const c = cur[i];
      const ty = c >> 5;
      const a = ty < 2 ? 0 : 1;
      const l = c & 31;
      const d = ty === 0 || ty === 2 ? 1 : -1;
      if (a === axis && l === line) {
        delta += d;
        continue;
      }
      emit(axis, line, delta);
      axis = a;
      line = l;
      delta = d;
    }
    emit(axis, line, delta);
    if (out.length === cur.length) return out;
    cur = out;
  }
  return cur;
}
function collapseMoves(moves, rows, cols) {
  return codesToMoves(collapseCodes(movesToCodes(moves), rows, cols));
}

// Runs of the identical move become one entry: R2 R2 R2 reads as "R2 ×3". The
// move list itself stays flat everywhere else; this is only for showing,
// stepping and copying. Each entry remembers the slice of moves it covers.
function groupMoves(moves) {
  const out = [];
  for (let i = 0; i < moves.length; i++) {
    const mv = moves[i];
    const last = out[out.length - 1];
    if (last && last.t === mv.t && last.line === mv.line) {
      last.count++;
      last.end = i + 1;
      continue;
    }
    out.push({
      t: mv.t,
      line: mv.line,
      count: 1,
      start: i,
      end: i + 1
    });
  }
  return out;
}
function groupLabel(g) {
  return moveName(g) + (g.count > 1 ? " ×" + g.count : "");
}

// The whole answer as one pasteable block: a header naming the board and the
// end state it reaches, then the grouped sequence.
function movesText(rows, cols, moves, goal, labelOf) {
  const groups = groupMoves(moves);
  const lines = [];
  lines.push(rows + "×" + cols + " Loopover — " + moves.length + (moves.length === 1 ? " move" : " moves") + (groups.length < moves.length ? " in " + groups.length + " steps" : "") + (goal ? " to a custom end state" : " to solved order"));
  if (goal) {
    const name = labelOf || (v => String(v + 1));
    for (let r = 0; r < rows; r++) lines.push("  " + Array.from(goal.slice(r * cols, r * cols + cols), name).join(" "));
  }
  lines.push(groups.map(groupLabel).join(", "));
  return lines.join("\n");
}

// ---------------------------------------------------------------------
// layer solver
// ---------------------------------------------------------------------

// Holds the grid as a typed array, rotates it in place, and keeps an index of
// where every tile is so looking one up costs nothing.
function makeSolver(rows, cols, start) {
  const n = rows * cols;
  const g = Int32Array.from(start);
  const where = new Int32Array(n);
  for (let i = 0; i < n; i++) where[g[i]] = i;
  const scratch = new Int32Array(Math.max(rows, cols));
  const moves = [];
  const push = (t, line) => {
    moves.push(MOVE_CODE[t] + line);
    if (t === "R" || t === "L") {
      const base = line * cols;
      const d = t === "R" ? 1 : cols - 1;
      for (let c = 0; c < cols; c++) scratch[(c + d) % cols] = g[base + c];
      for (let c = 0; c < cols; c++) {
        const v = scratch[c];
        g[base + c] = v;
        where[v] = base + c;
      }
    } else {
      const d = t === "D" ? 1 : rows - 1;
      for (let r = 0; r < rows; r++) scratch[(r + d) % rows] = g[r * cols + line];
      for (let r = 0; r < rows; r++) {
        const v = scratch[r],
          p = r * cols + line;
        g[p] = v;
        where[v] = p;
      }
    }
  };
  // rotate row `line` right by n (negative = left), taking the short way round
  const turnRow = (line, n2) => {
    const k = (n2 % cols + cols) % cols;
    if (k === 0) return;
    if (k <= cols - k) for (let i = 0; i < k; i++) push("R", line);else for (let i = 0; i < cols - k; i++) push("L", line);
  };
  const turnCol = (line, n2) => {
    const k = (n2 % rows + rows) % rows;
    if (k === 0) return;
    if (k <= rows - k) for (let i = 0; i < k; i++) push("D", line);else for (let i = 0; i < rows - k; i++) push("U", line);
  };
  return {
    grid: g,
    moves,
    push,
    turnRow,
    turnCol,
    find: t => where[t]
  };
}

// Phase 1: fill rows 0..rows-2 across columns 0..cols-2. The already-solved
// rows sit above; every column move that disturbs them is undone by its mirror
// later in the same insertion, and the tiles gathered so far in the working row
// ride along as a block whose rotation we track in `s`.
function solvePhase1(S, rows, cols) {
  for (let i = 0; i < rows - 1; i++) {
    let s = 0;
    for (let k = 0; k < cols - 1; k++) {
      const t = i * cols + k;
      let pos = S.find(t);
      let tr = Math.floor(pos / cols);
      let tc = pos % cols;
      if (tr < i) {
        // stranded in the junk column above: park the block clear of it,
        // then drop the tile out of the finished rows
        S.turnRow(i, -s);
        s = 0;
        S.turnCol(cols - 1, rows - 1 - tr);
        pos = S.find(t);
        tr = Math.floor(pos / cols);
        tc = pos % cols;
      }
      if (tr === i) {
        // in the working row but not part of the block: push it one row down,
        // slide it sideways, then pull the column back
        S.turnCol(tc, 1);
        S.turnRow(i + 1, 1);
        S.turnCol(tc, -1);
        pos = S.find(t);
        tr = Math.floor(pos / cols);
        tc = pos % cols;
      }
      const ins = (s + k) % cols;
      S.turnRow(tr, ins - tc);
      const d = tr - i;
      S.turnCol(ins, -d);
      S.turnRow(i, -1);
      s = (s - 1 + cols) % cols;
      S.turnCol(ins, d);
    }
    S.turnRow(i, -s);
  }
}
function lCells(rows, cols) {
  const cells = [];
  for (let r = 0; r < rows; r++) cells.push(r * cols + (cols - 1));
  for (let c = 0; c < cols - 1; c++) cells.push((rows - 1) * cols + c);
  return cells;
}

// Position permutation of a move sequence restricted to the L cells.
function lPermOf(rows, cols, cells, seq) {
  const marker = new Array(rows * cols).fill(-1);
  cells.forEach((p, i) => {
    marker[p] = i;
  });
  const after = applyMoves(marker, rows, cols, seq);
  const map = new Array(cells.length).fill(-1);
  for (let i = 0; i < cells.length; i++) map[i] = cells.indexOf(after.indexOf(i));
  return map;
}
function permParity(perm) {
  const seen = new Array(perm.length).fill(false);
  let swaps = 0;
  for (let i = 0; i < perm.length; i++) {
    if (seen[i]) continue;
    let j = i,
      len = 0;
    while (!seen[j]) {
      seen[j] = true;
      j = perm[j];
      len++;
    }
    swaps += len - 1;
  }
  return swaps % 2;
}

// Phase 2: only last-row and last-column moves are used from here on, so the
// block solved in phase 1 can never be disturbed again.
function solvePhase2(S, rows, cols) {
  const cells = lCells(rows, cols);
  const n = cells.length;
  const localOf = new Map(cells.map((p, i) => [p, i]));
  const gens = [{
    mv: {
      t: "R",
      line: rows - 1
    }
  }, {
    mv: {
      t: "L",
      line: rows - 1
    }
  }, {
    mv: {
      t: "D",
      line: cols - 1
    }
  }, {
    mv: {
      t: "U",
      line: cols - 1
    }
  }];
  for (const gen of gens) gen.map = lPermOf(rows, cols, cells, [gen.mv]);
  const commutator = [{
    t: "D",
    line: cols - 1
  }, {
    t: "R",
    line: rows - 1
  }, {
    t: "U",
    line: cols - 1
  }, {
    t: "L",
    line: rows - 1
  }];
  for (const gen of gens) for (let i = 0; i < n; i++) if (gen.map[i] < 0) return false;
  const cMap = lPermOf(rows, cols, cells, commutator);
  const moved = [];
  for (let i = 0; i < n; i++) if (cMap[i] !== i) moved.push(i);
  if (moved.length !== 3) return false;
  const goal = new Uint8Array(n);
  for (const i of moved) goal[i] = 1;
  const T = getSetupTable(rows, cols, gens, n, goal);
  const cInv = new Array(n);
  for (let i = 0; i < n; i++) cInv[cMap[i]] = i;
  const commutatorInv = commutator.slice().reverse().map(invertMove);
  const current = () => {
    const perm = new Array(n);
    for (let i = 0; i < n; i++) perm[i] = localOf.get(S.grid[cells[i]]);
    return perm;
  };

  // parity: an odd L needs one odd generator, which exists whenever the
  // permutation is odd at all (an odd move must have produced it)
  let perm = current();
  for (let i = 0; i < n; i++) if (perm[i] === undefined) return false;
  if (permParity(perm) === 1) {
    if (cols % 2 === 0) S.push("R", rows - 1);else if (rows % 2 === 0) S.push("D", cols - 1);else return false;
    perm = current();
    if (permParity(perm) === 1) return false;
  }
  for (let guard = 0; guard < 4 * n + 20; guard++) {
    perm = current();
    let x = -1;
    for (let i = 0; i < n; i++) if (perm[i] !== i) {
      x = i;
      break;
    }
    if (x === -1) return true;
    let y = -1;
    for (let i = 0; i < n; i++) if (perm[i] === x) {
      y = i;
      break;
    }
    if (y === -1 || y === x) return false;
    // sending the tile sitting on x straight to its home fixes two cells at once
    let z = -1;
    if (perm[x] !== x && perm[x] !== y) z = perm[x];else for (let i = 0; i < n; i++) if (i !== x && i !== y && perm[i] !== i) {
      z = i;
      break;
    }
    if (z === -1) return false;
    const setup = setupPath(T, n, y, x, z);
    if (!setup) return false;
    for (const gi of setup) S.push(gens[gi].mv.t, gens[gi].mv.line);
    let Y = y,
      X = x,
      Z = z;
    for (const gi of setup) {
      const mp = gens[gi].map;
      Y = mp[Y];
      X = mp[X];
      Z = mp[Z];
    }
    let seq;
    if (cMap[Y] === X && cMap[X] === Z) seq = commutator;else if (cInv[Y] === X && cInv[X] === Z) seq = commutatorInv;else return false;
    for (const mv of seq) S.push(mv.t, mv.line);
    for (let i = setup.length - 1; i >= 0; i--) {
      const inv = invertMove(gens[setup[i]].mv);
      S.push(inv.t, inv.line);
    }
  }
  return isSolved(S.grid);
}

// The setup hunt is always the same puzzle: park three tracked tiles on the
// three cells the commutator cycles, using only last-row and last-column moves.
// Nothing in it depends on the position — only on the board size — so it is
// solved once as a table rather than searched afresh. One backwards
// breadth-first pass from every arrangement of the tiles on those cells labels
// each of the n³ states with the first move of a shortest setup, and every
// 3-cycle of every symmetric copy then just reads the table. This was close to
// half the running time of a big solve before it was hoisted out.
let setupTable = null;
function getSetupTable(rows, cols, gens, n, goal) {
  if (setupTable && setupTable.rows === rows && setupTable.cols === cols) return setupTable;
  const size = n * n * n;
  const maps = gens.map(g => Int32Array.from(g.map));
  const invs = maps.map(mp => {
    const inv = new Int32Array(n);
    for (let i = 0; i < n; i++) inv[mp[i]] = i;
    return inv;
  });
  const step = new Int8Array(size).fill(-1);
  let frontier = new Int32Array(size),
    next = new Int32Array(size);
  let count = 0;
  for (let a = 0; a < n; a++) {
    if (!goal[a]) continue;
    for (let b = 0; b < n; b++) {
      if (!goal[b]) continue;
      for (let c = 0; c < n; c++) {
        if (!goal[c]) continue;
        const code = (a * n + b) * n + c;
        step[code] = -2; // already parked: nothing to set up
        frontier[count++] = code;
      }
    }
  }
  while (count) {
    let m = 0;
    for (let i = 0; i < count; i++) {
      const code = frontier[i];
      const a = code / (n * n) | 0,
        b = (code / n | 0) % n,
        c = code % n;
      for (let gi = 0; gi < maps.length; gi++) {
        const iv = invs[gi];
        const p = (iv[a] * n + iv[b]) * n + iv[c];
        if (step[p] !== -1) continue;
        step[p] = gi;
        next[m++] = p;
      }
    }
    const swap = frontier;
    frontier = next;
    next = swap;
    count = m;
  }
  setupTable = {
    rows,
    cols,
    n,
    step,
    maps
  };
  return setupTable;
}

// Walks that table: the shortest sequence of generators that parks y, x and z.
function setupPath(T, n, y, x, z) {
  const {
    step,
    maps
  } = T;
  let code = (y * n + x) * n + z;
  if (step[code] === -1) return null;
  const path = [];
  while (step[code] !== -2) {
    const gi = step[code];
    path.push(gi);
    const mp = maps[gi];
    const a = code / (n * n) | 0,
      b = (code / n | 0) % n,
      c = code % n;
    code = (mp[a] * n + mp[b]) * n + mp[c];
    if (path.length > 4 * n + 40) return null;
  }
  return path;
}

// A row move is a cycle of length `cols` and a column move a cycle of length
// `rows`, so on an odd-by-odd grid every generator is an even permutation and
// exactly half of all arrangements are unreachable. With either side even the
// generators include an odd permutation and the whole symmetric group is reached.
// A 1-wide grid is a single cycle: only its rotations exist.
function isReachable(rows, cols, g) {
  if (rows < 1 || cols < 1) return false;
  const len = rows * cols;
  if (!g || g.length !== len) return false;
  const seen = new Array(len).fill(false);
  for (let i = 0; i < len; i++) {
    const v = g[i];
    if (!Number.isInteger(v) || v < 0 || v >= len || seen[v]) return false;
    seen[v] = true;
  }
  if (rows === 1 || cols === 1) {
    for (let i = 0; i < len; i++) if (g[i] !== (g[0] + i) % len) return false;
    return true;
  }
  if (rows % 2 === 1 && cols % 2 === 1) return permParity(g) === 0;
  return true;
}
function unreachableReason(rows, cols) {
  if (rows === 1 || cols === 1) return "a single line can only be rotated, so this order can never appear";
  return "the parity is wrong — an odd-by-odd grid can only reach half of all arrangements";
}

// The same fact in plain words, for the popup that says a puzzle cannot be
// solved. `custom` switches "solved order" for "the goal".
function impossibleReason(rows, cols, custom) {
  const end = custom ? "the goal" : "solved order";
  if (rows === 1 || cols === 1) {
    return "A single line of tiles can only be rotated, so the tiles can never change the order they sit in — only where that order starts. These tiles are in a different order from " + end + ", and no shift will ever put that right.";
  }
  return "These tiles are an odd number of swaps away from " + end + ". On a " + rows + "×" + cols + " board every row shift and every column shift rearranges the tiles an even number of swaps at a time, so that odd swap can never be undone: only half of all arrangements can reach " + end + ", and this one is in the other half. Swap any two tiles to fix it.";
}

// The layer method itself. Answers in move codes, with the work it cost.
function solveLayers(rows, cols, start) {
  if (rows < 1 || cols < 1) return {
    ok: false,
    codes: [],
    work: 0,
    reason: "grid too small"
  };
  if (isSolved(start)) return {
    ok: true,
    codes: [],
    work: 0,
    reason: "already solved"
  };
  if (!isReachable(rows, cols, start)) {
    return {
      ok: false,
      codes: [],
      work: 0,
      unreachable: true,
      reason: unreachableReason(rows, cols)
    };
  }
  if (rows === 1 || cols === 1) {
    // a single row (or column) is just one cycle: it is solvable only if the
    // tiles are already in cyclic order
    const S = makeSolver(rows, cols, start);
    const at = Array.prototype.indexOf.call(start, 0);
    if (rows === 1) S.turnRow(0, -at);else S.turnCol(0, -Math.floor(at / cols));
    if (!isSolved(S.grid)) return {
      ok: false,
      codes: [],
      work: 0,
      unreachable: true,
      reason: unreachableReason(rows, cols)
    };
    return {
      ok: true,
      codes: collapseCodes(S.moves, rows, cols),
      work: S.moves.length,
      reason: ""
    };
  }
  const S = makeSolver(rows, cols, start);
  solvePhase1(S, rows, cols);
  const ok2 = solvePhase2(S, rows, cols);
  const work = S.moves.length;
  if (!ok2 || !isSolved(S.grid)) return {
    ok: false,
    codes: [],
    work,
    reason: "no solution found for this arrangement"
  };
  const codes = collapseCodes(S.moves, rows, cols);
  if (!replayCodes(rows, cols, start, codes)) return {
    ok: false,
    codes: [],
    work,
    reason: "internal check failed"
  };
  return {
    ok: true,
    codes,
    work,
    reason: ""
  };
}
function solveLoopover(rows, cols, start) {
  const res = solveLayers(rows, cols, start);
  return {
    ok: res.ok,
    moves: codesToMoves(res.codes),
    work: res.work,
    unreachable: res.unreachable,
    reason: res.reason
  };
}

// ---------------------------------------------------------------------
// shorter answers from symmetric copies
// ---------------------------------------------------------------------

// Every cell map that sends solved order to solved order and rows/columns to
// rows/columns: wrap-around shifts, both mirrors and (on a square) the
// transpose. The pieces are kept alongside the map, because the move each one
// sends a move to can then be written down directly instead of searched for.
let symCache = null;
function gridSymmetries(rows, cols) {
  if (symCache && symCache.rows === rows && symCache.cols === cols) return symCache.list;
  const out = [];
  const transposes = rows === cols ? [false, true] : [false];
  for (let dr = 0; dr < rows; dr++) {
    for (let dc = 0; dc < cols; dc++) {
      for (const flipV of [false, true]) {
        for (const flipH of [false, true]) {
          for (const tp of transposes) {
            if (dr === 0 && dc === 0 && !flipV && !flipH && !tp) continue; // the grid itself
            const P = new Int32Array(rows * cols);
            for (let r = 0; r < rows; r++) {
              for (let c = 0; c < cols; c++) {
                const R = ((flipV ? rows - 1 - r : r) + dr) % rows;
                const C = ((flipH ? cols - 1 - c : c) + dc) % cols;
                P[r * cols + c] = tp ? C * cols + R : R * cols + C;
              }
            }
            out.push({
              P,
              dr,
              dc,
              flipV,
              flipH,
              tp
            });
          }
        }
      }
    }
  }
  symCache = {
    rows,
    cols,
    list: out
  };
  return out;
}

// On a side of two, the two directions along it are the same permutation, and
// either name may come back from the solver, so both fold to one key.
function codeKey(rows, cols, code) {
  let ty = code >> 5;
  if (cols === 2 && ty === 1) ty = 0;
  if (rows === 2 && ty === 3) ty = 2;
  return ty << 5 | code & 31;
}

// Conjugating by a symmetry P turns each line move into another line move: the
// permutation of the copy is P σ P⁻¹, which for a shift/mirror/transpose is
// just the same kind of move on the line P sends that line to, run backwards
// when the mirror runs along it. This table reads the other way — from a move
// of the copy back to the move of the original grid that produced it.
function symMoveBack(sym, rows, cols) {
  const back = new Int32Array(128).fill(-1);
  const put = (from, to) => {
    back[codeKey(rows, cols, to)] = from;
  };
  for (let r = 0; r < rows; r++) {
    const line = ((sym.flipV ? rows - 1 - r : r) + sym.dr) % rows;
    const t = sym.tp ? sym.flipH ? "U" : "D" : sym.flipH ? "L" : "R";
    put(codeOf("R", r), codeOf(t, line));
    put(codeOf("L", r), codeOf(INV_TYPE[t], line));
  }
  for (let c = 0; c < cols; c++) {
    const line = ((sym.flipH ? cols - 1 - c : c) + sym.dc) % cols;
    const t = sym.tp ? sym.flipV ? "L" : "R" : sym.flipV ? "U" : "D";
    put(codeOf("D", c), codeOf(t, line));
    put(codeOf("U", c), codeOf(INV_TYPE[t], line));
  }
  return back;
}

// The layer method is lopsided (it always finishes on the last row and column),
// so the same position seen shifted or mirrored often solves in far fewer
// moves. Solve each copy, translate the moves back, and keep the shortest
// sequence that really solves the original. Copies are tried in a fixed order
// and the pass stops on a work cap, so the answer never depends on the device.
function solveShortest(rows, cols, start, opts) {
  const o = opts || {};
  const workCap = o.workCap !== undefined ? o.workCap : SHORTEN_WORK_CAP;
  const onProgress = o.onProgress || null;
  const first = solveLayers(rows, cols, start);
  if (!first.ok || first.codes.length === 0 || rows < 2 || cols < 2) {
    return {
      ok: first.ok,
      moves: codesToMoves(first.codes),
      unreachable: first.unreachable,
      reason: first.reason
    };
  }
  let bestCodes = first.codes;
  let work = first.work;
  const syms = gridSymmetries(rows, cols);
  const copy = new Int32Array(rows * cols);
  const translated = [];
  let tried = 0;
  for (const sym of syms) {
    if (work >= workCap) break;
    tried++;
    const P = sym.P;
    for (let i = 0; i < copy.length; i++) copy[P[i]] = P[start[i]];
    const res = solveLayers(rows, cols, copy);
    work += res.work;
    if (onProgress) onProgress({
      phase: "trim",
      fraction: Math.min(0.99, work / workCap)
    });
    if (!res.ok) continue;
    const back = symMoveBack(sym, rows, cols);
    translated.length = 0;
    let bad = false;
    for (let i = 0; i < res.codes.length; i++) {
      const orig = back[codeKey(rows, cols, res.codes[i])];
      if (orig < 0) {
        bad = true;
        break;
      }
      translated.push(orig);
    }
    if (bad) continue;
    const cand = collapseCodes(translated, rows, cols);
    if (cand.length < bestCodes.length && replayCodes(rows, cols, start, cand)) bestCodes = cand;
  }
  return {
    ok: true,
    moves: codesToMoves(bestCodes),
    reason: "",
    symsTried: tried,
    symsTotal: syms.length
  };
}

// ---------------------------------------------------------------------
// the exact search, for small boards
// ---------------------------------------------------------------------

const FLIP = {
  R: "L",
  L: "R",
  U: "D",
  D: "U"
};

// One move per distinct permutation: on a side of two, the two directions along
// it are the same move, so only one of them is generated.
function genMoves(rows, cols) {
  const out = [];
  for (let r = 0; r < rows; r++) {
    out.push({
      t: "R",
      line: r
    });
    if (cols > 2) out.push({
      t: "L",
      line: r
    });
  }
  for (let c = 0; c < cols; c++) {
    out.push({
      t: "D",
      line: c
    });
    if (rows > 2) out.push({
      t: "U",
      line: c
    });
  }
  return out;
}

// perm[i] = the cell the tile sitting at i lands on.
function cellPerm(rows, cols, mv) {
  const n = rows * cols;
  const after = applyMove(solvedGrid(rows, cols), rows, cols, mv);
  const perm = new Array(n);
  for (let i = 0; i < n; i++) perm[after[i]] = i;
  return perm;
}

// Bidirectional breadth-first search: one frontier from the position, one from
// the solved grid, always expanding whichever is smaller, until a grid turns up
// in both. Because both sides grow a layer at a time, the first meeting is on a
// shortest path, so the answer is provably optimal. Grids are packed four bits
// per tile (ten tiles = forty bits, exact in a double) so a visited set is just
// a Map of numbers, and frontiers are one flat byte array rather than millions
// of small ones.
function solveOptimal(rows, cols, start, opts) {
  const o = opts || {};
  const n = rows * cols;
  if (n > OPTIMAL_MAX_TILES || rows < 2 || cols < 2) return null;
  const gens = genMoves(rows, cols);
  const G = gens.length;
  const perms = new Int32Array(G * n);
  const invPerms = new Int32Array(G * n);
  for (let gi = 0; gi < G; gi++) {
    const p = cellPerm(rows, cols, gens[gi]);
    for (let i = 0; i < n; i++) {
      perms[gi * n + i] = p[i];
      invPerms[gi * n + p[i]] = i;
    }
  }
  const goal = solvedGrid(rows, cols);
  const packOf = g => {
    let lo = 0,
      hi = 0;
    for (let i = 0; i < n; i++) {
      if (i < 8) lo |= g[i] << i * 4;else hi |= g[i] << (i - 8) * 4;
    }
    return hi * 4294967296 + (lo >>> 0);
  };
  const startCode = packOf(start),
    goalCode = packOf(goal);
  if (startCode === goalCode) return {
    moves: []
  };

  // code -> the generator that arrived there, or -1 at the root
  const F = new Map([[startCode, -1]]);
  const B = new Map([[goalCode, -1]]);
  let fFront = Uint8Array.from(start);
  let bFront = Uint8Array.from(goal);
  const buf = new Uint8Array(n);
  const nodeCap = o.nodeCap !== undefined ? o.nodeCap : OPTIMAL_NODE_CAP;
  const onProgress = o.onProgress || null;
  let nodes = 0;

  // Walks a map's chain of arrivals back to its root, undoing each move.
  const walk = (map, state, invert) => {
    const out = [];
    const g = Uint8Array.from(state);
    const tmp = new Uint8Array(n);
    let gi = map.get(packOf(g));
    while (gi !== -1 && gi !== undefined) {
      const mv = gens[gi];
      out.push(invert ? {
        t: FLIP[mv.t],
        line: mv.line
      } : {
        t: mv.t,
        line: mv.line
      });
      const base = gi * n;
      for (let i = 0; i < n; i++) tmp[invPerms[base + i]] = g[i];
      g.set(tmp);
      gi = map.get(packOf(g));
    }
    return out;
  };
  for (let round = 0; round < 64; round++) {
    const useF = fFront.length <= bFront.length;
    const front = useF ? fFront : bFront;
    const mine = useF ? F : B;
    const other = useF ? B : F;
    const count = front.length / n;
    const next = new Uint8Array(count * G * n);
    let m = 0;
    for (let s = 0; s < count; s++) {
      const off = s * n;
      for (let gi = 0; gi < G; gi++) {
        const base = gi * n;
        let lo = 0,
          hi = 0;
        for (let i = 0; i < n; i++) {
          const v = front[off + i];
          const j = perms[base + i];
          buf[j] = v;
          if (j < 8) lo |= v << j * 4;else hi |= v << (j - 8) * 4;
        }
        const code = hi * 4294967296 + (lo >>> 0);
        if (mine.has(code)) continue;
        nodes++;
        mine.set(code, gi);
        if (other.has(code)) {
          const fwd = walk(F, buf, false).reverse();
          return {
            moves: fwd.concat(walk(B, buf, true))
          };
        }
        next.set(buf, m * n);
        m++;
      }
    }
    if (onProgress) onProgress({
      phase: "exact",
      fraction: Math.min(0.95, (round + 1) / 14)
    });
    if (nodes > nodeCap) return null;
    const trimmed = next.subarray(0, m * n);
    if (useF) fFront = trimmed;else bFront = trimmed;
    if (!fFront.length || !bFront.length) return null;
  }
  return null;
}

// The one entry point the worker, the page and the tests all call. opts.goal is
// the end state to reach; leaving it out means solved order.
function solveJob(rows, cols, grid, opts) {
  const o = opts || {};
  if (rows < 1 || cols < 1) return {
    ok: false,
    moves: [],
    reason: "grid too small"
  };
  const n = rows * cols;
  const goal = o.goal && o.goal.length === n ? Array.from(o.goal) : null;
  if (goal) {
    const bad = goalError(rows, cols, goal);
    if (bad) return {
      ok: false,
      moves: [],
      reason: bad
    };
  }
  // Renamed so the goal reads as solved order; every method below aims at that.
  const work = goal ? relabelToGoal(grid, goal) : grid;
  const res = solveRenamed(rows, cols, work, o);
  // The answer has to be checked against the real board and the real goal, not
  // only against the renamed copy it was searched on.
  if (res.ok && res.moves.length) {
    const end = applyMoves(Array.from(grid), rows, cols, res.moves);
    if (!sameGrid(end, goal || solvedGrid(rows, cols))) {
      return {
        ok: false,
        moves: [],
        reason: "internal check failed"
      };
    }
  }
  return res;
}
function solveRenamed(rows, cols, grid, o) {
  if (isSolved(grid)) return {
    ok: true,
    moves: [],
    optimal: true,
    reason: "already solved"
  };
  if (!isReachable(rows, cols, grid)) {
    return {
      ok: false,
      moves: [],
      unreachable: true,
      reason: unreachableReason(rows, cols)
    };
  }
  if (rows >= 2 && cols >= 2 && rows * cols <= OPTIMAL_MAX_TILES) {
    const exact = solveOptimal(rows, cols, grid, o);
    // Replayed like any other answer: an exact search is no excuse for skipping
    // the check that the moves really solve the board.
    if (exact && replaySolves(rows, cols, grid, exact.moves)) {
      return {
        ok: true,
        moves: exact.moves,
        optimal: true,
        reason: ""
      };
    }
  }
  return solveShortest(rows, cols, grid, o);
}

// ---------------------------------------------------------------------
// reading a position, or a move sequence, out of pasted text
// ---------------------------------------------------------------------

// Rows of tiles, one line per row, numbers or letters, separated by anything.
// opts.forGoal reads an end state instead of a position: any rearrangement of
// the tiles will do, so the reachability test at the end is skipped.
function parseGridText(text, rows, cols, opts) {
  const forGoal = !!(opts && opts.forGoal);
  const n = rows * cols;
  const lines = String(text || "").split(/\r?\n/).map(l => l.trim()).filter(l => l.length);
  if (!lines.length) return {
    error: "Nothing to read — paste the grid first."
  };
  if (lines.length !== rows) {
    return {
      error: "This is " + lines.length + (lines.length === 1 ? " row" : " rows") + ", but the board has " + rows + ". Change Rows to match, or fix the text."
    };
  }
  const letters = n <= MAX_LETTER_TILES;
  const last = letters ? String.fromCharCode(64 + n) : null;
  const grid = new Array(n);
  let typedLetters = false;
  for (let r = 0; r < rows; r++) {
    const parts = lines[r].split(/[\s,;|]+/).filter(Boolean);
    if (parts.length !== cols) {
      return {
        error: "Row " + (r + 1) + " has " + parts.length + (parts.length === 1 ? " tile" : " tiles") + ", but the board has " + cols + " columns."
      };
    }
    for (let c = 0; c < cols; c++) {
      const tok = parts[c];
      let v;
      if (/^\d+$/.test(tok)) v = parseInt(tok, 10) - 1;else if (letters && /^[a-z]$/i.test(tok)) {
        v = tok.toUpperCase().charCodeAt(0) - 65;
        typedLetters = true;
      } else return {
        error: "Row " + (r + 1) + ": “" + tok + "” is not a tile. Use 1–" + n + (letters ? " or A–" + last : "") + "."
      };
      if (v < 0 || v >= n) return {
        error: "Row " + (r + 1) + ": “" + tok + "” is outside 1–" + n + (letters ? " / A–" + last : "") + "."
      };
      grid[r * cols + c] = v;
    }
  }
  const count = new Array(n).fill(0);
  for (const v of grid) count[v]++;
  let dup = -1,
    miss = -1;
  for (let i = 0; i < n; i++) {
    if (count[i] > 1 && dup < 0) dup = i;
    if (count[i] === 0 && miss < 0) miss = i;
  }
  if (dup >= 0 || miss >= 0) {
    // answer in the notation that was pasted
    const name = i => typedLetters ? String.fromCharCode(65 + i) : String(i + 1);
    const bits = [];
    if (dup >= 0) bits.push("tile " + name(dup) + " appears " + count[dup] + " times");
    if (miss >= 0) bits.push("tile " + name(miss) + " is missing");
    return {
      error: (forGoal ? "The goal must use every tile exactly once, but " : "Every tile must appear exactly once, but ") + bits.join(" and ") + "."
    };
  }
  if (forGoal) return {
    grid
  };
  const goal = opts && opts.goal && opts.goal.length === n ? opts.goal : null;
  if (!isReachable(rows, cols, goal ? relabelToGoal(grid, goal) : grid)) {
    return {
      error: "That position cannot be reached by Loopover moves: " + unreachableReason(rows, cols) + ". Swap any two tiles to fix it."
    };
  }
  return {
    grid
  };
}

// A sequence like "R2 ×3, D1, L3 ×2" (or "R2 x3"), applied to the end state
// (solved order unless a goal is given), so the position it makes can always be
// solved back to it. The header line Copy Moves writes is skipped, so its own
// output pastes back.
function parseMovesText(text, rows, cols, from) {
  const body = String(text || "").split(/\r?\n/).filter(l => !/loopover/i.test(l)).join(" ");
  // "R2 ×3" arrives as two tokens; pull the multiplier back onto its move.
  const joined = body.replace(/\s*[×*]\s*(\d+)/g, "×$1").replace(/\s+[xX]\s*(\d+)/g, "×$1");
  const tokens = joined.split(/[\s,;]+/).filter(Boolean);
  if (!tokens.length) return {
    error: "Nothing to read — paste a move sequence first."
  };
  const moves = [];
  for (const tok of tokens) {
    const m = /^([RLUDrlud])(\d+)(?:×(\d+))?$/.exec(tok);
    if (!m) return {
      error: "“" + tok + "” is not a move. Moves look like R2, D1 or L3 ×2."
    };
    const t = m[1].toUpperCase();
    const line = parseInt(m[2], 10);
    const lines = t === "R" || t === "L" ? rows : cols;
    const what = t === "R" || t === "L" ? "rows" : "columns";
    if (line < 1 || line > lines) return {
      error: "“" + tok + "”: this board has " + lines + " " + what + ", numbered 1–" + lines + "."
    };
    const count = m[3] ? parseInt(m[3], 10) : 1;
    if (count < 1 || count > 999) return {
      error: "“" + tok + "”: repeat a move between 1 and 999 times."
    };
    if (moves.length + count > 20000) return {
      error: "That is more moves than this tool will apply at once."
    };
    for (let i = 0; i < count; i++) moves.push({
      t,
      line: line - 1
    });
  }
  const base = from && from.length === rows * cols ? Array.from(from) : solvedGrid(rows, cols);
  return {
    grid: applyMoves(base, rows, cols, moves),
    moveCount: moves.length
  };
}

// Random reachable position: random turns from the end state, so whatever the
// goal is, the scramble can always be solved back to it.
function scrambledGrid(rows, cols, goal) {
  const from = goal && goal.length === rows * cols ? Array.from(goal) : solvedGrid(rows, cols);
  for (let attempt = 0; attempt < 10; attempt++) {
    let g = from.slice();
    const turns = 12 * rows * cols + 40;
    for (let i = 0; i < turns; i++) {
      const horizontal = Math.random() < 0.5;
      const forward = Math.random() < 0.5;
      g = horizontal ? applyMove(g, rows, cols, {
        t: forward ? "R" : "L",
        line: Math.floor(Math.random() * rows)
      }) : applyMove(g, rows, cols, {
        t: forward ? "D" : "U",
        line: Math.floor(Math.random() * cols)
      });
    }
    if (!isSolved(g)) return g;
  }
  return applyMove(solvedGrid(rows, cols), rows, cols, {
    t: "R",
    line: 0
  });
}

// ---- ui ----

const GRID_GAP = 3;
const DRAG_SLOP = 4;
const ARROW_SIZE = 32;
const ARROW_GAP = 8;
// Drawn, not typed: ▲ and ▼ render smaller than ◀ and ▶ in most fonts, so one
// triangle turned four ways keeps every arrow exactly the same size.
const ARROW_ROTATION = {
  R: 0,
  D: 90,
  L: 180,
  U: 270
};
function ArrowIcon({
  t
}) {
  return /*#__PURE__*/React.createElement("svg", {
    viewBox: "0 0 12 12",
    width: 12,
    height: 12,
    "aria-hidden": "true",
    style: {
      display: "block",
      transform: "rotate(" + ARROW_ROTATION[t] + "deg)"
    }
  }, /*#__PURE__*/React.createElement("path", {
    d: "M3 1.5 L10.5 6 L3 10.5 Z",
    fill: "currentColor"
  }));
}
const ARROW_WORD = {
  L: "left",
  R: "right",
  U: "up",
  D: "down"
};

// Share links carry {r, c, l, g, k, gg}: rows, columns, 1 for letters, the grid
// as dot-separated tile numbers, the end state ("c" for a custom one, anything
// else for solved order) and, for a custom one, its layout the same way. Links
// made before the end state could be chosen have no k and load as solved order.
// Anything malformed is ignored.
function parseShared(state) {
  if (!state || typeof state !== "object") return null;
  const r = Number(state.r);
  const c = Number(state.c);
  if (!Number.isInteger(r) || !Number.isInteger(c) || r < MIN_DIM || r > MAX_DIM || c < MIN_DIM || c > MAX_DIM) return null;
  const readGrid = text => {
    if (typeof text !== "string") return null;
    const parts = text.split(".");
    if (parts.length !== r * c) return null;
    const g = parts.map(p => /^\d+$/.test(p) ? parseInt(p, 10) : -1);
    const seen = new Array(r * c).fill(false);
    for (const v of g) {
      if (v < 0 || v >= r * c || seen[v]) return null;
      seen[v] = true;
    }
    return g;
  };
  const g = readGrid(state.g);
  if (!g) return null;
  const out = {
    rows: r,
    cols: c,
    grid: g,
    labels: state.l === 1 ? "letters" : "numbers",
    goalKind: "solved",
    goal: null
  };
  if (state.k === "c") {
    const goal = readGrid(state.gg);
    if (!goal) return null;
    out.goalKind = "custom";
    out.goal = goal;
  }
  return out;
}

// The small board a custom end state is set on. It is edited the way the main
// board is — two tiles at a time swap places — so the goal always stays a
// rearrangement of the same tiles: click one square, then another.
function GoalEditor({
  rows,
  cols,
  goal,
  labelOf,
  onChange,
  disabled
}) {
  const fitRef = useRef(null);
  const [picked, setPicked] = useState(null);
  useEffect(() => {
    setPicked(null);
  }, [rows, cols]);
  const cell = Kit.useFitCellSize(fitRef, {
    count: cols,
    gap: 3,
    min: 18,
    max: 34
  });
  const click = i => {
    if (disabled) return;
    if (picked === null) {
      setPicked(i);
      return;
    }
    if (picked === i) {
      setPicked(null);
      return;
    }
    const next = goal.slice();
    const t = next[picked];
    next[picked] = next[i];
    next[i] = t;
    setPicked(null);
    onChange(next);
  };
  return /*#__PURE__*/React.createElement("div", {
    "data-goal-editor": "",
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: 8,
      width: "100%"
    }
  }, /*#__PURE__*/React.createElement("div", {
    ref: fitRef,
    style: {
      width: "min(100%, 360px)",
      display: "flex",
      justifyContent: "center",
      overflowX: "auto"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(" + cols + ", " + cell + "px)",
      gap: 3
    }
  }, goal.map((v, i) => /*#__PURE__*/React.createElement("button", {
    key: i,
    type: "button",
    onClick: () => click(i),
    disabled: disabled,
    "aria-label": "Goal tile " + labelOf(v) + ", row " + (Math.floor(i / cols) + 1) + ", column " + (i % cols + 1),
    "aria-pressed": picked === i,
    style: {
      width: cell,
      height: cell,
      padding: 0,
      boxSizing: "border-box",
      border: "1px solid " + (picked === i ? Kit.colors.violet : "var(--eN14)"),
      background: picked === i ? "var(--bV122)" : "var(--bN05)",
      color: picked === i ? Kit.colors.violet : Kit.colors.ink,
      font: "700 " + Math.max(8, Math.round(cell * 0.38)) + "px/1 " + Kit.fonts.mono,
      cursor: disabled ? "default" : "pointer"
    }
  }, labelOf(v))))));
}
function LoopoverSolverTool() {
  // Follows the page theme: the accent maths in the kit is read at render.
  Kit.useTheme();
  const {
    colors,
    fonts
  } = Kit;
  const {
    ink,
    inkDim,
    border
  } = colors;
  const [rows, setRows] = useState(5);
  const [cols, setCols] = useState(5);
  const [grid, setGrid] = useState(() => solvedGrid(5, 5));
  const [goalKind, setGoalKind] = useState("solved");
  const [customGoal, setCustomGoal] = useState(() => solvedGrid(5, 5));
  // The reason a puzzle cannot be solved, while its popup is open.
  const [impossible, setImpossible] = useState(null);
  const [solution, setSolution] = useState(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [drag, setDrag] = useState(null);
  const [labels, setLabels] = useState("numbers");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [cancelled, setCancelled] = useState(false);
  const [copied, setCopied] = useState(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteMode, setPasteMode] = useState("grid");
  const [pasteText, setPasteText] = useState("");
  const [pasteNote, setPasteNote] = useState(null);
  const boardRef = useRef(null);
  const fitRef = useRef(null);
  const dragRef = useRef(null);
  const tileCount = rows * cols;
  // The end state the solver has to reach. A custom one left over from another
  // board size is ignored until the editor rebuilds it.
  const goal = useMemo(() => goalKind === "custom" && customGoal.length === tileCount ? customGoal : solvedGrid(rows, cols), [goalKind, customGoal, rows, cols, tileCount]);
  const customGoalSet = goalKind === "custom";
  const groups = useMemo(() => solution && solution.ok ? groupMoves(solution.moves) : [], [solution]);
  const total = groups.length;
  const playback = Kit.usePlayback(total, 300);
  const {
    step,
    reset: resetPlayback
  } = playback;
  // Playback advances one grouped entry at a time; this is where that lands in
  // the flat move list.
  const flatStep = solution && solution.ok ? step < groups.length ? groups[step].start : solution.moves.length : 0;

  // ---- solving: in a worker when the browser allows it ----
  const workerRef = useRef(null);
  const jobRef = useRef(0);
  const stopWorker = () => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
  };
  useEffect(() => stopWorker, []);

  // Any change to the board, its size, its labels or the end state drops the
  // old answer, and takes the "impossible" popup away with it.
  const dropSolution = useCallback(() => {
    jobRef.current++;
    stopWorker();
    dragRef.current = null;
    setDrag(null);
    setSolution(null);
    setBusy(false);
    setProgress(null);
    setCancelled(false);
    setImpossible(null);
    resetPlayback();
  }, [resetPlayback]);
  const resize = useCallback((r, c) => {
    dropSolution();
    setRows(r);
    setCols(c);
    setGrid(solvedGrid(r, c));
    setCustomGoal(solvedGrid(r, c));
    setPasteNote(null);
  }, [dropSolution]);
  const mutate = useCallback(next => {
    dropSolution();
    setGrid(next);
  }, [dropSolution]);
  Kit.useSharedLoad(state => {
    const s = parseShared(state);
    if (!s) return false;
    setRows(s.rows);
    setCols(s.cols);
    setGrid(s.grid);
    setLabels(s.labels);
    setGoalKind(s.goalKind);
    setCustomGoal(s.goal || solvedGrid(s.rows, s.cols));
    return true;
  });
  const doClear = () => mutate(goal.slice());
  const doScramble = () => mutate(scrambledGrid(rows, cols, goal));
  const changeLabels = mode => {
    if (mode === labels) return;
    dropSolution();
    setLabels(mode);
  };
  const changeGoalKind = kind => {
    if (kind === goalKind) return;
    dropSolution();
    // A custom end state starts from whichever one was showing.
    if (kind === "custom") setCustomGoal(goal.slice());
    setGoalKind(kind);
    setPasteNote(null);
    if (pasteMode === "goal" && kind !== "custom") setPasteMode("grid");
  };
  const changeCustomGoal = next => {
    dropSolution();
    setCustomGoal(next);
  };
  const finish = (id, res, base) => {
    if (jobRef.current !== id) return;
    setSolution({
      ...res,
      base
    });
    setBusy(false);
    setProgress(null);
    // A position that can never reach the end state is worth stopping for, so
    // it gets a popup with the reason rather than a line of status text.
    if (res && res.unreachable) setImpossible(impossibleReason(rows, cols, customGoalSet));
    resetPlayback();
  };

  // Without a worker the search shares the page's thread, so the shortening
  // pass gets a smaller work budget and may return a slightly longer answer.
  const solveHere = job => {
    setTimeout(() => {
      if (jobRef.current !== job.id) return;
      let res;
      try {
        res = solveJob(job.rows, job.cols, job.grid, {
          workCap: MAIN_THREAD_WORK_CAP,
          goal: job.goal
        });
      } catch (err) {
        res = {
          ok: false,
          moves: [],
          reason: String(err && err.message ? err.message : err)
        };
      }
      finish(job.id, res, job.grid);
    }, 20);
  };
  const doSolve = () => {
    if (busy) return;
    // A goal that is not a rearrangement of the same tiles is the user's to fix.
    if (goalIssue) {
      setImpossible(null);
      return;
    }
    jobRef.current++;
    setSolution(null);
    setImpossible(null);
    setCancelled(false);
    setProgress(null);
    setPasteOpen(false);
    resetPlayback();
    // Parity is decided here rather than in the search, so a board that can
    // never reach the end state says so at once and Solve never goes busy.
    if (!reachable) {
      setSolution({
        ok: false,
        moves: [],
        unreachable: true,
        reason: unreachableReason(rows, cols),
        base: grid.slice()
      });
      setImpossible(impossibleReason(rows, cols, customGoalSet));
      return;
    }
    const job = {
      id: jobRef.current,
      rows,
      cols,
      grid: grid.slice(),
      goal: goal.slice()
    };
    setBusy(true);
    let worker = workerRef.current;
    if (!worker && typeof Worker !== "undefined") {
      try {
        worker = workerRef.current = new Worker("loopover-worker.js");
      } catch (err) {
        worker = null;
      }
    }
    if (!worker) {
      solveHere(job);
      return;
    }
    worker.onmessage = e => {
      const d = e.data;
      if (!d || d.id !== jobRef.current) return;
      if (d.progress) {
        setProgress(d.progress);
        return;
      }
      finish(d.id, d.error ? {
        ok: false,
        moves: [],
        reason: d.error
      } : d.result, job.grid);
    };
    worker.onerror = e => {
      if (e && e.preventDefault) e.preventDefault();
      stopWorker();
      if (jobRef.current === job.id) solveHere(job);
    };
    worker.postMessage({
      id: job.id,
      rows: job.rows,
      cols: job.cols,
      grid: job.grid,
      goal: job.goal
    });
  };
  const doCancel = () => {
    jobRef.current++;
    stopWorker();
    setBusy(false);
    setProgress(null);
    setCancelled(true);
  };
  const shown = useMemo(() => {
    if (!solution || !solution.ok) return grid;
    return applyMoves(solution.base, rows, cols, solution.moves.slice(0, flatStep));
  }, [solution, flatStep, grid, rows, cols]);

  // The whole board, arrow strips included, is sized to the panel's width.
  const lettersAllowed = tileCount <= MAX_LETTER_TILES;
  const useLetters = labels === "letters" && lettersAllowed;
  // Longest label on the board. Three-digit tiles (above 99) need about 26px
  // to stay legible, so on a phone a 12×12 board is kept that size and
  // scrolls sideways inside its own box instead of shrinking past it.
  const labelChars = useLetters ? 1 : String(tileCount).length;
  const minCell = labelChars >= 3 ? 26 : 16;
  const maxCell = Math.max(30, Math.min(58, Math.floor(360 / Math.max(rows, cols))));
  const cellSize = Kit.useFitCellSize(fitRef, {
    count: cols,
    gap: GRID_GAP,
    min: minCell,
    max: maxCell,
    extra: 2 * (ARROW_SIZE + ARROW_GAP)
  });
  const arrowSize = Math.min(ARROW_SIZE, cellSize);
  // Monospace digits are about 0.62em wide; the label must fit inside the tile.
  const tileFont = Math.max(9, Math.min(Math.round(cellSize * 0.38), Math.floor((cellSize - 5) / (labelChars * 0.62))));
  const tileLabel = v => useLetters ? String.fromCharCode(65 + v) : String(v + 1);
  // A custom end state is edited by swapping, so it can only go wrong if a
  // link or a pasted goal brought a bad one in — but it is still checked.
  const goalIssue = useMemo(() => customGoalSet ? goalError(rows, cols, goal, tileLabel) : null, [customGoalSet, rows, cols, goal, useLetters]);
  // Reachability is judged against the end state: the board renamed so the goal
  // reads as solved order is the thing the moves actually have to solve.
  const reachable = useMemo(() => !goalIssue && isReachable(rows, cols, customGoalSet ? relabelToGoal(grid, goal) : grid), [grid, goal, rows, cols, customGoalSet, goalIssue]);
  const doCopyMoves = () => {
    if (!solution || !solution.ok || !solution.moves.length) return;
    Kit.copyText(movesText(rows, cols, solution.moves, customGoalSet ? goal : null, tileLabel)).then(ok => {
      setCopied(ok ? "Copied" : "Copy Failed");
      setTimeout(() => setCopied(null), 1800);
    });
  };
  const doLoadPasted = () => {
    const res = pasteMode === "grid" ? parseGridText(pasteText, rows, cols, {
      goal: customGoalSet ? goal : null
    }) : pasteMode === "goal" ? parseGridText(pasteText, rows, cols, {
      forGoal: true
    }) : parseMovesText(pasteText, rows, cols, goal);
    if (res.error) {
      setPasteNote({
        kind: "error",
        text: res.error
      });
      return;
    }
    if (pasteMode === "goal") {
      changeCustomGoal(res.grid);
      setPasteNote({
        kind: "success",
        text: "End state set — press Solve."
      });
      return;
    }
    mutate(res.grid);
    setPasteNote({
      kind: "success",
      text: pasteMode === "grid" ? "Loaded — press Solve." : "Applied " + res.moveCount + (res.moveCount === 1 ? " move" : " moves") + " to the end state — press Solve."
    });
  };

  // Hit test off the board's own box rather than the event target, because a
  // captured pointer keeps reporting the tile the drag started on.
  const cellAt = (clientX, clientY) => {
    const el = boardRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const stride = cellSize + GRID_GAP;
    const c = Math.floor((clientX - rect.left) / stride);
    const r = Math.floor((clientY - rect.top) / stride);
    if (r < 0 || r >= rows || c < 0 || c >= cols) return null;
    return r * cols + c;
  };

  // Arrow rotations act on what is currently displayed, so a board reached part
  // way through a playback can be carried on from.
  const doRotate = (t, line) => mutate(applyMove(shown, rows, cols, {
    t,
    line
  }));

  // The highlighted arrow is the move *about to be applied*, i.e. the first
  // move of the grouped entry the list marks as current at this step.
  const pending = solution && solution.ok && flatStep < solution.moves.length ? solution.moves[flatStep] : null;

  // Every arrow is the same square on every edge; the strips below stay
  // cellSize tall/wide, so each one still centres on its line.
  const arrowStyle = (t, line) => {
    const on = !!pending && pending.t === t && pending.line === line;
    return {
      ...Kit.btn(false),
      minWidth: 0,
      minHeight: 0,
      flex: "none",
      boxSizing: "border-box",
      padding: 0,
      width: arrowSize,
      height: arrowSize,
      lineHeight: "1",
      border: "1px solid " + (on ? colors.violet : border),
      background: on ? "var(--bV122)" : "var(--bN04)",
      color: on ? colors.violet : inkDim,
      boxShadow: on ? "0 0 16px var(--sV16), inset 0 0 10px var(--sV122)" : "none",
      transition: "border-color .18s ease, background .18s ease, color .18s ease, box-shadow .18s ease"
    };
  };
  const arrowBtn = (t, line, axis) => /*#__PURE__*/React.createElement("button", {
    key: t + line,
    type: "button",
    style: arrowStyle(t, line),
    onClick: () => doRotate(t, line),
    "data-arrow": moveName({
      t,
      line
    }),
    "aria-label": "Rotate " + (axis === "row" ? "row " : "column ") + (line + 1) + " " + ARROW_WORD[t],
    title: moveName({
      t,
      line
    }) + " — rotate " + (axis === "row" ? "row " : "column ") + (line + 1) + " " + ARROW_WORD[t]
  }, /*#__PURE__*/React.createElement(ArrowIcon, {
    t: t
  }));
  const rowIdx = [];
  for (let r = 0; r < rows; r++) rowIdx.push(r);
  const colIdx = [];
  for (let c = 0; c < cols; c++) colIdx.push(c);
  const colStrip = {
    display: "grid",
    gridTemplateColumns: "repeat(" + cols + ", " + cellSize + "px)",
    gap: GRID_GAP,
    justifyItems: "center",
    alignItems: "center"
  };
  const rowStrip = {
    display: "grid",
    gridTemplateRows: "repeat(" + rows + ", " + cellSize + "px)",
    gap: GRID_GAP,
    justifyItems: "center",
    alignItems: "center"
  };
  const swapCells = (a, b) => {
    const next = shown.slice();
    const t = next[a];
    next[a] = next[b];
    next[b] = t;
    mutate(next);
  };
  const onTileDown = i => e => {
    if (e.button !== undefined && e.button > 0) return;
    const node = e.currentTarget;
    try {
      if (node && node.setPointerCapture) node.setPointerCapture(e.pointerId);
    } catch (err) {/* no capture available */}
    dragRef.current = {
      from: i,
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      moved: false,
      node
    };
    setDrag({
      from: i,
      over: i,
      dx: 0,
      dy: 0,
      moved: false
    });
  };
  const onTileMove = e => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    if (!d.moved && dx * dx + dy * dy < DRAG_SLOP * DRAG_SLOP) return;
    d.moved = true;
    setDrag({
      from: d.from,
      over: cellAt(e.clientX, e.clientY),
      dx,
      dy,
      moved: true
    });
  };
  const finishDrag = (e, commit) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    dragRef.current = null;
    setDrag(null);
    try {
      if (d.node && d.node.releasePointerCapture && d.node.hasPointerCapture && d.node.hasPointerCapture(d.id)) d.node.releasePointerCapture(d.id);
    } catch (err) {/* already released */}
    if (!commit || !d.moved) return;
    const over = cellAt(e.clientX, e.clientY);
    if (over === null || over === d.from) return;
    swapCells(d.from, over);
  };
  const onTileUp = e => finishDrag(e, true);
  const onTileCancel = e => finishDrag(e, false);

  // The long reason lives in the popup; the status only says which way it went.
  const unreachableText = customGoalSet ? "This puzzle is impossible to solve — it can never reach that end state." : "This puzzle is impossible to solve — it can never reach solved order.";
  let status;
  let statusKind = "neutral";
  if (goalIssue) {
    status = goalIssue;
    statusKind = "error";
  } else if (busy) {
    status = progress ? (progress.phase === "exact" ? "Searching from both ends" : "Trimming the answer") + "… " + Math.round(progress.fraction * 100) + "%" : "Searching…";
    statusKind = "neutral";
  } else if (solution) {
    if (solution.unreachable) {
      status = unreachableText;
      statusKind = "error";
    } else if (!solution.ok) {
      status = "Could not solve this arrangement: " + solution.reason + ".";
      statusKind = "error";
    } else if (solution.moves.length === 0) {
      status = customGoalSet ? "Already at the end state — no moves needed." : "Already solved — no moves needed.";
      statusKind = "success";
    } else {
      const n = solution.moves.length;
      const head = "Solved in " + n + (n === 1 ? " move" : " moves") + (total < n ? ", shown as " + total + " steps" : "");
      status = solution.optimal ? head + ". Proven shortest: nothing solves this board in fewer." : head + ", checked by replaying them. This is a working solution, not guaranteed to be the shortest.";
      statusKind = "success";
    }
  } else if (cancelled) {
    status = "Cancelled. Press Solve to start again.";
    statusKind = "warn";
  } else if (!reachable) {
    status = unreachableText;
    statusKind = "error";
  } else {
    status = "";
  }
  const hasPlayback = total > 0;
  const sectionTitle = Kit.sectionTitleStyle;
  const tileStyle = (v, i) => {
    const home = goal[i] === v;
    const lifted = drag && drag.moved && drag.from === i;
    const target = drag && drag.moved && drag.over === i && drag.over !== drag.from;
    const s = {
      width: cellSize,
      height: cellSize,
      boxSizing: "border-box",
      display: "grid",
      placeItems: "center",
      border: "1px solid " + (target ? colors.violet : home ? "var(--eG155)" : "var(--eN18)"),
      background: target ? "var(--bV122)" : home ? "var(--bG114)" : "var(--bN05)",
      color: home && !target ? colors.green : ink,
      font: "700 " + tileFont + "px/1 " + fonts.mono,
      boxShadow: target ? "0 0 14px var(--sV155)" : home ? "inset 0 0 12px var(--sG112)" : "none",
      touchAction: "none",
      userSelect: "none",
      WebkitUserSelect: "none",
      cursor: lifted ? "grabbing" : "grab"
    };
    if (lifted) {
      s.position = "relative";
      s.zIndex = 6;
      s.transform = "translate(" + drag.dx + "px," + drag.dy + "px) scale(1.08)";
      s.border = "1px solid var(--eXffffff)";
      s.background = "linear-gradient(180deg, var(--cOn1), var(--cOn2))";
      s.color = "var(--iX0a0a0b)";
      s.boxShadow = "0 10px 24px var(--sK55)";
    }
    return s;
  };
  const legendCode = {
    font: "700 12px/1.6 " + fonts.mono,
    color: colors.violet
  };
  const goalBtn = (kind, text, title) => /*#__PURE__*/React.createElement("button", {
    type: "button",
    "data-goal": kind,
    style: Kit.btn(goalKind === kind),
    "aria-pressed": goalKind === kind,
    disabled: busy,
    onClick: () => changeGoalKind(kind),
    title: title
  }, text);
  const pasteModeBtn = (mode, text) => /*#__PURE__*/React.createElement("button", {
    type: "button",
    "data-paste-mode": mode,
    style: Kit.btn(pasteMode === mode),
    "aria-pressed": pasteMode === mode,
    onClick: () => {
      setPasteMode(mode);
      setPasteNote(null);
    }
  }, text);
  return /*#__PURE__*/React.createElement(Kit.ToolPage, null, /*#__PURE__*/React.createElement(Kit.ToolHeader, {
    title: "Loopover Solver",
    infoOpen: infoOpen,
    onToggleInfo: () => setInfoOpen(!infoOpen)
  }), /*#__PURE__*/React.createElement(Kit.InfoPanel, {
    open: infoOpen
  }, /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "What it does"
  }, "Loopover is a grid with no blank square: you shift a whole row sideways or a whole column up and down, and whatever falls off one end wraps to the other. Enter any position and it prints the shifts that put the tiles in the order you want."), /*#__PURE__*/React.createElement(Kit.InfoSteps, {
    items: ["Set Rows and Columns, " + MIN_DIM + " to " + MAX_DIM + " each, and pick whether the tiles show numbers or letters (A–Y on a 5×5).", "Pick the end state: Solved Order, or Custom, where you swap squares on a small goal board to set any arrangement of the same tiles.", "Enter a position: press Scramble for a random one, click the arrows around the grid to shift a row or column, drag one tile onto another to swap them, or press Paste to type a grid or a move sequence in.", "Press Solve. A long search shows progress and can be cancelled; Clear sets the tiles to the end state, Keep adopts the position on screen as the new start.", "Step through with the playback controls, or click any move in the list under them to jump there. Copy Moves puts the whole sequence on the clipboard."]
  }), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Legend"
  }, /*#__PURE__*/React.createElement(Kit.LegendList, {
    items: [{
      symbol: /*#__PURE__*/React.createElement("span", {
        style: legendCode
      }, "R2"),
      name: "Row move",
      text: "R shifts a row right, L shifts it left; the number is the row, counted from the top."
    }, {
      symbol: /*#__PURE__*/React.createElement("span", {
        style: legendCode
      }, "D3"),
      name: "Column move",
      text: "D shifts a column down, U shifts it up; the number is the column, counted from the left."
    }, {
      symbol: /*#__PURE__*/React.createElement("span", {
        style: legendCode
      }, "R2 \xD73"),
      name: "Grouped move",
      text: "the same shift repeated — three rights along row 2. Playback steps one whole group at a time."
    }, {
      symbol: /*#__PURE__*/React.createElement("span", {
        "aria-hidden": "true",
        style: {
          ...Kit.btn(false),
          minWidth: 0,
          minHeight: 0,
          padding: 0,
          width: 22,
          height: 22,
          cursor: "default",
          color: colors.violet,
          borderColor: colors.violet,
          background: "var(--bV122)"
        }
      }, /*#__PURE__*/React.createElement(ArrowIcon, {
        t: "R"
      })),
      name: "Arrow",
      text: "click one to shift that row or column yourself. During playback the arrow of the move about to run lights up like this."
    }, {
      symbol: /*#__PURE__*/React.createElement("span", {
        "aria-hidden": "true",
        style: {
          width: 22,
          height: 22,
          boxSizing: "border-box",
          display: "grid",
          placeItems: "center",
          border: "1px solid var(--eG155)",
          background: "var(--bG114)",
          color: colors.green,
          font: "700 11px/1 " + fonts.mono
        }
      }, "3"),
      name: "Tile at home",
      text: "a green tile is already on the square the end state gives it."
    }, {
      symbol: /*#__PURE__*/React.createElement("span", {
        "aria-hidden": "true",
        style: {
          width: 22,
          height: 22,
          boxSizing: "border-box",
          display: "grid",
          placeItems: "center",
          border: "1px solid var(--eN14)",
          background: "var(--bN05)",
          color: ink,
          font: "700 11px/1 " + fonts.mono
        }
      }, "7"),
      name: "Goal board",
      text: "the small board under Custom is the end state, not the puzzle; the big board is the position being solved."
    }]
  })), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Good to know"
  }, "Moves are named by line: R2 shifts row 2 right, U3 shifts column 3 up. The same move repeated is written once with a count, so R2 \xD73 is three shifts, and playback steps one of those entries at a time. Up to ten tiles \u2014 every board from 2\xD72 to 3\xD73, plus 2\xD75 and 5\xD72 \u2014 the answer is searched from both ends at once and is provably the shortest that exists, whatever the end state. Above that the solver builds the grid row by row and tries shifted and mirrored views of the board to trim the answer, so the solution works but is not guaranteed to be the shortest. Not every arrangement can reach every end state \u2014 if yours cannot, a message says so and why.")), /*#__PURE__*/React.createElement(Kit.Panel, null, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 20,
      alignItems: "center",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement(Kit.Stepper, {
    label: "Rows",
    value: rows,
    min: MIN_DIM,
    max: MAX_DIM,
    onChange: v => resize(v, cols),
    accent: colors.red
  }), /*#__PURE__*/React.createElement(Kit.Stepper, {
    label: "Columns",
    value: cols,
    min: MIN_DIM,
    max: MAX_DIM,
    onChange: v => resize(rows, v),
    accent: colors.blue
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 8,
      alignItems: "center",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    style: Kit.btn(!useLetters),
    "aria-pressed": !useLetters,
    onClick: () => changeLabels("numbers")
  }, "Numbers (1\u2013", tileCount, ")"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    style: {
      ...Kit.btn(useLetters),
      opacity: lettersAllowed ? 1 : 0.45,
      cursor: lettersAllowed ? "pointer" : "default"
    },
    "aria-pressed": useLetters,
    disabled: !lettersAllowed,
    onClick: () => changeLabels("letters"),
    title: lettersAllowed ? "Show the tiles as letters" : "The alphabet runs out above " + MAX_LETTER_TILES + " tiles"
  }, "Letters (A\u2013", String.fromCharCode(64 + Math.min(tileCount, MAX_LETTER_TILES)), ")")), /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "End state",
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 8,
      alignItems: "center",
      justifyContent: "center"
    }
  }, goalBtn("solved", "Solved Order", "Finish with tile 1 top left and the rest in order"), goalBtn("custom", "Custom", "Set any end state on a small board")), customGoalSet ? /*#__PURE__*/React.createElement(GoalEditor, {
    rows: rows,
    cols: cols,
    goal: goal,
    labelOf: tileLabel,
    onChange: changeCustomGoal,
    disabled: busy
  }) : null), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true
  }, /*#__PURE__*/React.createElement("h2", {
    style: sectionTitle
  }, "Board"), /*#__PURE__*/React.createElement("div", {
    ref: fitRef,
    "data-board-scroll": "",
    style: {
      width: "100%",
      overflowX: "auto",
      overflowY: "hidden",
      paddingBottom: 2
    }
  }, /*#__PURE__*/React.createElement("div", {
    "data-board-frame": "",
    style: {
      margin: "0 auto",
      display: "grid",
      gridTemplateColumns: "auto auto auto",
      gap: ARROW_GAP,
      width: "fit-content",
      alignItems: "center",
      justifyItems: "center"
    }
  }, /*#__PURE__*/React.createElement("div", null), /*#__PURE__*/React.createElement("div", {
    style: colStrip
  }, colIdx.map(c => arrowBtn("U", c, "col"))), /*#__PURE__*/React.createElement("div", null), /*#__PURE__*/React.createElement("div", {
    style: rowStrip
  }, rowIdx.map(r => arrowBtn("L", r, "row"))), /*#__PURE__*/React.createElement("div", {
    ref: boardRef,
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(" + cols + ", " + cellSize + "px)",
      gap: GRID_GAP,
      width: "fit-content",
      touchAction: "none"
    }
  }, shown.map((v, i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: tileStyle(v, i),
    title: "tile " + tileLabel(v) + " — drag onto another tile to swap",
    onPointerDown: onTileDown(i),
    onPointerMove: onTileMove,
    onPointerUp: onTileUp,
    onPointerCancel: onTileCancel
  }, tileLabel(v)))), /*#__PURE__*/React.createElement("div", {
    style: rowStrip
  }, rowIdx.map(r => arrowBtn("R", r, "row"))), /*#__PURE__*/React.createElement("div", null), /*#__PURE__*/React.createElement("div", {
    style: colStrip
  }, colIdx.map(c => arrowBtn("D", c, "col"))), /*#__PURE__*/React.createElement("div", null))), /*#__PURE__*/React.createElement("div", {
    "data-legend": true,
    style: {
      maxWidth: "36rem",
      textAlign: "center",
      font: "500 12.5px/1.7 " + fonts.body,
      color: inkDim,
      textWrap: "pretty"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: legendCode
  }, "R2"), " row 2 right ", /*#__PURE__*/React.createElement("span", {
    "aria-hidden": "true"
  }, "\xB7"), " ", /*#__PURE__*/React.createElement("span", {
    style: legendCode
  }, "L2"), " row 2 left ", /*#__PURE__*/React.createElement("span", {
    "aria-hidden": "true"
  }, "\xB7"), " ", /*#__PURE__*/React.createElement("span", {
    style: legendCode
  }, "D3"), " column 3 down ", /*#__PURE__*/React.createElement("span", {
    "aria-hidden": "true"
  }, "\xB7"), " ", /*#__PURE__*/React.createElement("span", {
    style: legendCode
  }, "U3"), " column 3 up ", /*#__PURE__*/React.createElement("span", {
    "aria-hidden": "true"
  }, "\xB7"), " ", /*#__PURE__*/React.createElement("span", {
    style: legendCode
  }, "\xD73"), " the same shift three times"), /*#__PURE__*/React.createElement(Kit.ActionBar, null, /*#__PURE__*/React.createElement(Kit.SolveButton, {
    onClick: doSolve,
    busy: busy
  }), busy ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "cancel",
    onClick: doCancel,
    title: "Stop the search"
  }, "Cancel") : /*#__PURE__*/React.createElement(Kit.ClearButton, {
    onClick: doClear,
    title: customGoalSet ? "Set the tiles to the end state" : "Return the tiles to solved order"
  })), /*#__PURE__*/React.createElement(Kit.ActionBar, null, /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "scramble",
    onClick: doScramble,
    disabled: busy,
    title: "Make a random position that can reach the end state"
  }, "Scramble"), hasPlayback ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "keep",
    onClick: () => mutate(shown),
    disabled: step === 0,
    title: "Take the position on screen as the new board"
  }, "Keep") : null, /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "paste",
    pressed: pasteOpen,
    onClick: () => {
      setPasteOpen(!pasteOpen);
      setPasteNote(null);
    },
    title: "Type or paste a position, or a move sequence to apply"
  }, "Paste"), hasPlayback ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "copy-moves",
    onClick: doCopyMoves,
    title: "Copy the grouped move sequence as text"
  }, copied || "Copy Moves") : null, /*#__PURE__*/React.createElement(Kit.CopyLinkButton, {
    getState: () => customGoalSet ? {
      r: rows,
      c: cols,
      l: labels === "letters" ? 1 : 0,
      g: grid.join("."),
      k: "c",
      gg: goal.join(".")
    } : {
      r: rows,
      c: cols,
      l: labels === "letters" ? 1 : 0,
      g: grid.join(".")
    }
  })), busy && progress ? /*#__PURE__*/React.createElement("div", {
    role: "progressbar",
    "aria-label": "Solving",
    "aria-valuemin": 0,
    "aria-valuemax": 100,
    "aria-valuenow": Math.round(progress.fraction * 100),
    style: {
      width: "min(320px, 100%)",
      height: 4,
      background: "var(--bN12)"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      width: progress.fraction * 100 + "%",
      height: "100%",
      background: colors.violet,
      transition: "width .1s linear"
    }
  })) : null, pasteOpen ? /*#__PURE__*/React.createElement("div", {
    "data-paste-box": true,
    style: {
      display: "flex",
      flexDirection: "column",
      gap: 10,
      alignItems: "center",
      width: "min(28rem, 100%)",
      padding: 14,
      boxSizing: "border-box",
      border: "1px solid " + border,
      background: "var(--bN03)"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 8,
      justifyContent: "center"
    }
  }, pasteModeBtn("grid", "A Position"), customGoalSet ? pasteModeBtn("goal", "The End State") : null, pasteModeBtn("moves", "A Move Sequence")), /*#__PURE__*/React.createElement("label", {
    htmlFor: "lo-paste",
    style: {
      ...Kit.smallLabel,
      textAlign: "center"
    }
  }, pasteMode === "moves" ? "moves from the end state, e.g. R2 ×3, D1, L3" : rows + " rows of " + cols + (useLetters ? " letters" : " numbers") + ", one row per line"), /*#__PURE__*/React.createElement("textarea", {
    id: "lo-paste",
    value: pasteText,
    onChange: e => {
      setPasteText(e.target.value);
      setPasteNote(null);
    },
    spellCheck: false,
    rows: pasteMode === "moves" ? 3 : Math.min(8, Math.max(3, rows)),
    placeholder: pasteMode === "moves" ? "R2 ×3, D1, L3 ×2" : solvedGrid(rows, cols).slice(0, cols * Math.min(rows, 3)).reduce((acc, v, i) => acc + (i % cols === 0 && i ? "\n" : i ? " " : "") + (useLetters ? String.fromCharCode(65 + v) : v + 1), ""),
    style: {
      ...Kit.inputStyle,
      width: "100%",
      height: "auto",
      padding: "10px 12px",
      font: "500 13px/1.6 " + fonts.mono,
      resize: "vertical"
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 8,
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "load-pasted",
    onClick: doLoadPasted
  }, "Load"), /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "paste-close",
    onClick: () => {
      setPasteOpen(false);
      setPasteNote(null);
    }
  }, "Close")), pasteNote ? /*#__PURE__*/React.createElement(Kit.Status, {
    kind: pasteNote.kind,
    style: {
      font: "600 12.5px/1.6 " + fonts.body
    }
  }, pasteNote.text) : null) : null, hasPlayback ? /*#__PURE__*/React.createElement(Kit.Playback, {
    step: step,
    total: total,
    playing: playback.playing,
    setStep: playback.setStep,
    togglePlay: playback.togglePlay
  }) : null, hasPlayback ? /*#__PURE__*/React.createElement("ol", {
    "data-move-list": true,
    "aria-label": solution.moves.length + (solution.moves.length === 1 ? " move" : " moves") + (total < solution.moves.length ? " in " + total + " steps" : ""),
    style: {
      margin: 0,
      padding: 0,
      listStyle: "none",
      display: "flex",
      flexWrap: "wrap",
      gap: 5,
      justifyContent: "center",
      maxHeight: 240,
      overflowY: "auto",
      width: "100%"
    }
  }, groups.map((g, i) => {
    const done = i < step;
    const current = i === step;
    const name = groupLabel(g);
    return /*#__PURE__*/React.createElement("li", {
      key: i
    }, /*#__PURE__*/React.createElement("button", {
      type: "button",
      onClick: () => playback.setStep(i),
      "aria-current": current ? "step" : undefined,
      title: "Step " + (i + 1) + ": " + (g.count > 1 ? g.count + " × " + moveName(g) + ", moves " + (g.start + 1) + "–" + g.end : "move " + g.end),
      style: {
        padding: "5px 8px",
        cursor: "pointer",
        border: "1px solid " + (current ? colors.violet : done ? "var(--eG14)" : border),
        background: current ? "var(--bV118)" : done ? "var(--bG108)" : "var(--bN03)",
        color: current ? colors.violet : done ? colors.green : ink,
        font: "600 12px/1 " + fonts.mono,
        whiteSpace: "nowrap"
      }
    }, name));
  })) : null, /*#__PURE__*/React.createElement(Kit.Status, {
    kind: statusKind
  }, status)), /*#__PURE__*/React.createElement(Kit.Dialog, {
    open: !!impossible,
    tone: "error",
    title: "This puzzle is impossible to solve",
    onClose: () => setImpossible(null)
  }, impossible));
}
module.exports = {
  LoopoverSolverTool,
  solveJob,
  solveOptimal,
  solveShortest,
  solveLoopover,
  relabelToGoal,
  goalError,
  impossibleReason,
  sameGrid,
  parseShared,
  applyMove,
  applyMoves,
  solvedGrid,
  isSolved,
  isReachable,
  collapseMoves,
  groupMoves,
  groupLabel,
  movesText,
  moveName,
  replaySolves,
  scrambledGrid,
  parseGridText,
  parseMovesText,
  gridSymmetries,
  symMoveBack,
  codeKey,
  codeOf,
  codeMove,
  genMoves,
  MIN_DIM,
  MAX_DIM,
  OPTIMAL_MAX_TILES,
  SHORTEN_WORK_CAP,
  MAIN_THREAD_WORK_CAP
};