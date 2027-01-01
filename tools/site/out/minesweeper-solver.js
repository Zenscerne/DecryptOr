// Generated from minesweeper-solver.jsx by tools/site/solvers.mjs. Don't edit it.
// Minesweeper Solver: from a partially revealed board it proves which unknown
// squares are safe and which are mines, then gives the exact mine probability
// for the rest. Algorithm: trivial counting rules -> subset elimination between
// overlapping constraints -> exhaustive counting of every satisfying mine
// assignment per connected frontier component, binomial-weighted by the mine
// total when one is supplied.
//
// The counting step works on groups of squares rather than single squares:
// squares covered by exactly the same numbers are interchangeable, so a group of
// s squares holding j mines stands for C(s, j) layouts at once. One radius-3
// number covers 48 squares but is a single group, so it costs 49 steps instead
// of billions. The search has a work budget instead of a square count.
//
// An area with too many layouts to count is sampled instead (a random walk
// that refills a few groups of squares at a time), so it still gets odds,
// marked as approximate. Nothing is ever proven safe or a mine from samples.
//
// The solve runs in /tools/minesweeper-worker.js, which loads this same file, so
// everything above the UI section must stay free of DOM and React use.

const {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef
} = React;
// Guarded so the solver can also be loaded in Node and in the worker.
const Kit = typeof window !== "undefined" && window.createToolKit ? window.createToolKit(React) : null;
const UNKNOWN = -1;
// Below zero, so a clue can be any number however large the counting area is.
const FLAG = -2;
// A square that can't hold a mine and shows no number (a wall, or a gap in an
// oddly shaped board). Numbers count it as nothing, and it is never guessed.
const FREE = -3;

// Search budget per solve: DFS steps plus (recorded layouts × groups). The work
// cap is what normally stops a search, so the same board gives the same answer
// on a fast desktop and a slow phone; the time cap is only a safety net.
const WORK_CAP = 60000000;
const TIME_CAP_MS = 60000;
// On the main thread (no worker available) the page must not lock up for long.
const MAIN_THREAD_TIME_CAP_MS = 4000;
// Block updates in one sampling run (each one refills the groups of a number or two).
// Measured on expert boards against exact counting: 100k steps gave odds within
// 2 points, 400k within 1 point but four times slower; 200k sits between.
const SAMPLE_STEPS = 200000;
const CONFLICT_TIME_MS = 3000;
const CONSTRAINT_CAP = 3000;
const MIN_DIM = 2;
const MAX_W = 30;
const MAX_H = 20;
const START_W = 9;
const START_H = 9;

// ---------------------------------------------------------------------
// board plumbing
// ---------------------------------------------------------------------

// Which squares a number counts. Classic Minesweeper is the 3×3 square around
// it (radius 1, square); variants count a bigger square, a diamond, a plus, only
// the diagonals, only the ring at exactly the radius, or a knight's moves.
// reach: how far the shape can reach for a radius (a knight always reaches 2);
// usesRadius: false when the radius doesn't change the shape.
const SHAPES = {
  square: {
    label: "Square",
    includes: (dx, dy, r) => Math.max(Math.abs(dx), Math.abs(dy)) <= r
  },
  diamond: {
    label: "Diamond",
    includes: (dx, dy, r) => Math.abs(dx) + Math.abs(dy) <= r
  },
  cross: {
    label: "Plus",
    includes: (dx, dy, r) => (dx === 0 || dy === 0) && Math.abs(dx) + Math.abs(dy) <= r
  },
  diagonal: {
    label: "X",
    includes: (dx, dy, r) => Math.abs(dx) === Math.abs(dy) && Math.abs(dx) <= r
  },
  ring: {
    label: "Ring",
    includes: (dx, dy, r) => Math.max(Math.abs(dx), Math.abs(dy)) === r
  },
  knight: {
    label: "Knight",
    reach: () => 2,
    usesRadius: false,
    includes: (dx, dy) => Math.abs(dx) * Math.abs(dy) === 2
  }
};
const MAX_RADIUS = 3;
const MAX_MINE_VALUE = 5;
function shapeReach(radius, shape) {
  const s = SHAPES[shape] || SHAPES.square;
  return s.reach ? s.reach(radius) : radius;
}
function neighborOffsets(radius, shape) {
  const includes = (SHAPES[shape] || SHAPES.square).includes;
  const reach = shapeReach(radius, shape);
  const out = [];
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      if ((dx !== 0 || dy !== 0) && includes(dx, dy, radius)) out.push([dx, dy]);
    }
  }
  return out;
}

// Hex boards use "odd-r" rows: every odd row sits half a square to the right.
// Converting to axial coordinates turns hex steps into plain arithmetic.
function hexDistance(x1, y1, x2, y2) {
  const q1 = x1 - (y1 - (y1 & 1)) / 2;
  const q2 = x2 - (y2 - (y2 & 1)) / 2;
  const dq = q2 - q1,
    dr = y2 - y1;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

// The largest number a square can show: the size of its counting area.
function areaSize(radius, shape, grid) {
  return grid === "hex" ? 3 * radius * (radius + 1) : neighborOffsets(radius, shape).length;
}

// Hex rows only line up across the top/bottom seam when the height is even.
function wrapsVertically(grid, h, wrap) {
  return wrap && (grid !== "hex" || h % 2 === 0);
}

// With wraparound a square near an edge counts squares on the far side. On a
// board narrower than the counting area two offsets can land on the same
// square; it is still one square, so it is counted once, and never itself.
function neighborTable(w, h, radius = 1, shape = "square", grid = "square", wrap = false) {
  const hex = grid === "hex";
  const includes = (SHAPES[shape] || SHAPES.square).includes;
  const wrapY = wrapsVertically(grid, h, wrap);
  const reach = hex ? radius : shapeReach(radius, shape);
  const out = new Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const arr = [];
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (hex ? hexDistance(x, y, x + dx, y + dy) > radius : !includes(dx, dy, radius)) continue;
          let nx = x + dx,
            ny = y + dy;
          if (wrap) nx = (nx % w + w) % w;
          if (wrapY) ny = (ny % h + h) % h;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const j = ny * w + nx;
          if (j !== i && arr.indexOf(j) === -1) arr.push(j);
        }
      }
      out[i] = arr;
    }
  }
  return out;
}

// ---------------------------------------------------------------------
// constraints, trivial rules and subset elimination
// ---------------------------------------------------------------------

// ignore: clue squares to treat as revealed but blank (used to find which
// numbers conflict with each other). mineValue: what one mine adds to a
// number, so a number is a count of mines times it.
function initialConstraints(w, h, cells, nb, ignore, mineValue = 1) {
  const list = [];
  for (let i = 0; i < w * h; i++) {
    const v = cells[i];
    if (v < 0 || ignore && ignore.has(i)) continue;
    let rest = v;
    const unk = [];
    for (const j of nb[i]) {
      if (cells[j] === FLAG) rest -= mineValue;else if (cells[j] === UNKNOWN) unk.push(j);
    }
    if (rest < 0 || rest % mineValue !== 0) return null;
    const k = rest / mineValue;
    if (k > unk.length) return null;
    if (unk.length) list.push({
      cells: unk,
      k
    });
  }
  return list;
}
function simplifyPass(list, known, state) {
  const byKey = new Map();
  let changed = false;
  for (const c of list) {
    let k = c.k;
    const cs = [];
    for (const x of c.cells) {
      const kv = known.get(x);
      if (kv === undefined) cs.push(x);else k -= kv;
    }
    if (k < 0 || k > cs.length) {
      state.inconsistent = true;
      return {
        list,
        changed
      };
    }
    if (cs.length === 0) continue;
    if (k === 0 || k === cs.length) {
      const v = k === 0 ? 0 : 1;
      for (const x of cs) {
        const prev = known.get(x);
        if (prev === undefined) {
          known.set(x, v);
          changed = true;
        } else if (prev !== v) {
          state.inconsistent = true;
          return {
            list,
            changed
          };
        }
      }
      continue;
    }
    const key = cs.join(",");
    const prev = byKey.get(key);
    if (prev === undefined) byKey.set(key, {
      cells: cs,
      k
    });else if (prev.k !== k) {
      state.inconsistent = true;
      return {
        list,
        changed
      };
    }
  }
  return {
    list: Array.from(byKey.values()),
    changed
  };
}

// A subset of B means B minus A is a tighter constraint. Iterating this to a
// fixed point is what cracks the 1-2-1 / 1-2-2-1 patterns that trivial counting
// cannot see.
function subsetPass(list, state) {
  const byKey = new Map();
  for (const c of list) byKey.set(c.cells.join(","), c);
  const sets = list.map(c => new Set(c.cells));
  const cellIndex = new Map();
  list.forEach((c, i) => {
    for (const x of c.cells) {
      let a = cellIndex.get(x);
      if (!a) {
        a = [];
        cellIndex.set(x, a);
      }
      a.push(i);
    }
  });
  let added = 0;
  for (let i = 0; i < list.length; i++) {
    const A = list[i];
    const cand = cellIndex.get(A.cells[0]) || [];
    for (const bi of cand) {
      if (bi === i) continue;
      const B = list[bi];
      if (B.cells.length <= A.cells.length) continue;
      const sB = sets[bi];
      let sub = true;
      for (const x of A.cells) if (!sB.has(x)) {
        sub = false;
        break;
      }
      if (!sub) continue;
      const sA = sets[i];
      const diff = B.cells.filter(x => !sA.has(x));
      const dk = B.k - A.k;
      if (dk < 0 || dk > diff.length) {
        state.inconsistent = true;
        return {
          list,
          added
        };
      }
      const key = diff.join(",");
      const prev = byKey.get(key);
      if (prev === undefined) {
        byKey.set(key, {
          cells: diff,
          k: dk
        });
        added++;
      } else if (prev.k !== dk) {
        state.inconsistent = true;
        return {
          list,
          added
        };
      }
    }
    if (byKey.size > CONSTRAINT_CAP) break;
  }
  return {
    list: Array.from(byKey.values()),
    added
  };
}
function deduce(w, h, cells, nb, ignore, mineValue) {
  const state = {
    inconsistent: false
  };
  const known = new Map();
  let list = initialConstraints(w, h, cells, nb, ignore, mineValue);
  if (list === null) return {
    known,
    list: [],
    inconsistent: true
  };
  for (let round = 0; round < 40; round++) {
    for (let guard = 0; guard < 60; guard++) {
      const r = simplifyPass(list, known, state);
      list = r.list;
      if (state.inconsistent) return {
        known,
        list,
        inconsistent: true
      };
      if (!r.changed) break;
    }
    if (list.length > CONSTRAINT_CAP) break;
    const s = subsetPass(list, state);
    list = s.list;
    if (state.inconsistent) return {
      known,
      list,
      inconsistent: true
    };
    if (s.added === 0) break;
  }
  for (let guard = 0; guard < 60; guard++) {
    const r = simplifyPass(list, known, state);
    list = r.list;
    if (state.inconsistent) return {
      known,
      list,
      inconsistent: true
    };
    if (!r.changed) break;
  }
  return {
    known,
    list,
    inconsistent: false
  };
}

// ---------------------------------------------------------------------
// connected components of the constraint graph
// ---------------------------------------------------------------------

function componentsOf(list) {
  const parent = new Map();
  const find = x => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r);
    while (parent.get(x) !== r) {
      const n = parent.get(x);
      parent.set(x, r);
      x = n;
    }
    return r;
  };
  for (const c of list) for (const x of c.cells) if (!parent.has(x)) parent.set(x, x);
  for (const c of list) {
    const a = find(c.cells[0]);
    for (let i = 1; i < c.cells.length; i++) {
      const b = find(c.cells[i]);
      if (a !== b) parent.set(b, a);
    }
  }
  const groups = new Map();
  for (const x of parent.keys()) {
    const r = find(x);
    let g = groups.get(r);
    if (!g) {
      g = {
        cells: [],
        cons: []
      };
      groups.set(r, g);
    }
    g.cells.push(x);
  }
  for (const c of list) groups.get(find(c.cells[0])).cons.push(c);
  const out = Array.from(groups.values());
  for (const g of out) g.cells.sort((a, b) => a - b);
  return out;
}

// ---------------------------------------------------------------------
// binomials as doubles. Every count here is a number of real mine layouts,
// at most 2^600 on the largest board, so a double never overflows; zero stays
// exactly zero, and "certainly safe / certainly a mine" is decided by flags,
// never by comparing two rounded totals.
// ---------------------------------------------------------------------

const pascal = [[1]];
function binomD(n, k) {
  if (n < 0 || k < 0 || k > n) return 0;
  while (pascal.length <= n) {
    const prev = pascal[pascal.length - 1];
    const row = new Float64Array(prev.length + 1);
    row[0] = 1;
    row[prev.length] = 1;
    for (let i = 1; i < prev.length; i++) row[i] = prev[i - 1] + prev[i];
    pascal.push(row);
  }
  return pascal[n][k];
}
function convolve(a, b) {
  const out = new Float64Array(a.length + b.length - 1);
  for (let i = 0; i < a.length; i++) {
    if (a[i] === 0) continue;
    for (let j = 0; j < b.length; j++) {
      if (b[j] === 0) continue;
      out[i + j] += a[i] * b[j];
    }
  }
  return out;
}

// ---------------------------------------------------------------------
// counting the layouts of one component
// ---------------------------------------------------------------------

// firstOnly: stop at the first valid layout and return it as `first` (per
// group mine counts), which is where the sampler starts.
function enumerateComponent(comp, budget, firstOnly = false) {
  const m = comp.cons.length;
  const ks = comp.cons.map(c => c.k);

  // Squares covered by exactly the same constraints form one group.
  const sigOf = new Map();
  comp.cons.forEach((c, ci) => {
    for (const x of c.cells) {
      let a = sigOf.get(x);
      if (!a) {
        a = [];
        sigOf.set(x, a);
      }
      a.push(ci);
    }
  });
  const groups = [];
  const groupByKey = new Map();
  for (const x of comp.cells) {
    const sig = sigOf.get(x);
    const key = sig.join(",");
    let g = groupByKey.get(key);
    if (!g) {
      g = {
        cells: [],
        cons: sig
      };
      groupByKey.set(key, g);
      groups.push(g);
    }
    g.cells.push(x);
  }
  const G = groups.length;
  const size = groups.map(g => g.cells.length);
  const consGroups = Array.from({
    length: m
  }, () => []);
  groups.forEach((g, gi) => {
    for (const ci of g.cons) consGroups[ci].push(gi);
  });

  // Visit groups so constraints close as early as possible (tight pruning).
  const order = [];
  const placed = new Uint8Array(G);
  const orderedCount = new Int32Array(m);
  while (order.length < G) {
    let bestCi = -1,
      bestScore = -Infinity;
    for (let ci = 0; ci < m; ci++) {
      if (orderedCount[ci] === consGroups[ci].length) continue;
      const score = orderedCount[ci] * 1000 - consGroups[ci].length;
      if (score > bestScore) {
        bestScore = score;
        bestCi = ci;
      }
    }
    if (bestCi === -1) {
      for (let gi = 0; gi < G; gi++) if (!placed[gi]) {
        placed[gi] = 1;
        order.push(gi);
      }
      break;
    }
    for (const gi of consGroups[bestCi]) {
      if (placed[gi]) continue;
      placed[gi] = 1;
      order.push(gi);
      for (const cj of groups[gi].cons) orderedCount[cj] += 1;
    }
  }
  const n = comp.cells.length;
  const cur = new Int32Array(m);
  const rem = new Int32Array(m);
  for (let ci = 0; ci < m; ci++) for (const gi of consGroups[ci]) rem[ci] += size[gi];
  const assign = new Int32Array(G);
  const byCount = new Float64Array(n + 1);
  const mineW = new Array(n + 1);
  const canMine = new Array(n + 1);
  const canClear = new Array(n + 1);
  let capped = false;
  let steps = 0;
  let first = null;
  function record(mines, weight) {
    if (firstOnly) {
      first = Int32Array.from(assign);
      capped = true;
      return;
    }
    byCount[mines] += weight;
    let mw = mineW[mines];
    if (!mw) {
      mw = mineW[mines] = new Float64Array(G);
      canMine[mines] = new Uint8Array(G);
      canClear[mines] = new Uint8Array(G);
    }
    const cm = canMine[mines],
      cc = canClear[mines];
    for (let gi = 0; gi < G; gi++) {
      const j = assign[gi];
      if (j > 0) {
        mw[gi] += weight * j / size[gi];
        cm[gi] = 1;
      }
      if (j < size[gi]) cc[gi] = 1;
    }
    budget.work -= G;
  }
  function dfs(pos, mines, weight) {
    if (capped) return;
    if (--budget.work < 0 || (++steps & 1023) === 0 && budgetExpired(budget)) {
      capped = true;
      return;
    }
    if (pos === G) {
      record(mines, weight);
      return;
    }
    const gi = order[pos];
    const s = size[gi];
    const cs = groups[gi].cons;
    let lo = 0,
      hi = s;
    for (let t = 0; t < cs.length; t++) {
      const ci = cs[t];
      const need = ks[ci] - cur[ci];
      if (need < hi) hi = need;
      const low = need - (rem[ci] - s);
      if (low > lo) lo = low;
    }
    if (lo > hi) return;
    for (let t = 0; t < cs.length; t++) rem[cs[t]] -= s;
    for (let j = lo; j <= hi; j++) {
      for (let t = 0; t < cs.length; t++) cur[cs[t]] += j;
      assign[gi] = j;
      dfs(pos + 1, mines + j, weight * binomD(s, j));
      for (let t = 0; t < cs.length; t++) cur[cs[t]] -= j;
      if (capped) break;
    }
    assign[gi] = 0;
    for (let t = 0; t < cs.length; t++) rem[cs[t]] += s;
  }
  dfs(0, 0, 1);
  let total = 0;
  for (let k = 0; k <= n; k++) total += byCount[k];
  return {
    n,
    groups,
    size,
    byCount,
    mineW,
    canMine,
    canClear,
    total,
    capped,
    first
  };
}

// ---------------------------------------------------------------------
// search budget and progress
// ---------------------------------------------------------------------

function makeBudget(options) {
  const work = options.workCap !== undefined ? options.workCap : WORK_CAP;
  return {
    work,
    cap: work,
    deadline: Date.now() + (options.timeCapMs !== undefined ? options.timeCapMs : TIME_CAP_MS),
    onProgress: options.onProgress || null,
    phase: "count",
    lastReport: 0
  };
}

// Called every so many steps: reports progress at most ten times a second and
// says whether the wall-clock safety net has run out.
function budgetExpired(budget, fraction) {
  const now = Date.now();
  if (budget.onProgress && now - budget.lastReport >= 100) {
    budget.lastReport = now;
    const f = fraction !== undefined ? fraction : 1 - budget.work / budget.cap;
    budget.onProgress({
      phase: budget.phase,
      fraction: Math.max(0, Math.min(1, f))
    });
  }
  return now > budget.deadline;
}

// ---------------------------------------------------------------------
// sampling the layouts of an area too big to count
// ---------------------------------------------------------------------

// xorshift32, seeded, so the same board samples the same way on every device.
function makeRandom(seed) {
  let s = seed >>> 0 || 0x9e3779b9;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

// Most count combinations one block update may list before it skips the block.
const BLOCK_COMBO_CAP = 4096;
// Most groups one block update grows to (each step picks a random size up to this).
const BLOCK_MAX_GROUPS = 16;
const MIN_SAMPLES = 30;

// Block Gibbs sampling over groups: squares covered by exactly the same
// numbers, as in the counting step. Each step takes a block of groups around
// a random number, lists every way to refill just those groups that keeps
// every number satisfied, and draws one in
// proportion to its layout count times the mine total's pull (logWeight at the
// new mine count). The walk never leaves valid layouts, so every step counts,
// and squares in a group are interchangeable, so a group's odds are its
// average mine count over its size.
//
// Returns the same shape as enumerateComponent, with counts in relative
// units. Returns null when no starting layout was found or too few layouts
// were recorded, and { failed: "total" } when the walk never reached a mine
// count the total allows (usually a wrong total, but not a proof of one).
function sampleLayouts(comps, logWeight, steps, budget, seed, blockMax = BLOCK_MAX_GROUPS) {
  const groups = [];
  const need = [];
  const consGroups = [];
  const assign = [];
  const firstBudget = {
    work: 5000000,
    cap: 5000000,
    deadline: budget.deadline,
    onProgress: budget.onProgress,
    phase: "sample",
    lastReport: budget.lastReport
  };
  for (const comp of comps) {
    const e = enumerateComponent(comp, firstBudget, true);
    if (!e.first) return null;
    const off = need.length;
    for (const c of comp.cons) {
      need.push(c.k);
      consGroups.push([]);
    }
    e.groups.forEach((g, gi) => {
      const idx = groups.length;
      groups.push({
        cells: g.cells,
        size: e.size[gi],
        cons: g.cons.map(ci => ci + off)
      });
      for (const ci of g.cons) consGroups[ci + off].push(idx);
      assign.push(e.first[gi]);
    });
  }
  const G = groups.length;
  const m = need.length;
  const n = groups.reduce((a, g) => a + g.size, 0);
  const cur = new Int32Array(m);
  let mines = 0;
  for (let gi = 0; gi < G; gi++) {
    mines += assign[gi];
    for (const ci of groups[gi].cons) cur[ci] += assign[gi];
  }
  const lw = k => logWeight ? logWeight[k] : 0;
  // The starting layout can hold a mine count the total rules out, and so can
  // every layout one step away, which would leave the walk stuck. The walk
  // therefore gives impossible counts a finite weight, far below any possible
  // one and falling with distance, so it heads for possible counts. Only
  // possible counts are recorded, and there the walk's weight is the true one,
  // so the recorded layouts still follow the true distribution.
  let walkW = lw;
  if (logWeight) {
    const ok = [];
    let floor = Infinity;
    for (let k = 0; k <= n; k++) if (logWeight[k] > -Infinity) {
      ok.push(k);
      if (logWeight[k] < floor) floor = logWeight[k];
    }
    if (!ok.length) return null;
    const table = new Float64Array(n + 1);
    for (let k = 0; k <= n; k++) {
      if (logWeight[k] > -Infinity) {
        table[k] = logWeight[k];
        continue;
      }
      let d = Infinity;
      for (const q of ok) d = Math.min(d, Math.abs(q - k));
      table[k] = floor - 50 * d;
    }
    walkW = k => table[k];
  }
  const rand = makeRandom(seed);
  const samples = new Float64Array(n + 1);
  const hits = new Array(n + 1);
  let totalSamples = 0;
  let reachedTotal = false;
  const thin = Math.max(1, Math.round(m / 2));
  const inBlock = new Uint8Array(G);
  const mark = new Int32Array(m);
  const conMark = new Int32Array(m);
  const want = new Int32Array(m);
  const room = new Int32Array(m);
  const js = new Int32Array(G);
  const combos = [];
  const logw = [];
  for (let step = 0; step < steps; step++) {
    if ((step & 1023) === 0 && budgetExpired(budget, step / steps)) break;
    // Grow the block from a random number through the numbers that share its
    // groups, in random order, up to a random size. Big blocks can shift mines
    // along a chain of numbers in one move, which one number alone can't.
    // Which block gets picked never depends on the current layout.
    const target = 1 + (rand() * blockMax | 0);
    const block = [];
    const queue = [rand() * m | 0];
    conMark[queue[0]] = step + 1;
    while (queue.length && block.length < target) {
      const qi = rand() * queue.length | 0;
      const ci = queue[qi];
      queue[qi] = queue[queue.length - 1];
      queue.pop();
      for (const gi of consGroups[ci]) {
        if (inBlock[gi]) continue;
        inBlock[gi] = 1;
        block.push(gi);
        for (const cj of groups[gi].cons) if (conMark[cj] !== step + 1) {
          conMark[cj] = step + 1;
          queue.push(cj);
        }
      }
    }
    const B = block.length;

    // Take the block out: want = mines it must supply to each number it
    // touches, room = squares it has in that number.
    const stamp = step + 1;
    for (const gi of block) {
      mines -= assign[gi];
      for (const ci of groups[gi].cons) {
        cur[ci] -= assign[gi];
        if (mark[ci] !== stamp) {
          mark[ci] = stamp;
          room[ci] = 0;
        }
        room[ci] += groups[gi].size;
      }
    }
    for (const gi of block) for (const ci of groups[gi].cons) want[ci] = need[ci] - cur[ci];
    combos.length = 0;
    logw.length = 0;
    let overflow = false;
    const list = (pos, acc, added) => {
      if (pos === B) {
        if (logw.length >= BLOCK_COMBO_CAP) {
          overflow = true;
          return;
        }
        for (let t = 0; t < B; t++) combos.push(js[t]);
        logw.push(acc + walkW(mines + added));
        return;
      }
      const gi = block[pos];
      const s = groups[gi].size;
      const cs = groups[gi].cons;
      let lo = 0,
        hi = s;
      for (const ci of cs) {
        if (want[ci] < hi) hi = want[ci];
        const low = want[ci] - (room[ci] - s);
        if (low > lo) lo = low;
      }
      if (lo > hi) return;
      for (const ci of cs) room[ci] -= s;
      for (let j = lo; j <= hi && !overflow; j++) {
        for (const ci of cs) want[ci] -= j;
        js[pos] = j;
        list(pos + 1, acc + Math.log(binomD(s, j)), added + j);
        for (const ci of cs) want[ci] += j;
      }
      for (const ci of cs) room[ci] += s;
    };
    list(0, 0, 0);

    // Draw one refill in proportion to its weight. A block with too many
    // refills to list keeps its current counts; that choice depends only on
    // the squares outside the block, so the walk stays balanced.
    if (!overflow && logw.length) {
      let max = -Infinity;
      for (const l of logw) if (l > max) max = l;
      if (max > -Infinity) {
        let total = 0;
        for (const l of logw) total += Math.exp(l - max);
        let r = rand() * total;
        let chosen = logw.length - 1;
        for (let k = 0; k < logw.length; k++) {
          r -= Math.exp(logw[k] - max);
          if (r <= 0) {
            chosen = k;
            break;
          }
        }
        for (let t = 0; t < B; t++) assign[block[t]] = combos[chosen * B + t];
      }
    }
    for (const gi of block) {
      inBlock[gi] = 0;
      mines += assign[gi];
      for (const ci of groups[gi].cons) cur[ci] += assign[gi];
    }
    if (lw(mines) !== -Infinity) reachedTotal = true;
    if (step % thin === 0 && lw(mines) !== -Infinity) {
      samples[mines] += 1;
      let hc = hits[mines];
      if (!hc) hc = hits[mines] = new Float64Array(G);
      for (let gi = 0; gi < G; gi++) hc[gi] += assign[gi];
      totalSamples += 1;
    }
  }
  if (totalSamples < MIN_SAMPLES) return logWeight && !reachedTotal ? {
    failed: "total"
  } : null;

  // Samples arrive in proportion to layouts × weight. Dividing the weight back
  // out gives relative layout counts, which is what the combining step expects.
  let ref = -Infinity;
  for (let mc = 0; mc <= n; mc++) if (samples[mc] && lw(mc) > ref) ref = lw(mc);
  const byCount = new Float64Array(n + 1);
  const mineW = new Array(n + 1);
  const canMine = new Array(n + 1);
  const canClear = new Array(n + 1);
  let total = 0;
  for (let mc = 0; mc <= n; mc++) {
    if (!samples[mc]) continue;
    const scale = Math.exp(ref - lw(mc));
    byCount[mc] = samples[mc] * scale;
    total += byCount[mc];
    const mw = new Float64Array(G);
    for (let gi = 0; gi < G; gi++) mw[gi] = hits[mc][gi] / groups[gi].size * scale;
    mineW[mc] = mw;
    // Samples never prove anything: every square stays possible both ways.
    canMine[mc] = new Uint8Array(G).fill(1);
    canClear[mc] = new Uint8Array(G).fill(1);
  }
  return {
    n,
    groups: groups.map(g => ({
      cells: g.cells
    })),
    size: groups.map(g => g.size),
    byCount,
    mineW,
    canMine,
    canClear,
    total,
    capped: false,
    approximate: true,
    samples: totalSamples
  };
}

// ---------------------------------------------------------------------
// top level solve
// ---------------------------------------------------------------------

function trimCounts(e) {
  let end = e.n;
  while (end > 0 && e.byCount[end] === 0) end--;
  return e.byCount.slice(0, end + 1);
}

// FNV-1a over the board, so sampling is repeatable for the same input.
function seedFor(cells, totalMines) {
  const text = encodeCells(cells) + "|" + totalMines;
  let hsh = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hsh ^= text.charCodeAt(i);
    hsh = Math.imul(hsh, 0x01000193);
  }
  return hsh >>> 0;
}
function logSumExp(terms) {
  let max = -Infinity;
  for (const t of terms) if (t > max) max = t;
  if (max === -Infinity) return -Infinity;
  let s = 0;
  for (const t of terms) s += Math.exp(t - max);
  return max + Math.log(s);
}

// The solve itself. options.ignore: clue squares to leave out (findConflict).
// inconsistentAt says what ruled the board out: "numbers" or "total".
function solveCore(w, h, cells, totalMines, nb, options = {}) {
  const size = w * h;
  const res = {
    inconsistent: false,
    inconsistentAt: null,
    safe: [],
    mines: [],
    prob: new Map(),
    approx: new Set(),
    seaProb: null,
    capped: false,
    cappedSquares: 0,
    sampledSquares: 0,
    unsampledSquares: 0,
    totalUnreached: false,
    samples: 0,
    best: null,
    safest: null,
    deadPairs: [],
    conflict: null,
    usedTotal: false,
    frontierCount: 0,
    seaCount: 0,
    unknownCount: 0
  };
  if (size === 0) return res;
  const d = deduce(w, h, cells, nb, options.ignore, options.mineValue || 1);
  if (d.inconsistent) {
    res.inconsistent = true;
    res.inconsistentAt = "numbers";
    return res;
  }
  const known = d.known;
  const frontierSet = new Set();
  for (const c of d.list) for (const x of c.cells) frontierSet.add(x);
  const seaCells = [];
  let flagged = 0;
  for (let i = 0; i < size; i++) {
    if (cells[i] === FLAG) {
      flagged += 1;
      continue;
    }
    if (cells[i] !== UNKNOWN) continue;
    res.unknownCount += 1;
    if (known.has(i) || frontierSet.has(i)) continue;
    seaCells.push(i);
  }
  res.frontierCount = frontierSet.size;
  res.seaCount = seaCells.length;
  let knownMines = flagged;
  for (const [idx, v] of known) {
    if (v === 1) {
      knownMines += 1;
      res.mines.push(idx);
    } else res.safe.push(idx);
  }
  let remaining = null;
  if (totalMines !== null && totalMines !== undefined) {
    remaining = totalMines - knownMines;
    if (remaining < 0) {
      res.inconsistent = true;
      res.inconsistentAt = "total";
      return res;
    }
  }
  const budget = options.budget || makeBudget(options);
  budget.phase = "count";
  // Small components first, so one huge region cannot starve the rest.
  const comps = componentsOf(d.list).sort((a, b) => a.cells.length - b.cells.length);
  const enums = [];
  const cappedComps = [];
  for (const comp of comps) {
    const e = enumerateComponent(comp, budget);
    if (e.capped) {
      res.capped = true;
      res.cappedSquares += comp.cells.length;
      cappedComps.push(comp);
      continue;
    }
    if (e.total === 0) {
      res.inconsistent = true;
      res.inconsistentAt = "numbers";
      return res;
    }
    enums.push(e);
  }
  const S = seaCells.length;

  // How many mines the numbers allow in all, for explaining a bad mine total.
  if (!cappedComps.length) {
    let lo = knownMines,
      hi = knownMines + S;
    for (const e of enums) {
      const t = trimCounts(e);
      let first = 0;
      while (first < t.length && t[first] === 0) first++;
      lo += first;
      hi += t.length - 1;
    }
    res.mineRange = [lo, hi];
  }

  // Areas too big to count are sampled. With a mine total the walk is pulled by
  // how many ways the rest of the board can hold the remaining mines, which
  // only needs the counted areas and the unconstrained squares.
  if (cappedComps.length) {
    const n = cappedComps.reduce((a, c) => a + c.cells.length, 0);
    let logWeight = null;
    if (remaining !== null) {
      let dist = Float64Array.of(1);
      for (const e of enums) dist = convolve(dist, trimCounts(e));
      logWeight = new Float64Array(n + 1);
      for (let mc = 0; mc <= n; mc++) {
        const terms = [];
        for (let F = 0; F < dist.length; F++) {
          const b = binomD(S, remaining - mc - F);
          if (dist[F] > 0 && b > 0) terms.push(Math.log(dist[F]) + Math.log(b));
        }
        logWeight[mc] = logSumExp(terms);
      }
    }
    const sample = weights => options.sampleSteps === 0 ? null : sampleLayouts(cappedComps, weights, options.sampleSteps !== undefined ? options.sampleSteps : SAMPLE_STEPS, Object.assign(budget, {
      phase: "sample"
    }), options.seed !== undefined ? options.seed : seedFor(cells, totalMines), options.sampleBlock);
    let e = sample(logWeight);
    // No sampled layout fit the total: sample again without it, so the area
    // still gets odds, and flag the total as likely wrong.
    if (e && e.failed === "total") {
      res.totalUnreached = true;
      e = sample(null);
    }
    if (e && !e.failed) {
      enums.push(e);
      res.sampledSquares = n;
      res.samples = e.samples;
    } else res.unsampledSquares = n;
  }
  const useTotal = remaining !== null && !res.unsampledSquares && !res.totalUnreached;
  // Once sampled counts feed the mine-total weights, the weights are estimates,
  // so they may only shape the odds, never prove a square safe or a mine.
  const exactWeights = !res.sampledSquares;
  res.usedTotal = useTotal;

  // Places one group's result: exact flags decide safe / mine, doubles give the odds.
  const place = (e, gi, num, den, isSafe, isMine) => {
    for (const g of e.groups[gi].cells) {
      if (isSafe) res.safe.push(g);else if (isMine) res.mines.push(g);else {
        res.prob.set(g, Math.min(1, Math.max(0, num / den)));
        if (e.approximate) res.approx.add(g);
      }
    }
  };
  if (useTotal) {
    const dists = enums.map(e => {
      let end = e.n;
      while (end > 0 && e.byCount[end] === 0) end--;
      return e.byCount.slice(0, end + 1);
    });
    const nC = dists.length;
    const prefix = new Array(nC + 1);
    const suffix = new Array(nC + 1);
    prefix[0] = Float64Array.of(1);
    for (let i = 0; i < nC; i++) prefix[i + 1] = convolve(prefix[i], dists[i]);
    suffix[nC] = Float64Array.of(1);
    for (let i = nC - 1; i >= 0; i--) suffix[i] = convolve(dists[i], suffix[i + 1]);
    const full = prefix[nC];
    let grand = 0;
    for (let F = 0; F < full.length; F++) {
      if (full[F] === 0) continue;
      grand += full[F] * binomD(S, remaining - F);
    }
    if (grand === 0) {
      res.inconsistent = true;
      res.inconsistentAt = "total";
      return res;
    }
    for (let ci = 0; ci < nC; ci++) {
      const e = enums[ci];
      const others = convolve(prefix[ci], suffix[ci + 1]);
      const W = new Float64Array(e.n + 1);
      for (let mc = 0; mc <= e.n; mc++) {
        if (e.byCount[mc] === 0) continue;
        let acc = 0;
        for (let F = 0; F < others.length; F++) {
          if (others[F] === 0) continue;
          acc += others[F] * binomD(S, remaining - mc - F);
        }
        W[mc] = acc;
      }
      for (let gi = 0; gi < e.groups.length; gi++) {
        let num = 0,
          canMine = false,
          canClear = false;
        for (let mc = 0; mc <= e.n; mc++) {
          if (!e.mineW[mc] || W[mc] === 0 && exactWeights) continue;
          num += e.mineW[mc][gi] * W[mc];
          if (e.canMine[mc][gi]) canMine = true;
          if (e.canClear[mc][gi]) canClear = true;
        }
        place(e, gi, num, grand, !canMine, !canClear);
      }
    }
    if (S > 0) {
      let expected = 0,
        canMine = false,
        canClear = false;
      for (let F = 0; F < full.length; F++) {
        if (full[F] === 0) continue;
        const b = binomD(S, remaining - F);
        if (b === 0) continue;
        expected += full[F] * b * (remaining - F);
        if (remaining - F > 0) canMine = true;
        if (remaining - F < S) canClear = true;
      }
      const p = Math.min(1, expected / (grand * S));
      res.seaProb = p;
      for (const g of seaCells) {
        if (!canMine && exactWeights) res.safe.push(g);else if (!canClear && exactWeights) res.mines.push(g);else res.prob.set(g, p);
      }
    }
  } else {
    for (const e of enums) {
      for (let gi = 0; gi < e.groups.length; gi++) {
        let num = 0,
          canMine = false,
          canClear = false;
        for (let mc = 0; mc <= e.n; mc++) {
          if (!e.mineW[mc]) continue;
          num += e.mineW[mc][gi];
          if (e.canMine[mc][gi]) canMine = true;
          if (e.canClear[mc][gi]) canClear = true;
        }
        place(e, gi, num, e.total, !canMine, !canClear);
      }
    }
  }
  res.safe.sort((a, b) => a - b);
  res.mines.sort((a, b) => a - b);
  if (useTotal && !exactWeights) for (const idx of res.prob.keys()) res.approx.add(idx);
  return res;
}

// ---------------------------------------------------------------------
// explaining an impossible board
// ---------------------------------------------------------------------

// Numbers that are wrong on their own, whatever else is on the board: bigger
// than the squares they count could ever make (often left over from other
// rules), not a multiple of the mine value, more flags around them than they
// show, or too few covered squares left to hold the mines they still need.
function checkClues(cells, nb, mineValue = 1) {
  const bad = [];
  for (let i = 0; i < cells.length; i++) {
    const v = cells[i];
    if (v < 0) continue;
    let flags = 0,
      covered = 0;
    for (const j of nb[i]) {
      if (cells[j] === FLAG) flags++;else if (cells[j] === UNKNOWN) covered++;
    }
    if (v > nb[i].length * mineValue) bad.push({
      idx: i,
      kind: "area",
      limit: nb[i].length * mineValue
    });else if (v % mineValue !== 0) bad.push({
      idx: i,
      kind: "multiple",
      value: mineValue
    });else if (flags * mineValue > v) bad.push({
      idx: i,
      kind: "flags",
      flags
    });else if (v / mineValue - flags > covered) bad.push({
      idx: i,
      kind: "room",
      need: v / mineValue - flags,
      covered
    });
  }
  return bad;
}

// Which numbers can't all be true together. Starts from every number and drops
// any group of numbers the contradiction survives without, halving the group
// size down to single numbers, so each number left is needed. A check that
// runs out of budget keeps its numbers, so the set shown is always a real
// contradiction, even if not always the smallest.
function findConflict(w, h, cells, totalMines, nb, options, first) {
  if (first.inconsistentAt === "total") {
    const free = solveCore(w, h, cells, null, nb, {
      sampleSteps: 0,
      workCap: WORK_CAP / 10,
      timeCapMs: 2000,
      mineValue: options.mineValue
    });
    return {
      kind: "total",
      total: totalMines,
      range: free.inconsistent ? null : free.mineRange || null
    };
  }
  const deadline = Date.now() + (options.conflictTimeMs !== undefined ? options.conflictTimeMs : CONFLICT_TIME_MS);
  const started = Date.now();
  const onProgress = options.onProgress;
  let lastReport = 0;
  const candidates = [];
  const ignore = new Set();
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] < 0) continue;
    if (nb[i].some(j => cells[j] === UNKNOWN || cells[j] === FLAG)) candidates.push(i);else ignore.add(i);
  }
  let checkOpts = {
    sampleSteps: 0,
    workCap: 400000,
    timeCapMs: 1000,
    mineValue: options.mineValue
  };
  const impossible = () => solveCore(w, h, cells, null, nb, {
    ...checkOpts,
    ignore
  }).inconsistent;
  if (!impossible()) {
    checkOpts = {
      sampleSteps: 0,
      workCap: WORK_CAP / 10,
      timeCapMs: 3000,
      mineValue: options.mineValue
    };
    if (!impossible()) return {
      kind: "numbers",
      cells: [],
      flags: []
    };
  }
  let keep = candidates;
  for (let chunk = Math.max(1, keep.length >> 1);; chunk >>= 1) {
    const out = [];
    for (let i = 0; i < keep.length; i += chunk) {
      const part = keep.slice(i, i + chunk);
      if (Date.now() > deadline) {
        for (const c of part) out.push(c);
        continue;
      }
      for (const c of part) ignore.add(c);
      if (!impossible()) {
        for (const c of part) {
          ignore.delete(c);
          out.push(c);
        }
      }
      const now = Date.now();
      if (onProgress && now - lastReport >= 100) {
        lastReport = now;
        onProgress({
          phase: "conflict",
          fraction: Math.min(1, (now - started) / (deadline - started))
        });
      }
    }
    keep = out;
    if (chunk <= 1) break;
  }
  const flags = new Set();
  for (const c of keep) for (const j of nb[c]) if (cells[j] === FLAG) flags.add(j);
  return {
    kind: "numbers",
    cells: keep.sort((a, b) => a - b),
    flags: Array.from(flags).sort((a, b) => a - b),
    timedOut: Date.now() > deadline
  };
}

// ---------------------------------------------------------------------
// forced 50/50s and the best guess
// ---------------------------------------------------------------------

// A 50/50 nothing can ever settle. Squares a and b hold exactly one mine in
// every layout, and no other square that is (or could become) a number counts
// one of them without the other. Then swapping the mine between a and b never
// changes any number, so no future reveal can tell them apart: it is a coin
// flip now or later, and taking it now saves work. Mine-free squares never
// show a number, so they can't tell a and b apart either.
function findDeadPairs(w, h, cells, totalMines, nb, res, mineValue = 1) {
  const half = [];
  for (const [idx, p] of res.prob) if (!res.approx.has(idx) && Math.abs(p - 0.5) < 1e-9) half.push(idx);
  if (half.length < 2 || half.length > 400) return [];
  const halfSet = new Set(half);
  const settled = new Set(res.mines);
  for (let i = 0; i < cells.length; i++) if (cells[i] === FLAG || cells[i] === FREE) settled.add(i);
  const deadline = Date.now() + 1500;
  const quick = {
    sampleSteps: 0,
    workCap: 2000000,
    timeCapMs: 1000,
    mineValue
  };
  const used = new Set();
  const pairs = [];
  for (const a of half) {
    if (used.has(a) || Date.now() > deadline) continue;
    const near = new Set();
    for (const c of nb[a]) {
      if (halfSet.has(c)) near.add(c);
      for (const b of nb[c]) if (halfSet.has(b)) near.add(b);
    }
    const na = new Set(nb[a]);
    for (const b of near) {
      if (b <= a || used.has(b)) continue;
      const nbB = new Set(nb[b]);
      let tells = false;
      for (const c of nb[a]) if (c !== b && !nbB.has(c) && !settled.has(c)) {
        tells = true;
        break;
      }
      if (!tells) for (const c of nb[b]) if (c !== a && !na.has(c) && !settled.has(c)) {
        tells = true;
        break;
      }
      if (tells) continue;
      const withMine = cells.slice();
      withMine[a] = FLAG;
      const r1 = solveCore(w, h, withMine, totalMines, nb, quick);
      if (r1.inconsistent || r1.safe.indexOf(b) === -1) continue;
      const withClear = cells.slice();
      withClear[a] = 0;
      const r2 = solveCore(w, h, withClear, totalMines, nb, {
        ...quick,
        ignore: new Set([a])
      });
      if (r2.inconsistent || r2.mines.indexOf(b) === -1) continue;
      pairs.push([a, b]);
      used.add(a);
      used.add(b);
      break;
    }
  }
  return pairs;
}

// Within this many percentage points of the safest square, prefer the square
// most likely to be a 0, since a 0 opens an area instead of one square.
const GUESS_SLACK = 0.01;
// Mine chance assumed for a covered square the solver could not price (no
// mine total given): about the density of the classic difficulty levels.
const TYPICAL_DENSITY = 0.2;

// Only when nothing is proven safe: a proven safe square always beats a guess.
// The chance of a 0 multiplies the neighbours' chances as if independent,
// which is an estimate used for ranking near-equal squares, not a promise.
function pickBestGuess(res, cells, nb) {
  if (res.safe.length || !res.prob.size) return {
    best: null,
    safest: null
  };
  let safest = null;
  for (const [idx, p] of res.prob) {
    if (!safest || p < safest.p - 1e-12 || Math.abs(p - safest.p) < 1e-12 && idx < safest.idx) safest = {
      idx,
      p
    };
  }
  const mineSet = new Set(res.mines);
  let best = null;
  for (const [idx, p] of res.prob) {
    if (p > safest.p + GUESS_SLACK + 1e-12) continue;
    let open = 1 - p;
    for (const j of nb[idx]) {
      if (cells[j] === FLAG || mineSet.has(j)) {
        open = 0;
        break;
      }
      if (cells[j] !== UNKNOWN) continue;
      const q = res.prob.get(j);
      open *= 1 - (q !== undefined ? q : res.seaProb !== null ? res.seaProb : TYPICAL_DENSITY);
    }
    if (!best || open > best.open + 1e-12 || Math.abs(open - best.open) <= 1e-12 && (p < best.p - 1e-12 || Math.abs(p - best.p) <= 1e-12 && idx < best.idx)) {
      best = {
        idx,
        p,
        open
      };
    }
  }
  return {
    best,
    safest
  };
}

// ---------------------------------------------------------------------
// top level
// ---------------------------------------------------------------------

// options: mineValue (what one mine adds to a number, default 1), grid
// ("square" | "hex"), wrap, onProgress({ phase, fraction }), workCap,
// timeCapMs, sampleSteps, seed.
function solveMinesweeper(w, h, cells, totalMines, radius = 1, shape = "square", options = {}) {
  const nb = neighborTable(w, h, radius, shape, options.grid, options.wrap);
  const mineValue = options.mineValue || 1;
  const bad = checkClues(cells, nb, mineValue);
  if (bad.length) {
    const res = solveCore(0, 0, [], null, [], {});
    res.inconsistent = true;
    res.inconsistentAt = "numbers";
    res.conflict = {
      kind: "clues",
      cells: bad.map(b => b.idx),
      details: bad,
      flags: []
    };
    return res;
  }
  const res = solveCore(w, h, cells, totalMines, nb, {
    ...options,
    budget: makeBudget(options)
  });
  if (res.inconsistent) {
    res.conflict = findConflict(w, h, cells, totalMines, nb, options, res);
    return res;
  }
  const g = pickBestGuess(res, cells, nb);
  res.best = g.best;
  res.safest = g.safest;
  res.deadPairs = findDeadPairs(w, h, cells, totalMines, nb, res, mineValue);
  return res;
}

// ---------------------------------------------------------------------
// share links: one character per square
// ---------------------------------------------------------------------

function encodeCells(cells) {
  return cells.map(v => v === UNKNOWN ? "." : v === FLAG ? "*" : v === FREE ? "#" : String.fromCharCode(48 + v)).join("");
}

// r, s and mv (the number rules) are left out of links for the classic board,
// so a missing one means radius 1, square, mines worth 1. Hexagon and wrapped
// boards (g, wr) are no longer offered, so links using them are refused.
function decodeShared(state) {
  if (!state || typeof state !== "object") return null;
  const {
    w,
    h,
    m,
    c
  } = state;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < MIN_DIM || h < MIN_DIM || w > MAX_W || h > MAX_H) return null;
  if (typeof m !== "string" || m.length > 6 || typeof c !== "string" || c.length !== w * h) return null;
  const radius = state.r === undefined ? 1 : state.r;
  const shape = state.s === undefined ? "square" : state.s;
  if (!Number.isInteger(radius) || radius < 1 || radius > MAX_RADIUS || !Object.prototype.hasOwnProperty.call(SHAPES, shape)) return null;
  if (state.g !== undefined && state.g !== "square" || state.wr !== undefined && state.wr !== 0) return null;
  const mineValue = state.mv === undefined ? 1 : state.mv;
  if (!Number.isInteger(mineValue) || mineValue < 1 || mineValue > MAX_MINE_VALUE) return null;
  const max = areaSize(radius, shape, "square") * mineValue;
  const cells = new Array(w * h);
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (ch === ".") cells[i] = UNKNOWN;else if (ch === "*") cells[i] = FLAG;else if (ch === "#") cells[i] = FREE;else {
      const v = ch.charCodeAt(0) - 48;
      if (v < 0 || v > max) return null;
      cells[i] = v;
    }
  }
  return {
    w,
    h,
    mineText: m,
    cells,
    radius,
    shape,
    mineValue
  };
}

// ---- ui ----

// The board deliberately drops the site's palette for the original Minesweeper
// one, because people read this grid by muscle memory.
const NUMBER_COLORS = ["transparent", "#0000ff", "#008000", "#ff0000", "#000080", "#800000", "#008080", "#000000", "#808080"];
const MS_FACE = "#bdbdbd";
const MS_LIGHT = "#ffffff";
const MS_DARK = "#7b7b7b";
// Board frame: 5px padding + 3px bevel on each side.
const FRAME = 8;
const LABEL_W = 18;
const coveredCell = {
  background: MS_FACE,
  borderTop: "3px solid " + MS_LIGHT,
  borderLeft: "3px solid " + MS_LIGHT,
  borderRight: "3px solid " + MS_DARK,
  borderBottom: "3px solid " + MS_DARK
};
const revealedCell = {
  background: MS_FACE,
  borderTop: "1px solid " + MS_DARK,
  borderLeft: "1px solid " + MS_DARK,
  borderRight: "1px solid transparent",
  borderBottom: "1px solid transparent"
};

// Clicking cycles unknown → 0 … the largest number the rules allow → flag →
// mine-free → unknown.
function nextValue(v, max) {
  if (v === UNKNOWN) return 0;
  if (v === FLAG) return FREE;
  if (v === FREE) return UNKNOWN;
  if (v >= max) return FLAG;
  return v + 1;
}
function prevValue(v, max) {
  if (v === UNKNOWN) return FREE;
  if (v === FREE) return FLAG;
  if (v === FLAG) return max;
  if (v === 0) return UNKNOWN;
  return Math.min(v, max + 1) - 1;
}
function coordLabel(w, idx) {
  return "R" + (Math.floor(idx / w) + 1) + "C" + (idx % w + 1);
}
function coordWords(w, idx) {
  return "row " + (Math.floor(idx / w) + 1) + ", column " + (idx % w + 1);
}
function pct(p) {
  return (p * 100).toFixed(1).replace(/\.0$/, "") + "%";
}

// The odds written on a square: whole percent, never 0 or 100 for a square
// that is not proven either way.
function oddsText(p) {
  return String(Math.min(99, Math.max(1, Math.round(p * 100))));
}
function paintLabel(v) {
  return v === "cycle" ? "Cycle" : v === UNKNOWN ? "?" : v === FLAG ? "⚑" : v === FREE ? "⊘" : String(v);
}
function paintAria(v) {
  return v === "cycle" ? undefined : v === UNKNOWN ? "Paint unknown square" : v === FLAG ? "Paint flag" : v === FREE ? "Paint mine-free square" : "Paint number " + v;
}

// Mine-free squares: flat, darker, with a light hatch so they read as "nothing here".
const freeCell = {
  background: "repeating-linear-gradient(135deg, #9d9d9d 0 3px, #8a8a8a 3px 6px)",
  borderTop: "1px solid " + "#6a6a6a",
  borderLeft: "1px solid " + "#6a6a6a",
  borderRight: "1px solid transparent",
  borderBottom: "1px solid transparent"
};

// One board square drawn on its own, for the legend in the information
// panel: the same skins, borders and glyphs the board uses, so the legend
// can't drift from the board.
const LEGEND_CELL = 26;
const LEGEND_FONT = 13;
function LegendTile({
  skin,
  ring,
  children,
  size
}) {
  const px = size || LEGEND_CELL;
  return /*#__PURE__*/React.createElement("span", {
    "aria-hidden": "true",
    style: {
      width: px,
      height: px,
      boxSizing: "border-box",
      display: "grid",
      placeItems: "center",
      overflow: "hidden",
      ...skin,
      outline: ring ? "2px solid " + ring : "none",
      outlineOffset: -2
    }
  }, children);
}

// ---- number rules ----

const RULE_PREVIEW_SPAN = 2 * MAX_RADIUS + 1;

// A square the number in the middle counts, in the Number Rules picture.
const RULE_LIT = {
  background: "linear-gradient(180deg, #ecd9ff, #c39af0)",
  borderTop: "3px solid #f7efff",
  borderLeft: "3px solid #f7efff",
  borderRight: "3px solid #8d5fc0",
  borderBottom: "3px solid #8d5fc0"
};

// A small board around one number: the squares it counts are lit violet, the
// rest stay covered, and the number shows the most it can be under the rules.
function RulesPreview({
  radius,
  shape,
  count
}) {
  const cell = 26;
  const half = MAX_RADIUS;
  const includes = (SHAPES[shape] || SHAPES.square).includes;
  const reach = shapeReach(radius, shape);
  const counted = (dx, dy) => {
    if (dx === 0 && dy === 0) return false;
    return Math.abs(dx) <= reach && Math.abs(dy) <= reach && includes(dx, dy, radius);
  };
  const lit = RULE_LIT;
  const dim = {
    ...coveredCell,
    opacity: 0.55
  };
  const centre = {
    ...revealedCell,
    background: "#d8d8d8"
  };
  const countText = /*#__PURE__*/React.createElement("span", {
    style: {
      font: "800 " + (count > 9 ? 12 : 15) + "px/1 'Tahoma',Verdana,system-ui,sans-serif",
      color: "#5b2a91"
    }
  }, count);
  const frame = {
    padding: 5,
    borderTop: "3px solid " + MS_DARK,
    borderLeft: "3px solid " + MS_DARK,
    borderRight: "3px solid " + MS_LIGHT,
    borderBottom: "3px solid " + MS_LIGHT
  };
  const tiles = [];
  for (let dy = -half; dy <= half; dy++) {
    for (let dx = -half; dx <= half; dx++) {
      const isCentre = dx === 0 && dy === 0;
      const on = counted(dx, dy);
      tiles.push(/*#__PURE__*/React.createElement("span", {
        key: dx + "," + dy,
        "data-counted": on ? "" : undefined,
        style: {
          width: cell,
          height: cell,
          boxSizing: "border-box",
          display: "grid",
          placeItems: "center",
          ...(isCentre ? centre : on ? lit : dim)
        }
      }, isCentre ? countText : null));
    }
  }
  return /*#__PURE__*/React.createElement("div", {
    "aria-hidden": "true",
    "data-rules-preview": "square",
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(" + RULE_PREVIEW_SPAN + ", " + cell + "px)",
      flex: "none",
      background: MS_FACE,
      ...frame
    }
  }, tiles);
}

// A 5×5 glyph of a shape at radius 2, for the shape buttons.
function ShapeIcon({
  shape,
  active
}) {
  const includes = (SHAPES[shape] || SHAPES.square).includes;
  const dots = [];
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const centre = dx === 0 && dy === 0;
      const on = !centre && includes(dx, dy, 2);
      dots.push(/*#__PURE__*/React.createElement("span", {
        key: dx + "," + dy,
        style: {
          width: 5,
          height: 5,
          background: centre ? active ? "var(--bX0a0a0b)" : "var(--bXffffff)" : on ? active ? "var(--bX7a3fc0)" : "var(--bXd9a8ff)" : active ? "var(--bDA12)" : "var(--bN12)"
        }
      }));
    }
  }
  return /*#__PURE__*/React.createElement("span", {
    "aria-hidden": "true",
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(5, 5px)",
      gap: 1
    }
  }, dots);
}
const ZOOM_MIN = 11;
const ZOOM_MAX = 48;
const ZOOM_STEP = 5;
// Two digits typed on the same square within this long make one number (12).
const DIGIT_JOIN_MS = 800;
const PAD_QUERY = "(max-width: 560px)";
// Number pad order on phones, like a phone keypad: 1-9 read top to bottom.
const PAD_ORDER = [1, 2, 3, 4, 5, 6, 7, 8, 0, UNKNOWN, FLAG, FREE, "cycle"];
const PHASE_TEXT = {
  count: "Counting layouts",
  sample: "Estimating odds by sampling layouts",
  conflict: "Finding which numbers conflict"
};
function MinesweeperSolverTool() {
  // Follows the page theme: the accent maths in the kit is read at render.
  Kit.useTheme();
  const {
    colors,
    fonts,
    btn,
    smallLabel,
    inputStyle
  } = Kit;
  const {
    ink,
    inkDim
  } = colors;
  const [w, setW] = useState(START_W);
  const [h, setH] = useState(START_H);
  const [cells, setCells] = useState(() => new Array(START_W * START_H).fill(UNKNOWN));
  const [mineText, setMineText] = useState("");
  const [paint, setPaint] = useState("cycle");
  const [bigPaintText, setBigPaintText] = useState("");
  // Number rules: which squares each number counts, and what a mine adds.
  const [radius, setRadius] = useState(1);
  const [shape, setShape] = useState("square");
  const [mineValue, setMineValue] = useState(1);
  const [showOdds, setShowOdds] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  // null fits the board to the width; a number is a chosen square size.
  const [zoom, setZoom] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [cancelled, setCancelled] = useState(false);
  // Set once the popup explaining an impossible board has been closed, so it
  // stays shut until the board changes or Solve is pressed again.
  const [reasonClosed, setReasonClosed] = useState(false);
  const [focusIdx, setFocusIdx] = useState(0);
  // On a phone the paint buttons become a number pad under the board, where the thumb already is.
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia ? window.matchMedia(PAD_QUERY).matches : false);
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mq = window.matchMedia(PAD_QUERY);
    const sync = () => setNarrow(mq.matches);
    sync();
    if (mq.addEventListener) {
      mq.addEventListener("change", sync);
      return () => mq.removeEventListener("change", sync);
    }
    mq.addListener(sync);
    return () => mq.removeListener(sync);
  }, []);
  const areaCount = useMemo(() => areaSize(radius, shape, "square"), [radius, shape]);
  const maxClue = areaCount * mineValue;
  const nb = useMemo(() => neighborTable(w, h, radius, shape), [w, h, radius, shape]);
  const isClassic = radius === 1 && shape === "square" && mineValue === 1;
  const radiusFixed = (SHAPES[shape] || {}).usesRadius === false;
  const resetRules = () => {
    setRadius(1);
    setShape("square");
    setMineValue(1);
  };

  // A painted number the new rules can't reach goes back to Cycle.
  useEffect(() => {
    if (typeof paint === "number" && paint > maxClue) {
      setPaint("cycle");
      setBigPaintText("");
    }
  }, [maxClue]);
  const mineTrim = mineText.trim();
  const mineError = mineTrim === "" ? null : !/^\d+$/.test(mineTrim) ? "Whole numbers only, or leave it blank." : parseInt(mineTrim, 10) > w * h ? "At most " + w * h + " on a " + w + "×" + h + " board." : null;
  const totalMines = mineTrim === "" || mineError ? null : parseInt(mineTrim, 10);

  // Everything the answer depends on. A result is shown only while this matches.
  const inputKey = w + "|" + h + "|" + radius + "|" + shape + "|" + mineValue + "|" + mineTrim + "|" + encodeCells(cells);
  useEffect(() => {
    setResult(null);
    setCancelled(false);
    setReasonClosed(false);
  }, [inputKey]);
  const shown = result && result.key === inputKey ? result : null;
  const loadShared = s => {
    setW(s.w);
    setH(s.h);
    setRadius(s.radius);
    setShape(s.shape);
    setMineValue(s.mineValue);
    setMineText(s.mineText);
    setCells(s.cells);
  };
  Kit.useSharedLoad(state => {
    const s = decodeShared(state);
    if (!s) return false;
    loadShared(s);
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
  const finish = (id, r, key) => {
    if (jobRef.current !== id) return;
    r.key = key;
    setResult(r);
    setBusy(false);
    setProgress(null);
  };

  // Without a worker the search shares the page's thread, so it gets the old
  // short time limit instead of the full work budget.
  const solveHere = job => {
    setTimeout(() => {
      if (jobRef.current !== job.id) return;
      let r;
      try {
        r = solveMinesweeper(job.w, job.h, job.cells, job.totalMines, job.radius, job.shape, {
          mineValue: job.mineValue,
          timeCapMs: MAIN_THREAD_TIME_CAP_MS,
          conflictTimeMs: 1000
        });
      } catch (err) {
        r = {
          error: String(err && err.message ? err.message : err)
        };
      }
      finish(job.id, r, job.key);
    }, 20);
  };
  const solve = () => {
    if (mineError || busy) return;
    const job = {
      id: ++jobRef.current,
      key: inputKey,
      w,
      h,
      cells,
      totalMines,
      radius,
      shape,
      mineValue
    };
    setBusy(true);
    setCancelled(false);
    setReasonClosed(false);
    setProgress(null);
    let worker = workerRef.current;
    if (!worker && typeof Worker !== "undefined") {
      try {
        worker = workerRef.current = new Worker("minesweeper-worker.js");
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
        error: d.error
      } : d.result, job.key);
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
  const resize = useCallback((nw, nh) => {
    setCells(prev => {
      const out = new Array(nw * nh).fill(UNKNOWN);
      for (let y = 0; y < Math.min(nh, h); y++) {
        for (let x = 0; x < Math.min(nw, w); x++) out[y * nw + x] = prev[y * w + x];
      }
      return out;
    });
    setW(nw);
    setH(nh);
  }, [w, h]);

  // ---- entering the board: taps, drags, typing ----
  const setCell = (idx, value) => {
    setCells(prev => {
      if (idx < 0 || idx >= prev.length || prev[idx] === value) return prev;
      const out = prev.slice();
      out[idx] = value;
      return out;
    });
  };
  const valueFor = (idx, back) => paint === "cycle" ? back ? prevValue(cells[idx], maxClue) : nextValue(cells[idx], maxClue) : back ? UNKNOWN : paint;

  // A drag paints every square it crosses with the value the first square got.
  const dragRef = useRef(null);
  // Set when a pointer press already changed a square, so the click that
  // follows it doesn't change it again. Keyboard clicks never set it.
  const pointerHandled = useRef(false);
  const onCellPointerDown = (e, idx) => {
    // With Cycle on a touch screen, a tap is handled as a click so the board
    // can still be scrolled with a finger.
    if (e.pointerType === "touch" && paint === "cycle") return;
    if (e.button !== 0 && e.button !== 2) return;
    const value = valueFor(idx, e.button === 2);
    pointerHandled.current = true;
    setCell(idx, value);
    dragRef.current = {
      value,
      last: idx,
      id: e.pointerId
    };
  };
  useEffect(() => {
    const move = e => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.id) return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const cellEl = el && el.closest ? el.closest("[data-idx]") : null;
      if (!cellEl) return;
      const idx = Number(cellEl.getAttribute("data-idx"));
      if (idx === d.last) return;
      d.last = idx;
      setCell(idx, d.value);
    };
    const up = e => {
      if (!dragRef.current || e.pointerId !== dragRef.current.id) return;
      dragRef.current = null;
      // The click event for this press comes right after; clear once it has.
      setTimeout(() => {
        pointerHandled.current = false;
      }, 0);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);
  const onCellClick = idx => {
    if (pointerHandled.current) {
      pointerHandled.current = false;
      return;
    }
    setCell(idx, valueFor(idx, false));
  };
  const onCellContextMenu = (e, idx) => {
    e.preventDefault();
    if (pointerHandled.current) {
      pointerHandled.current = false;
      return;
    }
    setCell(idx, valueFor(idx, true));
  };

  // Typing: digits set a number, F or * a flag, . ? Backspace or Delete clear.
  // It goes to the square under the mouse, else the focused square.
  const hoverRef = useRef(null);
  const digitRef = useRef({
    idx: -1,
    text: "",
    at: 0
  });
  const typeKey = (idx, key) => {
    if (/^[0-9]$/.test(key)) {
      const d = digitRef.current;
      const now = Date.now();
      let text = d.idx === idx && now - d.at < DIGIT_JOIN_MS ? d.text + key : key;
      if (parseInt(text, 10) > maxClue) text = key;
      digitRef.current = {
        idx,
        text,
        at: now
      };
      if (parseInt(text, 10) <= maxClue) setCell(idx, parseInt(text, 10));
      return true;
    }
    digitRef.current = {
      idx: -1,
      text: "",
      at: 0
    };
    if (key === "f" || key === "F" || key === "*") {
      setCell(idx, cells[idx] === FLAG ? UNKNOWN : FLAG);
      return true;
    }
    if (key === "x" || key === "X" || key === "#") {
      setCell(idx, cells[idx] === FREE ? UNKNOWN : FREE);
      return true;
    }
    if (key === "." || key === "?" || key === "Backspace" || key === "Delete") {
      setCell(idx, UNKNOWN);
      return true;
    }
    return false;
  };
  const typeRef = useRef(typeKey);
  typeRef.current = typeKey;
  useEffect(() => {
    const onKey = e => {
      const idx = hoverRef.current;
      if (idx === null || e.ctrlKey || e.metaKey || e.altKey) return;
      const a = document.activeElement;
      if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable || a.hasAttribute && a.hasAttribute("data-idx"))) return;
      if (typeRef.current(idx, e.key)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const boardRef = useRef(null);
  const focusCell = idx => {
    setFocusIdx(idx);
    const el = boardRef.current && boardRef.current.querySelector('[data-idx="' + idx + '"]');
    if (el) el.focus();
  };
  const ARROWS = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1]
  };
  const onCellKeyDown = (e, idx) => {
    const mv = ARROWS[e.key];
    if (mv) {
      e.preventDefault();
      const x = Math.min(w - 1, Math.max(0, idx % w + mv[0]));
      const y = Math.min(h - 1, Math.max(0, Math.floor(idx / w) + mv[1]));
      focusCell(y * w + x);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = hoverRef.current !== null ? hoverRef.current : idx;
    if (typeKey(target, e.key)) e.preventDefault();
  };
  const tabIdx = Math.min(focusIdx, w * h - 1);
  const clearBoard = () => {
    setCells(new Array(w * h).fill(UNKNOWN));
    setMineText("");
  };

  // Turns every proven mine into a flag, so the next solve builds on them.
  const flagProvenMines = () => {
    if (!shown || !shown.mines || !shown.mines.length) return;
    setCells(prev => {
      const out = prev.slice();
      for (const i of shown.mines) if (out[i] === UNKNOWN) out[i] = FLAG;
      return out;
    });
  };
  const safeSet = useMemo(() => new Set(shown && shown.safe ? shown.safe : []), [shown]);
  const mineSet = useMemo(() => new Set(shown && shown.mines ? shown.mines : []), [shown]);
  const probMap = shown && shown.prob || null;
  const hasClues = cells.some(v => v >= 0);
  // Numbers that can't be right whatever else is true, marked red as you type.
  const badClues = useMemo(() => checkClues(cells, nb, mineValue), [cells, nb, mineValue]);
  const conflictSet = useMemo(() => {
    const s = new Set(badClues.map(b => b.idx));
    if (shown && shown.conflict && shown.conflict.cells) for (const i of shown.conflict.cells) s.add(i);
    return s;
  }, [badClues, shown]);
  const deadSet = useMemo(() => new Set(shown && shown.deadPairs ? [].concat(...shown.deadPairs) : []), [shown]);
  const fitRef = useRef(null);
  const fitSize = Kit.useFitCellSize(fitRef, {
    count: w,
    gap: 0,
    min: ZOOM_MIN,
    max: 34,
    extra: LABEL_W + FRAME * 2 + 4
  });
  const cellSize = zoom !== null ? zoom : fitSize;
  const fontSize = Math.max(8, Math.round(cellSize * 0.5));
  const labelFont = Math.max(8, Math.min(11, Math.round(cellSize * 0.42)));
  const oddsFont = Math.max(7, Math.round(cellSize * 0.36));
  const capital = s => s.charAt(0).toUpperCase() + s.slice(1);
  const coordList = list => list.slice(0, 4).map(i => coordWords(w, i)).join("; ") + (list.length > 4 ? " and " + (list.length - 4) + " more" : "");
  const describeBadClue = b => {
    const where = capital(coordWords(w, b.idx));
    if (b.kind === "area") return where + " shows " + cells[b.idx] + ", but it only has " + b.limit + " squares around it.";
    if (b.kind === "multiple") return where + " shows " + cells[b.idx] + ", but with mines worth " + b.value + " every number is a multiple of " + b.value + ".";
    if (b.kind === "flags") return where + " shows " + cells[b.idx] + " but has " + b.flags + " flags around it.";
    return where + " still needs " + b.need + (b.need === 1 ? " mine" : " mines") + " but has only " + b.covered + " covered " + (b.covered === 1 ? "square" : "squares") + " around it.";
  };
  const oddsWords = g => (shown && shown.approx.has(g.idx) ? "about " : "") + pct(g.p);

  // Why an impossible board is impossible. It goes in the popup, so the
  // status line can stay a single short line.
  let impossibleReason = null;
  if (shown && !shown.error && shown.inconsistent) {
    const c = shown.conflict;
    if (c && c.kind === "clues") {
      impossibleReason = describeBadClue(c.details[0]) + (c.details.length > 1 ? " " + (c.details.length - 1) + " more numbers are marked red." : "");
    } else if (c && c.kind === "total") {
      impossibleReason = c.range ? "The numbers need " + (c.range[0] === c.range[1] ? "exactly " + c.range[0] : "between " + c.range[0] + " and " + c.range[1]) + " mines in all, but Total Mines says " + c.total + "." : "No layout fits a total of " + c.total + " mines. Check Total Mines and the flags.";
    } else if (c && c.cells && c.cells.length) {
      impossibleReason = "These numbers can't all be right together: " + coordList(c.cells) + ". They are marked red." + (c.flags.length ? " Check the flags next to them too." : "") + (c.timedOut ? " The search ran out of time, so there may be a smaller set." : "");
    } else {
      impossibleReason = "No mine layout satisfies this board. Check the numbers, flags and the mine total.";
    }
  }
  let status;
  let statusKind = "neutral";
  if (busy) {
    status = progress ? (PHASE_TEXT[progress.phase] || "Solving") + "… " + Math.round(progress.fraction * 100) + "%" : "Solving…";
  } else if (mineError) {
    status = "Fix Total Mines, or leave it blank, then press Solve.";
    statusKind = "warn";
  } else if (!shown) {
    if (badClues.length) {
      status = describeBadClue(badClues[0]) + (badClues.length > 1 ? " " + (badClues.length - 1) + " more marked red." : "");
      statusKind = "warn";
    } else if (cancelled) {
      status = "Cancelled. Press Solve to start again.";
    } else {
      status = "";
    }
  } else if (shown.error) {
    status = "Solver error: " + shown.error;
    statusKind = "error";
  } else if (shown.inconsistent) {
    statusKind = "error";
    status = "Impossible board — see the message.";
  } else if (!hasClues && totalMines === null) {
    status = "There are no numbers on the board yet. Tap squares to enter the numbers you can see, or add Total Mines to see the odds of a first click.";
  } else if (!hasClues) {
    status = "No numbers yet. With " + totalMines + " mines over " + w * h + " squares, every covered square is " + pct(totalMines / Math.max(1, shown.unknownCount)) + " likely to be a mine." + (shown.best ? " Best first click: " + coordWords(w, shown.best.idx) + ", because corners and edges are the most likely to be a 0 and open an area." : "");
    statusKind = "success";
  } else {
    const parts = [];
    parts.push(shown.safe.length + " safe, " + shown.mines.length + (shown.mines.length === 1 ? " mine" : " mines") + " proven.");
    if (shown.safe.length) {
      parts.push("Open the green squares; no guess is needed yet.");
    } else if (shown.best) {
      const b = shown.best,
        sf = shown.safest;
      parts.push("Best guess: " + coordWords(w, b.idx) + " at " + oddsWords(b) + (sf && sf.idx !== b.idx ? ". The safest square is " + coordWords(w, sf.idx) + " at " + oddsWords(sf) + ", but this one is within a point of it and more likely to be a 0 that opens an area." : "."));
    } else if (shown.unknownCount === 0) {
      parts.push("Board fully determined.");
    } else if (shown.safe.length + shown.mines.length >= shown.unknownCount) {
      parts.push("Every unknown square is resolved.");
    }
    if (shown.deadPairs.length) {
      const n = shown.deadPairs.length;
      parts.push((n === 1 ? "A true 50/50" : n + " true 50/50s") + ", outlined amber: " + shown.deadPairs.map(([a, b]) => coordWords(w, a) + " or " + coordWords(w, b)).join("; ") + ". Nothing left on the board can settle " + (n === 1 ? "it" : "them") + ", so it is the same coin flip now or later; taking it now saves wasted work.");
    }
    if (shown.sampledSquares) {
      parts.push("An area of " + shown.sampledSquares + " squares has too many layouts to count, so its odds are estimates from " + shown.samples.toLocaleString() + " sampled layouts (marked ~); nothing there is proven.");
    }
    if (shown.totalUnreached) {
      parts.push("No sampled layout of that area fits a total of " + totalMines + " mines, so Total Mines is probably wrong and was left out of the odds.");
    }
    if (shown.unsampledSquares) {
      parts.push("An area of " + shown.unsampledSquares + " squares has too many layouts to count and none could be sampled, so only the deduction rules ran there and the mine total was not applied.");
    } else if (totalMines === null && shown.seaCount > 0) {
      parts.push("Add a mine total to price the " + shown.seaCount + " squares no number touches.");
    }
    if (shown.prob.size && !showOdds) parts.push("Turn on Show Odds to see every square's chance.");
    status = parts.join(" ");
    statusKind = shown.totalUnreached ? "warn" : shown.safe.length || shown.mines.length || shown.best ? "success" : "neutral";
  }
  const paintChoices = ["cycle", UNKNOWN, ...Array.from({
    length: Math.min(maxClue, 8) + 1
  }, (_, i) => i), FLAG, FREE];
  const bigPaintActive = typeof paint === "number" && paint > 8;
  // Rules that allow numbers above 8 get a box for painting them.
  const bigPaintBox = maxClue > 8 ? /*#__PURE__*/React.createElement("input", {
    type: "number",
    min: 9,
    max: maxClue,
    inputMode: "numeric",
    "aria-label": "Paint a higher number",
    placeholder: "9–" + maxClue,
    value: bigPaintText,
    onFocus: () => {
      const n = parseInt(bigPaintText, 10);
      if (n >= 9 && n <= maxClue) setPaint(n);
    },
    onChange: e => {
      setBigPaintText(e.target.value);
      const n = parseInt(e.target.value, 10);
      if (n >= 9 && n <= maxClue) setPaint(n);
    },
    style: {
      ...inputStyle,
      width: 78,
      height: 34,
      padding: "0 6px",
      textAlign: "center",
      font: "600 13px/1 " + fonts.mono,
      border: "1px solid " + (bigPaintActive ? "var(--eXffffff)" : colors.border)
    }
  }) : null;
  const paintButton = (v, extra) => /*#__PURE__*/React.createElement("button", {
    key: String(v),
    type: "button",
    "aria-pressed": paint === v,
    "aria-label": paintAria(v),
    title: paintAria(v),
    style: {
      ...btn(paint === v),
      color: paint === v ? "var(--iX0a0a0b)" : v === FLAG ? "var(--iXff4d4d)" : ink,
      ...extra
    },
    onClick: () => setPaint(v)
  }, paintLabel(v));
  const boardPx = w * cellSize + FRAME * 2;
  const sectionTitle = {
    margin: 0,
    textAlign: "center",
    font: "700 clamp(1.5rem,4vw,1.9rem)/1.1 " + fonts.display,
    letterSpacing: ".05em",
    color: "var(--iXffffff)",
    textShadow: Kit.sectionTitleGlow()
  };
  const ruleRow = (label, children) => /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": label,
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: 7
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: smallLabel
  }, label), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 6,
      justifyContent: "center"
    }
  }, children));
  const monoLabel = {
    font: "600 " + labelFont + "px/1 " + fonts.mono,
    color: inkDim,
    textAlign: "center"
  };

  // The legend in the information panel: every symbol drawn exactly as the
  // board draws it.
  const legendGlyph = {
    font: "700 " + LEGEND_FONT + "px/1 system-ui,sans-serif"
  };
  const legendOdds = (text, color) => /*#__PURE__*/React.createElement(LegendTile, {
    skin: coveredCell
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      color,
      font: "700 " + Math.round(LEGEND_CELL * 0.36) + "px/1 " + fonts.mono,
      letterSpacing: "-.06em"
    }
  }, text));
  const legendPair = (a, b) => /*#__PURE__*/React.createElement("span", {
    style: {
      display: "flex",
      gap: 3
    }
  }, a, b);
  const legendItems = [{
    symbol: /*#__PURE__*/React.createElement(LegendTile, {
      skin: coveredCell
    }),
    name: "Covered",
    text: "not opened, and nothing proved about it yet"
  }, {
    symbol: /*#__PURE__*/React.createElement(LegendTile, {
      skin: revealedCell
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        color: NUMBER_COLORS[3],
        font: "700 " + Math.round(LEGEND_FONT * 1.1) + "px/1 'Tahoma',Verdana,system-ui,sans-serif"
      }
    }, "3")),
    name: "Number",
    text: "how many mines the rules count around that square"
  }, {
    symbol: /*#__PURE__*/React.createElement(LegendTile, {
      skin: coveredCell
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        ...legendGlyph,
        color: "#d40000"
      }
    }, "\u2691")),
    name: "Flag",
    text: "a square you have marked as a mine"
  }, {
    symbol: /*#__PURE__*/React.createElement(LegendTile, {
      skin: freeCell
    }),
    name: "Mine-free (⊘)",
    text: "holds no mine and shows no number, like a wall"
  }, {
    symbol: /*#__PURE__*/React.createElement(LegendTile, {
      skin: {
        ...coveredCell,
        background: "#7fe07f"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        ...legendGlyph,
        color: "#0a3a0a"
      }
    }, "\u2713")),
    name: "Proven safe",
    text: "open it: it cannot be a mine"
  }, {
    symbol: /*#__PURE__*/React.createElement(LegendTile, {
      skin: {
        ...coveredCell,
        background: "#ff6b6b"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        ...legendGlyph,
        color: "#1a0000"
      }
    }, "\u2739")),
    name: "Proven mine",
    text: "it is a mine whatever else happens"
  }, {
    symbol: legendPair(legendOdds("12", "#0b4d0b"), legendOdds("88", "#7a0000")),
    name: "Odds",
    text: "with Show Odds on, the chance of a mine: green low, red high, ~ an estimate"
  }, {
    symbol: /*#__PURE__*/React.createElement(LegendTile, {
      skin: coveredCell,
      ring: "#d9a8ff"
    }),
    name: "Best guess",
    text: "the square to click when nothing is proven safe"
  }, {
    symbol: /*#__PURE__*/React.createElement(LegendTile, {
      skin: coveredCell,
      ring: "#ffb000"
    }),
    name: "True 50/50",
    text: "a coin flip nothing on the board can ever settle"
  }, {
    symbol: /*#__PURE__*/React.createElement(LegendTile, {
      skin: {
        ...revealedCell,
        background: "#ffb3a6"
      },
      ring: "#e00000"
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        color: NUMBER_COLORS[2],
        font: "700 " + Math.round(LEGEND_FONT * 1.1) + "px/1 'Tahoma',Verdana,system-ui,sans-serif"
      }
    }, "2")),
    name: "Can't be right",
    text: "these numbers contradict each other"
  }, {
    symbol: legendPair(/*#__PURE__*/React.createElement(LegendTile, {
      skin: RULE_LIT
    }), /*#__PURE__*/React.createElement(LegendTile, {
      skin: {
        ...coveredCell,
        opacity: 0.55
      }
    })),
    name: "Number Rules",
    text: "in the Number Rules picture, violet squares are the ones the middle number counts; dim ones are not"
  }];
  return /*#__PURE__*/React.createElement(Kit.ToolPage, null, /*#__PURE__*/React.createElement(Kit.ToolHeader, {
    title: "Minesweeper Solver",
    infoOpen: infoOpen,
    onToggleInfo: () => setInfoOpen(!infoOpen)
  }), /*#__PURE__*/React.createElement(Kit.InfoPanel, {
    open: infoOpen
  }, /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "What it does"
  }, "Type in the position you are stuck on and it works out which covered squares are provably safe, which are certainly mines, and the real odds on everything left over."), /*#__PURE__*/React.createElement(Kit.InfoSteps, {
    items: ["Set the Width and Height.", "If your puzzle's numbers work differently, set it under Number Rules: a different shape (diamond, plus, X, ring or knight's moves), a bigger radius, or mines worth more than 1 each. The little board shows exactly which squares a number counts.", "Enter what you can see. Tapping a square steps it through unknown, the numbers, flag, then mine-free (right-click steps back). A mine-free square (⊘, or type X) can't hold a mine and shows no number, like a wall. Faster: point at a square and type its number, F for a flag, or . to clear it, and use the arrow keys to move. Or pick a value in the Paint row and drag across squares.", "Fill in Total Mines if you know it. It is optional, but it sharpens the odds and sometimes proves squares outright.", "Press Solve. Big boards show progress and can be cancelled. Changing anything clears the answer until you solve again."]
  }), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Legend"
  }, /*#__PURE__*/React.createElement(Kit.LegendList, {
    items: legendItems
  })), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Good to know"
  }, "Green ticks are safe and red stars are mines, both proven; Flag Mines puts a flag on every proven mine so the next solve builds on them. When nothing is proven safe, the violet outline is the best guess: of the squares within one percentage point of the safest, the one most likely to be a 0, because a 0 opens an area. An amber outline marks a true 50/50 that nothing on the board can ever settle. Numbers marked red can't all be right. Show Odds writes each covered square's mine chance on it in percent; a ~ means the chance is an estimate, used when an area has too many layouts to count exactly. Rows and columns are numbered around the board, so \"row 7, column 12\" is easy to find."), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Limits"
  }, "With a Paint value chosen, a finger drag paints instead of scrolling; switch to Cycle to scroll a zoomed board. Mine Value applies to every mine alike; boards that mix mines of different values aren't supported.")), /*#__PURE__*/React.createElement(Kit.Panel, null, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 16,
      alignItems: "stretch",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement(Kit.Stepper, {
    id: "ms-width",
    label: "Width",
    accent: colors.blue,
    value: w,
    min: MIN_DIM,
    max: MAX_W,
    onChange: v => resize(v, h)
  }), /*#__PURE__*/React.createElement(Kit.Stepper, {
    id: "ms-height",
    label: "Height",
    accent: colors.green,
    value: h,
    min: MIN_DIM,
    max: MAX_H,
    onChange: v => resize(w, v)
  }), /*#__PURE__*/React.createElement(Kit.Stepper, {
    id: "ms-total-mines",
    label: "Total Mines (Optional)",
    accent: colors.amber,
    value: /^\d+$/.test(mineTrim) ? parseInt(mineTrim, 10) : null,
    min: 0,
    max: w * h,
    allowBlank: true,
    onChange: v => setMineText(v === null ? "" : String(v)),
    error: mineError
  })), narrow ? null : /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Paint",
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 8,
      alignItems: "center",
      justifyContent: "center"
    }
  }, paintChoices.map(v => paintButton(v)), bigPaintBox)), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true,
    "data-rules": true
  }, /*#__PURE__*/React.createElement("h2", {
    style: sectionTitle
  }, "Number Rules"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 28,
      alignItems: "center",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: 10
    }
  }, /*#__PURE__*/React.createElement(RulesPreview, {
    radius: radius,
    shape: shape,
    count: maxClue
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: 16,
      minWidth: 0
    }
  }, ruleRow("Shape", Object.entries(SHAPES).map(([key, s]) => /*#__PURE__*/React.createElement("button", {
    key: key,
    type: "button",
    "aria-pressed": shape === key,
    "aria-label": s.label + " shape",
    title: s.label,
    onClick: () => setShape(key),
    style: {
      ...btn(shape === key),
      flexDirection: "column",
      gap: 6,
      minWidth: 58,
      padding: "8px 8px 7px"
    }
  }, /*#__PURE__*/React.createElement(ShapeIcon, {
    shape: key,
    active: shape === key
  }), /*#__PURE__*/React.createElement("span", {
    style: {
      font: "600 11px/1 " + fonts.mono
    }
  }, s.label)))), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 16,
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement(Kit.Stepper, {
    id: "ms-radius",
    label: "Radius",
    accent: colors.violet,
    value: radius,
    min: 1,
    max: MAX_RADIUS,
    disabled: radiusFixed,
    onChange: setRadius
  }), /*#__PURE__*/React.createElement(Kit.Stepper, {
    id: "ms-mine-value",
    label: "Mine Value",
    accent: colors.red,
    value: mineValue,
    min: 1,
    max: MAX_MINE_VALUE,
    onChange: setMineValue
  })))), radiusFixed ? /*#__PURE__*/React.createElement("span", {
    style: {
      textAlign: "center",
      font: "500 12.5px/1.4 " + fonts.body,
      color: inkDim
    }
  }, "A knight's move is always the same distance, so Radius doesn't change it.") : null, mineValue > 1 ? /*#__PURE__*/React.createElement("span", {
    style: {
      textAlign: "center",
      font: "500 12.5px/1.4 " + fonts.body,
      color: inkDim
    }
  }, "Every mine adds ", mineValue, " to the numbers around it, so a number shows ", mineValue, "\xD7 the mines it touches.") : null, isClassic ? null : /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "classic-rules",
    onClick: resetRules,
    title: "Radius 1, square shape, mines worth 1"
  }, "Back to Classic")), /*#__PURE__*/React.createElement(Kit.Panel, {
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
    disabled: cellSize >= ZOOM_MAX,
    style: {
      ...btn(false),
      minWidth: 30,
      minHeight: 30,
      opacity: cellSize >= ZOOM_MAX ? 0.45 : 1
    },
    onClick: () => setZoom(Math.min(ZOOM_MAX, cellSize + ZOOM_STEP))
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
    disabled: cellSize <= ZOOM_MIN,
    style: {
      ...btn(false),
      minWidth: 30,
      minHeight: 30,
      opacity: cellSize <= ZOOM_MIN ? 0.45 : 1
    },
    onClick: () => setZoom(Math.max(ZOOM_MIN, cellSize - ZOOM_STEP))
  }, "\u2212")), zoom === null && fitSize <= ZOOM_MIN + 3 ? /*#__PURE__*/React.createElement("span", {
    style: {
      marginTop: -8,
      textAlign: "center",
      font: "500 12px/1.4 " + fonts.body,
      color: inkDim
    }
  }, "Small squares: zoom in and scroll sideways.") : null, /*#__PURE__*/React.createElement("div", {
    ref: fitRef,
    "data-board-scroll": true,
    style: {
      width: "100%",
      maxWidth: "100%",
      overflowX: "auto"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      gridTemplateColumns: LABEL_W + "px " + boardPx + "px",
      width: "max-content",
      margin: "0 auto"
    }
  }, /*#__PURE__*/React.createElement("span", {
    "aria-hidden": "true"
  }), /*#__PURE__*/React.createElement("div", {
    "aria-hidden": "true",
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(" + w + ", " + cellSize + "px)",
      padding: "0 " + FRAME + "px 3px"
    }
  }, Array.from({
    length: w
  }, (_, x) => /*#__PURE__*/React.createElement("span", {
    key: x,
    style: monoLabel
  }, x + 1))), /*#__PURE__*/React.createElement("div", {
    "aria-hidden": "true",
    style: {
      display: "grid",
      gridTemplateRows: "repeat(" + h + ", " + cellSize + "px)",
      padding: FRAME + "px 3px " + FRAME + "px 0"
    }
  }, Array.from({
    length: h
  }, (_, y) => /*#__PURE__*/React.createElement("span", {
    key: y,
    style: {
      ...monoLabel,
      alignSelf: "center",
      textAlign: "right"
    }
  }, y + 1))), /*#__PURE__*/React.createElement("div", {
    ref: boardRef,
    "data-board": true,
    onContextMenu: e => e.preventDefault(),
    onPointerLeave: () => {
      hoverRef.current = null;
    },
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(" + w + ", " + cellSize + "px)",
      gap: 0,
      background: MS_FACE,
      padding: 5,
      borderTop: "3px solid " + MS_DARK,
      borderLeft: "3px solid " + MS_DARK,
      borderRight: "3px solid " + MS_LIGHT,
      borderBottom: "3px solid " + MS_LIGHT,
      userSelect: "none",
      WebkitUserSelect: "none"
    }
  }, cells.map((v, i) => {
    const x = i % w,
      y = Math.floor(i / w);
    const isSafe = v === UNKNOWN && safeSet.has(i);
    const isMine = v === UNKNOWN && mineSet.has(i);
    const p = probMap && v === UNKNOWN && !isSafe && !isMine ? probMap.get(i) : undefined;
    const approx = p !== undefined && shown.approx.has(i);
    const isBest = !!(shown && shown.best && shown.best.idx === i);
    const isDead = deadSet.has(i);
    const isBad = v >= 0 && conflictSet.has(i);
    let skin = coveredCell;
    let content = null;
    if (v === FLAG) {
      content = /*#__PURE__*/React.createElement("span", {
        style: {
          font: "700 " + fontSize + "px/1 system-ui,sans-serif",
          color: "#d40000"
        }
      }, "\u2691");
    } else if (v === FREE) {
      skin = freeCell;
    } else if (v >= 0) {
      skin = revealedCell;
      content = v === 0 ? null : /*#__PURE__*/React.createElement("span", {
        style: {
          color: NUMBER_COLORS[v] || "#4a148c",
          font: "700 " + Math.round(fontSize * (v > 9 ? 0.8 : 1.1)) + "px/1 'Tahoma',Verdana,system-ui,sans-serif"
        }
      }, v);
    } else if (isSafe) {
      skin = {
        ...coveredCell,
        background: "#7fe07f"
      };
      content = /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#0a3a0a",
          font: "700 " + fontSize + "px/1 system-ui,sans-serif"
        }
      }, "\u2713");
    } else if (isMine) {
      skin = {
        ...coveredCell,
        background: "#ff6b6b"
      };
      content = /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#1a0000",
          font: "700 " + Math.round(fontSize * 1.15) + "px/1 system-ui,sans-serif"
        }
      }, "\u2739");
    } else if (showOdds && p !== undefined) {
      content = /*#__PURE__*/React.createElement("span", {
        "data-odds": true,
        style: {
          color: p < 0.2 ? "#0b4d0b" : p > 0.5 ? "#7a0000" : "#2a2a2a",
          font: "700 " + oddsFont + "px/1 " + fonts.mono,
          letterSpacing: "-.06em"
        }
      }, (approx ? "~" : "") + oddsText(p));
    }
    if (isBad) skin = {
      ...skin,
      background: "#ffb3a6"
    };
    const ring = isBad ? "#e00000" : isBest ? "#d9a8ff" : isDead ? "#ffb000" : null;
    const detail = (p !== undefined ? " · " + (approx ? "about " : "") + (p * 100).toFixed(1) + "% mine" : isSafe ? " · safe" : isMine ? " · mine" : "") + (isBest ? " · best guess" : "") + (isDead ? " · true 50/50" : "") + (isBad ? " · can't be right" : "");
    const touchAction = paint === "cycle" ? "manipulation" : "none";
    const font = "700 " + fontSize + "px/1 'Tahoma',Verdana,system-ui,sans-serif";
    return /*#__PURE__*/React.createElement("button", {
      key: i,
      type: "button",
      "data-idx": i,
      tabIndex: i === tabIdx ? 0 : -1,
      onFocus: () => setFocusIdx(i),
      onPointerDown: e => onCellPointerDown(e, i),
      onPointerEnter: () => {
        hoverRef.current = i;
      },
      onClick: () => onCellClick(i),
      onContextMenu: e => onCellContextMenu(e, i),
      onKeyDown: e => onCellKeyDown(e, i),
      title: coordLabel(w, i) + detail,
      "aria-label": "Row " + (y + 1) + ", column " + (x + 1) + ": " + (v === FLAG ? "flag" : v === FREE ? "mine-free" : v >= 0 ? String(v) : "covered") + detail.replace(/ · /g, ", "),
      style: {
        width: cellSize,
        height: cellSize,
        padding: 0,
        cursor: "pointer",
        boxSizing: "border-box",
        display: "grid",
        placeItems: "center",
        overflow: "hidden",
        touchAction,
        ...skin,
        outline: ring ? "2px solid " + ring : "none",
        outlineOffset: -2,
        font
      }
    }, content);
  })))), narrow ? /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Paint",
    "data-pad": true,
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(3, 1fr)",
      gap: 6,
      width: "min(260px, 100%)"
    }
  }, PAD_ORDER.filter(v => typeof v !== "number" || v <= maxClue).map(v => paintButton(v, {
    minHeight: 44,
    font: "700 16px/1 " + fonts.mono,
    ...(v === "cycle" ? {
      gridColumn: "1 / -1"
    } : null)
  }))) : null, narrow ? bigPaintBox : null, /*#__PURE__*/React.createElement(Kit.ActionBar, null, /*#__PURE__*/React.createElement(Kit.SolveButton, {
    onClick: solve,
    busy: busy,
    disabled: !!mineError
  }), busy ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "cancel",
    onClick: cancel,
    title: "Stop the search"
  }, "Cancel") : /*#__PURE__*/React.createElement(Kit.ClearButton, {
    onClick: clearBoard,
    title: "Empty the board and the mine total"
  })), /*#__PURE__*/React.createElement(Kit.ActionBar, null, !busy && shown && shown.mines && shown.mines.some(i => cells[i] === UNKNOWN) ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "flag-mines",
    onClick: flagProvenMines,
    title: "Put a flag on every square proven to be a mine"
  }, "Flag Mines") : null, /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "show-odds",
    pressed: showOdds,
    onClick: () => setShowOdds(v => !v),
    title: "Write each covered square's chance of being a mine on it"
  }, "Show Odds"), /*#__PURE__*/React.createElement(Kit.CopyLinkButton, {
    getState: () => ({
      w,
      h,
      m: mineText.slice(0, 6),
      c: encodeCells(cells),
      ...(radius !== 1 ? {
        r: radius
      } : null),
      ...(shape !== "square" ? {
        s: shape
      } : null),
      ...(mineValue !== 1 ? {
        mv: mineValue
      } : null)
    })
  })), busy && progress ? /*#__PURE__*/React.createElement("div", {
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
  }, status)), /*#__PURE__*/React.createElement(Kit.Dialog, {
    open: !!impossibleReason && !reasonClosed,
    tone: "error",
    title: "This puzzle is impossible to solve",
    onClose: () => setReasonClosed(true)
  }, impossibleReason));
}
module.exports = {
  MinesweeperSolverTool,
  solveMinesweeper,
  neighborTable,
  UNKNOWN,
  FLAG,
  FREE,
  solverInternals: {
    deduce,
    componentsOf,
    solveCore,
    sampleLayouts,
    checkClues,
    findConflict,
    findDeadPairs,
    pickBestGuess,
    areaSize,
    decodeShared,
    encodeCells
  }
};