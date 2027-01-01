// Generated from laser-mirror-solver.jsx by tools/site/solvers.mjs. Don't edit it.
function _extends() { return _extends = Object.assign ? Object.assign.bind() : function (n) { for (var e = 1; e < arguments.length; e++) { var t = arguments[e]; for (var r in t) ({}).hasOwnProperty.call(t, r) && (n[r] = t[r]); } return n; }, _extends.apply(null, arguments); }
// Laser Mirror Solver. Draw a grid with lasers, mirrors (two-sided and
// one-sided), beam splitters, colour filters, portals, walls, targets and
// squares the beam must never touch, mark which pieces the puzzle lets you
// turn, add pieces it lets you place, and it finds the fewest changes that
// light every target.
//
// The search runs in /tools/laser-worker.js, which loads this same file, so
// the page stays responsive and a long search can be cancelled.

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
const MAX_DIM = 20;
const MAX_STOCK = 9;

// Every budget is an amount of work (beam steps traced plus relaxation steps),
// never time, so the same board gets the same answer on every device. The
// clock is only a safety net.
const WORK_BUDGET = 30000000;
const MAIN_THREAD_BUDGET = 6000000;
const SAFETY_MS = 120000;
const MAIN_THREAD_SAFETY_MS = 5000;
// The share of the budget spent finding (and improving) a first answer before
// proving the fewest, fewest-first.
const FIRST_SHARE = 0.4;
const RELAX_EVERY = 4;

// ---------------------------------------------------------------------
// pieces as the solver sees them
// ---------------------------------------------------------------------

// Directions: 0 up, 1 right, 2 down, 3 left.
const DR = [-1, 0, 1, 0];
const DC = [0, 1, 0, -1];
// Orientation 0 is "/", 1 is "\". A beam travelling in direction d leaves in
// REFLECT[o][d]: moving right into "/" turns up, moving right into "\" turns down.
const REFLECT = [[1, 0, 3, 2], [3, 2, 1, 0]];
// A Mirror Slot's third state: no mirror, the beam passes straight through.
const EMPTY_SLOT = 2;

// Beam colours. Targets may also accept any colour.
const COLORS = 3;
const ANY_COLOR = 3;
const COLOR_NAMES = ["red", "green", "blue", "any"];

// Every square a beam can pass through or bounce off holds one "optic":
// 0 nothing, 1-2 a two-sided mirror / or \, 3-4 a splitter / or \, 5-8 a
// one-sided mirror. A one-sided mirror's facing f turns clockwise with f:
// 0 is / with its mirror side up-left, 1 is \ facing up-right, 2 is / facing
// down-right, 3 is \ facing down-left. Its back absorbs the beam.
const OP_EMPTY = 0,
  OP_MIRROR = 1,
  OP_SPLIT = 3,
  OP_ONE = 5,
  OP_COUNT = 9;
const OUT_A = new Int8Array(OP_COUNT * 4);
const OUT_B = new Int8Array(OP_COUNT * 4).fill(-1);
for (let d = 0; d < 4; d++) {
  OUT_A[d] = d;
  for (let o = 0; o < 2; o++) {
    OUT_A[(OP_MIRROR + o) * 4 + d] = REFLECT[o][d];
    OUT_A[(OP_SPLIT + o) * 4 + d] = REFLECT[o][d];
    OUT_B[(OP_SPLIT + o) * 4 + d] = d;
  }
  for (let f = 0; f < 4; f++) {
    // The mirror side is hit by beams travelling f+1 or f+2 (mod 4).
    const rel = d - f + 4 & 3;
    OUT_A[(OP_ONE + f) * 4 + d] = rel === 1 || rel === 2 ? REFLECT[f & 1][d] : -1;
  }
}
// Pieces that can be placed from the stock, and the optics each can become.
const STOCK_TYPES = ["mirror", "one", "splitter"];
const STOCK_CODES = [[1, 2], [5, 6, 7, 8], [3, 4]];
const stockTypeOf = code => code >= OP_ONE ? 1 : code >= OP_SPLIT ? 2 : code >= OP_MIRROR ? 0 : -1;
const K_EMPTY = 0,
  K_WALL = 1,
  K_OPTIC = 2,
  K_LASER = 3,
  K_TARGET = 4,
  K_DARK = 5,
  K_FILTER = 6,
  K_PORTAL = 7;
function pieceCode(p) {
  if (p.t === "mirror") return OP_MIRROR + p.o;
  if (p.t === "splitter") return OP_SPLIT + p.o;
  if (p.t === "one") return OP_ONE + p.o;
  if (p.t === "slot") return p.o === EMPTY_SLOT ? OP_EMPTY : OP_MIRROR + p.o;
  return OP_EMPTY;
}
const clampStock = stock => [0, 1, 2].map(k => {
  const v = stock && Number.isInteger(stock[k]) ? stock[k] : 0;
  return Math.max(0, Math.min(MAX_STOCK, v));
});

// Turns the board into flat arrays. cur holds each square's optic (or a
// laser's direction) as drawn; opts lists the choices of every piece the
// solver may change, the drawn one first. With stock to place, every empty
// square is also a choice: stay empty, or take any stock piece at any facing.
function buildModel(cells, rows, cols, stockIn, useAll) {
  const n = rows * cols;
  const stock = clampStock(stockIn);
  const stockTotal = stock[0] + stock[1] + stock[2];
  const kind = new Uint8Array(n);
  const cur = new Int8Array(n);
  const param = new Uint8Array(n);
  const partner = new Int32Array(n).fill(-1);
  const placeable = new Uint8Array(n);
  const opts = new Array(n).fill(null);
  const nb = new Int32Array(n * 4);
  const lasers = [],
    targets = [],
    vars = [],
    placeables = [];
  const portalCells = {};
  for (let i = 0; i < n; i++) {
    const r = i / cols | 0,
      c = i % cols;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d],
        nc = c + DC[d];
      nb[i * 4 + d] = nr < 0 || nr >= rows || nc < 0 || nc >= cols ? -1 : nr * cols + nc;
    }
    const p = cells[i];
    if (!p) {
      if (stockTotal > 0) {
        kind[i] = K_OPTIC;
        placeable[i] = 1;
        placeables.push(i);
      }
      continue;
    }
    switch (p.t) {
      case "wall":
        kind[i] = K_WALL;
        break;
      case "mirror":
      case "splitter":
      case "one":
      case "slot":
        {
          kind[i] = K_OPTIC;
          const code = pieceCode(p);
          cur[i] = code;
          let all = null;
          if (p.t === "slot") all = [OP_EMPTY, OP_MIRROR, OP_MIRROR + 1];else if (p.rot && p.t === "mirror") all = [OP_MIRROR, OP_MIRROR + 1];else if (p.rot && p.t === "splitter") all = [OP_SPLIT, OP_SPLIT + 1];else if (p.rot && p.t === "one") all = [OP_ONE, OP_ONE + 1, OP_ONE + 2, OP_ONE + 3];
          if (all) {
            opts[i] = [code, ...all.filter(v => v !== code)];
            vars.push(i);
          }
          break;
        }
      case "laser":
        kind[i] = K_LASER;
        cur[i] = p.d;
        param[i] = p.c || 0;
        lasers.push(i);
        if (p.turn) {
          opts[i] = [p.d, ...[0, 1, 2, 3].filter(d => d !== p.d)];
          vars.push(i);
        }
        break;
      case "target":
        kind[i] = K_TARGET;
        param[i] = p.c === undefined ? ANY_COLOR : p.c;
        targets.push(i);
        break;
      case "dark":
        kind[i] = K_DARK;
        break;
      case "filter":
        kind[i] = K_FILTER;
        param[i] = p.c || 0;
        break;
      case "portal":
        kind[i] = K_PORTAL;
        (portalCells[p.k] || (portalCells[p.k] = [])).push(i);
        break;
      default:
        break;
    }
  }
  const badPortals = [];
  for (const k of Object.keys(portalCells).map(Number).sort((a, b) => a - b)) {
    const list = portalCells[k];
    if (list.length === 2) {
      partner[list[0]] = list[1];
      partner[list[1]] = list[0];
    } else badPortals.push({
      k,
      cells: list
    });
  }
  return {
    rows,
    cols,
    n,
    kind,
    cur,
    param,
    partner,
    placeable,
    opts,
    nb,
    lasers,
    targets,
    vars,
    placeables,
    stock,
    stockTotal,
    useAll: !!useAll && stockTotal > 0,
    badPortals
  };
}

// Follows every beam of a finished arrangement: val holds each square's optic
// and each laser's direction (the model's cur for the board as drawn). Returns
// the segments to draw ([r0, c0, r1, c1, colour], in square units), the
// targets lit by the right colour, the targets reached by a wrong colour only,
// and the Keep Dark squares hit.
function traceBeams(m, val, targetsStop) {
  const {
    cols,
    n,
    kind,
    param,
    partner,
    nb
  } = m;
  const seen = new Uint8Array(n * 4 * COLORS);
  const litSet = new Uint8Array(n),
    wrongSet = new Uint8Array(n),
    darkSet = new Uint8Array(n);
  const segments = [],
    lit = [],
    wrong = [],
    darkHits = [];
  const stack = [];
  for (const x of m.lasers) stack.push(x, val[x], param[x]);
  const rc = i => [i / cols | 0, i % cols];
  while (stack.length) {
    const c = stack.pop(),
      d0 = stack.pop(),
      start = stack.pop();
    let i = start,
      d = d0;
    let [sr, sc] = rc(start);
    const end = (er, ec) => {
      segments.push([sr, sc, er, ec, c]);
    };
    for (;;) {
      const ni = nb[i * 4 + d];
      const [r, cc] = rc(i);
      if (ni < 0) {
        end(r + DR[d] * 0.5, cc + DC[d] * 0.5);
        break;
      }
      const [nr, nc] = rc(ni);
      const s = (ni * 4 + d) * COLORS + c;
      if (seen[s]) {
        end(nr, nc);
        break;
      }
      seen[s] = 1;
      const k = kind[ni];
      if (k === K_EMPTY) {
        i = ni;
        continue;
      }
      if (k === K_WALL || k === K_LASER) {
        end(nr - DR[d] * 0.5, nc - DC[d] * 0.5);
        break;
      }
      if (k === K_DARK) {
        if (!darkSet[ni]) {
          darkSet[ni] = 1;
          darkHits.push(ni);
        }
        end(nr, nc);
        break;
      }
      if (k === K_TARGET) {
        const tc = param[ni];
        if (tc === ANY_COLOR || tc === c) {
          if (!litSet[ni]) {
            litSet[ni] = 1;
            lit.push(ni);
          }
        } else if (!wrongSet[ni]) {
          wrongSet[ni] = 1;
          wrong.push(ni);
        }
        if (targetsStop) {
          end(nr, nc);
          break;
        }
        i = ni;
        continue;
      }
      if (k === K_FILTER) {
        if (param[ni] === c) {
          i = ni;
          continue;
        }
        end(nr - DR[d] * 0.5, nc - DC[d] * 0.5);
        break;
      }
      if (k === K_PORTAL) {
        const p = partner[ni];
        end(nr, nc);
        if (p < 0) break;
        [sr, sc] = rc(p);
        i = p;
        continue;
      }
      // An optic.
      const v = val[ni];
      if (v === OP_EMPTY) {
        i = ni;
        continue;
      }
      const a = OUT_A[v * 4 + d],
        b = OUT_B[v * 4 + d];
      end(nr, nc);
      if (a >= 0) stack.push(ni, a, c);
      if (b >= 0) stack.push(ni, b, c);
      break;
    }
  }
  // Lit targets whose wrong-colour hit came first are still lit.
  return {
    segments,
    lit,
    wrong: wrong.filter(t => !litSet[t]),
    darkHits
  };
}

// ---------------------------------------------------------------------
// what could ever be lit: the relaxed beam
// ---------------------------------------------------------------------

// Traces a beam that, at every piece the solver may still change, leaves in
// every direction any of its choices could send it, and at every empty square
// that could take a stock piece, every direction a stock piece could send it
// (turnable lasers fire every way). Any target this beam can't reach in its
// colour can never be lit. Returns, per target, which colours can reach it.
function relaxedReach(m, targetsStop) {
  const {
    n,
    kind,
    param,
    partner,
    nb,
    opts,
    placeable,
    cur
  } = m;
  const seen = new Uint8Array(n * 4 * COLORS);
  const reach = new Uint8Array(n); // bit c: colour c reaches this square
  const queue = [];
  const stockExits = d => {
    const out = new Set([d]);
    for (let k = 0; k < 3; k++) {
      if (!m.stock[k]) continue;
      for (const code of STOCK_CODES[k]) {
        if (OUT_A[code * 4 + d] >= 0) out.add(OUT_A[code * 4 + d]);
        if (OUT_B[code * 4 + d] >= 0) out.add(OUT_B[code * 4 + d]);
      }
    }
    return out;
  };
  const leave = (i, d, c) => {
    const ni = nb[i * 4 + d];
    if (ni < 0) return;
    const s = (ni * 4 + d) * COLORS + c;
    if (!seen[s]) {
      seen[s] = 1;
      queue.push(s);
    }
  };
  for (const x of m.lasers) {
    const dirs = opts[x] ? [0, 1, 2, 3] : [cur[x]];
    for (const d of dirs) leave(x, d, param[x]);
  }
  while (queue.length) {
    const s = queue.pop();
    const c = s % COLORS,
      t = s / COLORS | 0,
      d = t & 3,
      y = t >> 2;
    reach[y] |= 1 << c;
    const k = kind[y];
    if (k === K_EMPTY) leave(y, d, c);else if (k === K_TARGET) {
      if (!targetsStop) leave(y, d, c);
    } else if (k === K_FILTER) {
      if (param[y] === c) leave(y, d, c);
    } else if (k === K_PORTAL) {
      if (partner[y] >= 0) leave(partner[y], d, c);
    } else if (k === K_OPTIC) {
      if (placeable[y]) {
        for (const e of stockExits(d)) leave(y, e, c);
      } else {
        for (const v of opts[y] || [cur[y]]) {
          if (OUT_A[v * 4 + d] >= 0) leave(y, OUT_A[v * 4 + d], c);
          if (OUT_B[v * 4 + d] >= 0) leave(y, OUT_B[v * 4 + d], c);
        }
      }
    }
  }
  return reach;
}
const where = (m, i) => `row ${(i / m.cols | 0) + 1}, column ${i % m.cols + 1}`;
const portalLetter = k => String.fromCharCode(65 + k);

// Plain-words problems that make a board impossible before any search, or
// that the user should know about. Returns { blockers, warnings, reach }.
function checkBoard(m, targetsStop) {
  const blockers = [],
    warnings = [];
  for (const b of m.badPortals) {
    const L = portalLetter(b.k);
    warnings.push(b.cells.length === 1 ? `Portal ${L} has no partner, so it blocks the beam like a wall. Place a second ${L} to pair it.` : `Portal ${L} is on ${b.cells.length} squares; portals work in pairs, so these block the beam like walls.`);
  }
  if (!m.lasers.length) blockers.push("No laser on the board. Add one with the Laser button.");
  if (!m.targets.length) blockers.push("No target on the board. Add one with the Target button.");
  if (m.useAll && m.stockTotal > m.placeables.length) {
    blockers.push(`Stock pieces can't fit: Use Every Piece is on, but there ${m.stockTotal === 1 ? "is 1 piece" : `are ${m.stockTotal} pieces`} and only ${m.placeables.length} empty square${m.placeables.length === 1 ? "" : "s"} to put them on.`);
  }
  let reach = null;
  if (m.lasers.length && m.targets.length) {
    reach = relaxedReach(m, targetsStop);
    const laserColors = new Set(m.lasers.map(x => m.param[x]));
    for (const t of m.targets) {
      const tc = m.param[t];
      const bits = reach[t];
      if (tc === ANY_COLOR) {
        if (!bits) blockers.push(`The target at ${where(m, t)} can't be lit: no beam can ever reach it, whichever way the pieces are turned${m.stockTotal ? " and wherever stock pieces go" : ""}.`);
      } else if (!(bits & 1 << tc)) {
        const name = COLOR_NAMES[tc];
        if (!laserColors.has(tc)) blockers.push(`The ${name} target at ${where(m, t)} can't be lit: there is no ${name} laser.`);else if (bits) blockers.push(`The ${name} target at ${where(m, t)} can't be lit: only ${[0, 1, 2].filter(c => bits & 1 << c).map(c => COLOR_NAMES[c]).join(" and ")} beams can reach it.`);else blockers.push(`The ${name} target at ${where(m, t)} can't be lit: no beam can ever reach it, whichever way the pieces are turned${m.stockTotal ? " and wherever stock pieces go" : ""}.`);
      }
    }
    // Without splitters each laser's beam is one path, and with targets
    // stopping it, it can light one target at most.
    const splitters = m.stock[2] > 0 || Array.from(m.cur).some((v, i) => m.kind[i] === K_OPTIC && !m.placeable[i] && (v >= OP_SPLIT && v < OP_ONE || (m.opts[i] || []).some(o => o >= OP_SPLIT && o < OP_ONE)));
    if (targetsStop && !splitters) {
      const byColor = [0, 0, 0],
        lasersBy = [0, 0, 0];
      for (const x of m.lasers) lasersBy[m.param[x]]++;
      for (const t of m.targets) if (m.param[t] !== ANY_COLOR) byColor[m.param[t]]++;
      const plural = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`;
      if (m.targets.length > m.lasers.length) {
        blockers.push(`With Targets Stop the Beam on and no splitters, each laser can light only one target: there ${m.targets.length === 1 ? "is" : "are"} ${plural(m.targets.length, "target")} but only ${plural(m.lasers.length, "laser")}.`);
      } else {
        for (let c = 0; c < 3; c++) {
          if (byColor[c] > lasersBy[c] && lasersBy[c] > 0) blockers.push(`With Targets Stop the Beam on and no splitters, each laser can light only one target: there ${byColor[c] === 1 ? "is" : "are"} ${plural(byColor[c], COLOR_NAMES[c] + " target")} but only ${plural(lasersBy[c], COLOR_NAMES[c] + " laser")}.`);
        }
      }
    }
    if (m.stockTotal && !m.useAll) {
      const reachable = m.placeables.filter(i => reach[i]).length;
      if (reachable < m.stockTotal) warnings.push(reachable ? `Only ${reachable} empty square${reachable === 1 ? "" : "s"} can be reached by a beam, so at most ${reachable} stock piece${reachable === 1 ? "" : "s"} can make a difference.` : "No empty square can be reached by a beam, so the stock pieces can't help.");
    }
  }
  return {
    blockers,
    warnings,
    reach
  };
}

// ---------------------------------------------------------------------
// the search
// ---------------------------------------------------------------------

// Depth-first over only the pieces a beam actually reaches: the first beam to
// reach an undecided piece (or an empty square that could take a stock piece)
// stops, and the search tries each of its choices, the one drawn first. Pieces
// no beam reaches keep their drawn state and cost nothing. Each branch resumes
// the beams from where they stopped, and undoes its marks on the way back.
//
// Every search has a fixed bound on the number of changes. At each branch a
// relaxed beam (0-1 BFS) works out a lower bound on the changes still needed:
// the fewest undecided squares whose drawn state a beam would have to leave to
// reach each unlit target. Any branch whose bound exceeds what's left is cut.
// The same pass hashes everything the rest of the search could touch, so a
// state already shown to fail with the same allowance is skipped.
//
// solveLaser first looks for any answer (a bound as big as every change put
// together), then proves it: bounds 0, 1, 2, ... in turn, each one that fails
// proving nothing needs fewer, until one succeeds (the fewest) or meets the
// first answer's count.
function solveLaser(m, targetsStop, o = {}) {
  const budget = o.budget || WORK_BUDGET;
  const clockMs = o.clockMs || SAFETY_MS;
  const onProgress = o.onProgress || null;
  const noRelax = !!o.noRelax;
  const noMemo = !!o.noMemo;
  const t0 = Date.now();
  const {
    n,
    kind,
    cur,
    param,
    partner,
    nb,
    opts,
    placeable
  } = m;
  const T = m.targets.length;
  const NS = n * 4 * COLORS;
  const LIT_BASE = NS;
  const useAll = m.useAll;
  const val = new Int8Array(n);
  for (let i = 0; i < n; i++) val[i] = opts[i] || placeable[i] ? -1 : cur[i];
  const seen = new Uint8Array(NS);
  const litMark = new Uint8Array(n);
  const trail = new Int32Array(NS + n + 8);
  let tp = 0,
    litCount = 0,
    litHash = 0;
  const stock = m.stock.slice();
  let stockLeft = m.stockTotal;
  let undecPlace = m.placeables.length;
  let work = 0,
    nodes = 0;
  let pendCell = -1,
    pendD = 0,
    pendC = 0,
    pendLaser = false,
    darkCell = -1;
  const mix = (x, seed) => {
    x = Math.imul(x ^ seed, 0x9e3779b1);
    x ^= x >>> 15;
    x = Math.imul(x, 0x85ebca77);
    x ^= x >>> 13;
    x = Math.imul(x, 0xc2b2ae3d);
    return (x ^ x >>> 16) >>> 0;
  };
  const S1 = 0x1234567,
    S2 = 0x7654321,
    S3 = 0x2468ace;

  // Beam work items, three ints each: cell, (type << 2) | direction, colour.
  // Type 0: leave the cell in that direction. Type 1: enter the cell (already
  // marked) and act on its optic. Type 2: a laser fires.
  // Returns 0 when every beam is finished, 1 when one stopped at an undecided
  // square (pend*), -1 when one hit a Keep Dark square. With zero set,
  // undecided squares act as drawn and nothing stops.
  function run(st, zero) {
    while (st.length) {
      const c = st.pop(),
        t = st.pop();
      let i = st.pop(),
        d = t & 3;
      const typ = t >> 2;
      if (typ === 2) {
        let v = val[i];
        if (v < 0) {
          if (!zero) {
            pendLaser = true;
            pendCell = i;
            pendC = c;
            return 1;
          }
          v = cur[i];
        }
        d = v;
      } else if (typ === 1) {
        const v = val[i] >= 0 ? val[i] : cur[i];
        const a = OUT_A[v * 4 + d];
        if (a < 0) continue;
        const b = OUT_B[v * 4 + d];
        if (b >= 0) st.push(i, b, c);
        d = a;
      }
      for (;;) {
        work++;
        const ni = nb[i * 4 + d];
        if (ni < 0) break;
        const s = (ni * 4 + d) * COLORS + c;
        if (seen[s]) break;
        seen[s] = 1;
        trail[tp++] = s;
        const k = kind[ni];
        if (k === K_EMPTY) {
          i = ni;
          continue;
        }
        if (k === K_OPTIC) {
          let v = val[ni];
          if (v < 0) {
            if (placeable[ni] && stockLeft === 0) v = OP_EMPTY;else if (!zero) {
              pendLaser = false;
              pendCell = ni;
              pendD = d;
              pendC = c;
              return 1;
            } else v = cur[ni];
          }
          if (v === OP_EMPTY) {
            i = ni;
            continue;
          }
          const a = OUT_A[v * 4 + d];
          if (a < 0) break;
          const b = OUT_B[v * 4 + d];
          if (b >= 0) st.push(ni, b, c);
          i = ni;
          d = a;
          continue;
        }
        if (k === K_TARGET) {
          const tc = param[ni];
          if ((tc === ANY_COLOR || tc === c) && !litMark[ni]) {
            litMark[ni] = 1;
            trail[tp++] = LIT_BASE + ni;
            litCount++;
            litHash = litHash + mix(ni, S3) >>> 0;
          }
          if (targetsStop) break;
          i = ni;
          continue;
        }
        if (k === K_FILTER) {
          if (param[ni] === c) {
            i = ni;
            continue;
          }
          break;
        }
        if (k === K_PORTAL) {
          const p = partner[ni];
          if (p < 0) break;
          i = p;
          continue;
        }
        if (k === K_DARK) {
          darkCell = ni;
          return -1;
        }
        break;
      }
    }
    return 0;
  }
  function undo(mark) {
    while (tp > mark) {
      const x = trail[--tp];
      if (x >= LIT_BASE) {
        litMark[x - LIT_BASE] = 0;
        litCount--;
        litHash = litHash - mix(x - LIT_BASE, S3) >>> 0;
      } else seen[x] = 0;
    }
  }

  // ---- the relaxed beam: lower bound and memo key ----
  const BLOCK = 0xffff;
  const dist = new Uint16Array(NS);
  const stamp = new Uint32Array(NS);
  const done = new Uint32Array(NS);
  const srcMark = new Uint32Array(NS);
  const cellStamp = new Uint32Array(n);
  const tDist = new Uint16Array(n);
  const tStamp = new Uint32Array(n);
  let dqSize = 16;
  while (dqSize < 2 * NS + 8) dqSize *= 2;
  const dq = new Int32Array(dqSize);
  const dqMask = dqSize - 1;
  let gen = 0;
  let rxH = 0,
    rxK1 = 0,
    rxK2 = 0,
    rxK3 = 0,
    rxStr = "";
  const debugKeys = !!o.debugKeys;
  const dbgMap = debugKeys ? new Map() : null;
  const stats = {
    hits: 0,
    falseHits: 0,
    stores: 0
  };

  // Explores every state a beam could reach from the unfinished beams using at
  // most r more changes (a 0-1 BFS), where going through an undecided piece as
  // drawn is free and leaving it any other way costs one. Letting a changed
  // square send the beam anywhere keeps this a true lower bound even when the
  // real beam passes that square more than once: the walk can jump straight
  // to its last visit, so it pays once per changed square. Sets rxH to the
  // changes the worst unlit target needs (r + 1 if more than r) and rxK* to a
  // hash of everything the exploration saw: the unfinished beams, the state of
  // every changeable square it met, the traced beams it ran into, the lit
  // targets and the stock left. Two branches with the same hash (and the same
  // r) have exactly the same futures.
  function relax(st, r) {
    gen++;
    let head = 0,
      tail = 0;
    let fa = 0,
      fb = 0,
      fc = 0,
      sa = 0,
      sb = 0,
      sc = 0;
    const canPlace = stockLeft > 0;
    const dbg = debugKeys ? {
      src: [],
      enc: [],
      cells: []
    } : null;
    const hashSrc = x => {
      if (dbg) dbg.src.push(x);
      sa = sa + mix(x, S1) >>> 0;
      sb = sb + mix(x, S2) >>> 0;
      sc = sc + mix(x, S3) >>> 0;
    };
    const add = (s, L, front) => {
      if (stamp[s] === gen) {
        const dd = dist[s];
        if (dd === BLOCK || dd <= L) return;
      } else if (seen[s] && srcMark[s] !== gen) {
        // A beam already traced goes on from here as before.
        stamp[s] = gen;
        dist[s] = BLOCK;
        if (dbg) dbg.enc.push(s);
        fa = fa + mix(s, S1) >>> 0;
        fb = fb + mix(s, S2) >>> 0;
        fc = fc + mix(s, S3) >>> 0;
        return;
      }
      if (L > r) return;
      stamp[s] = gen;
      dist[s] = L;
      if (front) {
        head = head - 1 & dqMask;
        dq[head] = s;
      } else {
        dq[tail] = s;
        tail = tail + 1 & dqMask;
      }
    };
    const source = s => {
      if (srcMark[s] === gen) return;
      srcMark[s] = gen;
      hashSrc(s + 0x40000000);
      add(s, 0, true);
    };
    const laserToken = (x, c) => {
      hashSrc(0x20000000 + x * 4 + c);
      for (let e = 0; e < 4; e++) {
        const ni = nb[x * 4 + e];
        if (ni >= 0) add((ni * 4 + e) * COLORS + c, e === cur[x] ? 0 : 1, e === cur[x]);
      }
    };
    for (let q = 0; q < st.length; q += 3) {
      const i = st[q],
        t = st[q + 1],
        c = st[q + 2];
      const typ = t >> 2;
      if (typ === 2 && val[i] < 0) {
        laserToken(i, c);
        continue;
      }
      const e = typ === 2 ? val[i] : t & 3;
      const ni = nb[i * 4 + e];
      if (ni >= 0) {
        const s = (ni * 4 + e) * COLORS + c;
        if (!seen[s]) source(s);
      }
    }
    if (pendLaser) laserToken(pendCell, pendC);else source((pendCell * 4 + pendD) * COLORS + pendC);
    let cells1 = 0,
      cells2 = 0;
    while (head !== tail) {
      const s = dq[head];
      head = head + 1 & dqMask;
      if (done[s] === gen) continue;
      done[s] = gen;
      const L = dist[s];
      work++;
      const c = s % COLORS,
        tt = s / COLORS | 0,
        d = tt & 3,
        y = tt >> 2;
      const k = kind[y];
      let e1 = -1,
        e2 = -1,
        spread = false;
      if (k === K_EMPTY) e1 = d;else if (k === K_OPTIC) {
        const v = val[y];
        if ((opts[y] || placeable[y]) && cellStamp[y] !== gen) {
          cellStamp[y] = gen;
          const h = y * 16 + v + 1;
          if (dbg) dbg.cells.push(h);
          cells1 = cells1 + mix(h, S1) >>> 0;
          cells2 = cells2 + mix(h, S2) >>> 0;
        }
        const cv = v >= 0 ? v : placeable[y] ? OP_EMPTY : cur[y];
        e1 = OUT_A[cv * 4 + d];
        e2 = OUT_B[cv * 4 + d];
        spread = v < 0 && (!placeable[y] || canPlace) && L < r;
      } else if (k === K_TARGET) {
        const tc = param[y];
        if ((tc === ANY_COLOR || tc === c) && tStamp[y] !== gen) {
          tStamp[y] = gen;
          tDist[y] = L;
        }
        if (!targetsStop) e1 = d;
      } else if (k === K_FILTER) {
        if (param[y] === c) e1 = d;
      } else if (k === K_PORTAL) {
        const p = partner[y];
        if (p >= 0) {
          const ni = nb[p * 4 + d];
          if (ni >= 0) add((ni * 4 + d) * COLORS + c, L, true);
        }
        continue;
      }
      if (e1 >= 0) {
        const ni = nb[y * 4 + e1];
        if (ni >= 0) add((ni * 4 + e1) * COLORS + c, L, true);
      }
      if (e2 >= 0) {
        const ni = nb[y * 4 + e2];
        if (ni >= 0) add((ni * 4 + e2) * COLORS + c, L, true);
      }
      if (spread) {
        for (let e = 0; e < 4; e++) {
          if (e === e1 || e === e2) continue;
          const ni = nb[y * 4 + e];
          if (ni >= 0) add((ni * 4 + e) * COLORS + c, L + 1, false);
        }
      }
    }
    let h = 0;
    for (const t of m.targets) {
      if (litMark[t]) continue;
      const dt = tStamp[t] === gen ? tDist[t] : r + 1;
      if (dt > h) h = dt;
    }
    if (useAll && stockLeft > h) h = stockLeft;
    rxH = h;
    const extra = mix(stock[0] + stock[1] * 16 + stock[2] * 256 + (useAll ? undecPlace * 4096 : 0) + r * 0x100000, S2);
    rxK1 = (fa ^ mix(sa ^ cells1, S3) ^ mix(litHash + extra, S1)) >>> 0;
    rxK2 = fb + sb * 5 + cells2 * 3 + extra >>> 0;
    if (dbg) {
      const lits = m.targets.filter(t => litMark[t]);
      rxStr = [dbg.src.sort((a, b) => a - b), dbg.enc.sort((a, b) => a - b), dbg.cells.sort((a, b) => a - b), lits, stock, useAll ? undecPlace : 0, r].map(String).join("|");
    }
    rxK3 = (fc ^ mix(sc + cells1 * 7 + cells2, S1) ^ mix(litHash ^ extra, S2)) >>> 0;
  }

  // State fingerprint (with the allowance r folded in) -> it already failed.
  const memo = new Map();
  const MEMO_MAX = 1500000;
  const memoKey = () => rxK1 * 2097152 + (rxK2 >>> 11);
  let bound = 0;
  let found = null;
  let workLimit = budget;
  const ABORT = {
    abort: true
  };
  let limit = null;
  let nextReport = 0;
  let phase = "first";
  const report = () => {
    nextReport = Math.min(work + 100000, workLimit + 1);
    if (Date.now() - t0 > clockMs) {
      limit = "time";
      throw ABORT;
    }
    if (onProgress) onProgress({
      phase,
      changes: bound,
      best: result.best ? result.best.cost : null,
      fraction: Math.min(1, work / budget),
      nodes
    });
  };
  function record(g) {
    const out = Int8Array.from(val);
    for (let i = 0; i < n; i++) if (out[i] < 0) out[i] = placeable[i] ? OP_EMPTY : cur[i];
    if (useAll) {
      // Leftover stock goes on squares no beam touches, where it changes nothing.
      const left = stock.slice();
      for (const i of m.placeables) {
        if (val[i] >= 0) continue;
        const k = left[0] ? 0 : left[1] ? 1 : left[2] ? 2 : -1;
        if (k < 0) break;
        left[k]--;
        out[i] = STOCK_CODES[k][0];
      }
    }
    found = {
      cost: g,
      val: out
    };
  }

  // The goal once every beam is finished. Returns true if it's met within the bound.
  function leaf(g) {
    if (litCount !== T) return false;
    let extra = 0;
    if (useAll) {
      if (stockLeft > undecPlace) return false;
      extra = stockLeft;
    }
    if (g + extra > bound) return false;
    record(g + extra);
    return true;
  }
  const rowOf = i => i / m.cols | 0,
    colOf = i => i % m.cols;
  // How near a beam leaving x in direction e would start to an unlit target
  // of its colour; used only to try the likelier choices first.
  function score(x, e, c) {
    const ni = nb[x * 4 + e];
    if (ni < 0) return 1000;
    const k = kind[ni];
    if (k === K_WALL || k === K_LASER || k === K_DARK) return 900;
    let best = 500;
    const r = rowOf(ni),
      cc = colOf(ni);
    for (const t of m.targets) {
      if (litMark[t]) continue;
      const tc = param[t];
      if (tc !== ANY_COLOR && tc !== c) continue;
      const dd = Math.abs(rowOf(t) - r) + Math.abs(colOf(t) - cc);
      if (dd < best) best = dd;
    }
    return best;
  }
  function optionsAt(x) {
    if (!placeable[x]) return opts[x];
    const list = [OP_EMPTY];
    for (let k = 0; k < 3; k++) if (stock[k]) list.push(...STOCK_CODES[k]);
    return list;
  }
  function dfs(st, g, slack, depth) {
    nodes++;
    if (work >= nextReport) {
      if (work > workLimit) {
        limit = "work";
        throw ABORT;
      }
      report();
    }
    const mark = tp;
    const res = run(st, false);
    let ok = false;
    if (res < 0) ok = false;else if (res === 0) ok = leaf(g);else if (g === bound) {
      // No changes left: every remaining piece stays as drawn.
      if (pendLaser) st.push(pendCell, 8, pendC);else st.push(pendCell, 4 | pendD, pendC);
      ok = run(st, true) === 0 && leaf(g);
    } else ok = branch(st, g, slack, depth);
    undo(mark);
    return ok;
  }
  function branch(st, g, slack, depth) {
    const r = bound - g;
    let key = -1,
      check = 0;
    // The relaxed beam is the costly part of a branch, so it runs when the
    // allowance is nearly used up (where it cuts most) and every few levels.
    if (!noRelax && (slack <= 1 || depth % RELAX_EVERY === 0)) {
      relax(st, r);
      if (rxH > r) return false;
      slack = r - rxH;
      if (!noMemo) {
        key = memoKey();
        check = rxK3;
        if (memo.get(key) === check) {
          stats.hits++;
          if (dbgMap && dbgMap.get(key) !== rxStr) stats.falseHits++;
          return false;
        }
      }
    }
    const x = pendCell,
      d = pendD,
      c = pendC,
      isLaser = pendLaser;
    const list = optionsAt(x);
    // The drawn state first, then the rest by how close they aim to a target.
    let ordered = list;
    if (list.length > 2) {
      const scored = list.slice(1).map(v => {
        let s;
        if (isLaser) s = score(x, v, c);else {
          const a = OUT_A[v * 4 + d],
            b = OUT_B[v * 4 + d];
          s = Math.min(a >= 0 ? score(x, a, c) : 1000, b >= 0 ? score(x, b, c) - 1 : 1000);
        }
        return [s, v];
      });
      scored.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
      ordered = [list[0], ...scored.map(p => p[1])];
    }
    const base = placeable[x] ? OP_EMPTY : cur[x];
    const snap = st.slice();
    for (const v of ordered) {
      const step = v === base ? 0 : 1;
      if (g + step > bound) continue;
      val[x] = v;
      let sk = -1;
      if (placeable[x]) {
        undecPlace--;
        sk = stockTypeOf(v);
        if (sk >= 0) {
          stock[sk]--;
          stockLeft--;
        }
      }
      const child = snap.slice();
      if (isLaser) child.push(x, 8, c);else child.push(x, 4 | d, c);
      const ok = dfs(child, g + step, slack - step, depth + 1);
      val[x] = -1;
      if (placeable[x]) {
        undecPlace++;
        if (sk >= 0) {
          stock[sk]++;
          stockLeft++;
        }
      }
      if (ok) return true;
    }
    if (key >= 0 && memo.size < MEMO_MAX) {
      memo.set(key, check);
      stats.stores++;
      if (dbgMap) dbgMap.set(key, rxStr);
    }
    return false;
  }
  const rootStack = () => {
    const st = [];
    for (const x of m.lasers) st.push(x, 8, param[x]);
    return st;
  };
  const search = b => {
    bound = b;
    found = null;
    return dfs(rootStack(), 0, 0, 0) ? found : null;
  };
  const maxCost = m.vars.length + m.stockTotal;
  const result = {
    best: null,
    proven: false,
    impossible: false,
    lower: 0,
    nodes: 0,
    work: 0,
    limit: null,
    darkCell: -1
  };
  const finish = () => {
    result.memo = stats;
    result.nodes = nodes;
    result.work = work;
    result.limit = limit;
    result.ms = Date.now() - t0;
    return result;
  };
  if (!m.lasers.length || !T) return finish();

  // The part of the beam no choice can change.
  {
    const st = rootStack();
    const res = run(st, false);
    if (res < 0) {
      result.impossible = true;
      result.proven = true;
      result.darkCell = darkCell;
      return finish();
    }
    if (res === 0) {
      // No beam meets anything the solver can change (only leftover stock to put down).
      bound = maxCost;
      if (leaf(0)) {
        result.best = found;
        result.proven = true;
        result.lower = found.cost;
      } else {
        result.impossible = true;
        result.proven = true;
      }
      return finish();
    }
    undo(0);
  }
  try {
    // Phase 1: any answer, then better ones (each search allowing one change
    // fewer than the last answer), with part of the budget. The first bound
    // allows every change at once, so if that search fails the board is
    // impossible; if a later one fails, the last answer is the fewest.
    phase = "first";
    workLimit = Math.floor(budget * FIRST_SHARE);
    nextReport = 0;
    let b1 = maxCost;
    try {
      for (;;) {
        const f = search(b1);
        if (!f) {
          if (!result.best) {
            result.impossible = true;
            result.lower = maxCost + 1;
          } else result.lower = result.best.cost;
          result.proven = true;
          return finish();
        }
        result.best = f;
        if (f.cost === 0) {
          result.proven = true;
          return finish();
        }
        b1 = f.cost - 1;
      }
    } catch (e) {
      if (e !== ABORT || limit !== "work") throw e;
      limit = null;
      // The abort left the search mid-branch: put everything back.
      undo(0);
      for (let i = 0; i < n; i++) if (opts[i] || placeable[i]) val[i] = -1;
      for (let k = 0; k < 3; k++) stock[k] = m.stock[k];
      stockLeft = m.stockTotal;
      undecPlace = m.placeables.length;
    }
    // Phase 2: bounds 0, 1, 2, ...; each that fails proves nothing needs fewer.
    phase = "depth";
    workLimit = budget;
    nextReport = 0;
    for (let b = 0; b <= maxCost; b++) {
      if (result.best && b >= result.best.cost) {
        result.proven = true;
        result.lower = result.best.cost;
        return finish();
      }
      result.lower = b;
      const f = search(b);
      if (f) {
        result.best = f;
        result.proven = true;
        return finish();
      }
      result.lower = b + 1;
    }
    result.impossible = true;
    result.proven = true;
    return finish();
  } catch (e) {
    if (e !== ABORT) throw e;
    return finish();
  }
}

// ---------------------------------------------------------------------
// the one entry point the worker, the page and the tests all call
// ---------------------------------------------------------------------

// job: { cells, rows, cols, targetsStop, stock, useAll }. Returns a plain
// object (it crosses from the worker): status "solved", "impossible",
// "open" (the budget ran out first) or "invalid" (no laser or target), the
// best arrangement found as one value per square, whether it is proven, the
// proven lower bound, and plain-words reasons and warnings.
function solveJob(job, o = {}) {
  const m = buildModel(job.cells, job.rows, job.cols, job.stock, job.useAll);
  const chk = checkBoard(m, job.targetsStop);
  const budget = o.budget || (o.mainThread ? MAIN_THREAD_BUDGET : WORK_BUDGET);
  const base = {
    warnings: chk.warnings,
    reasons: [],
    budget,
    nodes: 0,
    work: 0,
    ms: 0,
    best: null,
    proven: false,
    lower: 0,
    limit: null
  };
  if (!m.lasers.length || !m.targets.length) return {
    ...base,
    status: "invalid",
    reasons: chk.blockers
  };
  if (chk.blockers.length) return {
    ...base,
    status: "impossible",
    proven: true,
    instant: true,
    reasons: chk.blockers
  };
  const r = solveLaser(m, job.targetsStop, {
    budget,
    clockMs: o.clockMs || (o.mainThread ? MAIN_THREAD_SAFETY_MS : SAFETY_MS),
    onProgress: o.onProgress
  });
  const reasons = [];
  if (r.darkCell >= 0) reasons.push(`A beam hits the Keep Dark square at ${where(m, r.darkCell)} before it reaches anything that can change, so that square can't be kept dark.`);
  return {
    ...base,
    status: r.best ? "solved" : r.impossible ? "impossible" : "open",
    best: r.best ? {
      cost: r.best.cost,
      val: Array.from(r.best.val)
    } : null,
    proven: r.proven,
    lower: r.lower,
    nodes: r.nodes,
    work: r.work,
    ms: r.ms,
    limit: r.limit,
    reasons
  };
}

// ---------------------------------------------------------------------
// pieces
// ---------------------------------------------------------------------

const TOOLS = {
  rotate: {
    label: "Rotate",
    desc: "Tap a mirror, splitter, slot or laser already on the board to turn it. One-sided mirrors turn a quarter at a time."
  },
  erase: {
    label: "Erase",
    desc: "Clears a square; drag to clear several. Right-clicking any square also erases it."
  },
  "mirror-rot": {
    label: "Rotatable Mirror",
    piece: {
      t: "mirror",
      o: 0,
      rot: true
    },
    desc: "A two-sided mirror the puzzle lets you turn (violet, dashed ring). The solver works out which way it should face. Tap it again to turn it."
  },
  mirror: {
    label: "Fixed Mirror",
    piece: {
      t: "mirror",
      o: 0,
      rot: false
    },
    desc: "A two-sided mirror that never moves (white). It bounces the beam round a corner. Tap it again to set which way it faces."
  },
  "one-rot": {
    label: "Rotatable One-Sided",
    piece: {
      t: "one",
      o: 0,
      rot: true
    },
    desc: "A mirror that reflects on one side only; its hatched back absorbs the beam. The puzzle lets you turn it, so the solver tries all four facings."
  },
  one: {
    label: "Fixed One-Sided",
    piece: {
      t: "one",
      o: 0,
      rot: false
    },
    desc: "A one-sided mirror that never moves: the bright side bounces the beam, the hatched back stops it. Tap it again to turn it a quarter."
  },
  "splitter-rot": {
    label: "Rotatable Splitter",
    piece: {
      t: "splitter",
      o: 0,
      rot: true
    },
    desc: "Sends the beam two ways at once, straight on and round the corner. The puzzle lets you turn it, so the solver may."
  },
  splitter: {
    label: "Fixed Splitter",
    piece: {
      t: "splitter",
      o: 0,
      rot: false
    },
    desc: "Sends the beam two ways at once, straight on and round the corner, and never moves."
  },
  slot: {
    label: "Mirror Slot",
    piece: {
      t: "slot",
      o: EMPTY_SLOT
    },
    desc: "An empty square where a mirror may be placed. The solver puts one there only if it helps."
  },
  laser: {
    label: "Laser",
    piece: {
      t: "laser",
      d: 1,
      c: 0,
      turn: false
    },
    color: true,
    desc: "Where a beam starts, in the colour picked below. Tap it again to change which way it fires."
  },
  "laser-turn": {
    label: "Turnable Laser",
    piece: {
      t: "laser",
      d: 1,
      c: 0,
      turn: true
    },
    color: true,
    desc: "A laser the puzzle lets you aim (dashed ring). The solver picks which way it fires; each turn counts as one change."
  },
  target: {
    label: "Target",
    piece: {
      t: "target",
      c: ANY_COLOR
    },
    color: true,
    any: true,
    desc: "Every target has to be lit. A coloured target only counts when a beam of its colour reaches it; Any takes every colour. It fills in when lit."
  },
  dark: {
    label: "Keep Dark",
    piece: {
      t: "dark"
    },
    desc: "No beam of any colour may touch this square. It turns red if one does."
  },
  wall: {
    label: "Wall",
    piece: {
      t: "wall"
    },
    desc: "Blocks the beam. Press and drag to draw several at once."
  },
  filter: {
    label: "Filter",
    piece: {
      t: "filter",
      c: 0
    },
    color: true,
    desc: "Lets only its own colour through; beams of any other colour stop here."
  },
  portal: {
    label: "Portal",
    piece: {
      t: "portal",
      k: 0
    },
    desc: "Portals work in pairs with the same letter: a beam entering one comes out of the other, going the same way. Each tap on an empty square places the letter that still needs a partner; tap a portal to change its letter."
  }
};
const GROUPS = [["Edit", ["rotate", "erase"]], ["Mirrors", ["mirror-rot", "mirror", "one-rot", "one", "splitter-rot", "splitter", "slot"]], ["Lasers & Targets", ["laser", "laser-turn", "target", "dark"]], ["Special", ["wall", "filter", "portal"]]];
// Tools that paint while dragging. The rest would rotate on every square crossed.
const DRAG_TOOLS = new Set(["wall", "erase", "target", "dark", "filter"]);
const STOCK_LABELS = ["Mirrors", "One-Sided", "Splitters"];
const STOCK_NAMES = ["mirror", "one-sided mirror", "splitter"];
const DIR_NAMES = ["up", "right", "down", "left"];
const GLYPH = ["╱", "╲", "empty"];
const ONE_GLYPH = ["╱ facing up-left", "╲ facing up-right", "╱ facing down-right", "╲ facing down-left"];
const COLOR_LABELS = ["Red", "Green", "Blue", "Any"];
function rotatePiece(p) {
  if (!p) return p;
  if (p.t === "mirror" || p.t === "splitter") return {
    ...p,
    o: p.o ^ 1
  };
  if (p.t === "one") return {
    ...p,
    o: (p.o + 1) % 4
  };
  if (p.t === "slot") return {
    ...p,
    o: p.o === EMPTY_SLOT ? 0 : p.o === 0 ? 1 : EMPTY_SLOT
  };
  if (p.t === "laser") return {
    ...p,
    d: (p.d + 1) % 4
  };
  return p;
}

// The first portal letter that still needs a partner, else the first unused one.
function nextPortalLetter(cells) {
  const count = new Array(26).fill(0);
  for (const p of cells) if (p && p.t === "portal") count[p.k]++;
  const half = count.findIndex(v => v === 1);
  if (half >= 0) return half;
  const free = count.findIndex(v => v === 0);
  return free >= 0 ? free : 0;
}
function describePiece(p) {
  const color = c => c === ANY_COLOR || c === undefined ? "" : COLOR_NAMES[c] + " ";
  switch (p.t) {
    case "mirror":
      return `${p.rot ? "rotatable" : "fixed"} mirror ${GLYPH[p.o]}`;
    case "splitter":
      return `${p.rot ? "rotatable" : "fixed"} splitter ${GLYPH[p.o]}`;
    case "one":
      return `${p.rot ? "rotatable" : "fixed"} one-sided mirror ${ONE_GLYPH[p.o]}`;
    case "slot":
      return p.o === EMPTY_SLOT ? "empty mirror slot" : `mirror slot holding ${GLYPH[p.o]}`;
    case "laser":
      return `${p.turn ? "turnable " : ""}${color(p.c)}laser pointing ${DIR_NAMES[p.d]}`;
    case "target":
      return `${p.c === ANY_COLOR || p.c === undefined ? "target (any colour)" : COLOR_NAMES[p.c] + " target"}`;
    case "dark":
      return "Keep Dark square";
    case "wall":
      return "wall";
    case "filter":
      return `${COLOR_NAMES[p.c]} filter`;
    case "portal":
      return `portal ${portalLetter(p.k)}`;
    default:
      return "";
  }
}
function describeChange(before, after) {
  if (!before) {
    if (after.t === "one") return `Place a one-sided mirror ${ONE_GLYPH[after.o]} here (from stock)`;
    return `Place a ${after.t === "splitter" ? "splitter" : "mirror"} ${GLYPH[after.o]} here (from stock)`;
  }
  if (before.t === "slot") {
    if (after.o === EMPTY_SLOT) return "Remove the mirror from the slot";
    if (before.o === EMPTY_SLOT) return `Place a ${GLYPH[after.o]} mirror in the slot`;
    return `Turn the slot's mirror to ${GLYPH[after.o]}`;
  }
  if (before.t === "laser") return `Turn the laser to fire ${DIR_NAMES[after.d]}`;
  if (before.t === "one") return `Turn the one-sided mirror to ${ONE_GLYPH[after.o]}`;
  return `Turn the ${before.t} to ${GLYPH[after.o]}`;
}

// The board after a solution: each changed piece turned, each stock piece placed.
function solvedCells(cells, m, val) {
  return cells.map((p, i) => {
    const v = val[i];
    if (m.placeable[i]) {
      if (v === OP_EMPTY) return p;
      if (v >= OP_ONE) return {
        t: "one",
        o: v - OP_ONE,
        rot: false,
        placed: true
      };
      if (v >= OP_SPLIT) return {
        t: "splitter",
        o: v - OP_SPLIT,
        rot: false,
        placed: true
      };
      return {
        t: "mirror",
        o: v - OP_MIRROR,
        rot: false,
        placed: true
      };
    }
    if (!m.opts[i] || !p) return p;
    if (p.t === "laser") return v === p.d ? p : {
      ...p,
      d: v
    };
    if (p.t === "slot") {
      const o = v === OP_EMPTY ? EMPTY_SLOT : v - OP_MIRROR;
      return o === p.o ? p : {
        ...p,
        o
      };
    }
    const o = v - (p.t === "one" ? OP_ONE : p.t === "splitter" ? OP_SPLIT : OP_MIRROR);
    return o === p.o ? p : {
      ...p,
      o
    };
  });
}

// Three turns needed: the laser's first mirror, the one that aims it at the
// splitter, and the one below the splitter that aims at the second target.
const EXAMPLE = {
  rows: 7,
  cols: 7,
  pieces: [[3, 0, {
    t: "laser",
    d: 1,
    c: 0,
    turn: false
  }], [3, 2, {
    t: "mirror",
    o: 1,
    rot: true
  }], [1, 2, {
    t: "mirror",
    o: 1,
    rot: true
  }], [1, 4, {
    t: "splitter",
    o: 1,
    rot: false
  }], [1, 6, {
    t: "target",
    c: ANY_COLOR
  }], [4, 4, {
    t: "mirror",
    o: 1,
    rot: true
  }], [4, 0, {
    t: "target",
    c: ANY_COLOR
  }], [5, 5, {
    t: "mirror",
    o: 0,
    rot: true
  }], [6, 2, {
    t: "dark"
  }], [4, 6, {
    t: "dark"
  }], [0, 4, {
    t: "wall"
  }], [2, 5, {
    t: "wall"
  }], [6, 6, {
    t: "wall"
  }]]
};
function exampleCells() {
  const cells = new Array(EXAMPLE.rows * EXAMPLE.cols).fill(null);
  for (const [r, c, p] of EXAMPLE.pieces) cells[r * EXAMPLE.cols + c] = {
    ...p
  };
  return cells;
}

// ---------------------------------------------------------------------
// share links: "." empty, W wall, T target (any colour), U0-2 coloured
// target, D keep dark, F0-2 filter, P + letter portal, L + one base-36
// digit laser (direction + 4 x colour + 12 if turnable, so the old L0-3 are
// red fixed lasers), M/m rotatable/fixed mirror, H/h rotatable/fixed
// one-sided mirror, S/s rotatable/fixed splitter, O slot, each followed by
// its orientation digit. Stock is k: [mirrors, one-sided, splitters] and
// Use Every Piece u: 1; links from before either existed still load.
// ---------------------------------------------------------------------

function encodeCells(cells) {
  return cells.map(p => {
    if (!p) return ".";
    switch (p.t) {
      case "wall":
        return "W";
      case "target":
        return p.c === undefined || p.c === ANY_COLOR ? "T" : "U" + p.c;
      case "dark":
        return "D";
      case "filter":
        return "F" + p.c;
      case "portal":
        return "P" + portalLetter(p.k);
      case "laser":
        return "L" + (p.d + 4 * (p.c || 0) + (p.turn ? 12 : 0)).toString(36);
      case "mirror":
        return (p.rot ? "M" : "m") + p.o;
      case "one":
        return (p.rot ? "H" : "h") + p.o;
      case "splitter":
        return (p.rot ? "S" : "s") + p.o;
      case "slot":
        return "O" + p.o;
      default:
        return ".";
    }
  }).join("");
}
function decodeCells(text, count) {
  if (typeof text !== "string" || text.length > count * 2) return null;
  const out = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i++];
    if (ch === ".") {
      out.push(null);
      continue;
    }
    if (ch === "W") {
      out.push({
        t: "wall"
      });
      continue;
    }
    if (ch === "T") {
      out.push({
        t: "target",
        c: ANY_COLOR
      });
      continue;
    }
    if (ch === "D") {
      out.push({
        t: "dark"
      });
      continue;
    }
    if (i >= text.length) return null;
    const next = text[i++];
    const digit = next.charCodeAt(0) - 48;
    if (ch === "L") {
      const v = parseInt(next, 36);
      if (!(v >= 0 && v < 24) || !/^[0-9a-n]$/.test(next)) return null;
      out.push({
        t: "laser",
        d: v % 4,
        c: (v / 4 | 0) % 3,
        turn: v >= 12
      });
    } else if (ch === "U" && digit >= 0 && digit <= 2) out.push({
      t: "target",
      c: digit
    });else if (ch === "F" && digit >= 0 && digit <= 2) out.push({
      t: "filter",
      c: digit
    });else if (ch === "P" && next >= "A" && next <= "Z") out.push({
      t: "portal",
      k: next.charCodeAt(0) - 65
    });else if ((ch === "M" || ch === "m") && (digit === 0 || digit === 1)) out.push({
      t: "mirror",
      o: digit,
      rot: ch === "M"
    });else if ((ch === "H" || ch === "h") && digit >= 0 && digit <= 3) out.push({
      t: "one",
      o: digit,
      rot: ch === "H"
    });else if ((ch === "S" || ch === "s") && (digit === 0 || digit === 1)) out.push({
      t: "splitter",
      o: digit,
      rot: ch === "S"
    });else if (ch === "O" && digit >= 0 && digit <= 2) out.push({
      t: "slot",
      o: digit
    });else return null;
  }
  return out.length === count ? out : null;
}
function decodeShared(state) {
  if (!state || typeof state !== "object") return null;
  const {
    r,
    c,
    s,
    p,
    k,
    u
  } = state;
  if (!Number.isInteger(r) || !Number.isInteger(c) || r < MIN_DIM || c < MIN_DIM || r > MAX_DIM || c > MAX_DIM) return null;
  const cells = decodeCells(p, r * c);
  if (!cells) return null;
  let stock = [0, 0, 0];
  if (k !== undefined) {
    if (!Array.isArray(k) || k.length !== 3 || !k.every(v => Number.isInteger(v) && v >= 0 && v <= MAX_STOCK)) return null;
    stock = k.slice();
  }
  return {
    rows: r,
    cols: c,
    targetsStop: s !== 0,
    cells,
    stock,
    useAll: u === 1
  };
}
function shareState(rows, cols, targetsStop, cells, stock, useAll) {
  const state = {
    r: rows,
    c: cols,
    s: targetsStop ? 1 : 0,
    p: encodeCells(cells)
  };
  if (stock.some(v => v)) state.k = stock.slice();
  if (useAll) state.u = 1;
  return state;
}

// ---------------------------------------------------------------------
// drawing
// ---------------------------------------------------------------------

// Beam colours per theme: bright on the dark page, deep enough to read on paper.
const BEAM_HEX = {
  dark: ["#ff5a5a", "#5ee06a", "#62a8ff"],
  light: ["#c01a1a", "#0f8a26", "#1d4fd0"]
};
const ROTATABLE = "var(--iXd9a8ff)";
const SPLITTER = "var(--iX9fd6ff)";
const FIXED = "var(--iXe8ecf4)";
const TARGET = "var(--iX9fe6b8)";
const DARK = "var(--iXffd27a)";
const PORTAL = "var(--iXffb38a)";
const WARN = "var(--iXff9b86)";
const INK = "var(--iN86)";
const INK_DIM = "var(--iN6)";
const CELL = 44;
const GUTTER = 22;

// One piece in a CELL x CELL box, shared by the board, the palette and the legend.
function PieceGlyph({
  piece,
  lit,
  hit,
  beam,
  lone,
  icon
}) {
  const S = CELL;
  const pad = S * 0.16;
  const hex = beam || BEAM_HEX.dark;
  const diag = o => o === 0 ? {
    x1: pad,
    y1: S - pad,
    x2: S - pad,
    y2: pad
  } : {
    x1: pad,
    y1: pad,
    x2: S - pad,
    y2: S - pad
  };
  // Icons are drawn at half size, so their rings and backs are drawn heavier.
  const ring = /*#__PURE__*/React.createElement("circle", {
    cx: S / 2,
    cy: S / 2,
    r: S * (icon ? 0.42 : 0.44),
    fill: "none",
    stroke: icon ? "var(--iV19)" : "var(--iV15)",
    strokeWidth: icon ? 3 : 1.3,
    strokeDasharray: icon ? "6 4" : "3 3"
  });
  const letter = (text, color, size = 13) => /*#__PURE__*/React.createElement("text", {
    x: S / 2,
    y: S / 2 + 0.5,
    textAnchor: "middle",
    dominantBaseline: "central",
    fill: color,
    style: {
      font: `700 ${size}px 'Zekton',ui-monospace,monospace`
    }
  }, text);
  switch (piece.t) {
    case "wall":
      return /*#__PURE__*/React.createElement("g", null, /*#__PURE__*/React.createElement("rect", {
        x: 3,
        y: 3,
        width: S - 6,
        height: S - 6,
        fill: "var(--iN16)",
        stroke: "var(--iN45)",
        strokeWidth: 1.5
      }), /*#__PURE__*/React.createElement("path", {
        d: `M3 ${S / 2} L${S / 2} 3 M3 ${S - 3} L${S - 3} 3 M${S / 2} ${S - 3} L${S - 3} ${S / 2}`,
        stroke: "var(--iN28)",
        strokeWidth: 1.5
      }));
    case "mirror":
    case "splitter":
      {
        const split = piece.t === "splitter";
        const color = split ? SPLITTER : piece.rot ? ROTATABLE : FIXED;
        return /*#__PURE__*/React.createElement("g", null, piece.rot ? ring : null, /*#__PURE__*/React.createElement("line", _extends({}, diag(piece.o), {
          stroke: color,
          strokeWidth: split ? 3.2 : 4.2,
          strokeLinecap: "round",
          strokeDasharray: split ? "6 4" : undefined
        })));
      }
    case "one":
      {
        // The back sits on the side away from the facing: facing f points
        // up-left, up-right, down-right, down-left for f = 0..3.
        const back = [[1, 1], [-1, 1], [-1, -1], [1, -1]][piece.o];
        const off = icon ? 6.5 : 4.2;
        const line = diag(piece.o & 1);
        const color = piece.rot ? ROTATABLE : FIXED;
        return /*#__PURE__*/React.createElement("g", null, piece.rot ? ring : null, /*#__PURE__*/React.createElement("line", {
          x1: line.x1 + back[0] * off,
          y1: line.y1 + back[1] * off,
          x2: line.x2 + back[0] * off,
          y2: line.y2 + back[1] * off,
          stroke: icon ? "var(--iN6)" : "var(--iN45)",
          strokeWidth: icon ? 4.5 : 3.4,
          strokeDasharray: icon ? "3 2.5" : "2.2 2.2"
        }), /*#__PURE__*/React.createElement("line", _extends({}, line, {
          stroke: color,
          strokeWidth: 3.6,
          strokeLinecap: "round"
        })));
      }
    case "slot":
      return /*#__PURE__*/React.createElement("g", null, /*#__PURE__*/React.createElement("rect", {
        x: S * 0.14,
        y: S * 0.14,
        width: S * 0.72,
        height: S * 0.72,
        fill: "none",
        stroke: "var(--iN4)",
        strokeWidth: 1.3,
        strokeDasharray: "3 3"
      }), piece.o !== EMPTY_SLOT ? /*#__PURE__*/React.createElement("line", _extends({}, diag(piece.o), {
        stroke: ROTATABLE,
        strokeWidth: 4.2,
        strokeLinecap: "round"
      })) : null);
    case "laser":
      {
        const color = hex[piece.c || 0];
        return /*#__PURE__*/React.createElement("g", null, piece.turn ? ring : null, /*#__PURE__*/React.createElement("rect", {
          x: S * 0.2,
          y: S * 0.2,
          width: S * 0.6,
          height: S * 0.6,
          rx: S * 0.12,
          fill: "var(--iX15151a)",
          stroke: color,
          strokeWidth: 1.8
        }), /*#__PURE__*/React.createElement("path", {
          d: `M${S / 2} ${S * 0.28} L${S * 0.67} ${S * 0.58} L${S * 0.33} ${S * 0.58} Z`,
          fill: color,
          transform: `rotate(${piece.d * 90} ${S / 2} ${S / 2})`
        }));
      }
    case "target":
      {
        const any = piece.c === undefined || piece.c === ANY_COLOR;
        const color = any ? TARGET : hex[piece.c];
        return /*#__PURE__*/React.createElement("g", null, /*#__PURE__*/React.createElement("circle", {
          cx: S / 2,
          cy: S / 2,
          r: S * 0.3,
          fill: lit ? color : "var(--iDB6)",
          stroke: color,
          strokeWidth: any ? 2.2 : 3
        }), any ? /*#__PURE__*/React.createElement("circle", {
          cx: S / 2,
          cy: S / 2,
          r: S * 0.11,
          fill: lit ? "var(--iX0a0a0b)" : TARGET
        }) : letter(COLOR_LABELS[piece.c][0], lit ? "var(--iX0a0a0b)" : color, 12));
      }
    case "dark":
      return /*#__PURE__*/React.createElement("g", null, /*#__PURE__*/React.createElement("circle", {
        cx: S / 2,
        cy: S / 2,
        r: S * 0.3,
        fill: hit ? WARN : "var(--iDB6)",
        stroke: hit ? WARN : DARK,
        strokeWidth: 2.2
      }), /*#__PURE__*/React.createElement("path", {
        d: `M${S * 0.39} ${S * 0.39} L${S * 0.61} ${S * 0.61} M${S * 0.61} ${S * 0.39} L${S * 0.39} ${S * 0.61}`,
        stroke: hit ? "var(--iX0a0a0b)" : DARK,
        strokeWidth: 2.4,
        strokeLinecap: "round"
      }));
    case "filter":
      {
        const color = hex[piece.c];
        return /*#__PURE__*/React.createElement("g", null, /*#__PURE__*/React.createElement("rect", {
          x: S * 0.18,
          y: S * 0.18,
          width: S * 0.64,
          height: S * 0.64,
          rx: 3,
          fill: "var(--iX15151a)"
        }), /*#__PURE__*/React.createElement("rect", {
          x: S * 0.18,
          y: S * 0.18,
          width: S * 0.64,
          height: S * 0.64,
          rx: 3,
          fill: color,
          fillOpacity: 0.2,
          stroke: color,
          strokeWidth: 2.2
        }), /*#__PURE__*/React.createElement("path", {
          d: `M${S * 0.18} ${S * 0.38} H${S * 0.82} M${S * 0.18} ${S * 0.62} H${S * 0.82}`,
          stroke: color,
          strokeOpacity: 0.45,
          strokeWidth: 1.2
        }), letter(COLOR_LABELS[piece.c][0], color, 12));
      }
    case "portal":
      {
        const color = lone ? WARN : PORTAL;
        return /*#__PURE__*/React.createElement("g", null, /*#__PURE__*/React.createElement("circle", {
          cx: S / 2,
          cy: S / 2,
          r: S * 0.36,
          fill: "none",
          stroke: color,
          strokeWidth: 2.2,
          strokeDasharray: lone ? "4 3" : undefined
        }), /*#__PURE__*/React.createElement("circle", {
          cx: S / 2,
          cy: S / 2,
          r: S * 0.26,
          fill: "var(--iX15151a)"
        }), /*#__PURE__*/React.createElement("circle", {
          cx: S / 2,
          cy: S / 2,
          r: S * 0.26,
          fill: color,
          fillOpacity: 0.14,
          stroke: color,
          strokeOpacity: 0.6,
          strokeWidth: 1.2
        }), letter(portalLetter(piece.k), color, 14));
      }
    default:
      return null;
  }
}
function ToolIcon({
  id,
  piece,
  beam,
  size = 20
}) {
  const S = CELL;
  let inner;
  if (id === "rotate") {
    inner = /*#__PURE__*/React.createElement("g", {
      fill: "none",
      stroke: INK,
      strokeWidth: 3,
      strokeLinecap: "round",
      strokeLinejoin: "round"
    }, /*#__PURE__*/React.createElement("path", {
      d: `M${S * 0.72} ${S * 0.3} A${S * 0.26} ${S * 0.26} 0 1 0 ${S * 0.76} ${S * 0.56}`
    }), /*#__PURE__*/React.createElement("path", {
      d: `M${S * 0.74} ${S * 0.14} L${S * 0.74} ${S * 0.32} L${S * 0.56} ${S * 0.32}`
    }));
  } else if (id === "erase") {
    inner = /*#__PURE__*/React.createElement("path", {
      d: `M${S * 0.3} ${S * 0.3} L${S * 0.7} ${S * 0.7} M${S * 0.7} ${S * 0.3} L${S * 0.3} ${S * 0.7}`,
      stroke: WARN,
      strokeWidth: 3.4,
      strokeLinecap: "round"
    });
  } else {
    inner = /*#__PURE__*/React.createElement(PieceGlyph, {
      piece: {
        ...piece,
        o: piece.t === "slot" ? 0 : piece.o
      },
      beam: beam,
      icon: true
    });
  }
  return /*#__PURE__*/React.createElement("span", {
    "aria-hidden": "true",
    style: {
      display: "grid",
      placeItems: "center",
      width: size + 4,
      height: size + 4,
      flex: "none",
      background: "var(--bX0c0c10)",
      border: "1px solid var(--eN18)"
    }
  }, /*#__PURE__*/React.createElement("svg", {
    viewBox: `0 0 ${S} ${S}`,
    width: size,
    height: size
  }, inner));
}
function cellFromPoint(x, y) {
  const el = document.elementFromPoint(x, y);
  const hit = el && el.closest ? el.closest("[data-cell]") : null;
  return hit ? Number(hit.getAttribute("data-cell")) : -1;
}

// The board is an SVG with a viewBox, so it scales down to fit any screen.
function Board({
  rows,
  cols,
  cells,
  trace,
  changes,
  lonePortals,
  beam,
  onCellDown,
  onDragOver,
  onDragEnd
}) {
  const W = cols * CELL,
    H = rows * CELL;
  const lit = new Set(trace.lit);
  const hit = new Set(trace.darkHits);
  const center = v => v * CELL + CELL / 2;
  const byColor = [[], [], []];
  trace.segments.forEach(sgm => byColor[sgm[4]].push(sgm));
  // Drag painting follows the pointer with elementFromPoint, because touch
  // pointers are captured by the square they start on and never "enter" others.
  const onPointerDown = e => {
    const target = e.target.closest ? e.target.closest("[data-cell]") : null;
    if (!target) return;
    e.preventDefault();
    // Only the main button paints and the right button erases; middle-click does nothing.
    if (e.button !== 0 && e.button !== 2) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch (err) {/* not capturable */}
    onCellDown(Number(target.getAttribute("data-cell")), e.button === 2);
  };
  const onPointerMove = e => {
    if (!e.buttons && e.pointerType === "mouse") return;
    const idx = cellFromPoint(e.clientX, e.clientY);
    if (idx >= 0) onDragOver(idx);
  };
  return /*#__PURE__*/React.createElement("svg", {
    viewBox: `${-GUTTER} ${-GUTTER} ${W + GUTTER + 2} ${H + GUTTER + 2}`,
    style: {
      display: "block",
      width: `min(100%, ${W + GUTTER + 2}px)`,
      height: "auto",
      touchAction: "none",
      userSelect: "none",
      WebkitUserSelect: "none"
    },
    onContextMenu: e => e.preventDefault(),
    onPointerDown: onPointerDown,
    onPointerMove: onPointerMove,
    onPointerUp: onDragEnd,
    onPointerCancel: onDragEnd,
    role: "img",
    "aria-label": `Puzzle board, ${rows} rows by ${cols} columns`
  }, /*#__PURE__*/React.createElement("g", {
    style: {
      font: "600 11px 'Zekton',ui-monospace,monospace"
    },
    fill: INK_DIM,
    textAnchor: "middle",
    dominantBaseline: "central"
  }, Array.from({
    length: cols
  }, (_, c) => /*#__PURE__*/React.createElement("text", {
    key: "c" + c,
    x: center(c),
    y: -GUTTER / 2
  }, c + 1)), Array.from({
    length: rows
  }, (_, r) => /*#__PURE__*/React.createElement("text", {
    key: "r" + r,
    x: -GUTTER / 2,
    y: center(r)
  }, r + 1))), cells.map((_, i) => /*#__PURE__*/React.createElement("rect", {
    key: "bg" + i,
    x: i % cols * CELL + 1,
    y: (i / cols | 0) * CELL + 1,
    width: CELL - 2,
    height: CELL - 2,
    fill: "var(--iN035)",
    stroke: "var(--iN1)",
    strokeWidth: 1
  })), byColor.map((segs, c) => segs.length ? /*#__PURE__*/React.createElement("g", {
    key: "beam" + c,
    "data-beam": COLOR_NAMES[c],
    style: {
      filter: `drop-shadow(0 0 4px ${beam[c]}99)`
    },
    stroke: beam[c],
    strokeWidth: 3.2,
    strokeLinecap: "round"
  }, segs.map(([r0, c0, r1, c1], k) => /*#__PURE__*/React.createElement("line", {
    key: k,
    x1: center(c0),
    y1: center(r0),
    x2: center(c1),
    y2: center(r1)
  }))) : null), cells.map((p, i) => {
    if (!p) return null;
    return /*#__PURE__*/React.createElement("g", {
      key: "p" + i,
      transform: `translate(${i % cols * CELL} ${(i / cols | 0) * CELL})`,
      style: {
        pointerEvents: "none"
      }
    }, /*#__PURE__*/React.createElement(PieceGlyph, {
      piece: p,
      lit: lit.has(i),
      hit: hit.has(i),
      beam: beam,
      lone: p.t === "portal" && lonePortals.has(i)
    }));
  }), changes.map(i => /*#__PURE__*/React.createElement("rect", {
    key: "ch" + i,
    "data-change": i,
    x: i % cols * CELL + 2,
    y: (i / cols | 0) * CELL + 2,
    width: CELL - 4,
    height: CELL - 4,
    fill: "none",
    stroke: ROTATABLE,
    strokeWidth: 2.6,
    style: {
      animation: "pulse 1.3s ease infinite",
      transformBox: "fill-box",
      transformOrigin: "center",
      pointerEvents: "none",
      filter: "drop-shadow(0 0 5px var(--sV18))"
    }
  })), cells.map((p, i) => /*#__PURE__*/React.createElement("rect", {
    key: "hit" + i,
    "data-cell": i,
    x: i % cols * CELL,
    y: (i / cols | 0) * CELL,
    width: CELL,
    height: CELL,
    fill: "transparent",
    style: {
      cursor: "pointer"
    }
  }, /*#__PURE__*/React.createElement("title", null, `Row ${(i / cols | 0) + 1}, column ${i % cols + 1}${p ? ": " + describePiece(p) + (p.placed ? " (placed from stock)" : "") : ""}`))));
}

// True while the window is phone-narrow, where the piece buttons show icons only.
function useNarrow(query) {
  const get = () => {
    try {
      return window.matchMedia(query).matches;
    } catch (e) {
      return false;
    }
  };
  const [narrow, setNarrow] = useState(get);
  useEffect(() => {
    let mq;
    try {
      mq = window.matchMedia(query);
    } catch (e) {
      return undefined;
    }
    const on = () => setNarrow(mq.matches);
    on();
    if (mq.addEventListener) mq.addEventListener("change", on);else mq.addListener(on);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener("change", on);else mq.removeListener(on);
    };
  }, [query]);
  return narrow;
}

// ---------------------------------------------------------------------
// tool
// ---------------------------------------------------------------------

function LaserMirrorSolverTool() {
  // Follows the page theme: the accent maths in the kit is read at render.
  const theme = Kit.useTheme();
  const {
    colors,
    fonts,
    btn
  } = Kit;
  const beam = BEAM_HEX[theme === "light" ? "light" : "dark"];
  const [rows, setRows] = useState(EXAMPLE.rows);
  const [cols, setCols] = useState(EXAMPLE.cols);
  const [cells, setCells] = useState(exampleCells);
  const [tool, setTool] = useState("rotate");
  const [paint, setPaint] = useState({
    laser: 0,
    target: ANY_COLOR,
    filter: 0
  });
  const [targetsStop, setTargetsStop] = useState(true);
  const [stock, setStock] = useState([0, 0, 0]);
  const [useAll, setUseAll] = useState(false);
  const [stockOpen, setStockOpen] = useState(false);
  const [solution, setSolution] = useState(null);
  const [view, setView] = useState("after");
  const [solving, setSolving] = useState(false);
  const [progress, setProgress] = useState(null);
  const [cancelled, setCancelled] = useState(false);
  // Why a board can't be solved at all, shown in a popup over the page.
  const [impossible, setImpossible] = useState(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const narrow = useNarrow("(max-width: 560px)");
  const dragging = useRef(null);
  const lastDragCell = useRef(-1);
  const workerRef = useRef(null);
  // Bumped on every edit, so a solve started before the edit can't show a stale answer.
  const jobRef = useRef(0);
  const model = useMemo(() => buildModel(cells, rows, cols, stock, useAll), [cells, rows, cols, stock, useAll]);
  const stopWorker = () => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
  };
  useEffect(() => {
    jobRef.current++;
    stopWorker();
    setSolving(false);
    setProgress(null);
    setCancelled(false);
    setSolution(null);
    // Editing the board answers the popup, so it goes.
    setImpossible(null);
  }, [cells, rows, cols, targetsStop, stock, useAll]);

  // Stop any search still running when the page goes away.
  useEffect(() => () => {
    jobRef.current++;
    stopWorker();
  }, []);
  Kit.useSharedLoad(state => {
    const s = decodeShared(state);
    if (!s) return false;
    setRows(s.rows);
    setCols(s.cols);
    setTargetsStop(s.targetsStop);
    setCells(s.cells);
    setStock(s.stock);
    setUseAll(s.useAll);
    return true;
  });

  // A solution is only ever shown for the exact board it was computed from.
  const current = solution && solution.cells === cells && solution.rows === rows && solution.cols === cols && solution.targetsStop === targetsStop && solution.stock === stock && solution.useAll === useAll ? solution : null;
  const best = current && current.result.best;
  const after = useMemo(() => best ? solvedCells(cells, model, best.val) : null, [best, cells, model]);
  const showSolved = !!(after && view === "after");
  const shown = showSolved ? after : cells;
  const shownModel = useMemo(() => showSolved ? buildModel(after, rows, cols, [0, 0, 0], false) : model, [showSolved, after, rows, cols, model]);
  const trace = useMemo(() => traceBeams(shownModel, shownModel.cur, targetsStop), [shownModel, targetsStop]);
  const changes = useMemo(() => after ? after.map((p, i) => p !== cells[i] ? i : -1).filter(i => i >= 0) : [], [after, cells]);
  const lonePortals = useMemo(() => new Set(model.badPortals.flatMap(b => b.cells)), [model]);
  const place = useCallback((idx, toolId, allowRotate) => {
    setCells(prev => {
      if (idx < 0 || idx >= prev.length) return prev;
      const cur = prev[idx];
      let next;
      if (toolId === "erase") next = null;else if (toolId === "rotate") next = rotatePiece(cur);else {
        const def = {
          ...TOOLS[toolId].piece
        };
        if (TOOLS[toolId].color) def.c = paint[def.t];
        if (def.t === "portal") def.k = nextPortalLetter(prev);
        const sameKind = cur && cur.t === def.t;
        const sameFlags = sameKind && !!cur.rot === !!def.rot && !!cur.turn === !!def.turn;
        if (sameFlags) {
          if (TOOLS[toolId].color && cur.c !== def.c) next = {
            ...cur,
            c: def.c
          };else if (!allowRotate) next = cur;else if (cur.t === "portal") next = {
            ...cur,
            k: (cur.k + 1) % 26
          };else next = rotatePiece(cur);
        }
        // Swapping a fixed piece for the rotatable one (or back) keeps its facing.
        else if (sameKind && "o" in def) next = {
          ...def,
          o: cur.o
        };else if (sameKind && def.t === "laser") next = {
          ...def,
          d: cur.d
        };else next = def;
      }
      if (next === cur || next === null && cur === null) return prev;
      const out = prev.slice();
      out[idx] = next;
      return out;
    });
  }, [paint]);
  const onCellDown = (idx, rightButton) => {
    const toolId = rightButton ? "erase" : tool;
    place(idx, toolId, true);
    dragging.current = DRAG_TOOLS.has(toolId) ? toolId : null;
    lastDragCell.current = idx;
  };
  const onDragOver = idx => {
    if (!dragging.current || idx === lastDragCell.current) return;
    lastDragCell.current = idx;
    place(idx, dragging.current, false);
  };
  const onDragEnd = () => {
    dragging.current = null;
    lastDragCell.current = -1;
  };
  const resize = (nextRows, nextCols) => {
    setCells(prev => {
      const out = new Array(nextRows * nextCols).fill(null);
      for (let r = 0; r < Math.min(rows, nextRows); r++) {
        for (let c = 0; c < Math.min(cols, nextCols); c++) out[r * nextCols + c] = prev[r * cols + c];
      }
      return out;
    });
    setRows(nextRows);
    setCols(nextCols);
  };
  const clearBoard = () => setCells(new Array(rows * cols).fill(null));
  const setStockAt = (k, v) => setStock(prev => prev.map((x, j) => j === k ? v : x));

  // ---- solving: in a worker when the browser allows it ----
  const finish = (id, input, result) => {
    if (jobRef.current !== id) return;
    setSolving(false);
    setProgress(null);
    setSolution({
      ...input,
      result
    });
    setView("after");
    // Proved no arrangement of the pieces works: say so in a popup, with why.
    if (result.status === "impossible") {
      setImpossible(result.reasons && result.reasons.length ? result.reasons : ["No arrangement lights every target without hitting a Keep Dark square. Every possibility was checked."]);
    }
  };

  // Without a worker the search shares the page's thread, so it gets a
  // smaller budget and a short clock.
  const solveHere = (id, input, budget) => {
    setTimeout(() => {
      if (jobRef.current !== id) return;
      let res;
      try {
        res = solveJob(input, {
          mainThread: true,
          budget: Math.round(budget * MAIN_THREAD_BUDGET / WORK_BUDGET)
        });
      } catch (err) {
        res = {
          status: "error",
          reasons: [String(err && err.message ? err.message : err)],
          warnings: []
        };
      }
      finish(id, input, res);
    }, 30);
  };
  const startSolve = budget => {
    const input = {
      cells,
      rows,
      cols,
      targetsStop,
      stock,
      useAll
    };
    const id = ++jobRef.current;
    setCancelled(false);
    setSolving(true);
    setProgress(null);
    const job = {
      cells,
      rows,
      cols,
      targetsStop,
      stock,
      useAll
    };
    // Missing pieces and targets no beam can ever reach are found by the
    // relaxed beam in a moment, so they are reported without the worker.
    if (budget === WORK_BUDGET) {
      const m = buildModel(cells, rows, cols, stock, useAll);
      const chk = checkBoard(m, targetsStop);
      if (!m.lasers.length || !m.targets.length || chk.blockers.length) {
        setTimeout(() => finish(id, input, solveJob(job)), 0);
        return;
      }
    }
    let worker = workerRef.current;
    if (!worker && typeof Worker !== "undefined") {
      try {
        worker = workerRef.current = new Worker("laser-worker.js");
      } catch (err) {
        worker = null;
      }
    }
    if (!worker) {
      solveHere(id, input, budget);
      return;
    }
    worker.onmessage = e => {
      const d = e.data;
      if (!d || d.id !== jobRef.current) return;
      if (d.progress) {
        setProgress(d.progress);
        return;
      }
      finish(d.id, input, d.error ? {
        status: "error",
        reasons: [d.error],
        warnings: []
      } : d.result);
    };
    worker.onerror = e => {
      if (e && e.preventDefault) e.preventDefault();
      stopWorker();
      if (jobRef.current === id) solveHere(id, input, budget);
    };
    worker.postMessage({
      id,
      job,
      budget
    });
  };
  const solve = () => {
    if (solving) return;
    startSolve(WORK_BUDGET);
  };

  // Solve is disabled while the search runs, so the browser has already
  // dropped focus by the time the popup opens; closing it puts focus back on
  // the button the person pressed.
  const closeImpossible = () => {
    setImpossible(null);
    setTimeout(() => {
      try {
        const a = document.activeElement;
        if (a && a !== document.body) return;
        const b = document.querySelector('[data-action="solve"]');
        if (b) b.focus();
      } catch (e) {/* no document */}
    }, 0);
  };

  // Runs the same board again with twice the work budget, unless it has changed since.
  const keepSearching = () => {
    if (solving || !current) return;
    startSolve((current.result.budget || WORK_BUDGET) * 2);
  };
  const cancel = () => {
    jobRef.current++;
    stopWorker();
    setSolving(false);
    setProgress(null);
    setCancelled(true);
  };
  const applySolution = () => {
    if (!after) return;
    const used = [0, 0, 0];
    const next = after.map(p => {
      if (!p || !p.placed) return p;
      used[p.t === "one" ? 1 : p.t === "splitter" ? 2 : 0]++;
      const {
        placed,
        ...rest
      } = p;
      return rest;
    });
    setCells(next);
    if (used.some(v => v)) {
      setStock(prev => prev.map((v, k) => v - used[k]));
      if (useAll && used[0] + used[1] + used[2] >= stock[0] + stock[1] + stock[2]) setUseAll(false);
    }
  };

  // ---- words ----
  const shownTargets = shownModel.targets.length;
  const liveLine = shownTargets ? `${trace.lit.length === shownTargets ? "All" : trace.lit.length + " of"} ${shownTargets} target${shownTargets === 1 ? "" : "s"} lit` + (trace.wrong.length ? ` · ${trace.wrong.length} reached by the wrong colour` : "") + (trace.darkHits.length ? " · a Keep Dark square is hit" : "") : "No targets yet";
  const liveGood = shownTargets > 0 && trace.lit.length === shownTargets && !trace.darkHits.length;

  // Problems worth knowing about before solving.
  const liveWarnings = [];
  for (const b of model.badPortals) {
    const L = portalLetter(b.k);
    liveWarnings.push(b.cells.length === 1 ? `Portal ${L} has no partner, so it blocks the beam like a wall.` : `Portal ${L} is on ${b.cells.length} squares; portals work in pairs, so these block the beam.`);
  }
  if (model.useAll && model.stockTotal > model.placeables.length) {
    liveWarnings.push(`Stock pieces can't fit: ${model.stockTotal} to place but only ${model.placeables.length} empty square${model.placeables.length === 1 ? "" : "s"}.`);
  }
  const res = current ? current.result : null;
  const count = (v, word) => `${v.toLocaleString("en-US")} ${word}${v === 1 ? "" : "s"}`;
  let status = null,
    statusKind = "neutral";
  if (solving) {
    const p = progress;
    const pct = p ? ` ${Math.round(p.fraction * 100)}%` : "";
    if (!p) status = "Solving…";else if (p.phase === "first") status = p.best === null ? `Looking for a first answer…${pct}` : `Found one with ${count(p.best, "change")}; looking for fewer…${pct}`;else status = `Checking ${count(p.changes, "change")}…${pct}`;
  } else if (cancelled) {
    status = "Search cancelled.";
    statusKind = "warn";
  } else if (res) {
    const checked = res.nodes ? ` ${count(res.nodes, "arrangement")} checked in ${res.ms}ms.` : "";
    const budgetWord = res.limit === "time" ? "time limit" : "work budget";
    if (res.status === "invalid") {
      status = res.reasons.join(" ");
      statusKind = "warn";
    } else if (res.status === "error") {
      status = "Something went wrong while solving: " + res.reasons.join(" ");
      statusKind = "error";
    } else if (res.status === "solved") {
      const n = res.best.cost;
      if (n === 0) status = `Already solved: every target is lit and no Keep Dark square is hit.${checked}`;else if (res.proven) status = `Solved with ${count(n, "change")}, the fewest possible.${checked}`;else status = `Best found: ${count(n, "change")}, not proven fewest. The search ran out of its ${budgetWord} after ruling out anything under ${count(res.lower, "change")}; Keep Searching may find fewer.${checked}`;
      statusKind = res.proven ? "success" : "warn";
    } else if (res.status === "impossible") {
      // The reasons themselves go in the popup, so this line stays short.
      status = `No arrangement solves this board.${checked}`;
      statusKind = "error";
    } else {
      status = `No solution found within the ${budgetWord}, and not proven impossible either: anything under ${count(res.lower, "change")} is ruled out. Press Keep Searching to give it twice as long, or mark fewer pieces as rotatable.${checked}`;
      statusKind = "warn";
    }
  } else {
    status = "";
  }
  const resultWarnings = res && res.warnings ? res.warnings.filter(w => !/^Portal /.test(w)) : [];
  const warnings = [...liveWarnings, ...resultWarnings];
  const hasSolution = !!(after && changes.length);
  const sectionTitle = {
    margin: 0,
    textAlign: "center",
    font: "700 clamp(1.5rem,4vw,1.9rem)/1.1 " + fonts.display,
    letterSpacing: ".05em",
    color: "var(--iXffffff)",
    textShadow: Kit.sectionTitleGlow()
  };
  const smallLabel = {
    ...Kit.smallLabel,
    textAlign: "center"
  };

  // The legend lists the beam colours in play and the pieces on the board.
  const present = new Set(cells.filter(Boolean).map(p => p.t));
  const laserColors = Array.from(new Set(cells.filter(p => p && p.t === "laser").map(p => p.c || 0))).sort();
  const legend = [];
  if (laserColors.length <= 1 && (laserColors[0] || 0) === 0) legend.push({
    key: "beam",
    line: beam[0],
    label: "Beam"
  });else laserColors.forEach(c => legend.push({
    key: "beam" + c,
    line: beam[c],
    label: COLOR_LABELS[c] + " beam"
  }));
  legend.push({
    key: "rot",
    line: ROTATABLE,
    label: "Can turn"
  });
  legend.push({
    key: "fixed",
    line: FIXED,
    label: "Fixed"
  });
  legend.push({
    key: "split",
    line: SPLITTER,
    dashed: true,
    label: "Splitter"
  });
  if (present.has("one")) legend.push({
    key: "one",
    piece: {
      t: "one",
      o: 0
    },
    label: "One-sided (hatched back)"
  });
  legend.push({
    key: "target",
    piece: {
      t: "target",
      c: ANY_COLOR
    },
    label: "Target"
  });
  legend.push({
    key: "dark",
    piece: {
      t: "dark"
    },
    label: "Keep Dark"
  });
  if (present.has("filter")) legend.push({
    key: "filter",
    piece: {
      t: "filter",
      c: 0
    },
    label: "Filter (its colour only)"
  });
  if (present.has("portal")) legend.push({
    key: "portal",
    piece: {
      t: "portal",
      k: 0
    },
    label: "Portal pair"
  });

  // The same legend in the information panel, drawn with the board's own
  // glyphs, and listing every piece rather than only the ones on this board.
  const legendLine = (colour, dashed) => /*#__PURE__*/React.createElement("span", {
    style: {
      width: 18,
      borderTop: `3px ${dashed ? "dashed" : "solid"} ${colour}`
    }
  });
  const legendIcon = id => /*#__PURE__*/React.createElement(ToolIcon, {
    id: id,
    piece: TOOLS[id].piece,
    beam: beam,
    size: 22
  });
  const infoLegend = [{
    symbol: /*#__PURE__*/React.createElement("span", {
      style: {
        display: "flex",
        flexDirection: "column",
        gap: 3
      }
    }, [0, 1, 2].map(c => /*#__PURE__*/React.createElement(React.Fragment, {
      key: c
    }, legendLine(beam[c])))),
    name: "Beams",
    text: "red, green and blue. Mirrors, splitters and portals keep a beam's colour."
  }, {
    symbol: legendLine(ROTATABLE, true),
    name: "Can turn",
    text: "a violet dashed ring marks a piece the solver may turn; a plain white outline never moves."
  }, {
    symbol: legendIcon("target"),
    name: "Target",
    text: "hollow until a beam of its colour reaches it, then it fills in. The targets are the end state."
  }, {
    symbol: legendIcon("dark"),
    name: "Keep Dark",
    text: "no beam of any colour may touch it; it turns red if one does."
  }, {
    symbol: legendIcon("portal"),
    name: "Portal pair",
    text: "two squares share a letter: a beam comes out of the partner going the same way."
  }];

  // Progress messages re-render the page while a search runs; the board itself
  // only redraws when what it shows changes.
  const handlers = useRef(null);
  handlers.current = {
    onCellDown,
    onDragOver,
    onDragEnd
  };
  const boardEl = useMemo(() => /*#__PURE__*/React.createElement(Board, {
    rows: rows,
    cols: cols,
    cells: shown,
    trace: trace,
    beam: beam,
    lonePortals: showSolved ? new Set() : lonePortals,
    changes: showSolved ? changes : [],
    onCellDown: (i, r) => handlers.current.onCellDown(i, r),
    onDragOver: i => handlers.current.onDragOver(i),
    onDragEnd: () => handlers.current.onDragEnd()
  }), [rows, cols, shown, trace, beam, showSolved, lonePortals, changes]);
  const toolDef = TOOLS[tool];
  const stockTotal = stock[0] + stock[1] + stock[2];
  const stockShown = stockOpen || stockTotal > 0;
  return /*#__PURE__*/React.createElement(Kit.ToolPage, null, /*#__PURE__*/React.createElement(Kit.ToolHeader, {
    title: "Laser Mirror Solver",
    infoOpen: infoOpen,
    onToggleInfo: () => setInfoOpen(!infoOpen)
  }), /*#__PURE__*/React.createElement(Kit.InfoPanel, {
    open: infoOpen
  }, /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "What it does"
  }, "Laser puzzles: lasers fire across a grid, mirrors bend the beams, and you have to turn the right pieces so every target is lit. Draw yours, any size up to 20\xD720, with two-sided and one-sided mirrors, beam splitters, walls, slots that may take a mirror, lasers you can aim, colour filters, portals, pieces you may place from a stock, and squares the beam must never touch. It finds the fewest changes that solve it."), /*#__PURE__*/React.createElement(Kit.InfoSteps, {
    items: ["Set Rows and Columns. Resizing keeps everything that still fits.", "Pick a piece from the buttons under Rows and Columns and tap squares to place it. Tap a placed piece again, or use Rotate, to turn it. Wall, Target, Keep Dark, Filter and Erase can be dragged across several squares; right-click also erases.", "Lasers, targets and filters have a colour: pick it in the Colour row before placing them. Beams keep their colour through mirrors, splitters and portals.", "Use Rotatable for mirrors the puzzle lets you turn and Fixed for ones that never move. If the puzzle hands you pieces to put down, open Stock Pieces and set how many of each.", "Press Solve. Pieces to change pulse violet and are listed below the board, Before and After flip between your board and the solved one, and Apply Solution writes it in."]
  }), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Pieces"
  }, GROUPS.flatMap(([, ids]) => ids).map(id => /*#__PURE__*/React.createElement("span", {
    key: id,
    style: {
      display: "flex",
      gap: 8,
      alignItems: "flex-start",
      marginTop: 6
    }
  }, /*#__PURE__*/React.createElement(ToolIcon, {
    id: id,
    piece: TOOLS[id].piece,
    beam: beam
  }), /*#__PURE__*/React.createElement("span", null, /*#__PURE__*/React.createElement("span", {
    style: {
      fontWeight: 700,
      color: "var(--iXfff)"
    }
  }, TOOLS[id].label, ":"), " ", TOOLS[id].desc)))), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Legend"
  }, /*#__PURE__*/React.createElement(Kit.LegendList, {
    items: infoLegend
  })), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "The end state"
  }, "The targets are the end state: the board is solved the moment every target is lit by a beam of its colour and no Keep Dark square is touched, so placing targets is how you set what the puzzle has to reach. Add a target with the Target button and pick its colour, or Any for one that takes every colour."), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Colours"
  }, "Every laser fires red, green or blue. Mirrors, splitters and portals keep a beam's colour. A filter only lets its own colour through. A coloured target only counts when a beam of its colour reaches it (a beam of another colour still stops there while Targets Stop the Beam is on); an Any target takes every colour. Keep Dark squares fail on any colour. The letters R, G and B on targets and filters say which colour they take."), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Stock pieces"
  }, "Some puzzles give you pieces to put down rather than pieces to turn. Set how many mirrors, one-sided mirrors and splitters you have, and the solver may place them on any empty square, facing any way. Each placement counts as one change, the same as a turn. With Use Every Piece on, every stock piece has to go somewhere. Apply Solution puts the pieces on the board and takes them out of the stock."), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Good to know"
  }, "Two-sided mirrors sit on a diagonal, so turning one swaps \u2571 and \u2572. A one-sided mirror has four facings: its bright side bounces the beam, its hatched back absorbs it. Splitters reflect the beam and let it through at the same time. Portals send a beam out of their partner going the same way; a portal without a partner blocks the beam. Beams stop at walls, lasers and the edge, and at targets too while Targets Stop the Beam is on. The beam you see updates as you edit; the answer only appears after Solve. Before searching it traces a relaxed beam that tries every way every piece could turn, so a target no beam can ever reach is reported straight away. The search then proves its answer uses the fewest changes, unless the result says otherwise. Each search gets a fixed amount of work, so the same board gives the same answer on every device; Keep Searching runs it again with twice as much. Long searches show their progress and can be cancelled.")), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true,
    "data-panel": "settings"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 16,
      flexWrap: "wrap",
      justifyContent: "center",
      alignItems: "stretch"
    }
  }, /*#__PURE__*/React.createElement(Kit.Stepper, {
    label: "Rows",
    value: rows,
    min: MIN_DIM,
    max: MAX_DIM,
    accent: colors.blue,
    onChange: v => resize(v, cols)
  }), /*#__PURE__*/React.createElement(Kit.Stepper, {
    label: "Columns",
    value: cols,
    min: MIN_DIM,
    max: MAX_DIM,
    accent: colors.violet,
    onChange: v => resize(rows, v)
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      flexWrap: "wrap",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    style: btn(targetsStop),
    "aria-pressed": targetsStop,
    onClick: () => setTargetsStop(v => !v)
  }, "Targets Stop the Beam"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    "data-action": "stock",
    style: btn(stockShown),
    "aria-expanded": stockShown,
    "aria-controls": "laser-stock",
    onClick: () => {
      if (stockShown && stockTotal === 0) setStockOpen(false);else setStockOpen(true);
    },
    title: stockTotal ? "Pieces the solver may place on empty squares" : "Add pieces the solver may place on empty squares"
  }, "Stock Pieces", stockTotal ? ` (${stockTotal})` : "")), stockShown ? /*#__PURE__*/React.createElement("div", {
    id: "laser-stock",
    "data-stock": true,
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: 10,
      width: "100%"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 10,
      flexWrap: "wrap",
      justifyContent: "center"
    }
  }, STOCK_LABELS.map((label, k) => /*#__PURE__*/React.createElement(Kit.Stepper, {
    key: label,
    label: label,
    value: stock[k],
    min: 0,
    max: MAX_STOCK,
    accent: k === 2 ? colors.blue : colors.violet,
    onChange: v => setStockAt(k, v)
  }))), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: 8,
      flexWrap: "wrap",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    "data-action": "use-all",
    style: btn(useAll),
    "aria-pressed": useAll,
    onClick: () => setUseAll(v => !v),
    title: "Every stock piece must be placed somewhere"
  }, "Use Every Piece"), stockTotal === 0 ? /*#__PURE__*/React.createElement("button", {
    type: "button",
    style: btn(false),
    onClick: () => setStockOpen(false)
  }, "Hide") : null), /*#__PURE__*/React.createElement("span", {
    style: {
      font: "500 12.5px/1.5 " + fonts.body,
      color: colors.inkDim,
      textAlign: "center",
      maxWidth: "34rem"
    }
  }, "The solver may place these on any empty square, facing any way; each placement counts as one change.")) : null, /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Piece",
    style: {
      display: "flex",
      flexDirection: "column",
      gap: 10,
      alignItems: "center",
      width: "100%"
    }
  }, GROUPS.map(([label, ids]) => /*#__PURE__*/React.createElement("div", {
    key: label,
    "data-group": label,
    style: {
      display: "flex",
      flexDirection: "column",
      gap: 6,
      alignItems: "center",
      maxWidth: "100%"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: smallLabel
  }, label.toUpperCase()), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: narrow ? 6 : 8,
      flexWrap: "wrap",
      justifyContent: "center"
    }
  }, ids.map(id => {
    const t = TOOLS[id];
    const iconPiece = t.piece && t.color ? {
      ...t.piece,
      c: paint[t.piece.t]
    } : t.piece;
    return /*#__PURE__*/React.createElement("button", {
      key: id,
      type: "button",
      "aria-pressed": tool === id,
      onClick: () => setTool(id),
      title: t.label + ": " + t.desc,
      "aria-label": t.label,
      style: {
        ...btn(tool === id),
        minHeight: narrow ? 40 : 38,
        minWidth: narrow ? 40 : 34,
        padding: narrow ? 0 : "0 12px 0 7px",
        font: "600 12px/1 " + fonts.mono
      }
    }, /*#__PURE__*/React.createElement(ToolIcon, {
      id: id,
      piece: iconPiece,
      beam: beam,
      size: narrow ? 22 : 20
    }), narrow ? null : t.label);
  }))))), toolDef.color ? /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": `${toolDef.label} colour`,
    "data-colors": true,
    style: {
      display: "flex",
      gap: 6,
      flexWrap: "wrap",
      justifyContent: "center",
      alignItems: "center"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      ...Kit.smallLabel,
      marginRight: 4
    }
  }, "COLOUR"), (toolDef.any ? [0, 1, 2, ANY_COLOR] : [0, 1, 2]).map(c => {
    const key = toolDef.piece.t;
    const on = paint[key] === c;
    return /*#__PURE__*/React.createElement("button", {
      key: c,
      type: "button",
      "aria-pressed": on,
      "data-color": COLOR_NAMES[c],
      onClick: () => setPaint(prev => ({
        ...prev,
        [key]: c
      })),
      style: {
        ...btn(on),
        minHeight: 32,
        padding: "0 10px",
        font: "600 12px/1 " + fonts.mono
      }
    }, /*#__PURE__*/React.createElement("span", {
      "aria-hidden": "true",
      style: {
        width: 12,
        height: 12,
        borderRadius: "50%",
        flex: "none",
        background: c === ANY_COLOR ? `conic-gradient(${beam[0]} 0 33%, ${beam[1]} 0 66%, ${beam[2]} 0)` : beam[c],
        boxShadow: "0 0 0 1px var(--eN28)"
      }
    }), COLOR_LABELS[c]);
  })) : null, /*#__PURE__*/React.createElement("span", {
    "data-tool-help": true,
    style: {
      font: "500 12.5px/1.5 " + fonts.body,
      color: colors.inkDim,
      textAlign: "center",
      maxWidth: "36rem",
      textWrap: "pretty"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontWeight: 700,
      color: colors.ink
    }
  }, toolDef.label, ":"), " ", toolDef.desc)), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true,
    "data-panel": "board"
  }, /*#__PURE__*/React.createElement("h2", {
    style: sectionTitle
  }, "Board"), /*#__PURE__*/React.createElement("div", {
    "aria-label": "Legend",
    "data-legend": true,
    style: {
      display: "flex",
      flexWrap: "wrap",
      justifyContent: "center",
      gap: "6px 16px",
      font: "500 12px/1.4 " + fonts.body,
      color: colors.inkDim
    }
  }, legend.map(it => /*#__PURE__*/React.createElement("span", {
    key: it.key,
    style: {
      display: "inline-flex",
      alignItems: "center",
      gap: 6
    }
  }, it.line ? /*#__PURE__*/React.createElement("span", {
    "aria-hidden": "true",
    style: {
      width: 16,
      borderTop: `3px ${it.dashed ? "dashed" : "solid"} ${it.line}`
    }
  }) : /*#__PURE__*/React.createElement("svg", {
    "aria-hidden": "true",
    viewBox: `0 0 ${CELL} ${CELL}`,
    width: 18,
    height: 18
  }, /*#__PURE__*/React.createElement(PieceGlyph, {
    piece: it.piece,
    beam: beam
  })), it.label))), boardEl, /*#__PURE__*/React.createElement(Kit.ActionBar, null, /*#__PURE__*/React.createElement(Kit.SolveButton, {
    onClick: solve,
    busy: solving
  }), solving ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "cancel",
    onClick: cancel,
    title: "Stop the search"
  }, "Cancel") : /*#__PURE__*/React.createElement(Kit.ClearButton, {
    onClick: clearBoard
  })), /*#__PURE__*/React.createElement(Kit.ActionBar, null, res && !res.proven && (res.status === "solved" || res.status === "open") && !solving ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "keep-searching",
    onClick: keepSearching,
    title: "Search again with twice the work budget"
  }, "Keep Searching") : null, hasSolution ? /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Show the board before or after the solution",
    style: {
      display: "flex"
    }
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    style: {
      ...btn(view === "before"),
      minHeight: 42
    },
    "aria-pressed": view === "before",
    onClick: () => setView("before")
  }, "Before"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    style: {
      ...btn(view === "after"),
      minHeight: 42,
      marginLeft: -1
    },
    "aria-pressed": view === "after",
    onClick: () => setView("after")
  }, "After")), /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "apply",
    onClick: applySolution
  }, "Apply Solution")) : null, /*#__PURE__*/React.createElement(Kit.CopyLinkButton, {
    getState: () => shareState(rows, cols, targetsStop, cells, stock, useAll)
  })), solving && progress ? /*#__PURE__*/React.createElement("div", {
    role: "progressbar",
    "aria-label": "Solving",
    "aria-valuemin": 0,
    "aria-valuemax": 100,
    "aria-valuenow": Math.round(progress.fraction * 100),
    style: {
      width: "min(320px, 100%)",
      height: 4,
      background: "var(--bN12)",
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      width: Math.max(2, progress.fraction * 100) + "%",
      height: "100%",
      background: colors.violet,
      transition: "width .1s linear"
    }
  })) : null, changes.length ? /*#__PURE__*/React.createElement("ol", {
    "data-changes": true,
    style: {
      margin: 0,
      padding: 0,
      listStyle: "none",
      display: "flex",
      flexDirection: "column",
      gap: 6,
      width: "100%",
      maxWidth: "30rem"
    }
  }, changes.map((i, k) => /*#__PURE__*/React.createElement("li", {
    key: i,
    style: {
      display: "grid",
      gridTemplateColumns: "1.8rem minmax(0, 7.5rem) minmax(0, 1fr)",
      alignItems: "baseline",
      gap: 6,
      padding: "8px 12px",
      border: "1px solid var(--eV13)",
      background: "var(--bV105)"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      font: "700 11px/1.4 " + fonts.mono,
      color: ROTATABLE
    }
  }, String(k + 1).padStart(2, "0")), /*#__PURE__*/React.createElement("span", {
    style: {
      font: "600 12px/1.4 " + fonts.mono,
      color: "var(--iXfff)"
    }
  }, "Row ", (i / cols | 0) + 1, ", Col ", i % cols + 1), /*#__PURE__*/React.createElement("span", {
    style: {
      font: "500 13.5px/1.4 " + fonts.body,
      color: colors.ink
    }
  }, describeChange(cells[i], after[i]))))) : null, /*#__PURE__*/React.createElement("span", {
    "data-live": true,
    style: {
      font: "600 13px/1.4 " + fonts.body,
      color: liveGood ? colors.green : colors.inkDim,
      textAlign: "center"
    }
  }, showSolved ? "After: " : hasSolution ? "Before: " : "", liveLine), warnings.length ? /*#__PURE__*/React.createElement("ul", {
    "data-warnings": true,
    style: {
      margin: 0,
      padding: 0,
      listStyle: "none",
      display: "flex",
      flexDirection: "column",
      gap: 4,
      alignItems: "center"
    }
  }, warnings.map(w => /*#__PURE__*/React.createElement("li", {
    key: w,
    style: {
      font: "600 13px/1.5 " + fonts.body,
      color: colors.amber,
      textAlign: "center",
      maxWidth: "40rem"
    }
  }, w))) : null, /*#__PURE__*/React.createElement(Kit.Status, {
    kind: statusKind
  }, status)), /*#__PURE__*/React.createElement(Kit.Dialog, {
    open: !!impossible,
    title: "This puzzle is impossible to solve",
    tone: "error",
    onClose: closeImpossible
  }, impossible && impossible.length > 1 ? /*#__PURE__*/React.createElement("ul", {
    style: {
      margin: 0,
      padding: 0,
      listStyle: "none",
      display: "flex",
      flexDirection: "column",
      gap: 8
    }
  }, impossible.map(r => /*#__PURE__*/React.createElement("li", {
    key: r
  }, r))) : impossible ? impossible[0] : null));
}
module.exports = {
  LaserMirrorSolverTool,
  solveJob,
  buildModel,
  traceBeams,
  solveLaser,
  checkBoard,
  relaxedReach,
  encodeCells,
  decodeCells,
  decodeShared,
  shareState,
  solvedCells,
  exampleCells,
  OUT_A,
  OUT_B,
  OP_EMPTY,
  STOCK_CODES,
  stockTypeOf,
  pieceCode,
  WORK_BUDGET,
  MAIN_THREAD_BUDGET
};