// Generated from slider-puzzle-solver.jsx by tools/site/solvers.mjs. Don't edit it.
// Slider Solver, an N-puzzle (sliding tile) solver for 2x2 through 10x10,
// aimed at any goal layout, set square by square on the goal board.
//
// How each size is solved:
// - 2x2 and 3x3: IDA* with Manhattan distance plus linear conflict (the
//   conflict term uses the remove-to-longest-increasing-subsequence count, so
//   it stays admissible). Always the proven shortest answer.
// - 4x4: IDA* over three additive, disjoint 5-tile pattern databases, looked
//   up both as they are and through the board's diagonal mirror, taking the
//   larger. The tables are not shipped: they are built by breadth-first search
//   the first time a 4x4 is solved, about a second, and kept for the session.
//   Every 4x4 is answered with a proven shortest solution.
// - 5x5: weighted IDA* (f = g + w·h with w = 1.4 to 2, so at most w times the
//   shortest) with Manhattan distance and linear conflict, falling back to a
//   ring-by-ring reduction to a 4x4. Not proven shortest.
// - 6x6: the outer row and column are placed a few tiles at a time by IDA*
//   towards that partial goal, guided by exact one- and two-tile placement
//   costs; several ways of doing it are tried and the best kept, and the 5x5
//   left is solved as above. Not proven shortest.
// - 7x7 to 10x10: the staged solver (each tile, or the pair ending a line,
//   placed by an exact small BFS) clears outer rings until a 6x6 remains,
//   which is solved as above.
// - Any search that runs out of budget falls back to the staged solver all
//   the way down, which always terminates.
//
// Every budget counts work (search nodes), never time, so the same board gets
// the same answer on every device; a clock is kept only as a safety net.
//
// Any goal is handled by turning the board so the goal's gap sits as near
// the bottom-right corner as a rotation or mirror allows, then renaming each
// tile after its goal square, so the searches only ever see "tile k belongs on
// square k-1". The exact searches (up to 4x4) aim at that goal directly,
// wherever its gap is; a 4x4 builds tables for each gap square it meets, and
// gap first and gap last share one set. If the gap still is not in the corner
// (a custom goal with the gap mid-board), the other methods aim at the goal
// with its gap walked to the corner, and the walk back is appended.
//
// The solve runs in /tools/slider-worker.js, which loads this same file, so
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

// Moves are named from the blank's side: U = the gap moves up (the tile above
// it slides down). Index d, and d ^ 1 is the opposite direction.
const DIRS = ["U", "D", "L", "R"];
const DIR_INDEX = {
  U: 0,
  D: 1,
  L: 2,
  R: 3
};
const OPPOSITE = {
  U: "D",
  D: "U",
  L: "R",
  R: "L"
};
const DR = [-1, 1, 0, 0];
const DC = [0, 0, -1, 1];
const MIN_SIZE = 2;
const MAX_SIZE = 10;

// ---------------------------------------------------------------------
// boards and goals
// ---------------------------------------------------------------------

function gapLastGoal(n) {
  const N = n * n;
  const g = new Array(N);
  for (let i = 0; i < N - 1; i++) g[i] = i + 1;
  g[N - 1] = 0;
  return g;
}
function gapFirstGoal(n) {
  const N = n * n;
  const g = new Array(N);
  for (let i = 0; i < N; i++) g[i] = i;
  return g;
}

// Which of the two familiar arrangements a goal board is, or "custom" for any
// other. Only used to name the goal in the copied text and to keep a share
// link short; the solver itself never cares.
function goalKindOf(goal, n) {
  if (sameBoard(goal, gapLastGoal(n))) return "last";
  if (sameBoard(goal, gapFirstGoal(n))) return "first";
  return "custom";
}
function sameBoard(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function validateBoard(board, n) {
  const N = n * n;
  if (!board || board.length !== N) return "The board does not have " + N + " cells.";
  const seen = new Array(N).fill(false);
  for (let i = 0; i < N; i++) {
    const v = board[i];
    if (!Number.isInteger(v) || v < 0 || v >= N) return "Every cell must be a whole number from 0 to " + (N - 1) + ".";
    if (seen[v]) return "Tile " + v + " appears more than once.";
    seen[v] = true;
  }
  for (let v = 0; v < N; v++) if (!seen[v]) return "Tile " + v + " is missing.";
  return null;
}

// Where each value sits in a board: pos[value] = cell.
function positionsOf(board) {
  const pos = new Array(board.length);
  for (let i = 0; i < board.length; i++) pos[board[i]] = i;
  return pos;
}

// Reachable iff the parity of the permutation taking the board to the goal
// (the gap counted as a tile) equals the parity of the gap's taxicab distance
// to its goal square: every move is one transposition and one gap step. For
// the usual gap-last goal this is the familiar inversion-count rule.
function isSolvable(board, goal, n) {
  const N = n * n;
  const gpos = positionsOf(goal);
  const seen = new Uint8Array(N);
  let cycles = 0;
  for (let i = 0; i < N; i++) {
    if (seen[i]) continue;
    cycles++;
    for (let j = i; !seen[j]; j = gpos[board[j]]) seen[j] = 1;
  }
  const permParity = N - cycles & 1;
  const b = board.indexOf(0);
  const g = gpos[0];
  const dist = Math.abs((b / n | 0) - (g / n | 0)) + Math.abs(b % n - g % n);
  return permParity === (dist & 1);
}
const moveTables = {};
// moveTable(n)[cell * 4 + d] = the cell the gap moves to, or -1 at an edge.
function moveTable(n) {
  if (moveTables[n]) return moveTables[n];
  const N = n * n;
  const mv = new Int16Array(N * 4).fill(-1);
  for (let c = 0; c < N; c++) {
    const r = c / n | 0;
    const k = c % n;
    for (let d = 0; d < 4; d++) {
      const r2 = r + DR[d];
      const k2 = k + DC[d];
      if (r2 >= 0 && r2 < n && k2 >= 0 && k2 < n) mv[c * 4 + d] = r2 * n + k2;
    }
  }
  moveTables[n] = mv;
  return mv;
}
function blankTargets(blank, n) {
  const mv = moveTable(n);
  const out = {};
  for (let d = 0; d < 4; d++) if (mv[blank * 4 + d] >= 0) out[DIRS[d]] = mv[blank * 4 + d];
  return out;
}

// Returns the board after the moves, or null if one of them walks off an edge.
function applyMoves(board, moves, n) {
  const mv = moveTable(n);
  const b = board.slice();
  let blank = b.indexOf(0);
  for (let i = 0; i < moves.length; i++) {
    const t = mv[blank * 4 + DIR_INDEX[moves[i]]];
    if (t === undefined || t < 0) return null;
    b[blank] = b[t];
    b[t] = 0;
    blank = t;
  }
  return b;
}
function replaySolves(board, goal, moves, n) {
  const end = applyMoves(board, moves, n);
  return !!end && sameBoard(end, goal);
}

// Cancels back-and-forth pairs, which splicing stages together can leave.
function trimMoves(moves) {
  const out = [];
  for (let i = 0; i < moves.length; i++) {
    if (out.length && OPPOSITE[out[out.length - 1]] === moves[i]) out.pop();else out.push(moves[i]);
  }
  return out;
}

// ---------------------------------------------------------------------
// the eight symmetries of the square, used to turn any goal so its gap
// sits as near the bottom-right corner as possible
// ---------------------------------------------------------------------

function symCell(s, r, c, m) {
  switch (s) {
    case 0:
      return [r, c];
    case 1:
      return [c, r];
    case 2:
      return [m - r, c];
    case 3:
      return [r, m - c];
    case 4:
      return [m - r, m - c];
    case 5:
      return [m - c, m - r];
    case 6:
      return [c, m - r];
    default:
      return [m - c, r];
  }
}

// dirMap[s][d]: the direction d becomes under symmetry s.
const SYM_DIRS = function () {
  const out = [];
  for (let s = 0; s < 8; s++) {
    const row = [];
    const o = symCell(s, 2, 2, 4);
    for (let d = 0; d < 4; d++) {
      const p = symCell(s, 2 + DR[d], 2 + DC[d], 4);
      const dr = p[0] - o[0];
      const dc = p[1] - o[1];
      for (let e = 0; e < 4; e++) if (DR[e] === dr && DC[e] === dc) row.push(e);
    }
    out.push(row);
  }
  return out;
}();
function transformBoard(board, n, s) {
  const out = new Array(board.length);
  for (let i = 0; i < board.length; i++) {
    const p = symCell(s, i / n | 0, i % n, n - 1);
    out[p[0] * n + p[1]] = board[i];
  }
  return out;
}

// Moves found on the turned board, turned back to the original one.
function untransformMoves(moves, s) {
  const inv = [0, 0, 0, 0];
  for (let d = 0; d < 4; d++) inv[SYM_DIRS[s][d]] = d;
  return moves.map(m => DIRS[inv[DIR_INDEX[m]]]);
}

// The symmetry that brings the goal's gap nearest the bottom-right corner
// (the first one found, so the choice is deterministic).
function bestSymmetry(gapCell, n) {
  const m = n - 1;
  let best = 0;
  let bestDist = Infinity;
  for (let s = 0; s < 8; s++) {
    const p = symCell(s, gapCell / n | 0, gapCell % n, m);
    const d = m - p[0] + (m - p[1]);
    if (d < bestDist) {
      bestDist = d;
      best = s;
    }
  }
  return best;
}

// Renames every tile after its goal square: tile value v becomes label
// goalPos[v] + 1, the gap stays 0. The searches then aim for "label k on
// square k-1" with the gap on the goal's gap square.
function relabel(board, goal) {
  const gpos = positionsOf(goal);
  return board.map(v => v === 0 ? 0 : gpos[v] + 1);
}

// ---------------------------------------------------------------------
// Manhattan distance + linear conflict, updated one tile at a time
// ---------------------------------------------------------------------

// Labels only: label L belongs on square L-1.
function mdlcSetup(n) {
  const N = n * n;
  const gr = new Int8Array(N + 1);
  const gc = new Int8Array(N + 1);
  const dist = new Int8Array((N + 1) * N);
  for (let L = 1; L <= N; L++) {
    gr[L] = (L - 1) / n | 0;
    gc[L] = (L - 1) % n;
    for (let c = 0; c < N; c++) dist[L * N + c] = Math.abs((c / n | 0) - gr[L]) + Math.abs(c % n - gc[L]);
  }
  return {
    gr,
    gc,
    dist
  };
}

// 2 × (tiles in their goal line that are out of order), measured as the line
// length minus its longest increasing run of goal positions.
function lineConflict(b, n, line, isRow, gr, gc, buf, lis) {
  let k = 0;
  if (isRow) {
    for (let c = 0; c < n; c++) {
      const L = b[line * n + c];
      if (L && gr[L] === line) buf[k++] = gc[L];
    }
  } else {
    for (let r = 0; r < n; r++) {
      const L = b[r * n + line];
      if (L && gc[L] === line) buf[k++] = gr[L];
    }
  }
  if (k < 2) return 0;
  let best = 1;
  for (let i = 0; i < k; i++) {
    let v = 1;
    for (let j = 0; j < i; j++) if (buf[j] < buf[i] && lis[j] + 1 > v) v = lis[j] + 1;
    lis[i] = v;
    if (v > best) best = v;
  }
  return 2 * (k - best);
}
function mdlcHeuristic(board, n) {
  const S = mdlcSetup(n);
  const N = n * n;
  const buf = new Int8Array(n);
  const lis = new Int8Array(n);
  let h = 0;
  for (let c = 0; c < N; c++) if (board[c]) h += S.dist[board[c] * N + c];
  for (let i = 0; i < n; i++) {
    h += lineConflict(board, n, i, true, S.gr, S.gc, buf, lis);
    h += lineConflict(board, n, i, false, S.gr, S.gc, buf, lis);
  }
  return h;
}

// Budget bookkeeping shared by every search: a node count (the real budget)
// and a wall-clock safety net that only a hopelessly slow device should hit.
function makeMeter(cap, opts, phase) {
  const o = opts || {};
  return {
    nodes: 0,
    cap,
    deadline: o.deadline || Infinity,
    onProgress: o.onProgress || null,
    phase,
    stopped: false,
    // Called every 65,536 nodes; true means stop.
    check(depth) {
      if (this.nodes >= this.cap || Date.now() > this.deadline) {
        this.stopped = true;
        return true;
      }
      if (this.onProgress) this.onProgress({
        phase: this.phase,
        depth,
        nodes: this.nodes,
        fraction: this.nodes / this.cap
      });
      return false;
    }
  };
}

// Linear conflict of one line from a lookup table. A line is coded in base
// n+1, one digit per square: 0 when the tile there does not belong in this
// line (or it is the gap), else 1 + its goal position along the line.
const lcTables = {};
function lcTable(n) {
  if (lcTables[n]) return lcTables[n];
  const base = n + 1;
  let size = 1;
  for (let i = 0; i < n; i++) size *= base;
  const t = new Uint8Array(size);
  const buf = new Int8Array(n);
  const lis = new Int8Array(n);
  for (let code = 0; code < size; code++) {
    let k = 0;
    let x = code;
    for (let p = 0; p < n; p++) {
      const v = x % base;
      x = (x - v) / base;
      if (v) buf[k++] = v - 1;
    }
    let best = k ? 1 : 0;
    for (let i = 0; i < k; i++) {
      let v = 1;
      for (let j = 0; j < i; j++) if (buf[j] < buf[i] && lis[j] + 1 > v) v = lis[j] + 1;
      lis[i] = v;
      if (v > best) best = v;
    }
    t[code] = 2 * (k - best);
  }
  lcTables[n] = t;
  return t;
}

// IDA* on labels (label L belongs on square L-1) with f = g + w·h. With
// w = 1 the answer is the proven shortest; with w > 1 it is at most w times
// the shortest and usually found far faster. Children over the bound are
// priced in the parent and never entered, which saves most of the calls, and
// each line's conflict count comes from a table keyed by the line's code, so
// a move costs a few additions.
// Returns an array of direction indices, or null when the budget runs out.
function idaMdlc(start, n, meter, weight) {
  const N = n * n;
  const w = weight || 1;
  const mv = moveTable(n);
  const S = mdlcSetup(n);
  const gr = S.gr;
  const gc = S.gc;
  const dist = S.dist;
  const LCT = lcTable(n);
  const pw = new Int32Array(n);
  pw[0] = 1;
  for (let i = 1; i < n; i++) pw[i] = pw[i - 1] * (n + 1);
  const b = Int16Array.from(start);
  const rowCode = new Int32Array(n);
  const colCode = new Int32Array(n);
  const colOf = new Int8Array(N);
  const rowOf = new Int8Array(N);
  for (let c = 0; c < N; c++) {
    rowOf[c] = c / n | 0;
    colOf[c] = c % n;
  }
  let blank = 0;
  let h0 = 0;
  for (let c = 0; c < N; c++) {
    const L = b[c];
    if (!L) {
      blank = c;
      continue;
    }
    h0 += dist[L * N + c];
    if (gr[L] === rowOf[c]) rowCode[rowOf[c]] += (gc[L] + 1) * pw[colOf[c]];
    if (gc[L] === colOf[c]) colCode[colOf[c]] += (gr[L] + 1) * pw[rowOf[c]];
  }
  for (let i = 0; i < n; i++) h0 += LCT[rowCode[i]] + LCT[colCode[i]];
  if (h0 === 0) return [];
  const MAXD = 4000;
  const path = new Int8Array(MAXD + 1);
  let bound = w * h0;
  let found = -1;
  let nodes = meter.nodes;

  // Returns -1 when solved, else the smallest f seen beyond the bound.
  function dfs(bl, g, h, prev) {
    if (h === 0) {
      found = g;
      return -1;
    }
    if ((++nodes & 65535) === 0) {
      meter.nodes = nodes;
      if (meter.check(bound)) return Infinity;
    }
    if (g >= MAXD) return Infinity;
    const g1 = g + 1;
    let min = Infinity;
    for (let d = 0; d < 4; d++) {
      if (d === (prev ^ 1)) continue;
      const t = mv[bl * 4 + d];
      if (t < 0) continue;
      const L = b[t];
      let nh = h + dist[L * N + bl] - dist[L * N + t];
      // Moving along a row keeps the row's order but changes the column the
      // tile is in, and vice versa, so at most one conflict count changes;
      // the codes of the lines the tile belongs to are kept up to date.
      let r1 = -1;
      let r1old = 0;
      let c1 = -1;
      let c1old = 0;
      if (d >= 2) {
        const row = rowOf[t];
        if (gr[L] === row) {
          r1 = row;
          r1old = rowCode[row];
          rowCode[row] = r1old + (gc[L] + 1) * (pw[colOf[bl]] - pw[colOf[t]]);
        }
        const c = gc[L];
        if (c === colOf[t]) {
          c1 = c;
          c1old = colCode[c];
          const nc = c1old - (gr[L] + 1) * pw[row];
          colCode[c] = nc;
          nh += LCT[nc] - LCT[c1old];
        } else if (c === colOf[bl]) {
          c1 = c;
          c1old = colCode[c];
          const nc = c1old + (gr[L] + 1) * pw[row];
          colCode[c] = nc;
          nh += LCT[nc] - LCT[c1old];
        }
      } else {
        const col = colOf[t];
        if (gc[L] === col) {
          c1 = col;
          c1old = colCode[col];
          colCode[col] = c1old + (gr[L] + 1) * (pw[rowOf[bl]] - pw[rowOf[t]]);
        }
        const r = gr[L];
        if (r === rowOf[t]) {
          r1 = r;
          r1old = rowCode[r];
          const nc = r1old - (gc[L] + 1) * pw[col];
          rowCode[r] = nc;
          nh += LCT[nc] - LCT[r1old];
        } else if (r === rowOf[bl]) {
          r1 = r;
          r1old = rowCode[r];
          const nc = r1old + (gc[L] + 1) * pw[col];
          rowCode[r] = nc;
          nh += LCT[nc] - LCT[r1old];
        }
      }
      const f = g1 + w * nh;
      let got = f;
      if (f <= bound) {
        b[bl] = L;
        b[t] = 0;
        path[g] = d;
        got = dfs(t, g1, nh, d);
        if (got === -1) return -1;
        b[t] = L;
        b[bl] = 0;
      }
      if (r1 >= 0) rowCode[r1] = r1old;
      if (c1 >= 0) colCode[c1] = c1old;
      if (meter.stopped) return Infinity;
      if (got < min) min = got;
    }
    return min;
  }
  for (;;) {
    const got = dfs(blank, 0, h0, -9);
    meter.nodes = nodes;
    if (got === -1) return Array.from(path.subarray(0, found));
    if (meter.stopped || got === Infinity) return null;
    bound = got;
  }
}

// ---------------------------------------------------------------------
// 4x4: additive disjoint pattern databases
// ---------------------------------------------------------------------
//
// Each table covers five tiles and stores, for every placement of them, the
// fewest moves *of those tiles* needed to bring all five home, with the gap
// free to wander at no cost. The three tables share no tile and every move
// moves one tile, so their sum never overestimates. They are indexed directly
// by the five 4-bit positions (2^20 entries, a megabyte each).
//
// Built by breadth-first search backwards from the goal. The gap only matters
// through which empty region it is in, so a state is (five positions, the
// region's lowest square): free moves inside a region collapse away and every
// remaining step costs 1, which keeps it a plain BFS.

// Cells 0-14 of a gap-last 4x4, split into three compact groups of five that
// are not mirror images of each other, so the mirrored lookup adds strength.
const PDB_PARTITION = [[0, 1, 2, 3, 7], [4, 5, 6, 8, 9], [10, 11, 12, 13, 14]];

// A 4x4 empty-square mask (bit = cell) spread one step in every direction.
function spreadMask(m) {
  return ((m & 0xEEEE) >>> 1 | (m & 0x7777) << 1 | m >>> 4 | m << 4) & 0xFFFF;
}
let REGION_REP = null;
let REGION_MASK = null;
// For every set of empty squares and every empty square in it: the square's
// connected region (as a mask) and that region's lowest square.
function regionTables() {
  if (REGION_REP) return;
  const rep = new Uint8Array(1 << 20);
  const mask = new Uint16Array(1 << 20);
  for (let free = 1; free < 65536; free++) {
    let left = free;
    while (left) {
      let m = left & -left;
      for (;;) {
        const nm = m | spreadMask(m) & free;
        if (nm === m) break;
        m = nm;
      }
      const low = 31 - Math.clz32(m & -m);
      left &= ~m;
      let mm = m;
      while (mm) {
        const bit = mm & -mm;
        const c = 31 - Math.clz32(bit);
        rep[free << 4 | c] = low;
        mask[free << 4 | c] = m;
        mm &= ~bit;
      }
    }
  }
  REGION_REP = rep;
  REGION_MASK = mask;
}
const NB4 = function () {
  const start = new Int32Array(17);
  const list = [];
  for (let c = 0; c < 16; c++) {
    start[c] = list.length;
    const r = c >> 2;
    const k = c & 3;
    if (r > 0) list.push(c - 4);
    if (r < 3) list.push(c + 4);
    if (k > 0) list.push(c - 1);
    if (k < 3) list.push(c + 1);
  }
  start[16] = list.length;
  return {
    start,
    list: Int32Array.from(list)
  };
}();

// One table: cells are the goal squares of its tiles, gap the goal's gap.
// onStates(count) reports how many states have been expanded so far.
function buildPatternTable(cells, gap, onStates) {
  regionTables();
  const k = cells.length;
  const size = 1 << 4 * k;
  const table = new Uint8Array(size).fill(255);
  // seen[idx] has bit r set once (idx, region r) has been queued.
  const seen = new Uint16Array(size);
  let cap = 1 << 20;
  let q = new Uint32Array(cap);
  let head = 0;
  let tail = 0;
  let idx0 = 0;
  let occ0 = 0;
  for (let i = 0; i < k; i++) {
    idx0 |= cells[i] << 4 * i;
    occ0 |= 1 << cells[i];
  }
  const free0 = ~occ0 & 0xFFFF;
  const rep0 = REGION_REP[free0 << 4 | gap];
  table[idx0] = 0;
  seen[idx0] = 1 << rep0;
  q[tail++] = (idx0 | rep0 << 24) >>> 0;
  let depth = 0;
  let levelEnd = tail;
  const pos = new Int32Array(k);
  const nbStart = NB4.start;
  const nbList = NB4.list;
  while (head < tail) {
    if (head === levelEnd) {
      depth++;
      levelEnd = tail;
    }
    if (onStates && (head & 65535) === 0) onStates(head);
    const st = q[head++];
    const idx = st & 0xFFFFFF;
    const rep = st >>> 24;
    let occ = 0;
    for (let i = 0; i < k; i++) {
      const p = idx >>> 4 * i & 15;
      pos[i] = p;
      occ |= 1 << p;
    }
    const free = ~occ & 0xFFFF;
    const region = REGION_MASK[free << 4 | rep];
    const d1 = depth + 1;
    for (let i = 0; i < k; i++) {
      const p = pos[i];
      const end = nbStart[p + 1];
      for (let j = nbStart[p]; j < end; j++) {
        const t = nbList[j];
        if (!(region & 1 << t)) continue;
        const nidx = idx + (t - p << 4 * i);
        const nfree = free & ~(1 << t) | 1 << p;
        const nrep = REGION_REP[nfree << 4 | p];
        const bit = 1 << nrep;
        const sv = seen[nidx];
        if (sv & bit) continue;
        seen[nidx] = sv | bit;
        if (sv === 0) table[nidx] = d1;
        if (tail === cap) {
          const nq = new Uint32Array(cap * 2);
          nq.set(q);
          q = nq;
          cap *= 2;
        }
        q[tail++] = (nidx | nrep << 24) >>> 0;
      }
    }
  }
  return table;
}

// The tables for one goal gap square (after turning, 15, 14 or 10 in practice;
// gap-last and gap-first share the gap-15 set). Built once per session.
const patternSets = {};
// States each 5-tile table expands for a corner gap; only used for progress.
const PDB_STATES_EACH = 874080;

// The groups for a gap square: the fixed split with the gap's cell swapped
// for cell 15.
function partitionFor(gap) {
  return PDB_PARTITION.map(g => g.map(c => c === gap ? 15 : c));
}

// A mirror of the 4x4 that keeps the gap square fixed, as a cell map, or null.
function mirrorFor(gap) {
  const r = gap >> 2;
  const c = gap & 3;
  const map = new Int8Array(16);
  if (r === c) {
    for (let i = 0; i < 16; i++) map[i] = (i & 3) << 2 | i >> 2;
    return map;
  }
  if (r + c === 3) {
    for (let i = 0; i < 16; i++) map[i] = 3 - (i & 3) << 2 | 3 - (i >> 2);
    return map;
  }
  return null;
}
function patternSet(gap, onProgress) {
  if (patternSets[gap]) return patternSets[gap];
  const groups = partitionFor(gap);
  // All three tables in one array, a megabyte apart.
  const flat = new Uint8Array(3 << 20);
  for (let gi = 0; gi < groups.length; gi++) {
    const report = onProgress ? count => onProgress({
      phase: "tables",
      fraction: Math.min(0.999, (gi + Math.min(1, count / PDB_STATES_EACH)) / groups.length)
    }) : null;
    flat.set(buildPatternTable(groups[gi], gap, report), gi << 20);
  }
  // Per label: which table, and the bit offset of its position in the index.
  const group = new Int8Array(17);
  const shift = new Int8Array(17);
  groups.forEach((cells, gi) => cells.forEach((c, j) => {
    group[c + 1] = gi;
    shift[c + 1] = 4 * j;
  }));
  const mirror = mirrorFor(gap);
  // Mirrored: the tile belonging on square c plays the part of the tile that
  // belongs on mirror[c], standing on the mirrored square.
  const mGroup = new Int8Array(17);
  const mShift = new Int8Array(17);
  if (mirror) {
    for (let c = 0; c < 16; c++) {
      if (c === gap) continue;
      const L2 = mirror[c] + 1;
      mGroup[c + 1] = group[L2];
      mShift[c + 1] = shift[L2];
    }
  }
  const set = {
    gap,
    flat,
    group,
    shift,
    mirror,
    mGroup,
    mShift
  };
  patternSets[gap] = set;
  return set;
}

// IDA* on a 4x4 of labels with the pattern-database heuristic: the larger of
// the direct and mirrored sums. w = 1 gives the proven shortest answer.
// Each table value in use is cached per group, and children over the bound
// are priced in the parent and never entered.
// Returns direction indices, or null when the budget runs out.
function idaPattern(start, set, meter, weight) {
  const w = weight || 1;
  const mv = moveTable(4);
  const F = set.flat;
  const useMirror = !!set.mirror;
  const mirror = set.mirror || new Int8Array(16);
  const gSlot = new Int32Array(17);
  const gSh = new Int32Array(17);
  const mSlot = new Int32Array(17);
  const mSh = new Int32Array(17);
  for (let L = 1; L < 17; L++) {
    gSlot[L] = set.group[L];
    gSh[L] = set.shift[L];
    mSlot[L] = 3 + set.mGroup[L];
    mSh[L] = set.mShift[L];
  }
  const b = Int8Array.from(start);
  // Slots 0-2 direct, 3-5 mirrored; each holds an index into the flat table
  // (table number << 20 | positions) and the value found there.
  const ix = new Int32Array(6);
  const hv = new Int32Array(6);
  for (let i = 0; i < 6; i++) ix[i] = i % 3 << 20;
  let blank = 0;
  for (let c = 0; c < 16; c++) {
    const L = b[c];
    if (!L) {
      blank = c;
      continue;
    }
    ix[gSlot[L]] += c << gSh[L];
    if (useMirror) ix[mSlot[L]] += mirror[c] << mSh[L];
  }
  for (let i = 0; i < 6; i++) hv[i] = F[ix[i]];
  const h1 = hv[0] + hv[1] + hv[2];
  const h2 = useMirror ? hv[3] + hv[4] + hv[5] : 0;
  if (h1 === 0) return [];
  const path = new Int8Array(256);
  let bound = w * (h1 > h2 ? h1 : h2);
  let found = -1;
  let nodes = meter.nodes;

  // Returns -1 when solved, else the smallest f seen beyond the bound.
  function dfs(bl, g, h1, h2, prev) {
    if (h1 === 0) {
      found = g;
      return -1;
    }
    if ((++nodes & 65535) === 0) {
      meter.nodes = nodes;
      if (meter.check(bound)) return Infinity;
    }
    if (g >= 250) return Infinity;
    const g1 = g + 1;
    let min = Infinity;
    for (let d = 0; d < 4; d++) {
      if (d === (prev ^ 1)) continue;
      const t = mv[bl * 4 + d];
      if (t < 0) continue;
      const L = b[t];
      const gi = gSlot[L];
      const o = ix[gi];
      const ni = o + (bl - t << gSh[L]);
      const ov = hv[gi];
      const nv = F[ni];
      const nh1 = h1 - ov + nv;
      let nh2 = 0;
      let mi = 0;
      let mo = 0;
      let mn = 0;
      let mov = 0;
      let mnv = 0;
      if (useMirror) {
        mi = mSlot[L];
        mo = ix[mi];
        mn = mo + (mirror[bl] - mirror[t] << mSh[L]);
        mov = hv[mi];
        mnv = F[mn];
        nh2 = h2 - mov + mnv;
      }
      const f = g1 + w * (nh1 > nh2 ? nh1 : nh2);
      if (f > bound) {
        if (f < min) min = f;
        continue;
      }
      ix[gi] = ni;
      hv[gi] = nv;
      if (useMirror) {
        ix[mi] = mn;
        hv[mi] = mnv;
      }
      b[bl] = L;
      b[t] = 0;
      path[g] = d;
      const got = dfs(t, g1, nh1, nh2, d);
      if (got === -1) return -1;
      b[t] = L;
      b[bl] = 0;
      ix[gi] = o;
      hv[gi] = ov;
      if (useMirror) {
        ix[mi] = mo;
        hv[mi] = mov;
      }
      if (meter.stopped) return Infinity;
      if (got < min) min = got;
    }
    return min;
  }
  for (;;) {
    const got = dfs(blank, 0, h1, h2, -9);
    meter.nodes = nodes;
    if (got === -1) return Array.from(path.subarray(0, found));
    if (meter.stopped || got === Infinity) return null;
    bound = got;
    if (meter.onProgress) meter.onProgress({
      phase: meter.phase,
      depth: bound,
      nodes,
      fraction: nodes / meter.cap
    });
  }
}

// ---------------------------------------------------------------------
// reducing a big board to a 4x4, line by line
// ---------------------------------------------------------------------
//
// Works on labels with the gap-last goal (label k on square k-1, gap on the
// last square). The top row, then the left column, of what is left gets
// fixed in place and locked, round after round, until a 4x4 (or, with no
// tables at hand, a 2x3) remains in the bottom-right corner.

// Scratch buffers for the exact BFS placements, shared across calls so a
// 10x10 does not allocate millions of entries for every tile pair. A stamp
// per entry replaces clearing: an entry counts as seen only if it carries the
// current stamp.
const bfsScratch = {
  size: 0,
  stamp: null,
  prev: null,
  dir: null,
  queue: null,
  epoch: 0
};
function scratchFor(size) {
  const s = bfsScratch;
  if (s.size < size) {
    s.size = size;
    s.stamp = new Uint32Array(size);
    s.prev = new Int32Array(size);
    s.dir = new Uint8Array(size);
    s.queue = new Int32Array(size);
    s.epoch = 0;
  }
  s.epoch++;
  if (s.epoch >= 0xFFFFFFF0) {
    s.stamp.fill(0);
    s.epoch = 1;
  }
  return s;
}
function makeReducer(start, n) {
  const N = n * n;
  const mv = moveTable(n);
  const R = {
    n,
    board: Int16Array.from(start),
    blank: start.indexOf(0),
    moves: [],
    locked: new Uint8Array(N),
    r0: 0,
    c0: 0
  };
  R.step = function (d) {
    const t = mv[R.blank * 4 + d];
    if (t < 0 || R.locked[t]) return false;
    R.board[R.blank] = R.board[t];
    R.board[t] = 0;
    R.blank = t;
    R.moves.push(d);
    return true;
  };
  R.apply = function (dirs) {
    for (let i = 0; i < dirs.length; i++) if (!R.step(dirs[i])) return false;
    return true;
  };
  R.find = function (L) {
    for (let c = 0; c < N; c++) if (R.board[c] === L) return c;
    return -1;
  };

  // Exact BFS over (tile square, gap square): the fewest moves that bring
  // one tile home without touching a locked square.
  R.placeOne = function (L, target) {
    const tile = R.find(L);
    if (tile === target) return true;
    const S = scratchFor(N * N);
    const ep = S.epoch;
    const from = tile * N + R.blank;
    S.stamp[from] = ep;
    S.queue[0] = from;
    let qt = 1;
    let goal = -1;
    for (let qi = 0; qi < qt && goal < 0; qi++) {
      const st = S.queue[qi];
      const tp = st / N | 0;
      const bp = st - tp * N;
      for (let d = 0; d < 4; d++) {
        const nb = mv[bp * 4 + d];
        if (nb < 0 || R.locked[nb]) continue;
        const ntp = nb === tp ? bp : tp;
        const ns = ntp * N + nb;
        if (S.stamp[ns] === ep) continue;
        S.stamp[ns] = ep;
        S.prev[ns] = st;
        S.dir[ns] = d;
        if (ntp === target) {
          goal = ns;
          break;
        }
        S.queue[qt++] = ns;
      }
    }
    if (goal < 0) return false;
    const dirs = [];
    for (let cur = goal; cur !== from; cur = S.prev[cur]) dirs.push(S.dir[cur]);
    dirs.reverse();
    return R.apply(dirs);
  };

  // The same for the two tiles that end a line, placed together because
  // locking the first alone can trap the second.
  R.placePair = function (La, Lb, ta, tb) {
    const pa = R.find(La);
    const pb = R.find(Lb);
    if (pa === ta && pb === tb) return true;
    const S = scratchFor(N * N * N);
    const ep = S.epoch;
    const from = (pa * N + pb) * N + R.blank;
    S.stamp[from] = ep;
    S.queue[0] = from;
    let qt = 1;
    let goal = -1;
    for (let qi = 0; qi < qt && goal < 0; qi++) {
      const st = S.queue[qi];
      const bp = st % N;
      const rest = (st - bp) / N;
      const bPos = rest % N;
      const aPos = (rest - bPos) / N;
      for (let d = 0; d < 4; d++) {
        const nb = mv[bp * 4 + d];
        if (nb < 0 || R.locked[nb]) continue;
        const na = nb === aPos ? bp : aPos;
        const nbb = nb === bPos ? bp : bPos;
        const ns = (na * N + nbb) * N + nb;
        if (S.stamp[ns] === ep) continue;
        S.stamp[ns] = ep;
        S.prev[ns] = st;
        S.dir[ns] = d;
        if (na === ta && nbb === tb) {
          goal = ns;
          break;
        }
        S.queue[qt++] = ns;
      }
    }
    if (goal < 0) return false;
    const dirs = [];
    for (let cur = goal; cur !== from; cur = S.prev[cur]) dirs.push(S.dir[cur]);
    dirs.reverse();
    return R.apply(dirs);
  };

  // The cells of the next line to fix: the top row of what is left when
  // isRow, else its left column.
  R.lineCells = function (isRow) {
    const out = [];
    if (isRow) for (let c = R.c0; c < n; c++) out.push(R.r0 * n + c);else for (let r = R.r0; r < n; r++) out.push(r * n + R.c0);
    return out;
  };

  // Tile by tile with the exact small BFS; the last two cells as a pair.
  R.stagedLine = function (cells, from) {
    const m = cells.length;
    for (let i = from || 0; i < m - 2; i++) {
      if (!R.placeOne(cells[i] + 1, cells[i])) return false;
      R.locked[cells[i]] = 1;
    }
    const a = cells[m - 2];
    const b = cells[m - 1];
    if (!R.placePair(a + 1, b + 1, a, b)) return false;
    R.locked[a] = 1;
    R.locked[b] = 1;
    return true;
  };

  // Brute force whatever rectangle is left (2x3 at most for the staged
  // solver working all the way down).
  R.finishSmall = function () {
    const cells = [];
    for (let r = R.r0; r < n; r++) for (let c = R.c0; c < n; c++) cells.push(r * n + c);
    if (cells.length > 9) return false;
    const slot = new Map();
    for (let i = 0; i < cells.length; i++) slot.set(cells[i], i);
    const target = cells.map(cell => cell === N - 1 ? 0 : cell + 1).join(",");
    const startVals = cells.map(cell => R.board[cell]);
    if (startVals.join(",") === target) return true;
    const seen = new Map();
    seen.set(startVals.join(","), null);
    let queue = [startVals];
    let found = null;
    while (queue.length && !found) {
      const next = [];
      for (let qi = 0; qi < queue.length && !found; qi++) {
        const vals = queue[qi];
        const key = vals.join(",");
        const hole = cells[vals.indexOf(0)];
        for (let d = 0; d < 4; d++) {
          const nb = mv[hole * 4 + d];
          if (nb < 0 || !slot.has(nb)) continue;
          const nv = vals.slice();
          const a = slot.get(hole);
          const b = slot.get(nb);
          nv[a] = nv[b];
          nv[b] = 0;
          const nk = nv.join(",");
          if (seen.has(nk)) continue;
          seen.set(nk, {
            from: key,
            dir: d
          });
          if (nk === target) {
            found = nk;
            break;
          }
          next.push(nv);
        }
      }
      queue = next;
    }
    if (!found) return false;
    const dirs = [];
    let cur = found;
    while (seen.get(cur)) {
      dirs.push(seen.get(cur).dir);
      cur = seen.get(cur).from;
    }
    dirs.reverse();
    return R.apply(dirs);
  };
  return R;
}

// Label goal test for the gap-last goal.
function labelsSolved(b) {
  const N = b.length;
  for (let i = 0; i < N - 1; i++) if (b[i] !== i + 1) return false;
  return b[N - 1] === 0;
}

// Exact cost of bringing one tile (placeTable1) or two tiles (placeTable2)
// home with every other tile ignored and the locked squares walled off: a
// breadth-first search out from every finished position. Entries are
// indexed [tile][gap] and [tileA][tileB][gap]; 255 = impossible.
function placeTable1(n, locked, home) {
  const N = n * n;
  const mv = moveTable(n);
  const t = new Uint8Array(N * N).fill(255);
  const q = new Int32Array(N * N);
  let qt = 0;
  for (let bl = 0; bl < N; bl++) {
    if (bl === home || locked[bl]) continue;
    t[home * N + bl] = 0;
    q[qt++] = home * N + bl;
  }
  for (let qi = 0; qi < qt; qi++) {
    const st = q[qi];
    const tp = st / N | 0;
    const bp = st - tp * N;
    const d1 = t[st] + 1;
    for (let d = 0; d < 4; d++) {
      const nb = mv[bp * 4 + d];
      if (nb < 0 || locked[nb]) continue;
      const ns = (nb === tp ? bp : tp) * N + nb;
      if (t[ns] !== 255) continue;
      t[ns] = d1;
      q[qt++] = ns;
    }
  }
  return t;
}
function placeTable2(n, locked, ha, hb) {
  const N = n * n;
  const mv = moveTable(n);
  const t = new Uint8Array(N * N * N).fill(255);
  const q = new Int32Array(N * N * N);
  let qt = 0;
  for (let bl = 0; bl < N; bl++) {
    if (bl === ha || bl === hb || locked[bl]) continue;
    const s = (ha * N + hb) * N + bl;
    t[s] = 0;
    q[qt++] = s;
  }
  for (let qi = 0; qi < qt; qi++) {
    const st = q[qi];
    const bp = st % N;
    const rest = (st - bp) / N;
    const pb = rest % N;
    const pa = (rest - pb) / N;
    const v = t[st];
    const d1 = v === 254 ? 254 : v + 1;
    for (let d = 0; d < 4; d++) {
      const nb = mv[bp * 4 + d];
      if (nb < 0 || locked[nb]) continue;
      const na = nb === pa ? bp : pa;
      const nbb = nb === pb ? bp : pb;
      const ns = (na * N + nbb) * N + nb;
      if (t[ns] !== 255) continue;
      t[ns] = d1;
      q[qt++] = ns;
    }
  }
  return t;
}

// IDA* towards a partial goal: every label marked in want must end home;
// the rest may end anywhere, and locked squares are never entered. The
// estimate is the largest of: Manhattan distance plus linear conflict over
// the wanted labels plus the gap's walk to the nearest one out of place; the
// exact one-tile cost of each wanted label; and the exact two-tile cost of
// each pair listed in pairs. f = g + w·h; the answer is not claimed optimal.
function idaPartial(start, n, want, locked, meter, weight, pairs) {
  const N = n * n;
  const w = weight || 1;
  const mv = moveTable(n);
  const S = mdlcSetup(n);
  const gr = S.gr;
  const gc = S.gc;
  const dist = S.dist;
  const b = Int16Array.from(start);
  const buf = new Int8Array(n);
  const lis = new Int8Array(n);
  const rowLC = new Int8Array(n);
  const colLC = new Int8Array(n);
  const colOf = new Int8Array(N);
  const rowOf = new Int8Array(N);
  for (let c = 0; c < N; c++) {
    rowOf[c] = c / n | 0;
    colOf[c] = c % n;
  }
  // Only wanted labels count, so hide the others from the conflict counter.
  const ggr = new Int8Array(N + 1).fill(-1);
  const ggc = new Int8Array(N + 1).fill(-1);
  const wl = [];
  for (let L = 1; L <= N; L++) if (want[L]) {
    ggr[L] = gr[L];
    ggc[L] = gc[L];
    wl.push(L);
  }
  const nw = wl.length;
  const where = new Int16Array(N + 1);
  for (let c = 0; c < N; c++) where[b[c]] = c;
  const t1 = wl.map(L => placeTable1(n, locked, L - 1));
  const pl = pairs || [];
  const t2 = pl.map(p => placeTable2(n, locked, p[0] - 1, p[1] - 1));
  let blank = 0;
  let md = 0;
  for (let c = 0; c < N; c++) {
    if (!b[c]) blank = c;else if (want[b[c]]) md += dist[b[c] * N + c];
  }
  let lc = 0;
  for (let i = 0; i < n; i++) {
    rowLC[i] = lineConflict(b, n, i, true, ggr, ggc, buf, lis);
    colLC[i] = lineConflict(b, n, i, false, ggr, ggc, buf, lis);
    lc += rowLC[i] + colLC[i];
  }
  if (md === 0) return [];
  const estimate = (bl, md, lc) => {
    const br = rowOf[bl];
    const bc = colOf[bl];
    let near = 1000;
    let best = 0;
    for (let i = 0; i < nw; i++) {
      const L = wl[i];
      const c = where[L];
      const v = t1[i][c * N + bl];
      if (v > best) best = v;
      if (c === L - 1) continue;
      const d = Math.abs(rowOf[c] - br) + Math.abs(colOf[c] - bc);
      if (d < near) near = d;
    }
    for (let j = 0; j < pl.length; j++) {
      const v = t2[j][(where[pl[j][0]] * N + where[pl[j][1]]) * N + bl];
      if (v > best) best = v;
    }
    const base = md + lc + (near === 1000 ? 0 : near - 1);
    return base > best ? base : best;
  };
  const MAXD = 8000;
  const path = new Int16Array(MAXD + 1);
  let found = -1;
  let nodes = meter.nodes;
  let bound = w * estimate(blank, md, lc);
  function dfs(bl, g, md, lc, prev) {
    if (md === 0) {
      found = g;
      return -1;
    }
    if ((++nodes & 65535) === 0) {
      meter.nodes = nodes;
      if (meter.check(bound)) return Infinity;
    }
    if (g >= MAXD) return Infinity;
    const g1 = g + 1;
    let min = Infinity;
    for (let d = 0; d < 4; d++) {
      if (d === (prev ^ 1)) continue;
      const t = mv[bl * 4 + d];
      if (t < 0 || locked[t]) continue;
      const L = b[t];
      const wanted = want[L];
      const nmd = wanted ? md + dist[L * N + bl] - dist[L * N + t] : md;
      b[bl] = L;
      b[t] = 0;
      where[L] = bl;
      let line = -1;
      let oldLC = 0;
      let nlc = lc;
      if (wanted) {
        if (d >= 2) {
          const c = gc[L];
          if (c === colOf[bl] || c === colOf[t]) {
            line = c;
            oldLC = colLC[c];
            const v = lineConflict(b, n, c, false, ggr, ggc, buf, lis);
            colLC[c] = v;
            nlc += v - oldLC;
          }
        } else {
          const r = gr[L];
          if (r === rowOf[bl] || r === rowOf[t]) {
            line = n + r;
            oldLC = rowLC[r];
            const v = lineConflict(b, n, r, true, ggr, ggc, buf, lis);
            rowLC[r] = v;
            nlc += v - oldLC;
          }
        }
      }
      const f = g1 + w * (nmd === 0 ? 0 : estimate(t, nmd, nlc));
      let got = f;
      if (f <= bound) {
        path[g] = d;
        got = dfs(t, g1, nmd, nlc, d);
        if (got === -1) return -1;
      }
      b[t] = L;
      b[bl] = 0;
      where[L] = t;
      if (line >= n) rowLC[line - n] = oldLC;else if (line >= 0) colLC[line] = oldLC;
      if (meter.stopped) return Infinity;
      if (got < min) min = got;
    }
    return min;
  }
  for (;;) {
    const got = dfs(blank, 0, md, lc, -9);
    meter.nodes = nodes;
    if (got === -1) return Array.from(path.subarray(0, found));
    if (meter.stopped || got === Infinity) return null;
    bound = got;
  }
}

// ---------------------------------------------------------------------
// budgets and the one entry point
// ---------------------------------------------------------------------

// Every budget is a node count, so the same board gets the same answer on
// every device. In a worker the page stays responsive however long a search
// runs, so the exact 4x4 budget covers every position: the hardest known
// (80 moves) take about 2.2 billion nodes. The clock is a safety net only.
const BUDGETS = {
  worker: {
    tables: true,
    exact2: 1000000,
    exact3: 50000000,
    exact4: 4000000000,
    // 5x5: weighted IDA* over the whole board. Each entry is [weight, node
    // cap, transposed]: the same search on the mirrored board can cost very
    // different amounts, so each weight gets a short try both ways round.
    weighted5: [[1.4, 3000000, false], [1.4, 3000000, true], [1.5, 4000000, false], [1.5, 4000000, true], [1.5, 12000000, false], [2, 6000000, false]],
    weighted4: [],
    // Each partial-goal search while clearing the outer ring of a 6x6.
    chunk: 400000,
    // The 5x5 left inside a 6x6 gets shorter tries.
    weighted5inner: [[1.5, 2000000, false], [1.5, 2000000, true], [2, 3000000, false]],
    // Outer rings tried per 6x6, and how many of the most promising are
    // carried through to a finished answer.
    ringKeep: 2,
    // The 4x4 left at the end of a bigger board: exact, then w = 1.5.
    corner: 40000000,
    cornerWeighted: 20000000,
    ms: 600000
  },
  // No worker: the search shares the page's thread, so it gets a fraction,
  // and the 4x4 tables (about a second to build) are skipped.
  main: {
    tables: false,
    exact2: 1000000,
    exact3: 3000000,
    exact4: 0,
    weighted5: [[2, 600000, false]],
    weighted5inner: [[2, 300000, false]],
    weighted4: [[1.5, 1000000, false], [2, 600000, false]],
    chunk: 60000,
    ringKeep: 1,
    corner: 0,
    cornerWeighted: 0,
    ms: 5000
  }
};
const toDirs = idx => idx.map(d => DIRS[d]);

// The same board of gap-last labels mirrored in its main diagonal, as a
// board of gap-last labels again (the mirror keeps the gap's corner), and
// how its moves map back: up and left swap, as do down and right.
function transposeLabels(lab, n) {
  const out = new Array(n * n);
  for (let c = 0; c < n * n; c++) {
    const L = lab[c];
    const r = c / n | 0;
    const k = c % n;
    let v = 0;
    if (L) {
      const gr = (L - 1) / n | 0;
      const gc = (L - 1) % n;
      v = gc * n + gr + 1;
    }
    out[k * n + r] = v;
  }
  return out;
}
const TRANSPOSE_DIR = [2, 3, 0, 1];
const transposeDirs = dirs => dirs.map(d => TRANSPOSE_DIR[d]);

// Ways to split a line of m cells into successive partial goals: each search
// adds that many cells, and the line's earlier cells stay in the goal (not
// locked), so the search may shuffle them on the way.
const CHUNK_PLANS = [m => m <= 3 ? [m] : m === 4 ? [2, 2] : m === 5 ? [3, 2] : [3, 3], m => m <= 3 ? [m] : m === 4 ? [2, 2] : m === 5 ? [2, 3] : [2, 2, 2], m => m <= 3 ? [m] : m === 4 ? [4] : m === 5 ? [3, 2] : [4, 2]];

// The bottom-right k x k of an n x n board of gap-last labels, relabelled as
// a k x k board of its own (its goal is then gap-last too).
function cornerLabels(b, n, k) {
  const o = n - k;
  const sub = new Array(k * k);
  for (let r = 0; r < k; r++) {
    for (let c = 0; c < k; c++) {
      const L = b[(r + o) * n + c + o];
      if (!L) {
        sub[r * k + c] = 0;
        continue;
      }
      const gr = (L - 1) / n | 0;
      const gc = (L - 1) % n;
      sub[r * k + c] = (gr - o) * k + (gc - o) + 1;
    }
  }
  return sub;
}

// The staged solver all the way down: every line tile by tile, then the 2x3
// left over by brute force. Always finishes. Returns direction indices.
function stagedAll(lab, n) {
  const R = makeReducer(lab, n);
  for (;;) {
    if (n - R.r0 < 3 || n - R.c0 < 3) break;
    if (!R.stagedLine(R.lineCells(true), 0)) return null;
    R.r0++;
    if (n - R.r0 < 3 || n - R.c0 < 3) break;
    if (!R.stagedLine(R.lineCells(false), 0)) return null;
    R.c0++;
  }
  if (!R.finishSmall()) return null;
  return labelsSolved(R.board) ? R.moves : null;
}

// Fix the top row and left column of an n x n board of labels (n >= 5) and
// lock them. With a plan, each line is grown a few cells at a time by IDA*
// towards the partial goal; a search that runs out of budget hands its line
// to the staged placement. Returns the reducer (board and moves), or null.
function clearRing(lab, n, budget, ctx, plan) {
  const R = makeReducer(lab, n);
  const doLine = isRow => {
    const cells = R.lineCells(isRow);
    if (plan && budget.chunk > 0) {
      const want = new Uint8Array(n * n + 1);
      const parts = plan(cells.length);
      let placed = 0;
      for (let p = 0; p < parts.length; p++) {
        const upto = placed + parts[p];
        // The new cells, and every pair of them, get exact placement costs.
        const pairs = [];
        for (let i = placed; i < upto; i++) {
          want[cells[i] + 1] = 1;
          for (let j = placed; j < i; j++) pairs.push([cells[j] + 1, cells[i] + 1]);
        }
        const got = idaPartial(R.board, n, want, R.locked, makeMeter(budget.chunk, ctx, "ring"), 1, pairs);
        if (!got) return R.stagedLine(cells, 0);
        if (!R.apply(got)) return false;
        placed = upto;
      }
      for (let i = 0; i < cells.length; i++) R.locked[cells[i]] = 1;
      return true;
    }
    return R.stagedLine(cells, 0);
  };
  if (!doLine(true)) return null;
  R.r0++;
  if (!doLine(false)) return null;
  R.c0++;
  return R;
}

// The outer ring of a 6x6, tried both ways round and with each chunk plan.
// Candidates are ranked by their length plus a Manhattan-and-conflict guess
// at the 5x5 left, and the best few are finished; the shortest total wins.
function solveByRings(n, lab, budget, ctx) {
  const cands = [];
  for (let tr = 0; tr < 2; tr++) {
    const start = tr ? transposeLabels(lab, n) : lab;
    for (let p = 0; p < CHUNK_PLANS.length; p++) {
      if (ctx.onProgress) ctx.onProgress({
        phase: "ring",
        size: n,
        fraction: (tr * CHUNK_PLANS.length + p) / (2 * CHUNK_PLANS.length)
      });
      const R = clearRing(start, n, budget, ctx, CHUNK_PLANS[p]);
      if (!R) continue;
      const sub = cornerLabels(R.board, n, n - 1);
      cands.push({
        tr,
        R,
        sub,
        guess: R.moves.length + mdlcHeuristic(sub, n - 1)
      });
    }
  }
  cands.sort((a, b) => a.guess - b.guess || a.tr - b.tr);
  let best = null;
  for (let i = 0; i < cands.length && i < Math.max(1, budget.ringKeep); i++) {
    const c = cands[i];
    const rest = solveLabels(n - 1, c.sub, budget, ctx, false);
    if (!rest) continue;
    let dirs = c.R.moves.concat(rest.dirs);
    if (c.tr) dirs = transposeDirs(dirs);
    if (!best || dirs.length < best.length) best = dirs;
  }
  return best;
}

// Solves a board of gap-last labels. top is true for the board the user
// entered (only then can an answer be called optimal). Returns
// { dirs, optimal } or null.
function solveLabels(n, lab, budget, ctx, top) {
  if (labelsSolved(lab)) return {
    dirs: [],
    optimal: true
  };
  const report = p => {
    if (ctx.onProgress) ctx.onProgress(p);
  };
  if (n <= 3) {
    const got = idaMdlc(lab, n, makeMeter(n === 2 ? budget.exact2 : budget.exact3, ctx, "search"), 1);
    if (got) return {
      dirs: got,
      optimal: true
    };
  } else if (n === 4) {
    if (budget.tables) {
      const set = patternSet(15, ctx.onProgress);
      const got = idaPattern(lab, set, makeMeter(top ? budget.exact4 : budget.corner, ctx, top ? "search" : "corner"), 1);
      if (got) return {
        dirs: got,
        optimal: true
      };
      if (budget.cornerWeighted > 0) {
        const got2 = idaPattern(lab, set, makeMeter(budget.cornerWeighted, ctx, "weighted"), 1.5);
        if (got2) return {
          dirs: got2,
          optimal: false
        };
      }
    }
    for (const [w, cap] of budget.weighted4) {
      const got = idaMdlc(lab, 4, makeMeter(cap, ctx, "weighted"), w);
      if (got) return {
        dirs: got,
        optimal: false
      };
    }
  } else if (n === 5) {
    for (const [w, cap, tr] of top ? budget.weighted5 : budget.weighted5inner) {
      const got = idaMdlc(tr ? transposeLabels(lab, 5) : lab, 5, makeMeter(cap, ctx, "weighted"), w);
      if (got) return {
        dirs: tr ? transposeDirs(got) : got,
        optimal: false
      };
    }
    report({
      phase: "ring",
      size: n
    });
    const R = clearRing(lab, n, budget, ctx, CHUNK_PLANS[0]);
    if (R) {
      const rest = solveLabels(4, cornerLabels(R.board, n, 4), budget, ctx, false);
      if (rest) return {
        dirs: R.moves.concat(rest.dirs),
        optimal: false
      };
    }
  } else if (n === 6 && budget.chunk > 0) {
    const dirs = solveByRings(n, lab, budget, ctx);
    if (dirs) return {
      dirs,
      optimal: false
    };
  } else {
    // 7x7 and up: clear the outer ring with the staged placement, which is
    // where a big board's extra moves matter least, and recurse.
    report({
      phase: "ring",
      size: n
    });
    const R = clearRing(lab, n, budget, ctx, null);
    if (R) {
      const rest = solveLabels(n - 1, cornerLabels(R.board, n, n - 1), budget, ctx, false);
      if (rest) return {
        dirs: R.moves.concat(rest.dirs),
        optimal: false
      };
    }
  }
  report({
    phase: "staged",
    size: n
  });
  const staged = stagedAll(lab, n);
  return staged ? {
    dirs: staged,
    optimal: false
  } : null;
}

// Solves a board already turned so its goal's gap is as near the bottom-right
// corner as a symmetry allows. Returns { dirs, optimal } or null.
function solveTurned(n, board, goal, budget, ctx) {
  const N = n * n;
  const gap = goal.indexOf(0);
  // A proven-shortest answer is aimed straight at the goal, wherever its gap.
  if (n <= 3) {
    const got = idaMdlc(relabel(board, goal), n, makeMeter(n === 2 ? budget.exact2 : budget.exact3, ctx, "search"), 1);
    if (got) return {
      dirs: got,
      optimal: true
    };
  } else if (n === 4 && budget.tables && gap !== N - 1) {
    const set = patternSet(gap, ctx.onProgress);
    const got = idaPattern(relabel(board, goal), set, makeMeter(budget.exact4, ctx, "search"), 1);
    if (got) return {
      dirs: got,
      optimal: true
    };
  }
  if (gap === N - 1) return solveLabels(n, relabel(board, goal), budget, ctx, true);
  // Otherwise aim for the goal with its gap walked to the corner (down, then
  // right), and walk it back at the end.
  const walk = [];
  for (let i = gap / n | 0; i < n - 1; i++) walk.push(1);
  for (let i = gap % n; i < n - 1; i++) walk.push(3);
  const target = applyMoves(goal, toDirs(walk), n);
  const res = solveLabels(n, relabel(board, target), budget, ctx, false);
  if (!res) return null;
  const back = walk.slice().reverse().map(d => d ^ 1);
  return {
    dirs: res.dirs.concat(back),
    optimal: false
  };
}

// The one entry point the worker, the page and the tests all call.
// board and goal are arrays of values (0 = the gap). opts: { mainThread,
// onProgress, budget }. Returns { ok, moves, optimal, reason }.
function solveJob(n, board, goal, opts) {
  const o = opts || {};
  const budget = o.budget || (o.mainThread ? BUDGETS.main : BUDGETS.worker);
  const bad = validateBoard(board, n) || validateBoard(goal, n);
  if (bad) return {
    ok: false,
    moves: [],
    reason: bad
  };
  if (sameBoard(board, goal)) return {
    ok: true,
    moves: [],
    optimal: true
  };
  if (!isSolvable(board, goal, n)) return {
    ok: false,
    moves: [],
    unsolvable: true,
    reason: "unsolvable"
  };
  const s = bestSymmetry(goal.indexOf(0), n);
  const ctx = {
    onProgress: o.onProgress || null,
    deadline: Date.now() + budget.ms
  };
  const res = solveTurned(n, transformBoard(board, n, s), transformBoard(goal, n, s), budget, ctx);
  if (!res) return {
    ok: false,
    moves: [],
    reason: "no solution found"
  };
  let moves = untransformMoves(toDirs(res.dirs), s);
  if (!res.optimal) moves = trimMoves(moves);
  // Replayed like any other answer: no search is trusted without the check.
  if (!replaySolves(board, goal, moves, n)) return {
    ok: false,
    moves: [],
    reason: "internal check failed"
  };
  return {
    ok: true,
    moves,
    optimal: res.optimal
  };
}

// ---------------------------------------------------------------------
// moves as people read them
// ---------------------------------------------------------------------

// Moves are stored from the blank's side (U = the gap moves up) because that is
// what the search expands, and that is what the arrow shown says: the arrow
// points the way the gap goes. The tiles beside it slide the other way, into
// the space it leaves, so the gap moving up means the tile above slides down.
const GAP_ARROW = {
  U: "↑",
  D: "↓",
  L: "←",
  R: "→"
};
const GAP_WORD = {
  U: "up",
  D: "down",
  L: "left",
  R: "right"
};

// Consecutive moves in one direction slide a run of tiles the same way, one
// after another, so they are shown as one step: "7 8 3 →" (the gap walks
// right; 7, 8 then 3 each slide left into it).
function groupMoves(board, moves, n) {
  const groups = [];
  const mv = moveTable(n);
  const b = board.slice();
  let blank = b.indexOf(0);
  for (let i = 0; i < moves.length; i++) {
    const t = mv[blank * 4 + DIR_INDEX[moves[i]]];
    if (t < 0) break;
    const tile = b[t];
    b[blank] = tile;
    b[t] = 0;
    blank = t;
    const last = groups[groups.length - 1];
    if (last && last.dir === moves[i]) {
      last.tiles.push(tile);
      last.end = i + 1;
    } else {
      groups.push({
        dir: moves[i],
        tiles: [tile],
        start: i,
        end: i + 1
      });
    }
  }
  return groups;
}
function groupLabel(g) {
  return g.tiles.join(" ") + " " + GAP_ARROW[g.dir];
}

// " 12.4 million positions checked", or nothing while the count is small.
function countText(nodes) {
  if (!nodes || nodes < 100000) return "";
  const m = nodes / 1e6;
  const text = m >= 1000 ? (m / 1000).toFixed(2) + " billion" : m >= 10 ? Math.round(m) + " million" : m.toFixed(1) + " million";
  return " " + text + " positions checked";
}
function goalName(kind) {
  return kind === "first" ? "gap first" : kind === "custom" ? "custom" : "gap last";
}

// Why a position can never reach the goal, in plain words, for the popup that
// says so. Sliding is a transposition with the gap each time, and walking the
// gap home costs as many steps as it took to get away, so the parity of the
// permutation between a board and its goal never changes.
function unsolvableReason(n) {
  return "These tiles are an odd number of swaps away from the goal. Sliding tiles into the gap and bringing the gap back always rearranges them an even number of swaps at a time, so that one odd swap can never be undone: only half of all arrangements of a " + n + "×" + n + " can ever reach a given goal, and this one is in the other half. Swap any two tiles to fix it.";
}

// The text Copy Moves puts on the clipboard: a header naming the size, the
// goal and whether the answer is proven shortest, then the grouped steps.
function movesText(n, goal, moves, groups, optimal) {
  const N = n * n;
  const goalKind = goalKindOf(goal, n);
  const lines = [];
  let goalText = goalName(goalKind);
  if (goalKind === "last") goalText += " (1–" + (N - 1) + ", then the gap)";else if (goalKind === "first") goalText += " (the gap, then 1–" + (N - 1) + ")";
  lines.push("Slider Solver: " + n + "×" + n + ", goal " + goalText);
  if (goalKind === "custom") {
    for (let r = 0; r < n; r++) lines.push("  " + goal.slice(r * n, r * n + n).map(v => v === 0 ? "_" : String(v)).join(" "));
  }
  lines.push(moves.length + (moves.length === 1 ? " move" : " moves") + " in " + groups.length + (groups.length === 1 ? " step" : " steps") + ", " + (optimal ? "proven shortest" : "not proven shortest"));
  lines.push("Each step names the tiles that slide, in order, then an arrow for the way the gap moves; those tiles slide the opposite way, into it.");
  const per = 10;
  for (let i = 0; i < groups.length; i += per) {
    lines.push(groups.slice(i, i + per).map(groupLabel).join(",  "));
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------
// share links
// ---------------------------------------------------------------------

// Links carry {n, b, g, gb}: the size, the board as dot-separated values (0 for
// the gap) and the goal. g is "c" with the goal's own layout in gb; "l" and
// "f" are shorthands for the gap-last and gap-first arrangements, which the
// old Gap Last and Gap First buttons wrote and which a link still gets when
// the goal board happens to be one of them. Links older still have no g at
// all and load as gap last. Every form ends up as one goal board, so an old
// link describes exactly the puzzle it always did. Anything malformed is
// refused.
function parseShared(state) {
  if (!state || typeof state !== "object") return null;
  const n = Number(state.n);
  if (!Number.isInteger(n) || n < MIN_SIZE || n > MAX_SIZE || typeof state.b !== "string") return null;
  const readBoard = text => {
    if (typeof text !== "string") return null;
    const parts = text.split(".");
    if (parts.length !== n * n) return null;
    const b = parts.map(p => /^\d+$/.test(p) ? parseInt(p, 10) : -1);
    return validateBoard(b, n) ? null : b;
  };
  const board = readBoard(state.b);
  if (!board) return null;
  const g = state.g === undefined ? "l" : state.g;
  if (g === "l") return {
    n,
    board,
    goal: gapLastGoal(n)
  };
  if (g === "f") return {
    n,
    board,
    goal: gapFirstGoal(n)
  };
  if (g === "c") {
    const custom = readBoard(state.gb);
    return custom ? {
      n,
      board,
      goal: custom
    } : null;
  }
  return null;
}

// What a link (and the remembered puzzle) carries: the goal board, written
// the short way when it is one of the two familiar arrangements.
function shareState(n, board, goal) {
  const kind = goalKindOf(goal, n);
  if (kind === "custom") return {
    n,
    b: board.join("."),
    g: "c",
    gb: goal.join(".")
  };
  return {
    n,
    b: board.join("."),
    g: kind === "first" ? "f" : "l"
  };
}

// ---------------------------------------------------------------------
// the page
// ---------------------------------------------------------------------

const DRAG_SLOP = 4;
const GAP = 4;
const MAX_CELL = {
  2: 108,
  3: 88,
  4: 70,
  5: 58,
  6: 48
};
// Playback speeds, as the time between steps.
const SPEEDS = [{
  key: "slow",
  label: "Slow",
  ms: 800
}, {
  key: "normal",
  label: "Normal",
  ms: 400
}, {
  key: "fast",
  label: "Fast",
  ms: 200
}, {
  key: "vfast",
  label: "Very Fast",
  ms: 80
}];
const SPEED_STORE = "zen-slider-speed";
function readSpeed() {
  try {
    const v = window.localStorage.getItem(SPEED_STORE);
    if (SPEEDS.some(s => s.key === v)) return v;
  } catch (e) {/* storage blocked */}
  return "normal";
}
function tileStyle(size) {
  return {
    position: "absolute",
    width: size,
    height: size,
    boxSizing: "border-box",
    display: "grid",
    placeItems: "center",
    border: "1px solid var(--eW5)",
    background: "linear-gradient(180deg, var(--cOn1), var(--cOn2))",
    color: "var(--iX0a0a0b)",
    font: "700 " + Math.max(10, Math.round(size * 0.4)) + "px/1 " + Kit.fonts.mono,
    transition: "transform .17s cubic-bezier(.34,.9,.4,1), box-shadow .18s ease, filter .18s ease",
    pointerEvents: "none",
    willChange: "transform"
  };
}

// The picked square, on either board, is ringed in 3px of black with a thin
// light ring just outside it: black alone disappears against a dark tile, and
// the light ring alone disappears against a pale one, so the pair reads in
// both themes. The outline sits inside the square's own edge and the ring
// outside it, which is why both boards lift a picked square above its
// neighbours.
const PICK_OUTLINE = "3px solid #000000";
const PICK_RING = "0 0 0 2px rgba(255,255,255,.92), 0 0 0 5px rgba(0,0,0,.45)";

// The small board the goal is set on: click one square, then another, to
// swap them.
function GoalEditor({
  n,
  goal,
  onChange,
  disabled
}) {
  const fitRef = useRef(null);
  const [picked, setPicked] = useState(null);
  useEffect(() => {
    setPicked(null);
  }, [n]);
  const cell = Kit.useFitCellSize(fitRef, {
    count: n,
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
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(" + n + ", " + cell + "px)",
      gap: 3
    }
  }, goal.map((v, i) => /*#__PURE__*/React.createElement("button", {
    key: i,
    type: "button",
    onClick: () => click(i),
    disabled: disabled,
    "aria-label": (v === 0 ? "Goal gap" : "Goal tile " + v) + ", row " + (Math.floor(i / n) + 1) + ", column " + (i % n + 1),
    "aria-pressed": picked === i,
    "data-picked": picked === i ? "" : undefined,
    style: {
      position: "relative",
      zIndex: picked === i ? 3 : 1,
      width: cell,
      height: cell,
      padding: 0,
      boxSizing: "border-box",
      border: "1px solid " + (picked === i ? "#000000" : "var(--eN14)"),
      outline: picked === i ? PICK_OUTLINE : "none",
      outlineOffset: "-3px",
      boxShadow: picked === i ? PICK_RING : "none",
      background: picked === i ? "var(--bV122)" : v === 0 ? "var(--bDB72)" : "var(--bN05)",
      color: picked === i ? Kit.colors.violet : Kit.colors.ink,
      font: "700 " + Math.max(9, Math.round(cell * 0.38)) + "px/1 " + Kit.fonts.mono,
      cursor: disabled ? "default" : "pointer"
    }
  }, v === 0 ? "" : v)))));
}
function SliderPuzzleSolverTool() {
  // Follows the page theme: the accent maths in the kit is read at render.
  Kit.useTheme();
  const {
    colors,
    fonts
  } = Kit;
  const [n, setN] = useState(3);
  // The goal is one editable board, starting as the gap-last arrangement.
  const [goalBoard, setGoalBoard] = useState(() => gapLastGoal(3));
  const [board, setBoard] = useState(() => gapLastGoal(3));
  const [selected, setSelected] = useState(null);
  const [solution, setSolution] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [cancelled, setCancelled] = useState(false);
  const [copied, setCopied] = useState(null);
  const [speed, setSpeedRaw] = useState(readSpeed);
  const [infoOpen, setInfoOpen] = useState(false);
  const [drag, setDrag] = useState(null);
  // Explains a swap made while a solution was showing; shown ahead of the status.
  const [editNote, setEditNote] = useState(null);
  // The reason a puzzle cannot be solved, while its popup is open.
  const [impossible, setImpossible] = useState(null);
  const boardRef = useRef(null);
  const fitRef = useRef(null);
  const dragRef = useRef(null);
  const dragEndAt = useRef(0);
  const listRef = useRef(null);
  const N = n * n;
  // The size and the goal board are always set together, but a render between
  // the two would see a goal of the wrong size, so it falls back to gap last.
  const goal = useMemo(() => goalBoard.length === N ? goalBoard : gapLastGoal(n), [goalBoard, n, N]);
  const moves = solution && solution.ok ? solution.moves : [];
  // Every intermediate board of the solution, computed once. states[i] is the
  // board before move i.
  const states = useMemo(() => {
    const out = [board];
    let cur = board;
    for (let i = 0; i < moves.length; i++) {
      cur = applyMoves(cur, [moves[i]], n);
      if (!cur) break;
      out.push(cur);
    }
    return out;
  }, [board, moves, n]);
  const groups = useMemo(() => groupMoves(board, moves, n), [board, moves, n]);
  const total = groups.length;
  const speedMs = (SPEEDS.find(s => s.key === speed) || SPEEDS[1]).ms;
  const playback = Kit.usePlayback(total, speedMs);
  const {
    step,
    reset: resetPlayback
  } = playback;
  // Playback advances one grouped step at a time; this is where that lands in
  // the flat move list.
  const flatStep = step < groups.length ? groups[step].start : moves.length;
  const display = states[Math.min(flatStep, states.length - 1)];
  const invalid = useMemo(() => validateBoard(board, n), [board, n]);
  const solvable = useMemo(() => invalid ? false : isSolvable(board, goal, n), [board, goal, n, invalid]);
  const setSpeed = key => {
    setSpeedRaw(key);
    try {
      window.localStorage.setItem(SPEED_STORE, key);
    } catch (e) {/* storage blocked */}
  };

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

  // Any change to the board, its size or the goal drops the old answer, and
  // takes the "impossible" popup away with it.
  const dropSolution = useCallback(() => {
    jobRef.current++;
    stopWorker();
    dragRef.current = null;
    setDrag(null);
    setSolution(null);
    setBusy(false);
    setProgress(null);
    setCancelled(false);
    setEditNote(null);
    setImpossible(null);
    resetPlayback();
  }, [resetPlayback]);
  const changeSize = size => {
    dropSolution();
    setN(size);
    const fresh = gapLastGoal(size);
    setGoalBoard(fresh);
    setBoard(fresh.slice());
    setSelected(null);
  };
  const setNewBoard = next => {
    dropSolution();
    setBoard(next);
    setSelected(null);
  };
  const changeGoal = next => {
    dropSolution();
    setGoalBoard(next);
  };
  Kit.useSharedLoad(state => {
    const s = parseShared(state);
    if (!s) return false;
    setN(s.n);
    setBoard(s.board);
    setGoalBoard(s.goal);
    return true;
  });
  const clearBoard = () => setNewBoard(goal.slice());
  const maxCell = MAX_CELL[n] || Math.max(30, Math.floor(300 / n));
  const cell = Kit.useFitCellSize(fitRef, {
    count: n,
    gap: GAP,
    min: 16,
    max: maxCell
  });
  const boardSize = n * cell + (n - 1) * GAP;
  const posOf = idx => ({
    x: idx % n * (cell + GAP),
    y: Math.floor(idx / n) * (cell + GAP)
  });

  // Swapping two cells always keeps the board a permutation of 0..N-1, and the
  // blank is just the cell holding 0, so it may be dragged like any other tile.
  // During playback the swap edits the position on screen, which becomes the
  // new board, and the status says so since the old solution goes away.
  const swapCells = (a, b) => {
    if (a === b) return;
    const next = display.slice();
    const t = next[a];
    next[a] = next[b];
    next[b] = t;
    const hadSolution = moves.length > 0;
    const at = flatStep;
    setNewBoard(next);
    if (hadSolution) {
      setEditNote(at > 0 ? "Swapped on the position shown after move " + at + " of " + moves.length + ", which is now the board. The old solution was cleared." : "Swapped on the starting position. The old solution was cleared.");
    }
  };
  const onCellClick = idx => {
    if (busy) return;
    // a finished drag is followed by a click on the square it started from
    if (Date.now() - dragEndAt.current < 300) return;
    if (selected === null) {
      setSelected(idx);
      return;
    }
    if (selected === idx) {
      setSelected(null);
      return;
    }
    swapCells(selected, idx);
  };

  // Hit test off the board's own box: a captured pointer keeps reporting the
  // cell the drag started on, so the event target is useless here.
  const cellAt = (clientX, clientY) => {
    const el = boardRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const stride = cell + GAP;
    const c = Math.floor((clientX - rect.left) / stride);
    const r = Math.floor((clientY - rect.top) / stride);
    if (r < 0 || r >= n || c < 0 || c >= n) return null;
    return r * n + c;
  };
  const onCellDown = i => e => {
    if (busy) return;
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
  const onCellMove = e => {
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
    if (!d.moved) return;
    dragEndAt.current = Date.now();
    if (!commit) return;
    const over = cellAt(e.clientX, e.clientY);
    if (over === null || over === d.from) return;
    swapCells(d.from, over);
  };
  const onCellUp = e => finishDrag(e, true);
  const onCellCancel = e => finishDrag(e, false);
  const finish = (id, res) => {
    if (jobRef.current !== id) return;
    setSolution(res);
    setBusy(false);
    setProgress(null);
    // A position that can never reach the goal is worth stopping for, so it
    // gets a popup with the reason rather than a line of status text.
    if (res && res.unsolvable) setImpossible(unsolvableReason(n));
    resetPlayback();
  };

  // Without a worker the search shares the page's thread, so it runs on
  // short budgets (and without the 4x4 tables) and may return longer answers.
  const solveHere = job => {
    setTimeout(() => {
      if (jobRef.current !== job.id) return;
      let res;
      try {
        res = solveJob(job.n, job.board, job.goal, {
          mainThread: true
        });
      } catch (err) {
        res = {
          ok: false,
          moves: [],
          reason: String(err && err.message ? err.message : err)
        };
      }
      finish(job.id, res);
    }, 20);
  };
  const solve = () => {
    if (busy) return;
    setSelected(null);
    setEditNote(null);
    setCancelled(false);
    setImpossible(null);
    resetPlayback();
    if (invalid) {
      setSolution({
        ok: false,
        moves: [],
        reason: invalid
      });
      return;
    }
    if (sameBoard(board, goal)) {
      setSolution({
        ok: true,
        moves: [],
        optimal: true
      });
      return;
    }
    if (!solvable) {
      setSolution({
        ok: false,
        moves: [],
        unsolvable: true
      });
      setImpossible(unsolvableReason(n));
      return;
    }
    const job = {
      id: ++jobRef.current,
      n,
      board: board.slice(),
      goal: goal.slice()
    };
    setSolution(null);
    setBusy(true);
    setProgress(null);
    let worker = workerRef.current;
    if (!worker && typeof Worker !== "undefined") {
      try {
        worker = workerRef.current = new Worker("slider-worker.js");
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
      } : d.result);
    };
    worker.onerror = e => {
      if (e && e.preventDefault) e.preventDefault();
      stopWorker();
      if (jobRef.current === job.id) solveHere(job);
    };
    worker.postMessage({
      id: job.id,
      n: job.n,
      board: job.board,
      goal: job.goal
    });
  };
  const cancel = () => {
    jobRef.current++;
    stopWorker();
    setBusy(false);
    setProgress(null);
    setCancelled(true);
  };
  const copyMoves = () => {
    if (!moves.length) return;
    Kit.copyText(movesText(n, goal, moves, groups, !!solution.optimal)).then(ok => {
      setCopied(ok ? "Copied" : "Copy Failed");
      setTimeout(() => setCopied(null), 1600);
    });
  };
  const hasPlayback = total > 0;

  // Left and right step through the solution, space plays and pauses, unless
  // the keys are meant for a text box.
  useEffect(() => {
    if (!hasPlayback) return undefined;
    const typing = el => {
      if (!el || !el.tagName) return false;
      const tag = el.tagName.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
    };
    const onKey = e => {
      if (e.altKey || e.ctrlKey || e.metaKey || typing(e.target)) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        playback.setStep(s => s - 1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        playback.setStep(s => s + 1);
      } else if (e.key === " " || e.key === "Spacebar") {
        e.preventDefault();
        if (!e.repeat) playback.togglePlay();
      }
    };
    // A focused button would also take the space as a click on key up.
    const onKeyUp = e => {
      if ((e.key === " " || e.key === "Spacebar") && !typing(e.target) && !e.altKey && !e.ctrlKey && !e.metaKey) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [hasPlayback, playback.setStep, playback.togglePlay]);

  // Keep the current step in view inside the move list, without scrolling the page.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const item = list.querySelector('[data-step="' + Math.min(step, total - 1) + '"]');
    if (!item) return;
    // The list is positioned, so offsetTop is already relative to it.
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = Math.max(0, top - 6);else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 6;
  }, [step, total]);

  // The long reason lives in the popup; the status only says which way it went.
  const unsolvableText = "This puzzle is impossible to solve — it can never reach the goal.";
  let status = "";
  let statusKind = "neutral";
  if (busy) {
    const p = progress;
    if (!p) status = "Solving…";else if (p.phase === "tables") status = "Building tables… " + Math.round(p.fraction * 100) + "%";else if (p.phase === "search") status = "Searching depth " + p.depth + "…" + countText(p.nodes);else if (p.phase === "weighted") status = "Searching for a short solution…" + countText(p.nodes);else if (p.phase === "ring") status = "Placing the outer row and column of the " + (p.size || n) + "×" + (p.size || n) + "…";else if (p.phase === "corner") status = "Finishing the last 4×4…" + countText(p.nodes);else status = "Placing rows and columns…";
  } else if (solution) {
    if (solution.unsolvable) {
      status = unsolvableText;
      statusKind = "error";
    } else if (!solution.ok) {
      status = "Could not solve this arrangement: " + (solution.reason || "unknown error") + ".";
      statusKind = "error";
    } else if (!moves.length) {
      status = "Already solved — no moves needed.";
      statusKind = "success";
    } else {
      const head = "Solved in " + moves.length + (moves.length === 1 ? " move" : " moves") + (total < moves.length ? ", shown as " + total + " steps" : "");
      status = solution.optimal ? head + ". Proven shortest: nothing solves this board in fewer." : head + ", checked by replaying them. Not proven shortest" + (n >= 5 ? ": boards this big are solved for a short answer, not the shortest." : ": the search ran on a short budget.");
      statusKind = "success";
    }
  } else if (cancelled) {
    status = "Cancelled. Press Solve to start again.";
    statusKind = "warn";
  } else if (invalid) {
    status = invalid;
    statusKind = "error";
  } else if (!solvable) {
    status = unsolvableText;
    statusKind = "error";
  }
  if (editNote && !busy) status = (editNote + " " + status).trim();

  // The group about to play is highlighted, every tile in it.
  const current = step < groups.length ? groups[step] : null;
  const movingTiles = current ? current.tiles : [];
  const lifted = drag && drag.moved ? drag.from : -1;
  const overCell = drag && drag.moved && drag.over !== null && drag.over !== drag.from ? drag.over : -1;
  const slots = [];
  for (let i = 0; i < N; i++) {
    const p = posOf(i);
    const isBlank = display[i] === 0;
    const isOver = i === overCell;
    const isPicked = selected === i;
    const where = "row " + (Math.floor(i / n) + 1) + ", column " + (i % n + 1);
    slots.push(/*#__PURE__*/React.createElement("button", {
      key: "s" + i,
      type: "button",
      onClick: () => onCellClick(i),
      onPointerDown: onCellDown(i),
      onPointerMove: onCellMove,
      onPointerUp: onCellUp,
      onPointerCancel: onCellCancel,
      "aria-label": (isBlank ? "Blank" : "Tile " + display[i]) + ", " + where,
      "aria-pressed": isPicked,
      "data-picked": isPicked ? "" : undefined,
      title: (isBlank ? "blank" : "tile " + display[i]) + " — drag onto another square to swap",
      style: {
        position: "absolute",
        left: p.x,
        top: p.y,
        width: cell,
        height: cell,
        padding: 0,
        boxSizing: "border-box",
        border: "1px solid " + (isPicked ? "#000000" : isOver ? colors.violet : "var(--eN14)"),
        // The picked square's mark is on the tile too, so it still shows
        // when a tile covers this square; only the gap has none of its own.
        outline: isPicked ? PICK_OUTLINE : "none",
        outlineOffset: "-3px",
        background: isOver ? "var(--bV122)" : isBlank ? "var(--bDB72)" : "var(--bN03)",
        boxShadow: isPicked ? PICK_RING : isOver ? "0 0 14px var(--sV16), inset 0 0 22px var(--sV118)" : isBlank ? "inset 0 2px 12px var(--sK65)" : "none",
        cursor: busy ? "default" : lifted === i ? "grabbing" : "grab",
        touchAction: "none",
        userSelect: "none",
        WebkitUserSelect: "none",
        zIndex: isPicked && isBlank ? 8 : isBlank && lifted === i ? 6 : 1,
        display: "grid",
        placeItems: "center"
      }
    }, isBlank ? /*#__PURE__*/React.createElement("span", {
      style: {
        width: Math.round(cell * 0.3),
        height: 2,
        background: "var(--bN22)"
      }
    }) : null));
  }
  const tiles = [];
  for (let i = 0; i < N; i++) {
    const v = display[i];
    if (v === 0) continue;
    const p = posOf(i);
    const home = goal[i] === v;
    const isLifted = i === lifted;
    const isPicked = selected === i;
    const base = tileStyle(cell);
    tiles.push(/*#__PURE__*/React.createElement("div", {
      key: "t" + v,
      "aria-hidden": "true",
      "data-picked": isPicked ? "" : undefined,
      style: {
        ...base,
        transform: "translate(" + (p.x + (isLifted ? drag.dx : 0)) + "px," + (p.y + (isLifted ? drag.dy : 0)) + "px)" + (isLifted ? " scale(1.06)" : ""),
        transition: isLifted ? "none" : base.transition,
        zIndex: isLifted ? 7 : isPicked ? 5 : 2,
        outline: isPicked ? PICK_OUTLINE : "none",
        outlineOffset: "-3px",
        filter: home || isLifted || isPicked ? "none" : "saturate(.75) brightness(.93)",
        boxShadow: isLifted ? "0 12px 26px var(--sK6)" : isPicked ? PICK_RING : movingTiles.indexOf(v) >= 0 ? "0 0 0 2px var(--sXd9a8ff), 0 0 18px var(--sV17)" : "0 2px 8px var(--sK4)"
      }
    }, v));
  }
  const sectionTitle = Kit.sectionTitleStyle;
  return /*#__PURE__*/React.createElement(Kit.ToolPage, null, /*#__PURE__*/React.createElement(Kit.ToolHeader, {
    title: "Slider Solver",
    infoOpen: infoOpen,
    onToggleInfo: () => setInfoOpen(!infoOpen)
  }), /*#__PURE__*/React.createElement(Kit.InfoPanel, {
    open: infoOpen
  }, /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "What it does"
  }, "The 15-puzzle and its relatives: numbered tiles in a frame with one empty square. Enter any arrangement and it finds a route to the end state you set and animates it."), /*#__PURE__*/React.createElement(Kit.InfoSteps, {
    items: ["Set the Size with + and −, or click the number and type any size from 2 to 10.", "Set the end state on the Goal board: click two of its squares to swap them, as often as you like. It starts as 1, 2, 3 … with the gap last.", "Enter the position by dragging one square onto another to swap them (click one then the other also works; the square you pick is ringed in black). The empty square drags just like a tile.", "Press Solve. Big searches show their progress and can be cancelled; Clear sets the tiles to the goal.", "Step through with the playback controls or the ← and → keys, play and pause with space, pick a speed, or click any step in the list to jump there. Copy Moves puts the whole solution on the clipboard."]
  }), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Legend"
  }, /*#__PURE__*/React.createElement(Kit.LegendList, {
    items: [{
      symbol: /*#__PURE__*/React.createElement("span", {
        "aria-hidden": "true",
        style: {
          width: 24,
          height: 24,
          boxSizing: "border-box",
          display: "grid",
          placeItems: "center",
          border: "1px solid var(--eN14)",
          background: "var(--bDB72)",
          boxShadow: "inset 0 2px 12px var(--sK65)"
        }
      }, /*#__PURE__*/React.createElement("span", {
        style: {
          width: 8,
          height: 2,
          background: "var(--bN22)"
        }
      })),
      name: "The gap",
      text: "the one empty square. Only a tile beside it can move, and it moves into it."
    }, {
      symbol: /*#__PURE__*/React.createElement("span", {
        "aria-hidden": "true",
        style: {
          width: 24,
          height: 24,
          boxSizing: "border-box",
          display: "grid",
          placeItems: "center",
          border: "1px solid var(--eW5)",
          background: "linear-gradient(180deg, var(--cOn1), var(--cOn2))",
          color: "var(--iX0a0a0b)",
          font: "700 11px/1 " + fonts.mono,
          boxShadow: "0 0 0 2px var(--sXd9a8ff)"
        }
      }, "7"),
      name: "Tile in the step",
      text: "a violet ring marks every tile that slides in the step about to play."
    }, {
      symbol: /*#__PURE__*/React.createElement("span", {
        "aria-hidden": "true",
        style: {
          font: "700 17px/1 " + fonts.body,
          color: colors.ink
        }
      }, "\u2192"),
      name: "Arrow",
      text: "the way the gap moves: ← left, → right, ↑ up, ↓ down. The tiles beside it slide the opposite way, into the space it leaves, so → means the gap goes right and tiles slide left into it."
    }, {
      symbol: /*#__PURE__*/React.createElement("span", {
        "aria-hidden": "true",
        style: {
          padding: "4px 6px",
          border: "1px solid " + colors.border,
          background: "var(--bN03)",
          color: colors.ink,
          font: "600 11px/1 " + fonts.mono,
          whiteSpace: "nowrap"
        }
      }, "7 8 3 \u2192"),
      name: "Grouped step",
      text: "the gap walks right past tiles 7, 8 then 3, so each of them slides left into it in turn. Playback plays a whole group at a time."
    }, {
      symbol: /*#__PURE__*/React.createElement("span", {
        "aria-hidden": "true",
        style: {
          width: 24,
          height: 24,
          boxSizing: "border-box",
          display: "grid",
          placeItems: "center",
          border: "1px solid #000000",
          outline: PICK_OUTLINE,
          outlineOffset: "-3px",
          boxShadow: PICK_RING,
          background: "linear-gradient(180deg, var(--cOn1), var(--cOn2))",
          color: "var(--iX0a0a0b)",
          font: "700 11px/1 " + fonts.mono
        }
      }, "3"),
      name: "Picked square",
      text: "a black outline with a light ring marks the square you tapped first, on either board; tap a second square to swap the two."
    }, {
      symbol: /*#__PURE__*/React.createElement("span", {
        "aria-hidden": "true",
        style: {
          display: "grid",
          gridTemplateColumns: "repeat(2, 11px)",
          gap: 2
        }
      }, [1, 2, 3, 0].map(v => /*#__PURE__*/React.createElement("span", {
        key: v,
        style: {
          width: 11,
          height: 11,
          boxSizing: "border-box",
          border: "1px solid var(--eN14)",
          background: v === 0 ? "var(--bDB72)" : "var(--bN05)"
        }
      }))),
      name: "Goal board",
      text: "the small board under Size holds the end state: swap two of its squares to change where the tiles have to finish. It starts as 1, 2, 3 … with the gap last."
    }]
  })), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Good to know"
  }, "Each step names the tiles that slide, then an arrow for the way the gap moves, so 7 8 3 \u2192 means the gap walks right while tiles 7, 8 and 3 each slide left into it. Up to 4\xD74 the answer is the proven shortest; the 4\xD74 search builds its lookup tables the first time, which takes a second or two. From 5\xD75 up it searches for a short answer rather than the shortest, and says so. Half of all arrangements can never reach a given goal; those are detected instantly and explained.")), /*#__PURE__*/React.createElement(Kit.Panel, {
    "data-panel": "settings"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement(Kit.Stepper, {
    id: "slider-size",
    label: "Size",
    value: n,
    min: MIN_SIZE,
    max: MAX_SIZE,
    disabled: busy,
    accent: colors.violet,
    onChange: v => {
      if (v !== n) changeSize(v);
    }
  })), /*#__PURE__*/React.createElement("h2", {
    style: sectionTitle
  }, "Goal"), /*#__PURE__*/React.createElement(GoalEditor, {
    n: n,
    goal: goal,
    onChange: changeGoal,
    disabled: busy
  })), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true,
    "data-panel": "board"
  }, /*#__PURE__*/React.createElement("h2", {
    style: sectionTitle
  }, "Board"), /*#__PURE__*/React.createElement("div", {
    ref: fitRef,
    style: {
      width: "100%",
      display: "flex",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    ref: boardRef,
    "data-board-frame": "",
    style: {
      position: "relative",
      flex: "none",
      width: boardSize,
      height: boardSize,
      touchAction: "none"
    }
  }, slots, tiles)), /*#__PURE__*/React.createElement(Kit.ActionBar, null, /*#__PURE__*/React.createElement(Kit.SolveButton, {
    onClick: solve,
    busy: busy
  }), busy ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "cancel",
    onClick: cancel,
    title: "Stop the search"
  }, "Cancel") : /*#__PURE__*/React.createElement(Kit.ClearButton, {
    onClick: clearBoard,
    title: "Set the tiles to the goal"
  })), /*#__PURE__*/React.createElement(Kit.ActionBar, null, hasPlayback ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "copy-moves",
    onClick: copyMoves,
    title: "Copy the grouped solution as text"
  }, copied || "Copy Moves") : null, /*#__PURE__*/React.createElement(Kit.CopyLinkButton, {
    getState: () => shareState(n, board, goal),
    disabled: busy
  })), busy && progress ? /*#__PURE__*/React.createElement("div", {
    role: "progressbar",
    "aria-label": "Solving",
    "aria-valuemin": 0,
    "aria-valuemax": 100,
    "aria-valuenow": typeof progress.fraction === "number" && progress.phase !== "search" && progress.phase !== "weighted" && progress.phase !== "corner" ? Math.round(progress.fraction * 100) : undefined,
    style: {
      width: "min(320px, 100%)",
      height: 4,
      background: "var(--bN12)",
      overflow: "hidden"
    }
  }, progress.phase === "tables" || progress.phase === "ring" ? /*#__PURE__*/React.createElement("div", {
    style: {
      width: Math.max(2, (progress.fraction || 0) * 100) + "%",
      height: "100%",
      background: colors.violet,
      transition: "width .1s linear"
    }
  }) : /*#__PURE__*/React.createElement("div", {
    style: {
      width: "100%",
      height: "100%",
      background: colors.violet,
      animation: "pulse 1.1s ease infinite"
    }
  })) : null, hasPlayback ? /*#__PURE__*/React.createElement(Kit.Playback, {
    step: step,
    total: total,
    playing: playback.playing,
    setStep: playback.setStep,
    togglePlay: playback.togglePlay
  }) : null, hasPlayback ? /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Playback speed",
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 6,
      alignItems: "center",
      justifyContent: "center"
    }
  }, SPEEDS.map(s => /*#__PURE__*/React.createElement("button", {
    key: s.key,
    type: "button",
    "data-speed": s.key,
    style: {
      ...Kit.btn(speed === s.key),
      minHeight: 32
    },
    "aria-pressed": speed === s.key,
    onClick: () => setSpeed(s.key)
  }, s.label))) : null, hasPlayback ? /*#__PURE__*/React.createElement("ol", {
    ref: listRef,
    "data-move-list": true,
    "aria-label": moves.length + (moves.length === 1 ? " move" : " moves") + " in " + total + " steps, " + (solution.optimal ? "proven shortest" : "not proven shortest"),
    style: {
      position: "relative",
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
    const isCurrent = i === step;
    return /*#__PURE__*/React.createElement("li", {
      key: i,
      "data-step": i
    }, /*#__PURE__*/React.createElement("button", {
      type: "button",
      onClick: () => playback.setStep(i),
      "aria-current": isCurrent ? "step" : undefined,
      title: "Step " + (i + 1) + ": the gap moves " + GAP_WORD[g.dir] + ", so " + (g.tiles.length > 1 ? "tiles " + g.tiles.join(", ") + " slide into it in turn" : "tile " + g.tiles[0] + " slides into it") + (g.tiles.length > 1 ? " (moves " + (g.start + 1) + "–" + g.end + ")" : " (move " + g.end + ")"),
      style: {
        padding: "5px 8px",
        cursor: "pointer",
        border: "1px solid " + (isCurrent ? colors.violet : done ? "var(--eG14)" : colors.border),
        background: isCurrent ? "var(--bV118)" : done ? "var(--bG108)" : "var(--bN03)",
        color: isCurrent ? colors.violet : done ? colors.green : colors.ink,
        font: "600 12px/1 " + fonts.mono,
        whiteSpace: "nowrap"
      }
    }, g.tiles.join(" ") + " ", /*#__PURE__*/React.createElement("span", {
      style: {
        font: "700 15px/1 " + fonts.body,
        verticalAlign: "-1px"
      }
    }, GAP_ARROW[g.dir])));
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
  SliderPuzzleSolverTool,
  solveJob,
  BUDGETS,
  gapLastGoal,
  gapFirstGoal,
  isSolvable,
  validateBoard,
  applyMoves,
  replaySolves,
  sameBoard,
  trimMoves,
  relabel,
  transformBoard,
  bestSymmetry,
  untransformMoves,
  transposeLabels,
  transposeDirs,
  idaMdlc,
  idaPattern,
  idaPartial,
  patternSet,
  makeMeter,
  makeReducer,
  stagedAll,
  solveLabels,
  cornerLabels,
  mdlcHeuristic,
  moveTable,
  toDirs,
  groupMoves,
  groupLabel,
  movesText,
  parseShared,
  shareState,
  goalKindOf,
  unsolvableReason,
  MIN_SIZE,
  MAX_SIZE
};