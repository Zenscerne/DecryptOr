// Generated from lights-out-solver.jsx by tools/site/solvers.mjs. Don't edit it.
function _extends() { return _extends = Object.assign ? Object.assign.bind() : function (n) { for (var e = 1; e < arguments.length; e++) { var t = arguments[e]; for (var r in t) ({}).hasOwnProperty.call(t, r) && (n[r] = t[r]); } return n; }, _extends.apply(null, arguments); }
// Lights Out Solver, a generalized Lights Out solver ported from
// github.com/Zenscerne/Lightseeker (Python/tkinter) to run entirely
// client-side. The math (Smith Normal Form over Z_k) is a faithful port;
// the UI is redrawn to fit this site rather than mirror the desktop window.
//
// Everything above the UI section stays free of DOM and React use, so the
// solver can also be loaded in Node for testing.

const {
  useState,
  useEffect,
  useMemo,
  useRef
} = React;
// Guarded so the solver can also be loaded outside the page.
const Kit = typeof window !== "undefined" && window.createToolKit ? window.createToolKit(React) : null;

// ---------------------------------------------------------------------
// kinds of square
// ---------------------------------------------------------------------

// A normal square can be pressed and changes. The three walls each drop one
// or both: pressable squares are the solver's unknowns, changing squares its
// equations.
const NORMAL = 0;
const WALL = 1; // can't be pressed and never changes
const NO_PRESS = 2; // can't be pressed, but changes and must reach the Target
const FIXED = 3; // can be pressed (and changes its neighbours) but never changes itself

const isPressable = kind => kind === NORMAL || kind === FIXED;
const isChanging = kind => kind === NORMAL || kind === NO_PRESS;

// ---------------------------------------------------------------------
// modular arithmetic
// ---------------------------------------------------------------------

function mod(a, m) {
  return (a % m + m) % m;
}
function gcd(a, b) {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

// extended gcd: returns [g, x, y] with a*x + b*y = g, g >= 0
function egcd(a, b) {
  let oldR = a,
    r = b;
  let oldS = 1,
    s = 0;
  let oldT = 0,
    t = 1;
  while (r !== 0) {
    const q = Math.floor(oldR / r);
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
    [oldT, t] = [t, oldT - q * t];
  }
  if (oldR < 0) {
    oldR = -oldR;
    oldS = -oldS;
    oldT = -oldT;
  }
  return [oldR, oldS, oldT];
}
function modinv(a, m) {
  const [g, x] = egcd(mod(a, m), m);
  if (g !== 1) throw new Error("no inverse");
  return mod(x, m);
}

// solve a*x ≡ b (mod m) -> [x0, step, order] where solutions are
// x0 + t*step for t in 0..order-1, or null if unsolvable
function solveCongruence(a, b, m) {
  a = mod(a, m);
  b = mod(b, m);
  const g = gcd(a, m);
  if (mod(b, g) !== 0) return null;
  const step = m / g;
  if (step === 1) return [0, 1, m];
  const aReduced = mod(a / g, step);
  const bReduced = mod(b / g, step);
  const x0 = mod(modinv(aReduced, step) * bReduced, step);
  return [x0, step, g];
}
const now = () => typeof performance !== "undefined" ? performance.now() : Date.now();

// ---------------------------------------------------------------------
// Smith Normal Form over Z_m (works for composite m, not just fields)
// U * A * V = diag. A generator: it yields after every pivot so a 400x400
// system can be spread over several frames.
// ---------------------------------------------------------------------

// cols is passed in because a system with no equations has no rows to read
// it from.
function* smithNormalFormGen(A, m, cols) {
  const rows = A.length;
  const work = A.map(row => Int32Array.from(row, v => mod(v, m)));
  const U = Array.from({
    length: rows
  }, (_, i) => {
    const r = new Int32Array(rows);
    r[i] = 1;
    return r;
  });
  const V = Array.from({
    length: cols
  }, (_, i) => {
    const r = new Int32Array(cols);
    r[i] = 1;
    return r;
  });

  // row p := s*p + t*i, row i := u*p + w*i (columns from `from` on)
  const mixRows = (M, p, i, s, t, u, w, from) => {
    const a = M[p],
      b = M[i];
    for (let c = from; c < a.length; c++) {
      const x = a[c],
        y = b[c];
      if (x === 0 && y === 0) continue;
      a[c] = mod(s * x + t * y, m);
      b[c] = mod(u * x + w * y, m);
    }
  };
  const subRow = (M, p, i, q, from) => {
    const a = M[p],
      b = M[i];
    for (let c = from; c < a.length; c++) if (a[c] !== 0) b[c] = mod(b[c] - q * a[c], m);
  };
  const mixCols = (M, p, j, s, t, u, w, fromRow) => {
    for (let r = fromRow; r < M.length; r++) {
      const row = M[r],
        x = row[p],
        y = row[j];
      if (x === 0 && y === 0) continue;
      row[p] = mod(s * x + t * y, m);
      row[j] = mod(u * x + w * y, m);
    }
  };
  const subCol = (M, p, j, q, fromRow) => {
    for (let r = fromRow; r < M.length; r++) {
      const row = M[r];
      if (row[p] !== 0) row[j] = mod(row[j] - q * row[p], m);
    }
  };
  let rank = 0;
  const maxRank = Math.min(rows, cols);
  while (rank < maxRank) {
    let bi = -1,
      bj = -1,
      bg = Infinity;
    outer: for (let i = rank; i < rows; i++) {
      const row = work[i];
      for (let j = rank; j < cols; j++) {
        const v = row[j];
        if (v === 0) continue;
        const g = gcd(v, m);
        if (g < bg) {
          bg = g;
          bi = i;
          bj = j;
          if (g === 1) break outer;
        }
      }
    }
    if (bi < 0) break;
    [work[bi], work[rank]] = [work[rank], work[bi]];
    [U[bi], U[rank]] = [U[rank], U[bi]];
    if (bj !== rank) {
      for (let r = 0; r < rows; r++) {
        const row = work[r];
        const t = row[bj];
        row[bj] = row[rank];
        row[rank] = t;
      }
      for (let r = 0; r < cols; r++) {
        const row = V[r];
        const t = row[bj];
        row[bj] = row[rank];
        row[rank] = t;
      }
    }
    // Rows and columns before `rank` are already cleared, so only later ones
    // can hold entries in the pivot's row or column.
    for (let iter = 0; iter < 64; iter++) {
      let dirty = false;
      for (let i = rank + 1; i < rows; i++) {
        const y = work[i][rank];
        if (y === 0) continue;
        const x = work[rank][rank];
        if (y % x === 0) {
          const q = y / x;
          subRow(work, rank, i, q, rank);
          subRow(U, rank, i, q, 0);
        } else {
          const [g, s, t] = egcd(x, y);
          mixRows(work, rank, i, s, t, -y / g, x / g, rank);
          mixRows(U, rank, i, s, t, -y / g, x / g, 0);
        }
        dirty = true;
      }
      for (let j = rank + 1; j < cols; j++) {
        const y = work[rank][j];
        if (y === 0) continue;
        const x = work[rank][rank];
        if (y % x === 0) {
          const q = y / x;
          subCol(work, rank, j, q, rank);
          subCol(V, rank, j, q, 0);
        } else {
          const [g, s, t] = egcd(x, y);
          mixCols(work, rank, j, s, t, -y / g, x / g, rank);
          mixCols(V, rank, j, s, t, -y / g, x / g, 0);
        }
        dirty = true;
      }
      if (!dirty) break;
    }
    rank++;
    yield rank / maxRank;
  }
  const diag = [];
  for (let i = 0; i < rank; i++) diag.push(work[i][i]);
  return {
    diag,
    U,
    V,
    rows,
    cols,
    rank,
    m
  };
}
function matvec(M, v, m) {
  const rows = M.length;
  const out = new Array(rows).fill(0);
  for (let i = 0; i < rows; i++) {
    const row = M[i];
    let acc = 0;
    for (let j = 0; j < v.length; j++) if (v[j]) acc += row[j] * v[j];
    out[i] = mod(acc, m);
  }
  return out;
}
function unitVector(n, idx, value) {
  const v = new Array(n).fill(0);
  v[idx] = value;
  return v;
}
function solveWithSF(sf, b, m) {
  const c = matvec(sf.U, b, m);
  const y = new Array(sf.cols).fill(0);
  const kernel = [];
  for (let i = 0; i < sf.rank; i++) {
    const got = solveCongruence(sf.diag[i], c[i], m);
    if (!got) return null;
    const [x0, step, order] = got;
    y[i] = x0;
    if (order > 1) kernel.push([unitVector(sf.cols, i, step), order]);
  }
  for (let i = sf.rank; i < sf.rows; i++) {
    if (mod(c[i], m) !== 0) return null;
  }
  for (let j = sf.rank; j < sf.cols; j++) {
    kernel.push([unitVector(sf.cols, j, 1), m]);
  }
  const particular = matvec(sf.V, y, m);
  const mappedKernel = kernel.map(([g, o]) => [matvec(sf.V, g, m), o]);
  return {
    particular,
    kernel: mappedKernel
  };
}

// Walks particular + every kernel combination (up to `cap`, and until the
// deadline) keeping the one with the fewest presses. Each odometer step adds
// one generator per digit that changes; order * generator ≡ 0, so a digit
// wrapping back to 0 is also a single add.
function* minimalGen(particular, kernel, m, cap, deadline) {
  const n = particular.length;
  const K = kernel.length;
  const orders = kernel.map(([, o]) => o);
  const gens = kernel.map(([g]) => {
    const idx = [],
      val = [];
    for (let c = 0; c < n; c++) if (g[c]) {
      idx.push(c);
      val.push(g[c]);
    }
    return {
      idx,
      val
    };
  });
  let total = 1;
  for (const o of orders) {
    total *= o;
    if (total > cap) break;
  }
  let exhaustive = total <= cap;
  const limit = Math.min(total, cap);
  const cand = particular.slice();
  let sum = cand.reduce((a, b) => a + b, 0);
  let best = cand.slice();
  let bestSum = sum;
  const digits = new Array(K).fill(0);
  for (let iter = 1; iter < limit; iter++) {
    let k = 0;
    for (;;) {
      const {
        idx,
        val
      } = gens[k];
      for (let t = 0; t < idx.length; t++) {
        const c = idx[t];
        const old = cand[c];
        const nv = (old + val[t]) % m;
        cand[c] = nv;
        sum += nv - old;
      }
      digits[k]++;
      if (digits[k] < orders[k]) break;
      digits[k] = 0;
      k++;
    }
    if (sum < bestSum) {
      bestSum = sum;
      best = cand.slice();
    }
    if ((iter & 255) === 0) {
      if (now() > deadline) {
        exhaustive = false;
        break;
      }
      yield iter;
    }
  }
  return [best, exhaustive];
}

// A floor on the presses of any solution. Square i must receive rhs[i] plus
// some multiple of m, so at least rhs[i]; one press of square j hands out at
// most the column sum of its weights. When a search reaches this floor, its
// answer is proven the fewest even though not every combination was tried.
function pressLowerBound(A, rhs, cols) {
  let need = 0;
  for (const v of rhs) need += v;
  if (need === 0) return 0;
  let most = 0;
  for (let j = 0; j < cols; j++) {
    let s = 0;
    for (let i = 0; i < A.length; i++) s += A[i][j];
    if (s > most) most = s;
  }
  return most ? Math.ceil(need / most) : Infinity;
}

// When there are too many combinations to try them all: iterated local search
// over the null space. Descent tries every basis direction with every
// multiplier and keeps any change that lowers the press count, until no single
// change helps. Then it kicks the best answer so far with a few random
// directions and descends again, keeping the result if it is no worse, until
// the deadline or the lower bound. Returns [best, reachedBound].
function* improveGen(start, kernel, m, bound, deadline, onProgress) {
  const n = start.length;
  const moves = [];
  for (const [g] of kernel) {
    const idx = [],
      val = [];
    let common = m;
    for (let c = 0; c < n; c++) if (g[c]) {
      idx.push(c);
      val.push(g[c]);
      common = gcd(common, g[c]);
    }
    // order: how many times this direction can be added before it repeats
    if (idx.length) moves.push({
      idx,
      val,
      order: m / common
    });
  }
  const best = Int32Array.from(start);
  const cand = new Int32Array(n);
  const add = (v, mv, times) => {
    const {
      idx,
      val
    } = mv;
    for (let t = 0; t < idx.length; t++) {
      const c = idx[t];
      v[c] = (v[c] + times * val[t]) % m;
    }
  };
  const descend = v => {
    let sum = 0;
    for (let c = 0; c < n; c++) sum += v[c];
    for (;;) {
      let improved = false;
      for (const mv of moves) {
        const {
          idx,
          val
        } = mv;
        let bestTimes = 0,
          bestDelta = 0;
        for (let times = 1; times < mv.order; times++) {
          let delta = 0;
          for (let t = 0; t < idx.length; t++) {
            const old = v[idx[t]];
            delta += (old + times * val[t]) % m - old;
          }
          if (delta < bestDelta) {
            bestDelta = delta;
            bestTimes = times;
          }
        }
        if (bestTimes) {
          add(v, mv, bestTimes);
          sum += bestDelta;
          improved = true;
        }
      }
      if (!improved || sum <= bound) return sum;
    }
  };
  let bestSum = descend(best);
  if (!moves.length) return [Array.from(best), bestSum <= bound];
  // a fixed seed, so the same puzzle gives the same answer every time
  let seed = 0x2545f491;
  const random = k => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % k;
  };
  const began = now();
  while (bestSum > bound && now() < deadline) {
    cand.set(best);
    const kicks = 1 + random(8);
    for (let k = 0; k < kicks; k++) {
      const mv = moves[random(moves.length)];
      add(cand, mv, 1 + random(mv.order - 1));
    }
    const sum = descend(cand);
    if (sum <= bestSum) {
      bestSum = sum;
      best.set(cand);
    }
    if (onProgress) onProgress({
      phase: "fewer",
      fraction: Math.min(1, (now() - began) / Math.max(1, deadline - began))
    });
    yield bestSum;
  }
  return [Array.from(best), bestSum <= bound];
}

// ---------------------------------------------------------------------
// nearest solvable board (change 1, 2 or 3 squares), within a time budget
// ---------------------------------------------------------------------

// A right-hand side b is reachable when (U b)_i is divisible by gcd(d_i, m) for
// every pivot and 0 for every row past the rank. Only rows whose modulus is
// above 1 constrain anything, so a check costs O(constraints) instead of O(n^2):
// changing b at position p by delta adds delta * U[i][p] to each constraint.
// Positions are equations (changing squares), so n is the row count.
function* fixSearchGen(sf, rhs, m, deadline) {
  const n = sf.rows;
  const cons = [];
  for (let i = 0; i < sf.rows; i++) {
    const g = i < sf.rank ? gcd(sf.diag[i], m) : m;
    if (g > 1) cons.push({
      row: sf.U[i],
      g
    });
  }
  const J = cons.length;
  const gs = new Int32Array(J);
  const base = new Int32Array(J);
  const tbl = new Int32Array(n * J);
  for (let j = 0; j < J; j++) {
    const {
      row,
      g
    } = cons[j];
    gs[j] = g;
    let acc = 0;
    for (let a = 0; a < n; a++) acc += row[a] * rhs[a];
    base[j] = mod(acc, g);
    for (let p = 0; p < n; p++) tbl[p * J + j] = row[p] % g;
  }
  const a1 = new Int32Array(J),
    a2 = new Int32Array(J),
    a3 = new Int32Array(J);
  const add = (out, from, p, d) => {
    let zero = true;
    const off = p * J;
    for (let j = 0; j < J; j++) {
      const v = (from[j] + d * tbl[off + j]) % gs[j];
      out[j] = v;
      if (v !== 0) zero = false;
    }
    return zero;
  };
  const timeUp = searched => ({
    positions: null,
    deltas: null,
    timedOut: true,
    searched
  });
  for (let p = 0; p < n; p++) {
    for (let d1 = 1; d1 < m; d1++) if (add(a1, base, p, d1)) return {
      positions: [p],
      deltas: [d1]
    };
  }
  // No single square works. Before the slow pair and triple passes, check
  // whether any fix of 3 or fewer squares can exist at all.
  const atLeast = yield* fixLowerBoundGen(sf, rhs, m);
  if (atLeast > 3) return {
    positions: null,
    deltas: null,
    timedOut: false,
    searched: 3,
    atLeast
  };
  if (atLeast > 2) return yield* tripleSearch();
  for (let p = 0; p < n; p++) {
    for (let d1 = 1; d1 < m; d1++) {
      add(a1, base, p, d1);
      for (let q = p + 1; q < n; q++) {
        for (let d2 = 1; d2 < m; d2++) if (add(a2, a1, q, d2)) return {
          positions: [p, q],
          deltas: [d1, d2]
        };
      }
    }
    if (now() > deadline) return timeUp(1);
    yield p;
  }
  return yield* tripleSearch();
  function* tripleSearch() {
    for (let p = 0; p < n; p++) {
      for (let d1 = 1; d1 < m; d1++) {
        add(a1, base, p, d1);
        for (let q = p + 1; q < n; q++) {
          for (let d2 = 1; d2 < m; d2++) {
            add(a2, a1, q, d2);
            for (let r = q + 1; r < n; r++) {
              for (let d3 = 1; d3 < m; d3++) if (add(a3, a2, r, d3)) return {
                positions: [p, q, r],
                deltas: [d1, d2, d3]
              };
            }
          }
          if (now() > deadline) return timeUp(2);
          yield q;
        }
      }
    }
    return {
      positions: null,
      deltas: null,
      timedOut: false,
      searched: 3
    };
  }
}

// A cheap lower bound on how many squares any fix must change. Each constraint
// "(U b)_i divisible by g" also holds mod every prime p dividing g, and over the
// field Z_p those constraints can be row-reduced. A reduced row the board
// breaks needs a changed square somewhere in its support, so broken rows with
// pairwise disjoint supports each need a different square. Never overstates.
function* fixLowerBoundGen(sf, rhs, m) {
  const n = sf.rows;
  let best = 0;
  for (const p of [2, 3, 5, 7, 11, 13]) {
    if (m % p !== 0) continue;
    const mat = [];
    for (let i = 0; i < sf.rows; i++) {
      const g = i < sf.rank ? gcd(sf.diag[i], m) : m;
      if (g % p !== 0) continue;
      const src = sf.U[i];
      // columns 0..n-1: the constraint; column n: its value on the board
      const row = new Int32Array(n + 1);
      let acc = 0;
      for (let a = 0; a < n; a++) {
        row[a] = src[a] % p;
        acc += src[a] * rhs[a];
      }
      row[n] = acc % p;
      mat.push(row);
    }
    // Gauss-Jordan over Z_p
    let rank = 0;
    for (let c = 0; c < n && rank < mat.length; c++) {
      let piv = -1;
      for (let i = rank; i < mat.length; i++) if (mat[i][c]) {
        piv = i;
        break;
      }
      if (piv < 0) continue;
      [mat[piv], mat[rank]] = [mat[rank], mat[piv]];
      const prow = mat[rank];
      const inv = modinv(prow[c], p);
      for (let a = c; a <= n; a++) prow[a] = prow[a] * inv % p;
      for (let i = 0; i < mat.length; i++) {
        const f = i === rank ? 0 : mat[i][c];
        if (!f) continue;
        const row = mat[i];
        for (let a = c; a <= n; a++) if (prow[a]) row[a] = mod(row[a] - f * prow[a], p);
      }
      rank++;
      yield c;
    }
    const broken = [];
    for (let i = 0; i < rank; i++) {
      if (!mat[i][n]) continue;
      const support = [];
      for (let a = 0; a < n; a++) if (mat[i][a]) support.push(a);
      broken.push(support);
    }
    broken.sort((x, y) => x.length - y.length);
    const used = new Uint8Array(n);
    let count = 0;
    for (const support of broken) {
      if (support.some(a => used[a])) continue;
      for (const a of support) used[a] = 1;
      count++;
    }
    if (count > best) best = count;
  }
  return best;
}

// ---------------------------------------------------------------------
// stencil (click pattern) and the board linear system
// ---------------------------------------------------------------------

function stencilTargets(rows, cols, row, col, wrap, offsets) {
  const acc = new Map();
  for (const {
    dr,
    dc,
    weight
  } of offsets) {
    let r = row + dr,
      c = col + dc;
    if (wrap) {
      r = (r % rows + rows) % rows;
      c = (c % cols + cols) % cols;
    } else if (r < 0 || r >= rows || c < 0 || c >= cols) {
      continue;
    }
    const idx = r * cols + c;
    acc.set(idx, (acc.get(idx) || 0) + weight);
  }
  return [...acc.entries()];
}

// kinds: one of NORMAL / WALL / NO_PRESS / FIXED per square. Columns of A are
// the pressable squares (vars), rows the changing squares (eqs).
function buildSystem(rows, cols, states, kinds, offsets, wrap) {
  const total = rows * cols;
  const vars = [],
    eqs = [];
  for (let i = 0; i < total; i++) {
    if (isPressable(kinds[i])) vars.push(i);
    if (isChanging(kinds[i])) eqs.push(i);
  }
  const slot = new Map(eqs.map((cellIdx, k) => [cellIdx, k]));
  const A = Array.from({
    length: eqs.length
  }, () => new Array(vars.length).fill(0));
  for (let k = 0; k < vars.length; k++) {
    const j = vars[k];
    const row = Math.floor(j / cols),
      col = j % cols;
    const targets = stencilTargets(rows, cols, row, col, wrap, offsets);
    for (const [idx, weight] of targets) {
      const r = slot.get(idx);
      if (r === undefined) continue;
      A[r][k] = mod(A[r][k] + weight, states);
    }
  }
  return {
    A,
    vars,
    eqs
  };
}

// One press of square `idx`, in place. Squares that never change are skipped.
function applyPress(cells, idx, sys) {
  for (const [t, w] of stencilTargets(sys.rows, sys.cols, Math.floor(idx / sys.cols), idx % sys.cols, sys.wrap, sys.offsets)) {
    if (!isChanging(sys.kinds[t])) continue;
    cells[t] = mod(cells[t] + w, sys.states);
  }
}

// Every combination is tried when there are at most this many...
const MINIMAL_CAP = 1 << 18;
// ...and the fix search and the fewest-presses search stop after this long.
const TIME_BUDGET_MS = 1500;

// options: { budgetMs, enumCap, onProgress({ phase: "setup" | "fewer", fraction }) }
function* solveBoardGen(sys, startCells, targetCells, options = {}) {
  const t0 = now();
  const budget = options.budgetMs || TIME_BUDGET_MS;
  const enumCap = options.enumCap || MINIMAL_CAP;
  const onProgress = options.onProgress || null;
  const {
    rows,
    cols,
    states,
    kinds,
    offsets,
    wrap
  } = sys;
  const {
    A,
    vars,
    eqs
  } = buildSystem(rows, cols, states, kinds, offsets, wrap);
  const rhs = eqs.map(idx => mod(targetCells[idx] - startCells[idx], states));
  const snf = smithNormalFormGen(A, states, vars.length);
  let step = snf.next();
  while (!step.done) {
    if (onProgress) onProgress({
      phase: "setup",
      fraction: step.value
    });
    yield;
    step = snf.next();
  }
  const sf = step.value;
  const deadline = Math.max(t0 + budget, now() + 250);
  const found = solveWithSF(sf, rhs, states);
  if (!found) {
    const fix = yield* fixSearchGen(sf, rhs, states, deadline);
    // Changing rhs[p] by delta (rhs = target - start) is the same as moving the
    // START cell the other way: newStart = mod(start - delta, states).
    const cells = fix.positions ? fix.positions.map((p, i) => ({
      index: eqs[p],
      delta: fix.deltas[i]
    })) : null;
    return {
      solvable: false,
      fixCells: cells,
      timedOut: !!fix.timedOut,
      searched: fix.searched,
      atLeast: fix.atLeast || 0
    };
  }
  const bound = pressLowerBound(A, rhs, vars.length);
  let reduced = found.particular;
  let proven = reduced.reduce((a, b) => a + b, 0) <= bound;
  if (!proven) {
    // With few enough combinations, try them all (given at most half the time
    // left); otherwise, or if that can't finish, the improvement pass searches.
    let combos = 1;
    for (const [, o] of found.kernel) {
      combos *= o;
      if (combos > enumCap) break;
    }
    if (combos <= enumCap) {
      const enumDeadline = now() + Math.max(0, deadline - now()) / 2;
      [reduced, proven] = yield* minimalGen(found.particular, found.kernel, states, enumCap, enumDeadline);
      if (!proven && reduced.reduce((a, b) => a + b, 0) <= bound) proven = true;
    }
    if (!proven) [reduced, proven] = yield* improveGen(reduced, found.kernel, states, bound, deadline, onProgress);
  }
  const clicks = new Array(rows * cols).fill(0);
  for (let k = 0; k < vars.length; k++) clicks[vars[k]] = reduced[k];
  const totalClicks = clicks.reduce((a, b) => a + b, 0);
  let count = BigInt(1);
  for (const [, o] of found.kernel) count *= BigInt(o);
  return {
    solvable: true,
    clicks,
    totalClicks,
    solutionCount: count.toLocaleString("en-US"),
    minimalVerified: proven
  };
}
function tick() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

// Runs a generator in ~12ms slices so the page keeps responding.
async function runGenerator(gen, isCancelled) {
  let t0 = now();
  let step = gen.next();
  while (!step.done) {
    if (now() - t0 > 12) {
      await tick();
      if (isCancelled()) return null;
      t0 = now();
    }
    step = gen.next();
  }
  return step.value;
}

// ---------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------

const PATTERN_SIZE = 5;
const PATTERN_RADIUS = Math.floor(PATTERN_SIZE / 2);
const PATTERN_CENTER = PATTERN_RADIUS * PATTERN_SIZE + PATTERN_RADIUS;
const DEFAULT_PATTERN = new Array(PATTERN_SIZE * PATTERN_SIZE).fill(0);
[PATTERN_CENTER, PATTERN_CENTER - PATTERN_SIZE, PATTERN_CENTER + PATTERN_SIZE, PATTERN_CENTER - 1, PATTERN_CENTER + 1].forEach(i => {
  DEFAULT_PATTERN[i] = 1;
});
const MAX_DIM = 20;
const MAX_STATES = 16;
// Share links write one character per square: 0-9 then a-f for 10-15.
const HEX = "0123456789abcdef";

// Zoom: square sizes in pixels. Fit picks the largest size that fits the width.
const ZOOM_MIN = 10;
const ZOOM_MAX = 48;
const ZOOM_STEP = 6;
const FIT_MAX = 34;

// Off is a dim tile; every other state gets its own hue, ordered so the
// first few states (the ones most boards use) are the easiest to tell apart.
const OFF_COLOR = "var(--bN07)";
const STATE_COLORS = [null, "#f4f4f4",
// 1 white
"#4dd6ff",
// 2 cyan
"#ff5c9d",
// 3 pink
"#62e06a",
// 4 green
"#ff8f3a",
// 5 orange
"#8b7dff",
// 6 indigo
"#ff4a4a",
// 7 red
"#c6f04a",
// 8 lime
"#d27bff",
// 9 purple
"#2ec9a8",
// 10 teal
"#c8955a",
// 11 tan
"#ffb3dc",
// 12 light pink
"#3f7dff",
// 13 blue
"#ffd84d",
// 14 yellow
"#a8326e" // 15 wine
];

// The same fifteen states on a pale board. Each keeps its hue and its place in
// the order; the pale ones (white, lime, light pink, yellow) had to come down a
// long way, because on paper they were the board. State 1 has no hue to keep,
// so it becomes the neutral slate it always reads as: "the plain one".
const STATE_COLORS_LIGHT = [null, "#8b94a8",
// 1 slate (was white)
"#1298cc",
// 2 cyan
"#dc1f6c",
// 3 pink
"#1f9e2c",
// 4 green
"#d96400",
// 5 orange
"#5b4ce0",
// 6 indigo
"#d81f1f",
// 7 red
"#6f930c",
// 8 lime
"#9b34d8",
// 9 purple
"#12907a",
// 10 teal
"#8a5f2c",
// 11 tan
"#c94a95",
// 12 light pink
"#1b4fd0",
// 13 blue
"#a37c00",
// 14 yellow
"#8a1e55" // 15 wine
];

// The board's tile colours for the theme showing now.
function stateColors() {
  try {
    return document.documentElement.getAttribute("data-theme") === "light" ? STATE_COLORS_LIGHT : STATE_COLORS;
  } catch (e) {
    return STATE_COLORS;
  }
}
function hexToRgb(hex) {
  const v = parseInt(hex.slice(1), 16);
  return [v >> 16 & 255, v >> 8 & 255, v & 255];
}

// Dark numbers on light colours, white on dark ones.
function textOn(hex) {
  const [r, g, b] = hexToRgb(hex).map(c => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.2 ? "#0a0a0b" : "#ffffff";
}
function glow(hex, alpha) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${alpha})`;
}

// The paint brushes besides the numbers, and how each kind of square looks.
const KIND_BRUSHES = [{
  brush: "wall",
  kind: WALL,
  symbol: "×",
  name: "Wall",
  help: "Wall: can't be pressed and never changes"
}, {
  brush: "nopress",
  kind: NO_PRESS,
  symbol: "⊘",
  name: "No Press",
  help: "No Press: can't be pressed, but still changes and must match the Target"
}, {
  brush: "fixed",
  kind: FIXED,
  symbol: "◆",
  name: "Fixed",
  help: "Fixed: can be pressed, but never changes itself and has no target"
}];
const BRUSH_KIND = {
  wall: WALL,
  nopress: NO_PRESS,
  fixed: FIXED
};
const KIND_NAME = {
  [NORMAL]: "",
  [WALL]: "wall",
  [NO_PRESS]: "no press",
  [FIXED]: "fixed"
};
const WALL_STRIPES = "repeating-linear-gradient(45deg, var(--bX1b1b1f) 0 3px, var(--bX0b0b0d) 3px 6px)";
const NO_PRESS_STRIPES = "repeating-linear-gradient(-45deg, var(--bK34) 0 2px, rgba(0,0,0,0) 2px 6px)";
const NO_PRESS_STRIPES_OFF = "repeating-linear-gradient(-45deg, rgba(255,255,255,.14) 0 2px, rgba(255,255,255,0) 2px 6px)";
function cellLabel(i, cols) {
  return "R" + (Math.floor(i / cols) + 1) + "C" + (i % cols + 1);
}

// The tile for one square: its colour, border and text colour.
function tileSkin(value, kind) {
  if (kind === WALL) {
    return {
      backgroundColor: "var(--bX0b0b0d)",
      backgroundImage: WALL_STRIPES,
      border: "1px solid var(--eR55)",
      color: "var(--iXff4d4d)"
    };
  }
  if (kind === FIXED) {
    return {
      backgroundColor: "var(--bX4a515d)",
      backgroundImage: "linear-gradient(180deg, var(--bX7d8595), var(--bX3a404b))",
      border: "1px solid var(--eXc4ccd8)",
      color: "var(--iXf2f5fa)"
    };
  }
  const palette = stateColors();
  const skin = value > 0 ? {
    backgroundColor: palette[value],
    border: "1px solid var(--eW5)",
    color: textOn(palette[value]),
    boxShadow: "0 0 8px " + glow(palette[value], 0.4)
  } : {
    backgroundColor: OFF_COLOR,
    border: "1px solid var(--eN2)",
    color: "var(--iN8)"
  };
  if (kind === NO_PRESS) {
    skin.backgroundImage = value > 0 ? NO_PRESS_STRIPES : NO_PRESS_STRIPES_OFF;
    skin.border = "2px dashed " + (value > 0 ? "var(--eX0a0a0b)" : "var(--eN75)");
  }
  return skin;
}

// A small picture of Edges Stop / Edges Wrap: a row of squares with the one
// at the left edge pressed. Stopping lights its one neighbour; wrapping also
// lights the far square on the other side.
function EdgeIcon({
  wrap
}) {
  const lit = stateColors()[1];
  const x = i => 3 + i * 11;
  return /*#__PURE__*/React.createElement("svg", {
    "aria-hidden": "true",
    width: "60",
    height: "26",
    viewBox: "0 0 60 26",
    style: {
      display: "block"
    }
  }, [0, 1, 2, 3, 4].map(i => /*#__PURE__*/React.createElement("rect", {
    key: i,
    x: x(i),
    y: 13,
    width: 9,
    height: 9,
    fill: i === 0 ? "currentColor" : i === 1 || wrap && i === 4 ? lit : "none",
    stroke: "currentColor",
    strokeWidth: 1,
    opacity: i === 0 || i === 1 || wrap && i === 4 ? 1 : 0.5
  })), wrap ? /*#__PURE__*/React.createElement("path", {
    d: "M7.5 11 C 12 1, 44 1, 51.5 10",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.4,
    markerEnd: "url(#lo-arrow)"
  }) : /*#__PURE__*/React.createElement("line", {
    x1: 1,
    y1: 9,
    x2: 1,
    y2: 25,
    stroke: "currentColor",
    strokeWidth: 2
  }), wrap ? /*#__PURE__*/React.createElement("defs", null, /*#__PURE__*/React.createElement("marker", {
    id: "lo-arrow",
    markerWidth: "6",
    markerHeight: "6",
    refX: "4",
    refY: "3",
    orient: "auto"
  }, /*#__PURE__*/React.createElement("path", {
    d: "M0 0 L6 3 L0 6 z",
    fill: "currentColor"
  }))) : null);
}

// name: used for aria labels and data-grid. marks: Map index -> "fix" | "next".
// badges: Map index -> { left, done } while ticking off presses.
// readOnly draws the same squares as plain spans, for the legend in the
// information panel, so the legend can never drift from the board.
function Grid({
  name,
  cols,
  cells,
  kinds,
  cellSize,
  marks,
  badges,
  showNumbers,
  touchAction,
  onPointerDown,
  onClick,
  onContextMenu,
  readOnly
}) {
  const fontPx = Math.max(8, Math.round(cellSize * 0.42));
  return /*#__PURE__*/React.createElement("div", {
    "data-grid": name,
    "aria-hidden": readOnly ? "true" : undefined,
    style: {
      display: "grid",
      gridTemplateColumns: `repeat(${cols}, ${cellSize}px)`,
      gap: 2,
      width: "max-content",
      margin: readOnly ? 0 : "0 auto",
      userSelect: "none",
      WebkitUserSelect: "none"
    },
    onContextMenu: readOnly ? undefined : e => e.preventDefault()
  }, cells.map((v, i) => {
    const kind = kinds[i];
    const mark = marks ? marks.get(i) : undefined;
    const badge = badges ? badges.get(i) : undefined;
    const noValue = kind === WALL || kind === FIXED;
    let content = null;
    if (badge) {
      // Small squares have no room for a ring, so the badge fills the square.
      const small = cellSize < 24;
      const size = small ? cellSize : Math.round(cellSize * 0.74);
      content = /*#__PURE__*/React.createElement("span", {
        "data-press-left": badge.left,
        style: {
          display: "grid",
          placeItems: "center",
          boxSizing: "border-box",
          ...(small ? {
            position: "absolute",
            inset: 0,
            borderRadius: 0,
            font: "700 " + Math.max(8, Math.round(cellSize * 0.62)) + "px/1 " + Kit.fonts.mono
          } : {
            minWidth: size,
            height: size,
            padding: "0 2px",
            borderRadius: size,
            font: "700 " + Math.round(cellSize * 0.4) + "px/1 " + Kit.fonts.mono
          }),
          background: badge.left ? "var(--bX0a0a0b)" : small ? "var(--bDA4)" : "var(--bDA55)",
          border: small ? "none" : "1.5px solid " + (badge.left ? "var(--eXffffff)" : Kit.colors.green),
          color: badge.left ? "var(--iXffffff)" : Kit.colors.green
        }
      }, badge.left ? badge.left : "✓");
    } else if (kind === WALL || kind === FIXED) {
      content = /*#__PURE__*/React.createElement("span", {
        style: {
          font: "700 " + Math.max(8, Math.round(cellSize * (kind === WALL ? 0.6 : 0.42))) + "px/1 system-ui,sans-serif"
        }
      }, kind === WALL ? "×" : "◆");
    } else if (showNumbers) {
      content = v;
    }
    const detail = (KIND_NAME[kind] ? ", " + KIND_NAME[kind] : "") + (badge ? ", " + (badge.left ? badge.left + (badge.left === 1 ? " press" : " presses") + " left" : "presses done") : "") + (mark === "fix" ? ", change this square" : mark === "next" ? ", next press" : "");
    const label = name + " " + cellLabel(i, cols) + ": " + (noValue ? KIND_NAME[kind] : "value " + v + detail);
    const ring = mark === "fix" ? Kit.colors.violet : mark === "next" ? Kit.colors.amber : null;
    const Tag = readOnly ? "span" : "button";
    return /*#__PURE__*/React.createElement(Tag, {
      key: i,
      type: readOnly ? undefined : "button",
      "data-idx": readOnly ? undefined : i,
      "data-value": kind === WALL ? "x" : kind === FIXED ? "f" : v,
      "data-kind": kind,
      "data-mark": mark || undefined,
      "aria-label": readOnly ? undefined : label,
      title: readOnly ? undefined : label,
      onPointerDown: !readOnly && onPointerDown ? e => onPointerDown(e, i) : undefined,
      onClick: readOnly ? undefined : () => onClick(i),
      onContextMenu: readOnly ? undefined : e => {
        e.preventDefault();
        if (onContextMenu) onContextMenu(e, i);
      },
      style: {
        position: "relative",
        width: cellSize,
        height: cellSize,
        padding: 0,
        boxSizing: "border-box",
        display: "grid",
        placeItems: "center",
        overflow: "hidden",
        cursor: readOnly ? "default" : "pointer",
        touchAction,
        font: "700 " + fontPx + "px/1 " + Kit.fonts.mono,
        ...tileSkin(v, kind),
        outline: ring ? (mark === "fix" ? "3px" : "2px") + " solid " + ring : "none",
        outlineOffset: -2,
        ...(mark === "fix" ? {
          animation: "pulse 1.3s ease infinite"
        } : null)
      }
    }, content);
  }));
}
function emptyPuzzle(n) {
  return {
    board: new Array(n).fill(0),
    target: new Array(n).fill(0),
    kinds: new Array(n).fill(NORMAL)
  };
}
function readHex(ch) {
  const v = HEX.indexOf(ch);
  return v;
}

// Share links: { r, c, s, w, b, t, k, g? }. b and t hold one character per
// square (0-9, then a-f for states 10-15); b has "x" for squares without a
// value (walls and fixed squares). k is the 25 click-rule weights. g, only
// when a puzzle uses No press or Fixed squares, is each square's kind as a
// digit (0 normal, 1 wall, 2 no press, 3 fixed). Links from before 16 states
// are all digits and "x", which read the same way.
function readSharedState(s) {
  if (!s || typeof s !== "object") return null;
  const {
    r,
    c,
    s: st,
    w,
    b,
    t,
    k,
    g
  } = s;
  if (!Number.isInteger(r) || !Number.isInteger(c) || r < 1 || c < 1 || r > MAX_DIM || c > MAX_DIM) return null;
  if (!Number.isInteger(st) || st < 2 || st > MAX_STATES) return null;
  if (w !== 0 && w !== 1) return null;
  const n = r * c;
  if (typeof b !== "string" || b.length !== n || !/^[0-9a-fx]*$/.test(b)) return null;
  if (typeof t !== "string" || t.length !== n || !/^[0-9a-f]*$/.test(t)) return null;
  if (typeof k !== "string" || k.length !== PATTERN_SIZE * PATTERN_SIZE || !/^[0-9a-f]*$/.test(k)) return null;
  if (g !== undefined && (typeof g !== "string" || g.length !== n || !/^[0-3]*$/.test(g))) return null;
  const puzzle = emptyPuzzle(n);
  for (let i = 0; i < n; i++) {
    const kind = g !== undefined ? Number(g[i]) : b[i] === "x" ? WALL : NORMAL;
    const hasValue = isChanging(kind);
    if (b[i] === "x" === hasValue) return null;
    puzzle.kinds[i] = kind;
    if (!hasValue) continue;
    const bv = readHex(b[i]),
      tv = readHex(t[i]);
    if (bv >= st || tv >= st) return null;
    puzzle.board[i] = bv;
    puzzle.target[i] = tv;
  }
  const pattern = k.split("").map(ch => readHex(ch) % st);
  return {
    rows: r,
    cols: c,
    states: st,
    wrap: w === 1,
    puzzle,
    pattern
  };
}

// 1,234 stays as it is; a count too long to read becomes "more than 10^N".
function countWords(text) {
  const digits = text.replace(/,/g, "");
  return digits.length > 15 ? "more than 10^" + (digits.length - 1) : text;
}
const PHASE_TEXT = {
  setup: "Working out the presses",
  fewer: "Looking for fewer presses"
};
function LightsOutSolverTool() {
  // Follows the page theme: the accent maths in the kit is read at render.
  Kit.useTheme();
  const {
    colors,
    fonts,
    btn,
    smallLabel
  } = Kit;
  const [rows, setRows] = useState(5);
  const [cols, setCols] = useState(5);
  const [statesCount, setStatesCount] = useState(2);
  const [wrap, setWrap] = useState(false);
  // board, target and kinds change together, so they share one state.
  const [puzzle, setPuzzle] = useState(() => emptyPuzzle(25));
  const {
    board: boardCells,
    target: targetCells,
    kinds
  } = puzzle;
  // The weights as last set, kept whole so lowering States and raising it
  // again brings them back. patternWeights is what the current States sees.
  const [savedWeights, setSavedWeights] = useState(() => DEFAULT_PATTERN.slice());
  const patternWeights = useMemo(() => savedWeights.map(w => w % statesCount), [savedWeights, statesCount]);
  // "cycle" (the default): tapping a square steps it to the next state, so with
  // 2 states a second tap turns it back. A state number or a wall kind paints that.
  const [paint, setPaint] = useState("cycle");
  // result: null, or { kind, message, clicks?, plan?, start?, target?, sys?, total?, proven?, fixCells? }
  const [result, setResult] = useState(null);
  // While a solution is shown: the squares pressed so far, in order.
  const [pressed, setPressed] = useState([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  // Set once the popup explaining an unsolvable puzzle has been closed, so it
  // stays shut until the puzzle changes or Solve is pressed again.
  const [reasonClosed, setReasonClosed] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  // null fits the boards to the width; a number is a chosen square size.
  const [zoom, setZoom] = useState(null);
  const runId = useRef(0);
  const boardBoxRef = useRef(null);
  const offsets = useMemo(() => {
    const out = [];
    for (let r = 0; r < PATTERN_SIZE; r++) {
      for (let c = 0; c < PATTERN_SIZE; c++) {
        const w = patternWeights[r * PATTERN_SIZE + c];
        if (w) out.push({
          dr: r - PATTERN_RADIUS,
          dc: c - PATTERN_RADIUS,
          weight: w
        });
      }
    }
    return out;
  }, [patternWeights]);

  // Pressing mode: a solution is shown and taps on the Board press squares.
  const solved = !!(result && result.clicks);
  const total = solved ? result.total : 0;
  const playback = Kit.usePlayback(total, Math.max(40, Math.min(320, Math.round(24000 / Math.max(1, total)))));

  // Every edit to the puzzle drops the result (back to editing) and cancels a
  // running solve.
  const invalidate = note => {
    runId.current++;
    setBusy(false);
    setProgress(null);
    setPressed([]);
    playback.reset();
    setResult(note ? {
      kind: "neutral",
      message: note
    } : null);
  };

  // Squares that exist in both sizes keep their values (clamped to the new
  // States) and kinds; new squares start as normal 0s.
  const resize = (newRows, newCols, newStates) => {
    const out = emptyPuzzle(newRows * newCols);
    for (let r = 0; r < Math.min(rows, newRows); r++) {
      for (let c = 0; c < Math.min(cols, newCols); c++) {
        const from = r * cols + c,
          to = r * newCols + c;
        out.board[to] = Math.min(boardCells[from], newStates - 1);
        out.target[to] = Math.min(targetCells[from], newStates - 1);
        out.kinds[to] = kinds[from];
      }
    }
    setRows(newRows);
    setCols(newCols);
    setStatesCount(newStates);
    setPuzzle(out);
    if (newStates !== statesCount && typeof paint === "number" && paint >= newStates) setPaint(1);
    invalidate();
  };
  Kit.useSharedLoad(s => {
    const got = readSharedState(s);
    if (!got) return false;
    setRows(got.rows);
    setCols(got.cols);
    setStatesCount(got.states);
    setWrap(got.wrap);
    setPuzzle(got.puzzle);
    setSavedWeights(got.pattern);
    invalidate("");
    return true;
  });

  // ---- painting: taps and drags ----
  // value: a state number, a kind brush ("wall", "nopress", "fixed"), "normal"
  // (turn a kind back into a normal square) or "erase" (normal and 0).
  // Kinds are shared by Board and Target, so they show on both grids.
  const paintCell = (which, idx, value) => {
    setPuzzle(p => {
      const kind = p.kinds[idx];
      const next = {
        ...p
      };
      const setKind = k => {
        next.kinds = p.kinds.slice();
        next.kinds[idx] = k;
      };
      const setValue = (key, v) => {
        next[key] = p[key].slice();
        next[key][idx] = v;
      };
      if (typeof value === "number") {
        const v = mod(value, statesCount);
        // No press squares keep their kind and take the number; walls and
        // fixed squares hold no number, so a number turns them normal.
        if (isChanging(kind) && p[which][idx] === v) return p;
        if (!isChanging(kind)) setKind(NORMAL);
        setValue(which, v);
      } else if (value === "erase") {
        if (kind === NORMAL && p[which][idx] === 0) return p;
        if (kind !== NORMAL) setKind(NORMAL);
        setValue(which, 0);
      } else if (value === "normal") {
        if (kind === NORMAL) return p;
        setKind(NORMAL);
      } else {
        const k = BRUSH_KIND[value];
        if (kind === k) return p;
        setKind(k);
        if (!isChanging(k)) {
          setValue("board", 0);
          setValue("target", 0);
        }
      }
      return next;
    });
    invalidate();
  };

  // A kind brush toggles: a stroke that starts on a square already of that
  // kind turns the squares it crosses back to normal. Cycle steps the first
  // square to its next state (right-click: the previous one) and a drag paints
  // that same state across the rest; a wall or fixed square turns back normal.
  const strokeValue = (which, idx, erase) => {
    if (paint === "cycle") {
      if (!isChanging(kinds[idx])) return "normal";
      const cur = (which === "board" ? boardCells : targetCells)[idx];
      return mod(cur + (erase ? -1 : 1), statesCount);
    }
    if (erase) return "erase";
    if (typeof paint === "number") return paint;
    return kinds[idx] === BRUSH_KIND[paint] ? "normal" : paint;
  };

  // A drag paints every square it crosses (on the grid it started on) with
  // the value the first square got.
  const dragRef = useRef(null);
  // Set when a pointer press already changed a square, so the click that
  // follows it doesn't change it again. Keyboard clicks never set it.
  const pointerHandled = useRef(false);
  const onEditPointerDown = which => (e, idx) => {
    if (e.button !== 0 && e.button !== 2) return;
    // A long press on a touch screen also fires contextmenu; only a real
    // right-click (mouse or pen) erases.
    const erase = e.button === 2 && e.pointerType !== "touch";
    const value = strokeValue(which, idx, erase);
    pointerHandled.current = true;
    paintCell(which, idx, value);
    dragRef.current = {
      which,
      value,
      last: idx,
      id: e.pointerId
    };
  };
  const paintRef = useRef(paintCell);
  paintRef.current = paintCell;
  useEffect(() => {
    const move = e => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.id) return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const cellEl = el && el.closest ? el.closest("[data-idx]") : null;
      if (!cellEl) return;
      const gridEl = cellEl.closest("[data-grid]");
      if (!gridEl || gridEl.getAttribute("data-grid") !== (d.which === "board" ? "Board" : "Target")) return;
      const idx = Number(cellEl.getAttribute("data-idx"));
      if (idx === d.last) return;
      d.last = idx;
      paintRef.current(d.which, idx, d.value);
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
  const onEditClick = which => idx => {
    if (pointerHandled.current) {
      pointerHandled.current = false;
      return;
    }
    paintCell(which, idx, strokeValue(which, idx, false));
  };
  // The erase already happened on pointerdown; this only keeps the menu away.
  const onEditContextMenu = null;
  const onPatternStep = (idx, dir) => {
    setSavedWeights(prev => {
      const n = prev.slice();
      n[idx] = mod(n[idx] % statesCount + dir, statesCount);
      return n;
    });
    invalidate();
  };
  // A long press on a touch screen also fires contextmenu; only a real
  // right-click (mouse or pen) lowers a weight.
  const lastPatternPointer = useRef("mouse");
  const choosePaint = v => {
    setPaint(v);
    if (solved) invalidate();
  };
  const setEdges = on => {
    if (on === wrap) return;
    setWrap(on);
    invalidate();
  };
  const applyFix = () => {
    if (!result || !result.fixCells) return;
    const fix = result.fixCells;
    setPuzzle(p => {
      const board = p.board.slice();
      for (const {
        index,
        delta
      } of fix) board[index] = mod(board[index] - delta, statesCount);
      return {
        ...p,
        board
      };
    });
    invalidate("Fix applied to the Board. Press Solve.");
  };
  const clearAll = () => {
    setPuzzle(emptyPuzzle(rows * cols));
    invalidate();
  };
  const solve = async () => {
    if (busy) return;
    setReasonClosed(false);
    if (offsets.length === 0) {
      invalidate();
      setResult({
        kind: "error",
        message: "The Click Rule is empty. Tap at least one of its squares."
      });
      return;
    }
    const sys = {
      rows,
      cols,
      states: statesCount,
      kinds: kinds.slice(),
      offsets,
      wrap
    };
    const start = boardCells.slice();
    const target = targetCells.slice();
    let matches = true;
    for (let i = 0; i < start.length; i++) if (isChanging(kinds[i]) && start[i] !== target[i]) {
      matches = false;
      break;
    }
    if (matches) {
      invalidate();
      setResult({
        kind: "success",
        message: "The Board already matches the Target. Nothing to press."
      });
      return;
    }
    invalidate();
    const id = runId.current;
    setBusy(true);
    await tick();
    if (runId.current !== id) return;
    let lastReport = 0;
    const onProgress = p => {
      const t = now();
      if (t - lastReport < 100) return;
      lastReport = t;
      if (runId.current === id) setProgress(p);
    };
    let res;
    try {
      res = await runGenerator(solveBoardGen(sys, start, target, {
        onProgress
      }), () => runId.current !== id);
    } catch (err) {
      res = {
        error: true
      };
    }
    if (runId.current !== id || !res) return;
    setBusy(false);
    setProgress(null);
    if (res.error) {
      setResult({
        kind: "error",
        message: "The solver could not run on this board."
      });
    } else if (res.solvable) {
      // Presses in reading order, which is the order playback applies them.
      const plan = [];
      res.clicks.forEach((count, i) => {
        for (let k = 0; k < count; k++) plan.push(i);
      });
      const pressWord = res.totalClicks === 1 ? "press" : "presses";
      const count = countWords(res.solutionCount);
      const solWord = res.solutionCount === "1" ? "solution" : "solutions";
      const best = res.minimalVerified ? " (the fewest possible)" : " (the fewest found in the time limit; there may be a shorter one)";
      playback.reset();
      setPressed([]);
      setResult({
        kind: "success",
        message: `Solvable in ${res.totalClicks} ${pressWord}${best}. ${count} ${solWord} in all.`,
        clicks: res.clicks,
        plan,
        start,
        target,
        sys,
        total: res.totalClicks,
        proven: res.minimalVerified
      });
    } else if (res.fixCells) {
      const k = res.fixCells.length;
      setResult({
        kind: "warn",
        message: "Unsolvable — see the message.",
        reason: `No sequence of presses turns this Board into the Target. Changing the ${k === 1 ? "square outlined in violet" : k + " squares outlined in violet"} on the Board would make it solvable: press Apply Fix to change ${k === 1 ? "it" : "them"}.`,
        fixCells: res.fixCells
      });
    } else if (res.atLeast > 3) {
      setResult({
        kind: "error",
        message: "Unsolvable — see the message.",
        reason: `No sequence of presses turns this Board into the Target, and changing up to 3 squares cannot fix it: at least ${res.atLeast} squares on the Board would have to change.`
      });
    } else if (res.timedOut) {
      const tried = res.searched >= 1 ? ` Changing ${res.searched === 1 ? "any single square" : "up to " + res.searched + " squares"} cannot fix it.` : "";
      setResult({
        kind: "error",
        message: "Unsolvable — see the message.",
        reason: "No sequence of presses turns this Board into the Target, and the search for a fix ran out of time." + tried
      });
    } else {
      setResult({
        kind: "error",
        message: "Unsolvable — see the message.",
        reason: "No sequence of presses turns this Board into the Target, and no board within 3 squares of this one is solvable either."
      });
    }
  };

  // ---- ticking off presses ----
  const doneCounts = useMemo(() => {
    const counts = new Map();
    for (const i of pressed) counts.set(i, (counts.get(i) || 0) + 1);
    return counts;
  }, [pressed]);
  const left = total - pressed.length;

  // Playback moves through the same list: stepping forward presses the next
  // square in reading order that still needs it, stepping back undoes the
  // latest press, whether it came from playback or a tap.
  useEffect(() => {
    if (!solved) return;
    setPressed(prev => {
      const step = playback.step;
      if (step === prev.length) return prev;
      if (step < prev.length) return prev.slice(0, step);
      const out = prev.slice();
      const done = new Map();
      for (const i of prev) done.set(i, (done.get(i) || 0) + 1);
      for (const i of result.plan) {
        if (out.length >= step) break;
        const d = done.get(i) || 0;
        if (d < result.clicks[i]) {
          done.set(i, d + 1);
          out.push(i);
        }
      }
      return out;
    });
  }, [playback.step, result]);
  const setPressedList = list => {
    setPressed(list);
    playback.setStep(list.length);
  };

  // A tap presses a square once; tapping a square whose presses are all done
  // takes its latest press back.
  const tapPress = idx => {
    const need = result.clicks[idx];
    if (!need) return;
    const done = doneCounts.get(idx) || 0;
    if (done < need) {
      setPressedList([...pressed, idx]);
    } else {
      const at = pressed.lastIndexOf(idx);
      setPressedList(pressed.slice(0, at).concat(pressed.slice(at + 1)));
    }
  };
  const undoPress = () => setPressedList(pressed.slice(0, -1));
  const resetPresses = () => setPressedList([]);
  const shownBoard = useMemo(() => {
    if (!solved) return boardCells;
    const cells = result.start.slice();
    for (const i of pressed) applyPress(cells, i, result.sys);
    return cells;
  }, [solved, result, pressed, boardCells]);
  const nextPress = useMemo(() => {
    if (!solved) return -1;
    for (let i = 0; i < result.clicks.length; i++) if (result.clicks[i] > (doneCounts.get(i) || 0)) return i;
    return -1;
  }, [solved, result, doneCounts]);
  const badges = useMemo(() => {
    if (!solved) return null;
    const out = new Map();
    result.clicks.forEach((need, i) => {
      if (need) out.set(i, {
        left: need - (doneCounts.get(i) || 0)
      });
    });
    return out;
  }, [solved, result, doneCounts]);
  const boardMarks = useMemo(() => {
    if (solved) return nextPress >= 0 ? new Map([[nextPress, "next"]]) : null;
    return result && result.fixCells ? new Map(result.fixCells.map(f => [f.index, "fix"])) : null;
  }, [solved, result, nextPress]);

  // ---- sizing ----
  const fitSize = Kit.useFitCellSize(boardBoxRef, {
    count: cols,
    gap: 2,
    min: ZOOM_MIN,
    max: FIT_MAX
  });
  const cellSize = zoom !== null ? zoom : fitSize;
  const showNumbers = statesCount > 2;
  let statusKind = "neutral";
  let statusText = "";
  if (busy) {
    statusText = progress ? (PHASE_TEXT[progress.phase] || "Solving") + "… " + Math.round(progress.fraction * 100) + "%" : "Solving…";
  } else if (solved) {
    statusKind = "success";
    if (left > 0) {
      statusText = result.message + " " + left + (left === 1 ? " press" : " presses") + " left: tap a square with a number to press it, or use Play.";
    } else {
      let matches = true;
      for (let i = 0; i < shownBoard.length; i++) if (isChanging(result.sys.kinds[i]) && shownBoard[i] !== result.target[i]) {
        matches = false;
        break;
      }
      statusText = matches ? "All " + total + (total === 1 ? " press" : " presses") + " done. The Board now matches the Target." : "All presses done.";
    }
  } else if (result) {
    statusKind = result.kind;
    statusText = result.message;
  }
  const scrollBox = {
    width: "100%",
    maxWidth: "100%",
    minWidth: 0,
    overflowX: "auto",
    padding: "10px 0"
  };
  const sectionTitle = {
    margin: 0,
    textAlign: "center",
    font: "700 clamp(1.5rem,4vw,1.9rem)/1.1 " + fonts.display,
    letterSpacing: ".05em",
    color: "var(--iXffffff)",
    textShadow: Kit.sectionTitleGlow()
  };
  const note = {
    textAlign: "center",
    font: "500 12.5px/1.4 " + fonts.body,
    color: colors.inkDim
  };
  const editTouch = "none";
  const paintSwatch = v => {
    const active = paint === v;
    const skin = tileSkin(v, NORMAL);
    return /*#__PURE__*/React.createElement("button", {
      key: v,
      type: "button",
      "aria-label": "Paint " + v,
      title: "Paint " + v,
      "aria-pressed": active,
      onClick: () => choosePaint(v),
      "data-paint": v,
      style: {
        ...btn(false),
        ...skin,
        minWidth: 34,
        minHeight: 34,
        padding: 0,
        font: "700 13px/1 " + fonts.mono,
        outline: active ? "2px solid var(--eXffffff)" : "none",
        outlineOffset: 2
      }
    }, v);
  };

  // The legend in the information panel: real Grid squares, drawn exactly as
  // the Board and Target draw them.
  const LEG = 26;
  const legTile = (value, kind, extra) => /*#__PURE__*/React.createElement(Grid, _extends({
    readOnly: true,
    name: "Legend",
    cols: 1,
    cells: [value],
    kinds: [kind],
    cellSize: LEG,
    showNumbers: showNumbers
  }, extra));
  const stateCell = statesCount > 8 ? 16 : 22;
  const legendItems = [{
    symbol: /*#__PURE__*/React.createElement(Grid, {
      readOnly: true,
      name: "Legend",
      cols: statesCount,
      cells: Array.from({
        length: statesCount
      }, (_, v) => v),
      kinds: new Array(statesCount).fill(NORMAL),
      cellSize: stateCell,
      showNumbers: showNumbers
    }),
    name: "States",
    text: statesCount > 2 ? "one colour per state, 0 to " + (statesCount - 1) + ", with the number written on the square" : "off and on"
  }, {
    symbol: legTile(0, WALL),
    name: "Wall (×)",
    text: "can't be pressed and never changes"
  }, {
    symbol: legTile(1, NO_PRESS),
    name: "No Press (striped)",
    text: "can't be pressed, but still changes and must match the Target"
  }, {
    symbol: legTile(0, FIXED),
    name: "Fixed (◆)",
    text: "can be pressed, but never changes itself and has no target"
  }, {
    symbol: legTile(0, NORMAL, {
      badges: new Map([[0, {
        left: 2
      }]])
    }),
    name: "Press count",
    text: "on the Board: how many presses that square still needs; tap it to press it once"
  }, {
    symbol: legTile(0, NORMAL, {
      badges: new Map([[0, {
        left: 0
      }]])
    }),
    name: "Done (✓)",
    text: "every press on that square is ticked off; tap it to take one back"
  }, {
    symbol: legTile(1, NORMAL, {
      marks: new Map([[0, "next"]])
    }),
    name: "Amber outline",
    text: "the next press Play will make"
  }, {
    symbol: legTile(1, NORMAL, {
      marks: new Map([[0, "fix"]])
    }),
    name: "Violet outline",
    text: "the Target can't be reached; these Board squares would have to change"
  }];
  return /*#__PURE__*/React.createElement(Kit.ToolPage, null, /*#__PURE__*/React.createElement(Kit.ToolHeader, {
    title: "Lights Out Solver",
    infoOpen: infoOpen,
    onToggleInfo: () => setInfoOpen(!infoOpen)
  }), /*#__PURE__*/React.createElement(Kit.InfoPanel, {
    open: infoOpen
  }, /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "What it does"
  }, "Lights Out: pressing a square changes it and its neighbours, and you want every light off. This solves the classic 5\xD75 and much more besides \u2014 boards up to 20\xD720, 2 to 16 states per square, three kinds of wall, wraparound edges, a click rule you draw yourself, and any target pattern."), /*#__PURE__*/React.createElement(Kit.InfoSteps, {
    items: ["Set Rows, Columns and States first. Changing any of them keeps what you have drawn wherever it still fits.", "With Cycle selected (the default), tap a square to step it to the next state; with 2 states a second tap turns it back off. Right-click steps back. Or pick a colour (a state) or one of the wall kinds and tap or drag across squares to paint them. Walls show on both grids.", "Leave Target all zeros for the usual “turn everything off”, or paint the end state you want instead: the Target grid paints exactly like the Board, with the same brushes, taps, drags and right-click, and Clear empties both.", "The Click Rule is what one press does, centred on the dashed square. Tap a square to raise its weight; it wraps back to 0. Right-click lowers it. Choose Edges Stop or Edges Wrap underneath.", "Press Solve. Each square to press gets a number on the Board: how many times to press it. Tap it to press it once and watch the Board change, or use Play to go through the presses one by one.", "Tap a finished square (✓) or press Undo to take a press back, Reset Presses to start over, or Edit Board to go back to painting."]
  }), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Legend"
  }, /*#__PURE__*/React.createElement(Kit.LegendList, {
    items: legendItems
  })), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Good to know"
  }, "Every state has its own colour, and with more than 2 states the number is written on the square too. There are three kinds of wall: a Wall (\xD7) can't be pressed and never changes; a No Press square (striped) still changes when its neighbours are pressed and must match the Target; a Fixed square (\u25C6) can be pressed to change its neighbours but never changes itself and has no target. Painting a kind over a square of the same kind turns it back into a normal square. While presses are shown, any edit (painting, the steppers, the Click Rule or the edges) goes back to editing and clears the answer. If the target cannot be reached, the squares that would need changing are outlined in violet, and Apply Fix changes them for you. Your puzzle is remembered in this browser, and Copy Link gives a link that reopens it."), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Limits"
  }, "The search for the fewest presses tries every combination when there are few enough; on big boards it runs for about a second and a half and keeps the best it finds, and only says \u201Cthe fewest possible\u201D when that is proven. Very large unsolvable boards stop looking for a fix after a moment and say so. On a touch screen a drag across the squares paints, so scroll a zoomed board by dragging the strip just above or below it, or its scroll bar.")), /*#__PURE__*/React.createElement(Kit.Panel, {
    "data-panel": "settings"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 16,
      alignItems: "stretch",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement(Kit.Stepper, {
    label: "Rows",
    value: rows,
    min: 1,
    max: MAX_DIM,
    onChange: v => resize(v, cols, statesCount),
    accent: colors.red
  }), /*#__PURE__*/React.createElement(Kit.Stepper, {
    label: "Columns",
    value: cols,
    min: 1,
    max: MAX_DIM,
    onChange: v => resize(rows, v, statesCount),
    accent: colors.green
  }), /*#__PURE__*/React.createElement(Kit.Stepper, {
    label: "States",
    value: statesCount,
    min: 2,
    max: MAX_STATES,
    onChange: v => resize(rows, cols, v),
    accent: colors.blue
  })), /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Paint",
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 8,
      alignItems: "center",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    "data-paint": "cycle",
    "aria-pressed": paint === "cycle",
    "aria-label": "Cycle: tap a square to step it to the next state",
    title: "Tap a square to step it to the next state; tap again to keep going. Right-click steps back.",
    onClick: () => choosePaint("cycle"),
    style: {
      ...btn(paint === "cycle"),
      minHeight: 34,
      padding: "0 12px"
    }
  }, "Cycle"), Array.from({
    length: statesCount
  }, (_, v) => paintSwatch(v))), /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Paint walls",
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 8,
      alignItems: "center",
      justifyContent: "center"
    }
  }, KIND_BRUSHES.map(({
    brush,
    kind,
    symbol,
    name,
    help
  }) => {
    const active = paint === brush;
    return /*#__PURE__*/React.createElement("button", {
      key: brush,
      type: "button",
      "data-paint": brush,
      "aria-pressed": active,
      "aria-label": "Paint " + name.toLowerCase(),
      title: help,
      onClick: () => choosePaint(brush),
      style: {
        ...btn(active),
        gap: 7,
        padding: "0 10px 0 5px"
      }
    }, /*#__PURE__*/React.createElement("span", {
      "aria-hidden": "true",
      style: {
        display: "grid",
        placeItems: "center",
        width: 22,
        height: 22,
        boxSizing: "border-box",
        font: "700 " + (kind === WALL ? 16 : 11) + "px/1 system-ui,sans-serif",
        ...tileSkin(kind === NO_PRESS ? 1 : 0, kind)
      }
    }, kind === NO_PRESS ? "" : symbol), name);
  }))), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true,
    "data-panel": "rule"
  }, /*#__PURE__*/React.createElement("h2", {
    style: sectionTitle
  }, "Click Rule"), /*#__PURE__*/React.createElement("div", {
    "data-grid": "Click Rule",
    style: {
      display: "grid",
      gridTemplateColumns: `repeat(${PATTERN_SIZE}, 34px)`,
      gap: 2
    },
    onContextMenu: e => e.preventDefault()
  }, patternWeights.map((w, i) => {
    const label = "Click Rule " + cellLabel(i, PATTERN_SIZE) + ": weight " + w + (i === PATTERN_CENTER ? " (the pressed square)" : "");
    return /*#__PURE__*/React.createElement("button", {
      key: i,
      type: "button",
      "data-value": w,
      "aria-label": label,
      title: label,
      onClick: () => onPatternStep(i, 1),
      onPointerDown: e => {
        lastPatternPointer.current = e.pointerType;
      },
      onContextMenu: e => {
        e.preventDefault();
        const type = e.nativeEvent.pointerType || lastPatternPointer.current;
        if (type !== "touch") onPatternStep(i, -1);
      },
      style: {
        width: 34,
        height: 34,
        padding: 0,
        boxSizing: "border-box",
        display: "grid",
        placeItems: "center",
        cursor: "pointer",
        touchAction: "manipulation",
        font: "700 14px/1 " + fonts.mono,
        ...tileSkin(w, NORMAL),
        ...(i === PATTERN_CENTER ? {
          border: "2px dashed " + (w ? "var(--eX0a0a0b)" : colors.amber)
        } : null)
      }
    }, w);
  })), /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Edges",
    style: {
      display: "flex",
      gap: 8,
      justifyContent: "center",
      flexWrap: "wrap"
    }
  }, [false, true].map(on => /*#__PURE__*/React.createElement("button", {
    key: String(on),
    type: "button",
    "data-action": on ? "edges-wrap" : "edges-stop",
    "aria-pressed": wrap === on,
    onClick: () => setEdges(on),
    title: on ? "A press near an edge carries on from the opposite edge" : "A press near an edge stops at the edge",
    style: {
      ...btn(wrap === on),
      flexDirection: "column",
      gap: 5,
      padding: "7px 12px 8px"
    }
  }, /*#__PURE__*/React.createElement(EdgeIcon, {
    wrap: on
  }), /*#__PURE__*/React.createElement("span", {
    style: {
      font: "600 12px/1 " + fonts.mono
    }
  }, on ? "Edges Wrap" : "Edges Stop"))))), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true,
    "data-panel": "target"
  }, /*#__PURE__*/React.createElement("h2", {
    style: sectionTitle
  }, "Target"), /*#__PURE__*/React.createElement("div", {
    "data-target-scroll": true,
    style: scrollBox
  }, /*#__PURE__*/React.createElement(Grid, {
    name: "Target",
    cols: cols,
    cells: targetCells,
    kinds: kinds,
    cellSize: cellSize,
    showNumbers: showNumbers,
    touchAction: editTouch,
    onPointerDown: onEditPointerDown("target"),
    onClick: onEditClick("target"),
    onContextMenu: onEditContextMenu
  }))), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true,
    "data-panel": "board"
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
    title: "Fit the boards to the width"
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
  }, "\u2212")), zoom === null && fitSize <= ZOOM_MIN + 2 ? /*#__PURE__*/React.createElement("span", {
    style: {
      ...note,
      marginTop: -8
    }
  }, "Small squares: zoom in and scroll sideways.") : null, solved ? /*#__PURE__*/React.createElement("span", {
    "data-mode": "pressing",
    style: {
      padding: "4px 10px",
      border: "1px solid var(--eA16)",
      background: "var(--bA11)",
      color: colors.amber,
      font: "600 11.5px/1.3 " + fonts.mono,
      letterSpacing: ".04em",
      textAlign: "center"
    }
  }, "Pressing: tap a number to press it") : null, /*#__PURE__*/React.createElement("div", {
    ref: boardBoxRef,
    "data-board-scroll": true,
    style: scrollBox
  }, /*#__PURE__*/React.createElement(Grid, {
    name: "Board",
    cols: cols,
    cells: shownBoard,
    kinds: solved ? result.sys.kinds : kinds,
    cellSize: cellSize,
    marks: boardMarks,
    badges: badges,
    showNumbers: showNumbers,
    touchAction: solved ? "manipulation" : editTouch,
    onPointerDown: solved ? null : onEditPointerDown("board"),
    onClick: solved ? tapPress : onEditClick("board"),
    onContextMenu: solved ? null : onEditContextMenu
  })), /*#__PURE__*/React.createElement(Kit.ActionBar, null, /*#__PURE__*/React.createElement(Kit.SolveButton, {
    onClick: solve,
    busy: busy
  }), /*#__PURE__*/React.createElement(Kit.ClearButton, {
    onClick: clearAll,
    title: "Empty the Board and Target and remove every wall"
  })), /*#__PURE__*/React.createElement(Kit.ActionBar, null, result && result.fixCells ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "apply-fix",
    onClick: applyFix
  }, "Apply Fix") : null, solved ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "edit-board",
    onClick: () => invalidate(),
    title: "Hide the presses and go back to painting"
  }, "Edit Board") : null, solved ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "undo-press",
    onClick: undoPress,
    disabled: !pressed.length,
    title: "Take back the latest press"
  }, "Undo") : null, solved ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "reset-presses",
    onClick: resetPresses,
    disabled: !pressed.length,
    title: "Take back every press"
  }, "Reset Presses") : null, /*#__PURE__*/React.createElement(Kit.CopyLinkButton, {
    getState: () => ({
      r: rows,
      c: cols,
      s: statesCount,
      w: wrap ? 1 : 0,
      b: boardCells.map((v, i) => isChanging(kinds[i]) ? HEX[v] : "x").join(""),
      t: targetCells.map((v, i) => isChanging(kinds[i]) ? HEX[v] : "0").join(""),
      k: patternWeights.map(w => HEX[w]).join(""),
      ...(kinds.some(k => k === NO_PRESS || k === FIXED) ? {
        g: kinds.join("")
      } : null)
    })
  })), solved ? /*#__PURE__*/React.createElement(Kit.Playback, {
    step: pressed.length,
    total: total,
    playing: playback.playing,
    setStep: playback.setStep,
    togglePlay: playback.togglePlay
  }) : null, busy && progress ? /*#__PURE__*/React.createElement("div", {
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
    open: !!(result && result.reason) && !busy && !reasonClosed,
    tone: "error",
    title: "This puzzle is impossible to solve",
    onClose: () => setReasonClosed(true)
  }, result ? result.reason : null));
}
module.exports = {
  LightsOutSolverTool,
  solverInternals: {
    NORMAL,
    WALL,
    NO_PRESS,
    FIXED,
    mod,
    gcd,
    buildSystem,
    applyPress,
    smithNormalFormGen,
    solveWithSF,
    minimalGen,
    improveGen,
    pressLowerBound,
    fixSearchGen,
    fixLowerBoundGen,
    solveBoardGen,
    stencilTargets,
    readSharedState,
    STATE_COLORS,
    STATE_COLORS_LIGHT,
    stateColors
  }
};