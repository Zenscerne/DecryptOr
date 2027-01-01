// Generated from nonogram-solver.jsx by tools/site/solvers.mjs. Don't edit it.
function _extends() { return _extends = Object.assign ? Object.assign.bind() : function (n) { for (var e = 1; e < arguments.length; e++) { var t = arguments[e]; for (var r in t) ({}).hasOwnProperty.call(t, r) && (n[r] = t[r]); } return n; }, _extends.apply(null, arguments); }
// Nonogram Solver, solves picross grids from their row and column clues.
//
// One line at a time: a DP over (blocks placed, cells used) counts the
// arrangements of a clue that agree with the cells already known, and a cell is
// decided when every arrangement agrees on it. Each block can only sit inside a
// band set by the blocks before and after it, so a line costs O(blocks x slack)
// rather than O(blocks x length).
//
// The whole grid:
//   1. Lines are re-solved from a queue until nothing changes.
//   2. Each open square is tried both ways ("probing"): a value that breaks a
//      line forces the other one, and squares that come out the same either way
//      are settled. This runs once, at the top, on a work budget.
//   3. A search finds one picture. It guesses a square, re-solves lines, and on
//      a contradiction works out which earlier guesses caused it (each line
//      deduction is explained by the known squares of that line, cut down to the
//      ones that matter). That becomes a learned rule, the search jumps back past
//      every guess the rule doesn't need, and it never repeats the mistake
//      (conflict-driven clause learning, with restarts).
//   4. A second search, with an extra rule "not the first picture" and
//      everything learned so far, looks for another picture. Finding none proves
//      the first is the only one.
//
// The solve runs in /tools/nonogram-worker.js, which loads this same file, so
// everything above the UI section must stay free of DOM and React use.

const {
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef
} = React;
// Guarded so the solver can also be loaded in Node and in the worker.
const Kit = typeof window !== "undefined" && window.createToolKit ? window.createToolKit(React) : null;
const UNKNOWN = -1;
const EMPTY = 0;
const FILL = 1;
const MAX_DIM = 50;
const DEFAULT_DIM = 10;

// Search budget per solve, counted as work: one unit per cell of every line
// solve and per literal read while checking learned rules. The work caps are
// what normally stop a search, so the same puzzle gives the same answer on a
// fast desktop and a slow phone; the time cap is only a safety net.
const PROBE_WORK = 3000000;
// About 7 million work a second on a desktop in Node or Chrome; hand-made
// puzzles need far less than a million, random low-fill grids can use it all.
const SEARCH_WORK = 100000000;
const UNIQUE_WORK = 30000000;
const TIME_CAP_MS = 120000;
// On the main thread (no worker available) the page must not lock up for long.
const MAIN_THREAD_TIME_CAP_MS = 4000;
// The replay keeps at most this many steps and changed squares.
const STEP_CAP = 4000;
const STEP_CELL_CAP = 400000;
// Luby restarts every so many contradictions, and how fast old guesses fade.
const RESTART_UNIT = 100;
const ACTIVITY_DECAY = 0.95;

// ---------------------------------------------------------------------
// clues
// ---------------------------------------------------------------------

function parseClue(text) {
  const out = [];
  const found = String(text == null ? "" : text).match(/\d+/g);
  if (found) {
    for (let i = 0; i < found.length; i++) {
      const v = parseInt(found[i], 10);
      if (v > 0) out.push(v);
    }
  }
  return out;
}
function clueSum(clue) {
  let s = 0;
  for (let i = 0; i < clue.length; i++) s += clue[i];
  return s;
}
function minSpan(clue) {
  return clue.length ? clueSum(clue) + clue.length - 1 : 0;
}

// Lengths of the filled runs along a line; get(t) gives cell t.
function runsOf(get, n) {
  const out = [];
  let run = 0;
  for (let t = 0; t < n; t++) {
    if (get(t) === FILL) run++;else if (run) {
      out.push(run);
      run = 0;
    }
  }
  if (run) out.push(run);
  return out;
}
function cluesFromPicture(cells, W, H) {
  const rowClues = [],
    colClues = [];
  for (let r = 0; r < H; r++) rowClues.push(runsOf(t => cells[r * W + t], W));
  for (let c = 0; c < W; c++) colClues.push(runsOf(t => cells[t * W + c], H));
  return {
    rowClues,
    colClues
  };
}

// True when every cell is decided and every line matches its clue.
function satisfies(grid, W, H, rowClues, colClues) {
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let i = 0; i < W * H; i++) if (grid[i] !== FILL && grid[i] !== EMPTY) return false;
  for (let r = 0; r < H; r++) if (!same(runsOf(t => grid[r * W + t], W), rowClues[r])) return false;
  for (let c = 0; c < W; c++) if (!same(runsOf(t => grid[t * W + c], H), colClues[c])) return false;
  return true;
}
const lineName = (W, H, l) => l < H ? "Row " + (l + 1) : "Column " + (l - H + 1);
const cellName = (W, idx) => "row " + (Math.floor(idx / W) + 1) + ", column " + (idx % W + 1);
const plural = (n, one, many) => n + " " + (n === 1 ? one : many);

// ---------------------------------------------------------------------
// one line
// ---------------------------------------------------------------------

// Scratch buffers for solveLine, grown on demand and reused.
const lineMem = {
  cap: 0,
  n: 0
};

// Counts the arrangements of `clue` in a line of n cells that agree with the
// known cells in `line` (FILL / EMPTY / UNKNOWN), and writes each cell's verdict
// into out: FILL or EMPTY when every arrangement agrees, else UNKNOWN. When prob
// is given it also gets the share of arrangements that fill each cell. Returns
// the number of arrangements; 0 means the clue can't fit.
//
// State (j, i): j blocks placed, each followed by one gap cell, using cells
// [0, i). A padding cell after the line (always empty) gives the last block its
// gap. Only i in [lo[j], hi[j]] can be reached, which is what keeps this fast.
function solveLine(line, n, clue, out, prob) {
  const k = clue.length;
  const N = n + 1;
  const width = N + 1;
  const need = (k + 2) * width;
  if (lineMem.cap < need || lineMem.n < width + 1) {
    lineMem.cap = Math.max(need, lineMem.cap);
    lineMem.n = Math.max(width + 1, lineMem.n);
    lineMem.fwd = new Float64Array(lineMem.cap);
    lineMem.bwd = new Float64Array(lineMem.cap);
    lineMem.emptyBefore = new Int32Array(lineMem.n);
    lineMem.cover = new Int32Array(lineMem.n);
    lineMem.fillWays = new Float64Array(lineMem.n);
    lineMem.emptyWays = new Float64Array(lineMem.n);
    lineMem.lo = new Int32Array(lineMem.n + 2);
    lineMem.hi = new Int32Array(lineMem.n + 2);
  }
  const {
    fwd,
    bwd,
    emptyBefore: ep,
    cover,
    fillWays,
    emptyWays,
    lo,
    hi
  } = lineMem;
  lo[0] = 0;
  for (let j = 0; j < k; j++) lo[j + 1] = lo[j] + clue[j] + 1;
  if (lo[k] > N) return 0;
  hi[k] = N;
  for (let j = k - 1; j >= 0; j--) hi[j] = hi[j + 1] - clue[j] - 1;
  // ep[i]: known-empty cells in [0, i), so "no empty cell in [a, b)" is ep[a] === ep[b].
  ep[0] = 0;
  for (let i = 0; i < n; i++) ep[i + 1] = ep[i] + (line[i] === EMPTY ? 1 : 0);

  // fwd[j][i]: ways to fill [0, i) with the first j blocks.
  for (let j = 0; j <= k; j++) {
    const row = j * width,
      prev = row - width,
      L = j ? clue[j - 1] : 0;
    const a = lo[j],
      b = hi[j];
    if (j === 0) fwd[row] = 1;else {
      const s = a - L - 1;
      fwd[row + a] = (a > n || line[a - 1] !== FILL) && ep[s + L] === ep[s] ? fwd[prev + s] : 0;
    }
    for (let i = a + 1; i <= b; i++) {
      if (i <= n && line[i - 1] === FILL) {
        fwd[row + i] = 0;
        continue;
      }
      let v = fwd[row + i - 1];
      if (j > 0) {
        const s = i - L - 1;
        if (s <= hi[j - 1] && ep[s + L] === ep[s]) v += fwd[prev + s];
      }
      fwd[row + i] = v;
    }
  }
  const total = fwd[k * width + N];
  if (!(total > 0)) return 0;

  // bwd[j][i]: ways to fill [i, N) with blocks j..k-1.
  for (let j = k; j >= 0; j--) {
    const row = j * width,
      next = row + width,
      L = j < k ? clue[j] : 0;
    const a = lo[j],
      b = hi[j];
    let from = b;
    if (j === k) bwd[row + N] = 1;else {
      bwd[row + b + 1] = 0;
      bwd[row + b] = ep[b + L] === ep[b] && !(b + L < n && line[b + L] === FILL) ? bwd[next + b + L + 1] : 0;
    }
    for (let i = from - 1; i >= a; i--) {
      let v = i < n && line[i] === FILL ? 0 : bwd[row + i + 1];
      if (j < k && ep[i + L] === ep[i] && !(i + L < n && line[i + L] === FILL)) v += bwd[next + i + L + 1];
      bwd[row + i] = v;
    }
  }

  // Which cells some arrangement fills (cover, a difference array) or leaves empty.
  for (let t = 0; t <= n; t++) {
    cover[t] = 0;
    emptyWays[t] = 0;
  }
  if (prob) for (let t = 0; t <= n; t++) fillWays[t] = 0;
  for (let j = 0; j < k; j++) {
    const L = clue[j],
      row = j * width,
      next = row + width;
    for (let s = lo[j], end = hi[j]; s <= end; s++) {
      const x = fwd[row + s];
      if (!x || ep[s + L] !== ep[s] || s + L < n && line[s + L] === FILL) continue;
      const y = bwd[next + s + L + 1];
      if (!y) continue;
      const w = x * y;
      cover[s]++;
      cover[s + L]--;
      if (prob) {
        fillWays[s] += w;
        fillWays[s + L] -= w;
      }
      emptyWays[s + L] += w;
    }
  }
  for (let j = 0; j <= k; j++) {
    const row = j * width;
    for (let t = lo[j], end = Math.min(hi[j], n - 1); t <= end; t++) {
      if (line[t] === FILL) continue;
      const x = fwd[row + t];
      if (!x) continue;
      const y = bwd[row + t + 1];
      if (y) emptyWays[t] += x * y;
    }
  }
  let covered = 0,
    ways = 0;
  for (let t = 0; t < n; t++) {
    covered += cover[t];
    out[t] = covered > 0 ? emptyWays[t] > 0 ? UNKNOWN : FILL : EMPTY;
    if (prob) {
      ways += fillWays[t];
      prob[t] = covered > 0 ? emptyWays[t] > 0 ? Math.max(0, Math.min(1, ways / total)) : 1 : 0;
    }
  }
  return total;
}

// ---------------------------------------------------------------------
// the search
// ---------------------------------------------------------------------

// Restart lengths 1 1 2 1 1 2 4 1 1 2 1 1 2 4 8 ..., times RESTART_UNIT.
function luby(run) {
  let x = run - 1,
    size = 1,
    seq = 0;
  while (size < x + 1) {
    seq++;
    size = 2 * size + 1;
  }
  while (size - 1 !== x) {
    size = size - 1 >> 1;
    seq--;
    x = x % size;
  }
  return 1 << seq;
}

// Cells are variables 0..W*H-1; literal 2*v + 1 means "v is filled" and 2*v
// "v is empty", so a literal is true when val[v] === (lit & 1).
function createSearch(W, H, rowClues, colClues, options) {
  const nV = W * H,
    L = W + H;
  const maxN = Math.max(W, H);
  const S = {
    val: new Int8Array(nV).fill(UNKNOWN),
    level: new Int32Array(nV),
    trailPos: new Int32Array(nV),
    // -1: a guess or a level-0 fact; 0..L-1: deduced by that line; >= L: by learned rule reason - L.
    reason: new Int32Array(nV).fill(-1),
    // For a line deduction: the trail length when the line was solved, so its
    // explanation is the line's cells assigned before that point.
    reasonPos: new Int32Array(nV),
    trail: new Int32Array(nV),
    trailLen: 0,
    qhead: 0,
    levelStart: [],
    phase: new Int8Array(nV).fill(EMPTY),
    activity: new Float64Array(nV),
    inc: 1,
    heap: [],
    heapIdx: new Int32Array(nV).fill(-1),
    rules: [],
    watches: [],
    learntCount: 0,
    maxLearnts: 4000,
    lineDirty: new Uint8Array(L),
    lineQueue: new Int32Array(L),
    qHead: 0,
    qSize: 0,
    buf: new Int8Array(maxN),
    out: new Int8Array(maxN),
    keep: new Uint8Array(maxN),
    seen: new Uint8Array(nV),
    mark: new Int8Array(nV).fill(UNKNOWN),
    lineFails: new Int32Array(L),
    failLine: -1,
    probing: false,
    work: 0,
    nextCheck: 0,
    conflicts: 0,
    decisions: 0,
    phaseName: "lines",
    phaseStart: 0,
    phaseCap: Infinity,
    deadline: Date.now() + (options.timeCapMs !== undefined ? options.timeCapMs : TIME_CAP_MS),
    timedOut: false,
    onProgress: options.onProgress || null,
    lastReport: 0,
    rec: options.record === false ? null : {
      steps: [],
      codes: [],
      on: true,
      truncated: false
    }
  };
  for (let i = 0; i < 2 * nV; i++) S.watches.push([]);
  const clueOf = l => l < H ? rowClues[l] : colClues[l - H];
  const cellAt = (l, t) => l < H ? l * W + t : t * W + (l - H);
  const posIn = (l, v) => l < H ? v % W : Math.floor(v / W);
  const decisionLevel = () => S.levelStart.length;

  // ---- replay recording ----
  // cells: flat [cell, value, cell, value, ...]; value UNKNOWN clears a cell.
  function record(text, line, cells) {
    const rec = S.rec;
    if (!rec || !rec.on) return;
    const count = cells ? cells.length / 2 : 0;
    if (rec.steps.length >= STEP_CAP || rec.codes.length + count > STEP_CELL_CAP) {
      rec.on = false;
      rec.truncated = true;
      return;
    }
    const from = rec.codes.length;
    for (let i = 0; i < count; i++) rec.codes.push(cells[2 * i] * 3 + cells[2 * i + 1] + 1);
    rec.steps.push({
      text,
      line,
      from,
      to: rec.codes.length
    });
  }
  const recording = () => !!(S.rec && S.rec.on);

  // ---- guess order: a heap on activity ----
  function heapUp(i) {
    const h = S.heap,
      v = h[i],
      a = S.activity[v];
    while (i > 0) {
      const p = i - 1 >> 1;
      if (S.activity[h[p]] >= a) break;
      h[i] = h[p];
      S.heapIdx[h[i]] = i;
      i = p;
    }
    h[i] = v;
    S.heapIdx[v] = i;
  }
  function heapDown(i) {
    const h = S.heap,
      v = h[i],
      a = S.activity[v],
      n = h.length;
    while (true) {
      let c = 2 * i + 1;
      if (c >= n) break;
      if (c + 1 < n && S.activity[h[c + 1]] > S.activity[h[c]]) c++;
      if (S.activity[h[c]] <= a) break;
      h[i] = h[c];
      S.heapIdx[h[i]] = i;
      i = c;
    }
    h[i] = v;
    S.heapIdx[v] = i;
  }
  function heapInsert(v) {
    if (S.heapIdx[v] >= 0) return;
    S.heap.push(v);
    S.heapIdx[v] = S.heap.length - 1;
    heapUp(S.heap.length - 1);
  }
  function heapPop() {
    const h = S.heap,
      top = h[0],
      last = h.pop();
    S.heapIdx[top] = -1;
    if (h.length) {
      h[0] = last;
      S.heapIdx[last] = 0;
      heapDown(0);
    }
    return top;
  }
  function bump(v) {
    if ((S.activity[v] += S.inc) > 1e100) {
      for (let i = 0; i < nV; i++) S.activity[i] *= 1e-100;
      S.inc *= 1e-100;
    }
    if (S.heapIdx[v] >= 0) heapUp(S.heapIdx[v]);
  }
  for (let v = 0; v < nV; v++) heapInsert(v);
  function assign(v, value, reason, rpos) {
    S.val[v] = value;
    S.level[v] = decisionLevel();
    S.reason[v] = reason;
    S.reasonPos[v] = rpos;
    S.trailPos[v] = S.trailLen;
    S.trail[S.trailLen++] = v;
  }
  function queueLine(l) {
    if (S.lineDirty[l]) return;
    S.lineDirty[l] = 1;
    S.lineQueue[(S.qHead + S.qSize) % L] = l;
    S.qSize++;
  }
  function clearLineQueue() {
    while (S.qSize) {
      S.lineDirty[S.lineQueue[S.qHead]] = 0;
      S.qHead = (S.qHead + 1) % L;
      S.qSize--;
    }
  }

  // Whether a line still forces cell v (or, with v < 0, still can't be filled
  // in) when only the line's cells marked in S.keep are known.
  function lineHolds(l, v) {
    const n = l < H ? W : H;
    for (let t = 0; t < n; t++) S.buf[t] = S.keep[t] ? S.val[cellAt(l, t)] : UNKNOWN;
    if (v >= 0) S.buf[posIn(l, v)] = UNKNOWN;
    S.work += n;
    const total = solveLine(S.buf, n, clueOf(l), S.out, null);
    if (v < 0) return !total;
    return !total || S.out[posIn(l, v)] === S.val[v];
  }

  // Cuts a line explanation down: first to the narrowest window of known cells
  // around the deduced cell that still forces it, then (for a line that can't
  // be filled in, which has no centre) by dropping cells one at a time.
  // Shorter explanations make shorter, stronger learned rules.
  function shrinkExplanation(l, v, vars) {
    const n = l < H ? W : H;
    const pos = vars.map(u => posIn(l, u));
    const order = vars.map((_, i) => i).sort((a, b) => pos[a] - pos[b]);
    const sorted = order.map(i => vars[i]);
    const sortedPos = order.map(i => pos[i]);
    const keepRange = (a, b) => {
      S.keep.fill(0, 0, n);
      for (let i = a; i <= b; i++) S.keep[sortedPos[i]] = 1;
    };
    if (v >= 0) {
      const centre = posIn(l, v);
      let split = 0;
      while (split < sorted.length && sortedPos[split] < centre) split++;
      let a = 0,
        b = split;
      while (a < b) {
        const m = a + b + 1 >> 1;
        keepRange(m, sorted.length - 1);
        if (lineHolds(l, v)) a = m;else b = m - 1;
      }
      let c = split - 1,
        d = sorted.length - 1;
      while (c < d) {
        const m = c + d >> 1;
        keepRange(a, m);
        if (lineHolds(l, v)) d = m;else c = m + 1;
      }
      return sorted.slice(a, d + 1);
    }
    keepRange(0, sorted.length - 1);
    for (let i = 0; i < sorted.length; i++) {
      S.keep[sortedPos[i]] = 0;
      if (!lineHolds(l, -1)) S.keep[sortedPos[i]] = 1;
    }
    return sorted.filter((_, i) => S.keep[sortedPos[i]]);
  }

  // Runs learned rules and line solves until nothing changes. Returns null, or
  // a conflict: the literals (all false right now) that can't hold together.
  function propagate() {
    const learnedCells = [];
    const flushLearned = () => {
      if (!learnedCells.length) return;
      record(learnedCells.length === 2 ? "An earlier dead end showed " + cellName(W, learnedCells[0]) + " must be " + (learnedCells[1] === FILL ? "filled." : "crossed out.") : "Earlier dead ends settle " + plural(learnedCells.length / 2, "more square.", "more squares."), -1, learnedCells.slice());
      learnedCells.length = 0;
    };
    while (true) {
      while (S.qhead < S.trailLen) {
        const v = S.trail[S.qhead++];
        // The line that deduced this cell already accounts for it.
        const r = Math.floor(v / W),
          c = H + v % W;
        if (S.reason[v] !== r) queueLine(r);
        if (S.reason[v] !== c) queueLine(c);
        const falseLit = 2 * v + (1 - S.val[v]);
        const ws = S.watches[falseLit];
        let i = 0,
          j = 0,
          conflict = null;
        for (; i < ws.length; i++) {
          const ri = ws[i];
          const rule = S.rules[ri];
          if (!rule) continue; // deleted
          S.work++;
          if (rule[0] === falseLit) {
            rule[0] = rule[1];
            rule[1] = falseLit;
          }
          const first = rule[0],
            fv = first >> 1;
          if (S.val[fv] === (first & 1)) {
            ws[j++] = ri;
            continue;
          }
          let moved = false;
          for (let q = 2; q < rule.length; q++) {
            S.work++;
            const lit = rule[q];
            if (S.val[lit >> 1] !== 1 - (lit & 1)) {
              rule[1] = lit;
              rule[q] = falseLit;
              S.watches[lit].push(ri);
              moved = true;
              break;
            }
          }
          if (moved) continue;
          ws[j++] = ri;
          if (S.val[fv] === UNKNOWN) {
            assign(fv, first & 1, L + ri, 0);
            if (recording()) learnedCells.push(fv, first & 1);
          } else {
            conflict = Array.from(rule);
            for (i++; i < ws.length; i++) ws[j++] = ws[i];
            break;
          }
        }
        ws.length = j;
        if (conflict) {
          flushLearned();
          clearLineQueue();
          S.qhead = S.trailLen;
          record("That clashes with what earlier dead ends showed, so a guess was wrong.", -1, null);
          return conflict;
        }
      }
      flushLearned();
      if (!S.qSize) return null;
      const l = S.lineQueue[S.qHead];
      S.qHead = (S.qHead + 1) % L;
      S.qSize--;
      S.lineDirty[l] = 0;
      const n = l < H ? W : H;
      let unknown = 0;
      for (let t = 0; t < n; t++) {
        S.buf[t] = S.val[cellAt(l, t)];
        if (S.buf[t] === UNKNOWN) unknown++;
      }
      S.work += n;
      if (!solveLine(S.buf, n, clueOf(l), S.out, null)) {
        S.failLine = l;
        S.lineFails[l]++;
        const vars = [];
        for (let t = 0; t < n; t++) if (S.buf[t] !== UNKNOWN) vars.push(cellAt(l, t));
        clearLineQueue();
        S.qhead = S.trailLen;
        record(lineName(W, H, l) + " can't be filled in any more, so " + (decisionLevel() ? "a guess was wrong." : "these clues have no picture."), l, null);
        // Probe trials only need to know that it failed, not why.
        const kept = decisionLevel() && !S.probing && vars.length > 3 ? shrinkExplanation(l, -1, vars) : vars;
        return kept.map(u => 2 * u + (1 - S.val[u]));
      }
      if (!unknown) continue;
      const rpos = S.trailLen;
      const cells = recording() ? [] : null;
      let filled = 0,
        crossed = 0;
      for (let t = 0; t < n; t++) {
        if (S.buf[t] !== UNKNOWN || S.out[t] === UNKNOWN) continue;
        const u = cellAt(l, t);
        assign(u, S.out[t], l, rpos);
        if (S.out[t] === FILL) filled++;else crossed++;
        if (cells) cells.push(u, S.out[t]);
      }
      if (cells && cells.length) {
        const parts = [];
        if (filled) parts.push(plural(filled, "square", "squares") + " filled");
        if (crossed) parts.push(plural(crossed, "square", "squares") + " crossed out");
        record(lineName(W, H, l) + ": " + parts.join(", ") + ".", l, cells);
      }
    }
  }

  // Literals (false right now) that together forced v.
  function explain(v) {
    const r = S.reason[v];
    if (r >= L) {
      const rule = S.rules[r - L];
      const out = [];
      for (let q = 1; q < rule.length; q++) out.push(rule[q]);
      return out;
    }
    const n = r < H ? W : H;
    let vars = [];
    for (let t = 0; t < n; t++) {
      const u = cellAt(r, t);
      if (u !== v && S.val[u] !== UNKNOWN && S.trailPos[u] < S.reasonPos[v]) vars.push(u);
    }
    if (vars.length > 3) vars = shrinkExplanation(r, v, vars);
    return vars.map(u => 2 * u + (1 - S.val[u]));
  }

  // First-UIP learning: resolve the conflict back through this level's
  // deductions until one literal of this level is left.
  function analyze(conflict) {
    const learnt = [0];
    const cur = decisionLevel();
    const touched = [];
    let counter = 0,
      lits = conflict,
      idx = S.trailLen - 1,
      p = -1;
    while (true) {
      for (const lit of lits) {
        const v = lit >> 1;
        if (S.seen[v] || S.level[v] === 0) continue;
        S.seen[v] = 1;
        touched.push(v);
        bump(v);
        if (S.level[v] === cur) counter++;else learnt.push(lit);
      }
      while (!S.seen[S.trail[idx]]) idx--;
      p = S.trail[idx--];
      if (--counter <= 0) break;
      lits = explain(p);
    }
    learnt[0] = 2 * p + (1 - S.val[p]);
    for (const v of touched) S.seen[v] = 0;
    let back = 0,
      bi = 1;
    for (let q = 1; q < learnt.length; q++) {
      const lv = S.level[learnt[q] >> 1];
      if (lv > back) {
        back = lv;
        bi = q;
      }
    }
    if (learnt.length > 1) {
      const t = learnt[1];
      learnt[1] = learnt[bi];
      learnt[bi] = t;
    }
    return {
      learnt,
      back
    };
  }
  function cancelUntil(lvl, note) {
    if (decisionLevel() <= lvl) return;
    const start = S.levelStart[lvl];
    const cells = recording() && note ? [] : null;
    for (let i = S.trailLen - 1; i >= start; i--) {
      const v = S.trail[i];
      S.phase[v] = S.val[v];
      S.val[v] = UNKNOWN;
      S.reason[v] = -1;
      heapInsert(v);
      if (cells) cells.push(v, UNKNOWN);
    }
    S.trailLen = start;
    S.qhead = start;
    S.levelStart.length = lvl;
    if (cells) record(note + " (" + plural(cells.length / 2, "square", "squares") + " cleared).", -1, cells);
  }
  function addRule(lits, learnt) {
    const ri = S.rules.length;
    const rule = Int32Array.from(lits);
    rule.learnt = learnt;
    rule.score = 0;
    S.rules.push(rule);
    S.watches[rule[0]].push(ri);
    S.watches[rule[1]].push(ri);
    if (learnt) S.learntCount++;
    return ri;
  }

  // Drops the half of the learned rules that span the most guess levels.
  function reduceRules() {
    const cand = [];
    for (let ri = 0; ri < S.rules.length; ri++) {
      const rule = S.rules[ri];
      if (!rule || !rule.learnt || rule.length <= 2) continue;
      const v0 = rule[0] >> 1;
      if (S.val[v0] !== UNKNOWN && S.reason[v0] === L + ri) continue; // still a reason
      cand.push(ri);
    }
    cand.sort((a, b) => S.rules[a].score - S.rules[b].score);
    for (let q = 0; q < cand.length / 2; q++) {
      S.rules[cand[q]] = null;
      S.learntCount--;
    }
  }
  function setPhase(name, cap) {
    S.phaseName = name;
    S.phaseStart = S.work;
    S.phaseCap = cap;
    S.nextCheck = 0;
  }

  // Reports progress at most ten times a second; true when the phase's work
  // budget or the time cap has run out.
  function outOfBudget() {
    if (S.work < S.nextCheck) return false;
    S.nextCheck = S.work + 20000;
    const now = Date.now();
    if (S.onProgress && now - S.lastReport >= 100) {
      S.lastReport = now;
      const f = S.phaseCap === Infinity ? 0 : (S.work - S.phaseStart) / S.phaseCap;
      S.onProgress({
        phase: S.phaseName,
        fraction: Math.max(0, Math.min(1, f))
      });
    }
    if (now > S.deadline) S.timedOut = true;
    return S.timedOut || S.work - S.phaseStart > S.phaseCap;
  }

  // ---- public ----

  S.setPhase = setPhase;

  // A known cell, at level 0. False when it contradicts one already set.
  S.fix = (v, value) => {
    if (S.val[v] === UNKNOWN) {
      assign(v, value, -1, 0);
      return true;
    }
    return S.val[v] === value;
  };
  S.propagateAll = () => {
    for (let l = 0; l < L; l++) queueLine(l);
    return propagate();
  };

  // Tries each open cell both ways at level 0. Returns "ok", "stopped" (budget,
  // with everything found so far kept) or { cell, lines } when a cell can be
  // neither filled nor empty.
  S.probe = () => {
    const trial = (v, value) => {
      S.probing = true;
      S.levelStart.push(S.trailLen);
      assign(v, value, -1, 0);
      const conflict = propagate();
      const cells = [];
      if (!conflict) for (let i = S.levelStart[0]; i < S.trailLen; i++) cells.push(S.trail[i]);
      const values = cells.map(u => S.val[u]);
      const line = S.failLine;
      cancelUntil(0);
      S.probing = false;
      return conflict ? {
        line
      } : {
        cells,
        values
      };
    };
    let changed = true;
    while (changed) {
      changed = false;
      for (let v = 0; v < nV; v++) {
        if (S.val[v] !== UNKNOWN) continue;
        if (outOfBudget()) return "stopped";
        const was = S.rec ? S.rec.on : false;
        if (S.rec) S.rec.on = false;
        const a = trial(v, FILL);
        const b = trial(v, EMPTY);
        if (S.rec) S.rec.on = was;
        if (a.line !== undefined && b.line !== undefined) return {
          cell: v,
          lines: [a.line, b.line]
        };
        if (a.line !== undefined || b.line !== undefined) {
          const value = a.line !== undefined ? EMPTY : FILL;
          const broken = a.line !== undefined ? a.line : b.line;
          assign(v, value, -1, 0);
          record("Trying " + cellName(W, v) + " as " + (value === FILL ? "crossed out" : "filled") + " breaks " + lineName(W, H, broken) + ", so it must be " + (value === FILL ? "filled." : "crossed out."), broken, [v, value]);
          const conflict = propagate();
          if (conflict) return {
            cell: v,
            lines: [S.failLine]
          };
          changed = true;
          continue;
        }
        for (let i = 0; i < a.cells.length; i++) S.mark[a.cells[i]] = a.values[i];
        const same = [];
        for (let i = 0; i < b.cells.length; i++) {
          const u = b.cells[i];
          if (u !== v && S.mark[u] === b.values[i]) same.push(u, b.values[i]);
        }
        for (let i = 0; i < a.cells.length; i++) S.mark[a.cells[i]] = UNKNOWN;
        if (same.length) {
          for (let i = 0; i < same.length; i += 2) assign(same[i], same[i + 1], -1, 0);
          record("Whether " + cellName(W, v) + " is filled or crossed out, " + plural(same.length / 2, "other square comes", "other squares come") + " out the same.", -1, same);
          const conflict = propagate();
          if (conflict) return {
            cell: v,
            lines: [S.failLine]
          };
          changed = true;
        }
      }
    }
    return "ok";
  };

  // The search. Returns "sat" (S.val is a full picture), "unsat" or "stopped".
  S.run = () => {
    let run = 1,
      sinceRestart = 0,
      limit = luby(run) * RESTART_UNIT;
    const conflict0 = S.propagateAll();
    if (conflict0) return "unsat";
    while (true) {
      const conflict = propagate();
      if (conflict) {
        S.conflicts++;
        sinceRestart++;
        if (decisionLevel() === 0) return "unsat";
        const {
          learnt,
          back
        } = analyze(conflict);
        const undone = decisionLevel() - back;
        cancelUntil(back, back === 0 ? "Undo every guess" : "Undo the last " + plural(undone, "guess", "guesses"));
        const lit = learnt[0],
          v = lit >> 1,
          value = lit & 1;
        if (learnt.length === 1) assign(v, value, -1, 0);else {
          const ri = addRule(learnt, true);
          const levels = new Set();
          for (const q of learnt) levels.add(S.level[q >> 1]);
          S.rules[ri].score = -levels.size;
          assign(v, value, L + ri, 0);
        }
        record("So " + cellName(W, v) + " must be " + (value === FILL ? "filled" : "crossed out") + (back ? ", given the guesses still standing." : "."), -1, [v, value]);
        S.inc /= ACTIVITY_DECAY;
        if (S.learntCount > S.maxLearnts) {
          reduceRules();
          S.maxLearnts *= 1.1;
        }
        if (outOfBudget()) return "stopped";
        continue;
      }
      if (sinceRestart >= limit) {
        cancelUntil(0, "Start the guesses over, keeping what the dead ends showed");
        run++;
        sinceRestart = 0;
        limit = luby(run) * RESTART_UNIT;
        continue;
      }
      if (outOfBudget()) return "stopped";
      let v = -1;
      while (S.heap.length) {
        const c = heapPop();
        if (S.val[c] === UNKNOWN) {
          v = c;
          break;
        }
      }
      if (v < 0) return "sat";
      S.decisions++;
      S.levelStart.push(S.trailLen);
      assign(v, S.phase[v], -1, 0);
      record("Guess: " + cellName(W, v) + " is " + (S.phase[v] === FILL ? "filled." : "crossed out."), -1, [v, S.phase[v]]);
    }
  };

  // Adds the rule "not this picture". False when the picture is already forced
  // at level 0 (so it is the only one).
  S.exclude = picture => {
    cancelUntil(0);
    const lits = [];
    for (let v = 0; v < nV; v++) if (S.val[v] === UNKNOWN) lits.push(2 * v + (1 - picture[v]));
    if (!lits.length) return false;
    if (lits.length === 1) assign(lits[0] >> 1, lits[0] & 1, -1, 0);else addRule(lits, false);
    return true;
  };
  S.backToTop = () => cancelUntil(0);
  S.snapshot = () => Int8Array.from(S.val);
  S.mostFailedLine = () => {
    let best = S.failLine;
    for (let l = 0; l < L; l++) if (S.lineFails[l] > (best >= 0 ? S.lineFails[best] : 0)) best = l;
    return best;
  };
  return S;
}

// Cheap checks that need no search. Returns null, or { reason, lines }.
function checkClues(W, H, rowClues, colClues) {
  if (W < 1 || H < 1) return {
    reason: "The grid has no squares.",
    lines: []
  };
  for (let r = 0; r < H; r++) {
    if (minSpan(rowClues[r]) > W) return {
      reason: "Row " + (r + 1) + " needs at least " + minSpan(rowClues[r]) + " squares, but the grid is only " + W + " wide.",
      lines: [r]
    };
  }
  for (let c = 0; c < W; c++) {
    if (minSpan(colClues[c]) > H) return {
      reason: "Column " + (c + 1) + " needs at least " + minSpan(colClues[c]) + " squares, but the grid is only " + H + " tall.",
      lines: [H + c]
    };
  }
  let sumR = 0,
    sumC = 0;
  for (let r = 0; r < H; r++) sumR += clueSum(rowClues[r]);
  for (let c = 0; c < W; c++) sumC += clueSum(colClues[c]);
  if (sumR !== sumC) return {
    reason: "The row clues add up to " + sumR + " filled squares but the column clues to " + sumC + ", so a number is missing or mistyped.",
    lines: []
  };
  return null;
}

// Solves a puzzle. options: known (Int8Array of FILL / EMPTY / UNKNOWN per
// cell, squares the user already knows), onProgress, timeCapMs, probeWork,
// searchWork, uniqueWork, record (false turns off the replay).
//
// Returns { status, grid, grid2, reason, badLines, steps, codes, stepsTruncated,
// work, timedOut }. status:
//   "unique"   grid is the only picture
//   "multiple" grid and grid2 are two different pictures
//   "found"    grid fits every clue; the budget ran out before checking for another
//   "none"     no picture; reason says why and badLines are the lines to mark
//   "capped"   no picture found within the budget; grid holds what was proven
function solveNonogram(W, H, rowClues, colClues, options = {}) {
  const known = options.known || null;
  const hasKnown = !!known && known.some(v => v !== UNKNOWN);
  const base = {
    grid: null,
    grid2: null,
    reason: "",
    badLines: [],
    steps: [],
    codes: new Int32Array(0),
    stepsTruncated: false,
    work: 0,
    timedOut: false
  };
  const bad = checkClues(W, H, rowClues, colClues);
  if (bad) return {
    ...base,
    status: "none",
    reason: bad.reason,
    badLines: bad.lines
  };

  // A line whose own marked squares already rule out its clue.
  if (hasKnown) {
    const n = Math.max(W, H);
    const buf = new Int8Array(n),
      out = new Int8Array(n);
    for (let l = 0; l < W + H; l++) {
      const len = l < H ? W : H;
      let any = false;
      for (let t = 0; t < len; t++) {
        buf[t] = known[l < H ? l * W + t : t * W + (l - H)];
        if (buf[t] !== UNKNOWN) any = true;
      }
      if (any && !solveLine(buf, len, l < H ? rowClues[l] : colClues[l - H], out, null)) {
        return {
          ...base,
          status: "none",
          reason: lineName(W, H, l) + "'s clue can't fit the squares you marked in it.",
          badLines: [l]
        };
      }
    }
  }
  const S = createSearch(W, H, rowClues, colClues, options);
  const finish = result => ({
    ...base,
    ...result,
    steps: S.rec ? S.rec.steps : [],
    codes: S.rec ? Int32Array.from(S.rec.codes) : base.codes,
    stepsTruncated: S.rec ? S.rec.truncated : false,
    work: S.work,
    timedOut: S.timedOut
  });
  if (hasKnown) for (let i = 0; i < W * H; i++) if (known[i] !== UNKNOWN) S.fix(i, known[i]);
  const against = l => (l < H ? "the columns" : "the rows") + (hasKnown ? " and the squares you marked" : "");
  S.setPhase("lines", Infinity);
  if (S.propagateAll()) {
    const l = S.failLine;
    return finish({
      status: "none",
      reason: lineName(W, H, l) + " can't be filled in consistently with " + against(l) + ".",
      badLines: [l]
    });
  }
  S.setPhase("probe", options.probeWork !== undefined ? options.probeWork : PROBE_WORK);
  const probed = S.probe();
  if (typeof probed === "object") {
    const [la, lb] = probed.lines;
    const reason = lb === undefined ? lineName(W, H, la) + " can't be filled in consistently with " + against(la) + "." : cellName(W, probed.cell).replace(/^r/, "R") + " can be neither filled nor crossed out: filling it breaks " + lineName(W, H, la) + ", and crossing it out breaks " + lineName(W, H, lb) + ".";
    return finish({
      status: "none",
      reason,
      badLines: lb === undefined || la === lb ? [la] : [la, lb]
    });
  }
  S.setPhase("search", options.searchWork !== undefined ? options.searchWork : SEARCH_WORK);
  const first = S.run();
  if (first === "unsat") {
    const l = S.mostFailedLine();
    return finish({
      status: "none",
      reason: "Every way of filling in the grid runs into a contradiction" + (l >= 0 ? ", most often in " + lineName(W, H, l) : "") + ".",
      badLines: l >= 0 ? [l] : []
    });
  }
  if (first === "stopped") {
    S.backToTop();
    return finish({
      status: "capped",
      grid: S.snapshot()
    });
  }
  const grid = S.snapshot();
  if (!satisfies(grid, W, H, rowClues, colClues)) throw new Error("internal error: the picture found doesn't fit the clues");
  if (S.rec) S.rec.on = false;
  S.setPhase("unique", options.uniqueWork !== undefined ? options.uniqueWork : UNIQUE_WORK);
  if (!S.exclude(grid)) return finish({
    status: "unique",
    grid
  });
  const second = S.run();
  if (second === "unsat") return finish({
    status: "unique",
    grid
  });
  if (second === "stopped") return finish({
    status: "found",
    grid
  });
  const grid2 = S.snapshot();
  if (!satisfies(grid2, W, H, rowClues, colClues)) throw new Error("internal error: the second picture doesn't fit the clues");
  return finish({
    status: "multiple",
    grid,
    grid2
  });
}

// ---------------------------------------------------------------------
// text formats
// ---------------------------------------------------------------------

// Only ever grows the list: clues past the current size stay hidden, so shrinking
// the grid and growing it back restores them.
function fitTexts(list, count) {
  if (list.length >= count) return list;
  const out = list.slice();
  while (out.length < count) out.push("");
  return out;
}

// Column clues are stacked one number per line, like the printed puzzle.
function toColumnText(text) {
  return String(text).replace(/[^\d\n]+/g, "\n").replace(/\n{2,}/g, "\n");
}

// Marked squares in a share link: "." open, "#" filled, "x" crossed out, in
// reading order, with runs written as a count then the character ("12.3#").
function encodeMarks(marks, W, H) {
  let out = "",
    prev = "",
    run = 0;
  const flush = () => {
    if (run) out += (run > 1 ? run : "") + prev;
  };
  for (let i = 0; i < W * H; i++) {
    const ch = marks[i] === FILL ? "#" : marks[i] === EMPTY ? "x" : ".";
    if (ch === prev) run++;else {
      flush();
      prev = ch;
      run = 1;
    }
  }
  flush();
  return out;
}
function decodeMarks(text, W, H) {
  if (typeof text !== "string" || !/^(\d*[.#x])*$/.test(text)) return null;
  const out = new Int8Array(W * H).fill(UNKNOWN);
  let i = 0;
  for (const m of text.matchAll(/(\d*)([.#x])/g)) {
    const run = m[1] ? parseInt(m[1], 10) : 1;
    if (run < 1 || i + run > W * H) return null;
    const v = m[2] === "#" ? FILL : m[2] === "x" ? EMPTY : UNKNOWN;
    out.fill(v, i, i + run);
    i += run;
  }
  return i === W * H ? out : null;
}

// Share links: { r, c, rc: "1 1,5,,3", cc: "...", k?: marks }. Links from before
// marked squares existed have no k and still load.
function readSharedState(s) {
  if (!s || typeof s !== "object") return null;
  const H = s.r,
    W = s.c;
  if (!Number.isInteger(H) || !Number.isInteger(W) || H < 1 || W < 1 || H > MAX_DIM || W > MAX_DIM) return null;
  if (typeof s.rc !== "string" || typeof s.cc !== "string") return null;
  const parse = (str, count, limit) => {
    const parts = str.split(",");
    if (parts.length !== count) return null;
    const out = [];
    for (const p of parts) {
      if (!/^[\d ]*$/.test(p)) return null;
      const clue = parseClue(p);
      if (clue.some(v => v > limit)) return null;
      out.push(clue);
    }
    return out;
  };
  const rowClues = parse(s.rc, H, W);
  const colClues = parse(s.cc, W, H);
  if (!rowClues || !colClues) return null;
  let known = null;
  if (s.k !== undefined) {
    known = decodeMarks(s.k, W, H);
    if (!known) return null;
  }
  return {
    W,
    H,
    rowClues,
    colClues,
    known
  };
}

// === UI ===

const PHASE_TEXT = {
  lines: "Filling in lines",
  probe: "Testing squares one at a time",
  search: "Searching",
  unique: "Checking for a second picture"
};
const ZOOM_MIN = 16;
const ZOOM_MAX = 44;
const ZOOM_STEP = 4;
// Row clues use a fixed font so their width never depends on the square size.
const ROW_FONT = 12;
const ROW_CHAR_W = ROW_FONT * 0.62;

// Marked squares live on a MAX_DIM-wide sheet, so resizing never moves them.
const sheetIdx = (r, c) => r * MAX_DIM + c;
const clueKey = (W, H, rowClues, colClues) => W + "x" + H + "|" + rowClues.map(c => c.join(" ")).join(",") + "|" + colClues.map(c => c.join(" ")).join(",");
const CELL_FILL = {
  background: "linear-gradient(180deg, var(--cOn1), var(--cOn2))"
};
const CELL_EMPTY = {
  background: "var(--bDB55)"
};
// White rather than violet. Kept translucent so an undecided cell is still
// clearly not a solid filled one -- those are the same colour otherwise.
const CELL_UNKNOWN = {
  background: "var(--nUnknown)"
};
const CELL_BLANK = {
  background: "var(--bN03)"
};
const MARK_RING = "var(--eXd9a8ff)";
const DIFF_RING = "var(--eXffd27a)";
const BAD_TINT = "var(--bR228)";
const STEP_TINT = "var(--bV122)";
function NonogramSolverTool() {
  // Follows the page theme: the accent maths in the kit is read at render.
  Kit.useTheme();
  const {
    colors,
    fonts,
    smallLabel,
    btn
  } = Kit;
  const [width, setWidth] = useState(DEFAULT_DIM);
  const [height, setHeight] = useState(DEFAULT_DIM);
  const [rowText, setRowText] = useState(() => new Array(DEFAULT_DIM).fill(""));
  const [colText, setColText] = useState(() => new Array(DEFAULT_DIM).fill(""));
  const [marks, setMarks] = useState(() => new Int8Array(MAX_DIM * MAX_DIM).fill(UNKNOWN));
  const [paint, setPaint] = useState(null); // null (off), FILL, EMPTY or UNKNOWN
  const [zoom, setZoom] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [cancelled, setCancelled] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [loadNote, setLoadNote] = useState(null);
  // result: null, or the solver's answer plus { key, W, H, known } for the input it answered.
  const [result, setResult] = useState(null);
  const [picture, setPicture] = useState(0);
  const [showSteps, setShowSteps] = useState(false);
  // Set once the popup explaining an impossible puzzle has been closed, so it
  // stays shut until the clues change or Solve is pressed again.
  const [reasonClosed, setReasonClosed] = useState(false);
  const rowClues = useMemo(() => {
    const out = [];
    for (let r = 0; r < height; r++) out.push(parseClue(rowText[r]));
    return out;
  }, [rowText, height]);
  const colClues = useMemo(() => {
    const out = [];
    for (let c = 0; c < width; c++) out.push(parseClue(colText[c]));
    return out;
  }, [colText, width]);
  const known = useMemo(() => {
    const out = new Int8Array(width * height);
    for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) out[r * width + c] = marks[sheetIdx(r, c)];
    return out;
  }, [marks, width, height]);
  const hasMarks = known.some(v => v !== UNKNOWN);
  const marksCode = hasMarks ? encodeMarks(known, width, height) : "";
  const currentKey = clueKey(width, height, rowClues, colClues) + "|" + marksCode;
  const loadClues = (W, H, rClues, cClues) => {
    setWidth(W);
    setHeight(H);
    setRowText(rClues.map(c => c.join(" ")));
    setColText(cClues.map(c => c.join("\n")));
  };
  const setMarksFrom = (W, H, list) => {
    const sheet = new Int8Array(MAX_DIM * MAX_DIM).fill(UNKNOWN);
    if (list) for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) sheet[sheetIdx(r, c)] = list[r * W + c];
    setMarks(sheet);
  };
  Kit.useSharedLoad(s => {
    const got = readSharedState(s);
    if (!got) return false;
    loadClues(got.W, got.H, got.rowClues, got.colClues);
    setMarksFrom(got.W, got.H, got.known);
    return true;
  });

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
  const finish = (job, out) => {
    if (jobRef.current !== job.id) return;
    setBusy(false);
    setProgress(null);
    setPicture(0);
    setShowSteps(false);
    setResult({
      ...out,
      key: job.key,
      W: job.w,
      H: job.h,
      known: job.known
    });
  };

  // Without a worker the search shares the page's thread, so it gets a short
  // time limit instead of the full work budget.
  const solveHere = job => {
    setTimeout(() => {
      if (jobRef.current !== job.id) return;
      let out;
      try {
        out = solveNonogram(job.w, job.h, job.rowClues, job.colClues, {
          known: job.known,
          timeCapMs: MAIN_THREAD_TIME_CAP_MS
        });
      } catch (err) {
        out = {
          status: "error",
          reason: String(err && err.message ? err.message : err)
        };
      }
      finish(job, out);
    }, 20);
  };
  const solve = () => {
    if (busy) return;
    const job = {
      id: ++jobRef.current,
      key: currentKey,
      w: width,
      h: height,
      rowClues,
      colClues,
      known: hasMarks ? known : null
    };
    setBusy(true);
    setCancelled(false);
    setReasonClosed(false);
    setProgress(null);
    setLoadNote(null);
    let worker = workerRef.current;
    if (!worker && typeof Worker !== "undefined") {
      try {
        worker = workerRef.current = new Worker("nonogram-worker.js");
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
      finish(job, d.error ? {
        status: "error",
        reason: d.error
      } : d.result);
    };
    worker.onerror = e => {
      if (e && e.preventDefault) e.preventDefault();
      stopWorker();
      if (jobRef.current === job.id) solveHere(job);
    };
    const {
      key,
      ...message
    } = job;
    worker.postMessage(message);
  };
  const cancel = () => {
    jobRef.current++;
    stopWorker();
    setBusy(false);
    setProgress(null);
    setCancelled(true);
  };
  const applySize = (w, h) => {
    setWidth(w);
    setHeight(h);
    setRowText(prev => fitTexts(prev, h));
    setColText(prev => fitTexts(prev, w));
  };
  const clearAll = () => {
    setRowText(new Array(height).fill(""));
    setColText(new Array(width).fill(""));
    setMarks(new Int8Array(MAX_DIM * MAX_DIM).fill(UNKNOWN));
    setResult(null);
    setCancelled(false);
    setLoadNote(null);
  };

  // ---- typing clues ----
  // Column boxes rewrite spaces and commas as new lines, which makes React put
  // the caret at the end; it is put back where the typing happened. The text on
  // each side of the caret is tidied separately, so a space typed next to an
  // existing line break still opens a new line for the next number.
  const colRefs = useRef([]);
  const caretRef = useRef(null);
  const layoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
  layoutEffect(() => {
    const want = caretRef.current;
    if (!want) return;
    caretRef.current = null;
    const el = colRefs.current[want.c];
    if (el && document.activeElement === el) el.setSelectionRange(want.pos, want.pos);
  });
  const setRowAt = (i, v) => setRowText(prev => {
    const n = prev.slice();
    n[i] = v;
    return n;
  });
  const setColAt = (i, el) => {
    const raw = el.value;
    const caret = el.selectionStart;
    const before = toColumnText(raw.slice(0, caret));
    const next = before + toColumnText(raw.slice(caret));
    if (next !== raw) caretRef.current = {
      c: i,
      pos: before.length
    };
    setColText(prev => {
      const n = prev.slice();
      n[i] = next;
      return n;
    });
  };

  // ---- the board ----
  const fitRef = useRef(null);
  const longestRow = rowText.slice(0, height).reduce((m, t) => Math.max(m, String(t || "").trim().length), 0);
  const rowClueW = Math.max(40, Math.ceil(Math.max(3, longestRow) * ROW_CHAR_W + 14));
  const fitSize = Kit.useFitCellSize(fitRef, {
    count: width,
    gap: 0,
    min: ZOOM_MIN,
    max: 34,
    extra: rowClueW + 2
  });
  const cell = zoom !== null ? zoom : fitSize;
  const shown = result && result.grid !== undefined ? result : null;
  const stale = !!(shown && shown.key !== currentKey);
  const pictureGrid = shown ? picture === 1 && shown.grid2 ? shown.grid2 : shown.grid : null;

  // Replay: the grid after the first `step` recorded steps.
  const steps = shown && shown.steps ? shown.steps : [];
  const playback = Kit.usePlayback(steps.length, 320);
  const replaying = showSteps && steps.length > 0 && !stale;
  const replayGrid = useMemo(() => {
    if (!replaying) return null;
    const g = new Int8Array(shown.W * shown.H).fill(UNKNOWN);
    if (shown.known) g.set(shown.known);
    const end = playback.step ? steps[playback.step - 1].to : 0;
    for (let i = 0; i < end; i++) {
      const code = shown.codes[i];
      g[Math.floor(code / 3)] = code % 3 - 1;
    }
    return g;
  }, [replaying, shown, playback.step]);
  const currentStep = replaying && playback.step ? steps[playback.step - 1] : null;
  const stepCells = useMemo(() => {
    const set = new Set();
    if (currentStep && currentStep.to - currentStep.from <= 3) {
      for (let i = currentStep.from; i < currentStep.to; i++) set.add(Math.floor(shown.codes[i] / 3));
    }
    return set;
  }, [currentStep, shown]);

  // What each square shows, before marks and highlights.
  const baseGrid = replaying ? replayGrid : pictureGrid;
  const baseW = shown ? shown.W : width,
    baseH = shown ? shown.H : height;
  const diffSet = useMemo(() => {
    const set = new Set();
    if (shown && shown.grid2) for (let i = 0; i < shown.grid.length; i++) if (shown.grid[i] !== shown.grid2[i]) set.add(i);
    return set;
  }, [shown]);
  const badLines = shown && !stale && shown.status === "none" ? shown.badLines || [] : [];
  const badRow = new Set(badLines.filter(l => l < height));
  const badCol = new Set(badLines.filter(l => l >= height).map(l => l - height));
  const stepLine = currentStep && !stale ? currentStep.line : -1;

  // ---- painting squares ----
  const paintRef = useRef(null);
  const paintActive = paint !== null;
  const paintAt = idx => {
    if (idx === paintRef.current.last) return;
    paintRef.current.last = idx;
    const r = Math.floor(idx / width),
      c = idx % width;
    setMarks(prev => {
      if (prev[sheetIdx(r, c)] === paint) return prev;
      const next = prev.slice();
      next[sheetIdx(r, c)] = paint;
      return next;
    });
  };
  useEffect(() => {
    const up = () => {
      paintRef.current = null;
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);
  const onBoardPointerDown = e => {
    if (!paintActive) return;
    const idx = e.target && e.target.dataset ? e.target.dataset.idx : undefined;
    if (idx === undefined) return;
    e.preventDefault();
    paintRef.current = {
      last: -1
    };
    paintAt(parseInt(idx, 10));
  };
  const onBoardPointerMove = e => {
    if (!paintRef.current) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const idx = el && el.dataset ? el.dataset.idx : undefined;
    if (idx !== undefined) paintAt(parseInt(idx, 10));
  };

  // ---- layout ----
  const clueFont = Math.max(9, Math.min(12, Math.round(cell * 0.5)));
  const lineH = Math.round(clueFont * 1.25);
  const colLines = colText.slice(0, width).reduce((m, t) => Math.max(m, String(t || "").split("\n").length), 1);
  const headerLines = Math.max(3, colLines + 1);
  const headerHeight = headerLines * lineH + 8;
  const clueBox = {
    boxSizing: "border-box",
    margin: 0,
    border: "1px solid " + colors.border,
    background: "var(--bDB6)",
    color: "var(--iXffffff)",
    outline: "none",
    borderRadius: 0
  };
  const headerCells = [];
  for (let c = 0; c < width; c++) {
    const text = colText[c] || "";
    const lines = text ? text.split("\n").length : 1;
    const bad = badCol.has(c),
      current = stepLine === height + c;
    headerCells.push(/*#__PURE__*/React.createElement("div", {
      key: "h" + c,
      style: {
        width: cell,
        height: headerHeight,
        background: c % 2 === 0 ? "var(--bN03)" : "transparent"
      }
    }, /*#__PURE__*/React.createElement("textarea", {
      ref: el => {
        colRefs.current[c] = el;
      },
      value: text,
      onChange: e => setColAt(c, e.target),
      placeholder: "-",
      spellCheck: false,
      "aria-label": "Column " + (c + 1) + " clue",
      "aria-invalid": bad ? true : undefined,
      title: "Column " + (c + 1) + ": one number per line",
      style: {
        ...clueBox,
        display: "block",
        width: cell,
        height: headerHeight,
        resize: "none",
        overflow: "hidden",
        padding: Math.max(4, (headerLines - lines) * lineH + 4) + "px 0 4px",
        textAlign: "center",
        font: "500 " + clueFont + "px/" + lineH + "px " + fonts.mono,
        letterSpacing: "-.04em",
        whiteSpace: "pre",
        overflowWrap: "normal",
        ...(bad ? {
          borderColor: colors.red,
          background: "var(--bR218)"
        } : current ? {
          borderColor: colors.violet,
          background: "var(--bV116)"
        } : null)
      }
    })));
  }
  const bodyCells = [];
  for (let r = 0; r < height; r++) {
    const badR = badRow.has(r),
      currentR = stepLine === r;
    bodyCells.push(/*#__PURE__*/React.createElement("input", {
      key: "ri" + r,
      type: "text",
      value: rowText[r] || "",
      onChange: e => setRowAt(r, e.target.value),
      placeholder: "-",
      spellCheck: false,
      "aria-label": "Row " + (r + 1) + " clue",
      "aria-invalid": badR ? true : undefined,
      style: {
        ...clueBox,
        width: rowClueW,
        height: cell,
        padding: "0 6px",
        textAlign: "right",
        font: "500 " + ROW_FONT + "px/1 " + fonts.mono,
        ...(badR ? {
          borderColor: colors.red,
          background: "var(--bR218)"
        } : currentR ? {
          borderColor: colors.violet,
          background: "var(--bV116)"
        } : null)
      }
    }));
    for (let c = 0; c < width; c++) {
      const idx = r * width + c;
      const inBase = r < baseH && c < baseW;
      const bi = r * baseW + c;
      const mark = marks[sheetIdx(r, c)];
      let value = null;
      let faded = false;
      if (baseGrid && inBase) {
        value = baseGrid[bi];
        faded = stale;
      }
      // A mark shows at full strength over a faded or missing answer.
      const markShown = mark !== UNKNOWN && (value === null || faded || replaying);
      const shownValue = markShown && !replaying ? mark : value;
      const isStepCell = baseGrid && inBase && !faded && replaying && stepCells.has(bi);
      const isDiff = baseGrid && inBase && !faded && !replaying && diffSet.has(bi);
      const ring = isStepCell ? MARK_RING : isDiff ? DIFF_RING : mark !== UNKNOWN ? "var(--eV175)" : null;
      const isBad = badRow.has(r) || badCol.has(c);
      const onStepLine = stepLine === r || stepLine === height + c;
      const tint = isBad ? BAD_TINT : onStepLine ? STEP_TINT : null;
      const flags = (mark !== UNKNOWN ? mark === FILL ? "mark-fill " : "mark-empty " : "") + (isDiff ? "diff " : "") + (isBad ? "bad " : "") + (onStepLine ? "step-line " : "") + (isStepCell ? "step-cell " : "") + (faded ? "faded" : "");
      bodyCells.push(/*#__PURE__*/React.createElement(BoardCell, {
        key: "c" + idx,
        idx: idx,
        value: shownValue,
        cell: cell,
        faded: faded && !(markShown && !replaying),
        ring: ring,
        tint: tint,
        flags: flags.trim(),
        thickLeft: c % 5 === 0,
        thickTop: r % 5 === 0,
        paintable: paintActive
      }));
    }
  }

  // ---- status ----
  let statusKind = "neutral";
  let statusText;
  if (busy) {
    statusText = progress ? (PHASE_TEXT[progress.phase] || "Solving") + "… " + Math.round(progress.fraction * 100) + "%" : "Solving…";
  } else if (cancelled) {
    statusText = "Cancelled.";
  } else if (!shown) {
    if (result && result.status === "error") {
      statusKind = "error";
      statusText = "The solver could not run on this input: " + result.reason;
    } else if (loadNote) statusText = loadNote;else statusText = "";
  } else {
    const s = shown.status;
    if (s === "unique") {
      statusKind = "success";
      statusText = "Solved. This is the only picture that fits the clues.";
    } else if (s === "multiple") {
      statusKind = "warn";
      statusText = "More than one picture fits these clues. Two of them are shown: switch with Picture 1 and Picture 2. The squares that differ are outlined in amber.";
    } else if (s === "found") {
      statusKind = "warn";
      statusText = "This picture fits every clue, but the solver ran out of time before it could check whether it's the only one.";
    } else if (s === "capped") {
      statusKind = "warn";
      const open = shown.grid.filter(v => v === UNKNOWN).length;
      statusText = "The solver ran out of time before finding a picture or proving there is none. " + (open < shown.grid.length ? "Filled and dotted squares are certain; the " + plural(open, "square", "squares") + " marked ? are still open." : "Nothing could be settled for certain yet.") + " Marking squares you already know can help it along.";
    } else if (s === "none") {
      statusKind = "error";
      statusText = "No picture fits these clues — see the message.";
    } else {
      statusKind = "error";
      statusText = "The solver could not run on this input: " + shown.reason;
    }
    if (stale) {
      statusKind = "neutral";
      statusText = "Out of date: the clues or marked squares changed since this answer.";
    }
  }

  // Why the puzzle is impossible. It goes in the popup, so the status line can
  // stay one short line. An out-of-date answer never opens it.
  const impossibleReason = !busy && !cancelled && shown && !stale && shown.status === "none" ? "No picture fits these clues. " + shown.reason : null;
  const sectionTitle = {
    margin: 0,
    textAlign: "center",
    font: "700 clamp(1.5rem,4vw,1.9rem)/1.1 " + fonts.display,
    letterSpacing: ".05em",
    color: "var(--iXffffff)",
    textShadow: Kit.sectionTitleGlow()
  };
  const legend = (style, label, content) => /*#__PURE__*/React.createElement("span", {
    style: {
      display: "flex",
      alignItems: "center",
      gap: 7
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      width: 14,
      height: 14,
      display: "grid",
      placeItems: "center",
      boxSizing: "border-box",
      border: "1px solid " + colors.border,
      ...style
    }
  }, content), /*#__PURE__*/React.createElement("span", {
    style: smallLabel
  }, label));
  // The legend in the information panel. Every square is a real BoardCell, so
  // it can never drift from the board.
  const LEG = 22;
  const legendCell = (value, extra) => /*#__PURE__*/React.createElement(BoardCell, _extends({
    value: value,
    cell: LEG
  }, extra));
  const clueStrip = /*#__PURE__*/React.createElement("span", {
    style: {
      display: "flex"
    }
  }, [FILL, FILL, FILL, EMPTY, FILL].map((v, i) => /*#__PURE__*/React.createElement(BoardCell, {
    key: i,
    value: v,
    cell: 18
  })));
  const legendItems = [{
    symbol: legendCell(FILL),
    name: "Filled",
    text: "part of the picture"
  }, {
    symbol: legendCell(EMPTY),
    name: "Empty",
    text: "crossed off: nothing can go here"
  }, {
    symbol: legendCell(UNKNOWN),
    name: "Open (?)",
    text: "still undecided when the search ran out"
  }, {
    symbol: legendCell(FILL, {
      ring: MARK_RING
    }),
    name: "Marked by you",
    text: "a square you filled or crossed in yourself"
  }, {
    symbol: legendCell(FILL, {
      ring: DIFF_RING
    }),
    name: "Differs",
    text: "this square is not the same in Picture 1 and Picture 2"
  }, {
    symbol: legendCell(FILL, {
      tint: BAD_TINT
    }),
    name: "Red",
    text: "the row or column whose clue cannot be satisfied"
  }, {
    symbol: clueStrip,
    name: "Clue 3 1",
    text: "the runs of filled squares in order, at least one empty square between them: left to right in a row, top to bottom in a column"
  }];
  const choice = (label, value, title) => /*#__PURE__*/React.createElement("button", {
    key: label,
    type: "button",
    "data-paint": label.toLowerCase(),
    "aria-pressed": paint === value,
    title: title,
    onClick: () => setPaint(paint === value && value !== null ? null : value),
    style: {
      ...btn(paint === value),
      minHeight: 32,
      padding: "0 10px"
    }
  }, label);
  return /*#__PURE__*/React.createElement(Kit.ToolPage, null, /*#__PURE__*/React.createElement(Kit.ToolHeader, {
    title: "Nonogram Solver",
    infoOpen: infoOpen,
    onToggleInfo: () => setInfoOpen(!infoOpen)
  }), /*#__PURE__*/React.createElement(Kit.InfoPanel, {
    open: infoOpen
  }, /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "What it does"
  }, "Give it the row and column clues from a nonogram (also sold as Picross, Griddlers or Paint by Numbers) and it finds the picture, tells you whether that picture is the only one, and can replay how it got there step by step."), /*#__PURE__*/React.createElement(Kit.InfoSteps, {
    items: ["Set Rows and Columns, up to " + MAX_DIM + " each. Click a number to type it.", "Type each row’s clue into the box on its left: 3 1 2 or 3,1,2 both work. Column clues go in the boxes on top, one number per line; a space or comma starts the next line. Leave a box blank for a line with no filled squares.", "Already know some squares? Pick Filled or Crossed under Rows and Columns and click or drag across the board. Clear removes a mark. The solver keeps them, and tells you if they can’t be right.", "Press Solve. Big puzzles show progress and can be cancelled. After an edit the old answer stays on the board, faded, until you solve again.", "Press Show Steps to replay the solve: each line it filled in, every guess and every dead end, with the line being worked on highlighted."]
  }), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Legend"
  }, /*#__PURE__*/React.createElement(Kit.LegendList, {
    items: legendItems
  })), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Good to know"
  }, "White squares are filled and dark dotted ones are empty. Squares you marked have a violet outline. When more than one picture fits, Picture 1 and Picture 2 switch between two of them and the squares that differ are outlined in amber. When no picture fits, it names the row or column that can\u2019t be satisfied and marks it red. Copy Link gives a link that reopens the clues and your marked squares, and the last puzzle is remembered on this device. The + and \u2212 buttons above the board change the square size and Fit sizes it to the screen; on a phone, zoom in and scroll the board sideways."), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Limits"
  }, "Hand-made puzzles, even large ones, usually solve in well under a second. Random grids are much harder, especially big ones where under half the squares are filled: those can fit a huge number of pictures that are hard to tell apart. The search stops after a fixed amount of work (the same on every device), then shows what it has: a picture it couldn\u2019t prove is the only one, or the squares it proved with ? on the rest. The replay records the first ", STEP_CAP.toLocaleString(), " steps. While Filled, Crossed or Clear is picked, dragging on the board marks squares instead of scrolling; pick it again to turn it off.")), /*#__PURE__*/React.createElement(Kit.Panel, null, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 20,
      alignItems: "center",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement(Kit.Stepper, {
    id: "nono-rows",
    label: "Rows",
    value: height,
    min: 1,
    max: MAX_DIM,
    onChange: v => applySize(width, v),
    accent: colors.red
  }), /*#__PURE__*/React.createElement(Kit.Stepper, {
    id: "nono-columns",
    label: "Columns",
    value: width,
    min: 1,
    max: MAX_DIM,
    onChange: v => applySize(v, height),
    accent: colors.blue
  })), /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Mark squares",
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 6,
      alignItems: "center",
      justifyContent: "center"
    }
  }, choice("Filled", FILL, "Mark squares you know are filled"), choice("Crossed", EMPTY, "Mark squares you know are empty"), choice("Clear", UNKNOWN, "Remove marks"))), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true
  }, /*#__PURE__*/React.createElement("h2", {
    style: sectionTitle
  }, "Board"), /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Zoom",
    style: {
      display: "flex",
      gap: 6,
      alignItems: "center",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    "aria-label": "Bigger squares",
    disabled: cell >= ZOOM_MAX,
    style: {
      ...btn(false),
      minWidth: 30,
      minHeight: 30,
      opacity: cell >= ZOOM_MAX ? 0.45 : 1
    },
    onClick: () => setZoom(Math.min(ZOOM_MAX, cell + ZOOM_STEP))
  }, "+"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    "aria-pressed": zoom === null,
    style: {
      ...btn(zoom === null),
      minHeight: 30,
      padding: "0 10px"
    },
    onClick: () => setZoom(null),
    title: "Fit the board to the width"
  }, "Fit"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    "aria-label": "Smaller squares",
    disabled: cell <= ZOOM_MIN,
    style: {
      ...btn(false),
      minWidth: 30,
      minHeight: 30,
      opacity: cell <= ZOOM_MIN ? 0.45 : 1
    },
    onClick: () => setZoom(Math.max(ZOOM_MIN, cell - ZOOM_STEP))
  }, "\u2212")), stale ? /*#__PURE__*/React.createElement("span", {
    "data-stale": true,
    style: {
      padding: "4px 10px",
      border: "1px solid " + colors.amber,
      color: colors.amber,
      font: "700 12px/1.3 " + fonts.mono,
      letterSpacing: ".04em"
    }
  }, "Out of date") : null, /*#__PURE__*/React.createElement("div", {
    ref: fitRef,
    "data-board-scroll": true,
    style: {
      width: "100%",
      maxWidth: "100%",
      minWidth: 0,
      overflowX: "auto"
    }
  }, /*#__PURE__*/React.createElement("div", {
    "data-board": true,
    onPointerDown: onBoardPointerDown,
    onPointerMove: onBoardPointerMove,
    style: {
      display: "grid",
      gridTemplateColumns: rowClueW + "px repeat(" + width + ", " + cell + "px)",
      alignItems: "end",
      margin: "0 auto",
      width: "max-content",
      userSelect: paintActive ? "none" : undefined
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      height: headerHeight
    }
  }), headerCells, bodyCells)), shown && shown.grid2 && !replaying ? /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Picture",
    style: {
      display: "flex",
      gap: 6,
      justifyContent: "center"
    }
  }, [0, 1].map(p => /*#__PURE__*/React.createElement("button", {
    key: p,
    type: "button",
    "aria-pressed": picture === p,
    onClick: () => setPicture(p),
    style: {
      ...btn(picture === p),
      minHeight: 32,
      padding: "0 12px"
    }
  }, "Picture ", p + 1))) : null, shown && shown.grid || hasMarks ? /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 18,
      flexWrap: "wrap",
      justifyContent: "center",
      alignItems: "center"
    }
  }, legend(CELL_FILL, "Filled"), legend(CELL_EMPTY, "Empty", /*#__PURE__*/React.createElement("span", {
    style: {
      width: 3,
      height: 3,
      borderRadius: "50%",
      background: "var(--bN4)"
    }
  })), shown && shown.grid && shown.grid.some(v => v === UNKNOWN) || replaying ? legend(CELL_UNKNOWN, "Open") : null, hasMarks ? legend({
    ...CELL_BLANK,
    outline: "2px solid var(--eV175)",
    outlineOffset: -2
  }, "Marked by you") : null, diffSet.size && !replaying ? legend({
    ...CELL_BLANK,
    outline: "2px solid " + DIFF_RING,
    outlineOffset: -2
  }, "Differs") : null) : null, /*#__PURE__*/React.createElement(Kit.ActionBar, null, /*#__PURE__*/React.createElement(Kit.SolveButton, {
    onClick: solve,
    busy: busy
  }), busy ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "cancel",
    onClick: cancel,
    title: "Stop the search"
  }, "Cancel") : /*#__PURE__*/React.createElement(Kit.ClearButton, {
    onClick: clearAll,
    title: "Empty every clue and marked square"
  })), /*#__PURE__*/React.createElement(Kit.ActionBar, null, shown && steps.length && !stale ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "steps",
    pressed: showSteps,
    onClick: () => {
      setShowSteps(v => !v);
      playback.reset();
    },
    title: "Replay the solve one step at a time"
  }, "Show Steps") : null, /*#__PURE__*/React.createElement(Kit.CopyLinkButton, {
    getState: () => ({
      r: height,
      c: width,
      rc: rowClues.map(c => c.join(" ")).join(","),
      cc: colClues.map(c => c.join(" ")).join(","),
      ...(hasMarks ? {
        k: marksCode
      } : null)
    })
  })), replaying ? /*#__PURE__*/React.createElement("div", {
    "data-replay": true,
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: 8,
      width: "100%"
    }
  }, /*#__PURE__*/React.createElement(Kit.Playback, {
    step: playback.step,
    total: steps.length,
    playing: playback.playing,
    setStep: playback.setStep,
    togglePlay: playback.togglePlay
  }), /*#__PURE__*/React.createElement("p", {
    "data-step-text": true,
    style: {
      margin: 0,
      maxWidth: "40rem",
      textAlign: "center",
      font: "600 13.5px/1.6 " + fonts.body,
      color: colors.ink,
      textWrap: "pretty"
    }
  }, currentStep ? currentStep.text : shown.known && shown.known.some(v => v !== UNKNOWN) ? "The start: only the squares you marked." : "The start: an empty grid."), shown.stepsTruncated && playback.step === steps.length ? /*#__PURE__*/React.createElement("span", {
    style: {
      font: "500 12px/1.4 " + fonts.body,
      color: colors.inkDim
    }
  }, "The replay stops here: only the first ", steps.length.toLocaleString(), " steps were recorded.") : null) : null, busy && progress ? /*#__PURE__*/React.createElement("div", {
    role: "progressbar",
    "aria-label": PHASE_TEXT[progress.phase] || "Solving",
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
  })) : null, /*#__PURE__*/React.createElement(Kit.Status, {
    kind: statusKind
  }, statusText)), /*#__PURE__*/React.createElement(Kit.Dialog, {
    open: !!impossibleReason && !reasonClosed,
    tone: "error",
    title: "This puzzle is impossible to solve",
    onClose: () => setReasonClosed(true)
  }, impossibleReason));
}
function BoardCell({
  idx,
  value,
  cell,
  faded,
  ring,
  tint,
  flags,
  thickLeft,
  thickTop,
  paintable
}) {
  const base = value === FILL ? CELL_FILL : value === EMPTY ? CELL_EMPTY : value === UNKNOWN ? CELL_UNKNOWN : CELL_BLANK;
  return /*#__PURE__*/React.createElement("div", {
    "data-idx": idx,
    "data-cell": value === FILL ? "fill" : value === EMPTY ? "empty" : value === UNKNOWN ? "unknown" : "blank",
    "data-flags": flags || undefined,
    style: {
      position: "relative",
      width: cell,
      height: cell,
      boxSizing: "border-box",
      display: "grid",
      placeItems: "center",
      borderRight: "1px solid var(--eN16)",
      borderBottom: "1px solid var(--eN16)",
      borderLeft: thickLeft ? "1px solid var(--eN45)" : "1px solid var(--eN16)",
      borderTop: thickTop ? "1px solid var(--eN45)" : "1px solid var(--eN16)",
      ...base,
      opacity: faded ? 0.4 : 1,
      boxShadow: tint ? "inset 0 0 0 " + cell + "px " + tint : undefined,
      outline: ring ? "2px solid " + ring : undefined,
      outlineOffset: -2,
      cursor: paintable ? "crosshair" : undefined,
      touchAction: paintable ? "none" : "manipulation"
    }
  }, value === EMPTY ? /*#__PURE__*/React.createElement("span", {
    style: {
      width: 3,
      height: 3,
      borderRadius: "50%",
      background: "var(--bN28)",
      pointerEvents: "none"
    }
  }) : value === UNKNOWN ? /*#__PURE__*/React.createElement("span", {
    style: {
      font: "700 " + Math.max(8, Math.round(cell * 0.45)) + "px/1 " + Kit.fonts.mono,
      color: "var(--iXffffff)",
      pointerEvents: "none"
    }
  }, "?") : null);
}
module.exports = {
  NonogramSolverTool,
  solveNonogram,
  UNKNOWN,
  EMPTY,
  FILL,
  MAX_DIM,
  solverInternals: {
    solveLine,
    createSearch,
    checkClues,
    satisfies,
    cluesFromPicture,
    runsOf,
    parseClue,
    encodeMarks,
    decodeMarks,
    readSharedState,
    toColumnText,
    fitTexts,
    luby
  }
};