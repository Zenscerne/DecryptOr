// Generated from sudoku-solver.jsx by tools/site/solvers.mjs. Don't edit it.
// Sudoku Solver: 4×4, 6×6, 9×9 and 16×16 grids, with an optional Diagonal
// rule (X-Sudoku: both main diagonals hold every value once).
//
// It solves the way a person would first. Human techniques run in order of
// difficulty (singles; intersections and subsets; basic fish, wings and
// single-value patterns; finned fish, colouring and chains; unique rectangles
// and almost locked sets), and every step is recorded with a plain
// explanation, so the solve can be replayed and hints can be given one step
// at a time. The hardest technique needed gives the difficulty.
//
// Separately, a full search (bitmask candidates, naked and hidden singles
// propagated at every node, fewest-candidates-first branching) looks for up
// to two solutions straight from the givens. It never relies on the logic
// steps, so it both finishes puzzles the logic can't and checks that the
// solution is unique. It has a work budget, so the same puzzle gets the same
// answer on every device.
//
// The solve runs in /tools/sudoku-worker.js, which loads this same file, so
// everything above the UI section must stay free of DOM and React use.

const {
  useState,
  useEffect,
  useMemo,
  useRef
} = React;
// Guarded so the solver can also be loaded in Node and in the worker.
const Kit = typeof window !== "undefined" && window.createToolKit ? window.createToolKit(React) : null;
const MIN_SIZE = 4;
const MAX_SIZE = 16;
const DEFAULT_SIZE = 9;
function validSize(n) {
  return Number.isInteger(n) && n >= MIN_SIZE && n <= MAX_SIZE;
}

// The box shape for a size, [rows per box, columns per box]: the most square
// rectangle that divides it, wider than tall (8 → 2×4, 12 → 3×4, 15 → 3×5).
// Prime sizes have none and are played as Latin squares: rows and columns only.
function boxShape(n) {
  for (let br = Math.floor(Math.sqrt(n)); br >= 2; br--) if (n % br === 0) return [br, n / br];
  return null;
}

// Search work: cells touched while placing values and scanning units. The
// work cap is what normally stops a search, so the same puzzle gives the same
// answer on a fast desktop and a slow phone; the clock is only a safety net.
const WORK_BUDGET = 150000000;
const MAIN_THREAD_BUDGET = 15000000;
const TIME_CAP_MS = 60000;
const MAIN_THREAD_TIME_CAP_MS = 5000;

// ---------------------------------------------------------------------
// values and bits
// ---------------------------------------------------------------------

// Values are 1..n, one character each: 1–9, then A for 10, B for 11, up to
// G for 16.
function symbol(v) {
  return v <= 9 ? String(v) : String.fromCharCode(55 + v);
}

// A typed or pasted character: a value, 0 for "empty", or -1 for "not a value".
function parseSymbol(ch, n) {
  if (typeof ch !== "string" || ch.length !== 1) return -1;
  if (ch >= "1" && ch <= "9") {
    const v = ch.charCodeAt(0) - 48;
    return v <= n ? v : -1;
  }
  if (ch === "0" || ch === ".") return 0;
  const u = ch.toUpperCase();
  if (u >= "A" && u <= "G") {
    const v = u.charCodeAt(0) - 55;
    return v <= n ? v : -1;
  }
  return -1;
}
function popcount(x) {
  x = x - (x >> 1 & 0x55555555);
  x = (x & 0x33333333) + (x >> 2 & 0x33333333);
  return (x + (x >> 4) & 0x0f0f0f0f) * 0x01010101 >>> 24;
}

// The value of a single-bit mask.
function bitValue(b) {
  return 32 - Math.clz32(b);
}
function maskValues(m) {
  const out = [];
  while (m) {
    const b = m & -m;
    out.push(bitValue(b));
    m ^= b;
  }
  return out;
}

// ---------------------------------------------------------------------
// the grid's shape: units (rows, columns, boxes, diagonals) and peers
// ---------------------------------------------------------------------

const geoCache = {};
function geometry(n, diagonal) {
  const key = n + (diagonal ? "d" : "");
  if (geoCache[key]) return geoCache[key];
  const shape = boxShape(n);
  const boxes = !!shape;
  // Without boxes, br × bc = n × n only so the board draws no inner box lines.
  const [br, bc] = shape || [n, n];
  const across = n / bc;
  const down = n / br;
  const N2 = n * n;
  const units = [];
  for (let r = 0; r < n; r++) units.push({
    kind: "row",
    index: r,
    cells: Array.from({
      length: n
    }, (_, c) => r * n + c)
  });
  for (let c = 0; c < n; c++) units.push({
    kind: "col",
    index: c,
    cells: Array.from({
      length: n
    }, (_, r) => r * n + c)
  });
  for (let b = 0; boxes && b < n; b++) {
    const top = Math.floor(b / across) * br;
    const left = b % across * bc;
    const cells = [];
    for (let dr = 0; dr < br; dr++) for (let dc = 0; dc < bc; dc++) cells.push((top + dr) * n + left + dc);
    units.push({
      kind: "box",
      index: b,
      cells
    });
  }
  if (diagonal) {
    units.push({
      kind: "diag",
      index: 0,
      cells: Array.from({
        length: n
      }, (_, i) => i * n + i)
    });
    units.push({
      kind: "diag",
      index: 1,
      cells: Array.from({
        length: n
      }, (_, i) => i * n + (n - 1 - i))
    });
  }
  const inUnit = units.map(u => {
    const s = new Uint8Array(N2);
    for (const c of u.cells) s[c] = 1;
    return s;
  });
  const cellUnits = Array.from({
    length: N2
  }, () => []);
  units.forEach((u, ui) => {
    for (const c of u.cells) cellUnits[c].push(ui);
  });
  const sees = new Uint8Array(N2 * N2);
  const peers = [];
  for (let c = 0; c < N2; c++) {
    for (const ui of cellUnits[c]) for (const d of units[ui].cells) if (d !== c) sees[c * N2 + d] = 1;
    const list = [];
    for (let d = 0; d < N2; d++) if (sees[c * N2 + d]) list.push(d);
    peers.push(list);
  }
  // A box and a line (row, column or diagonal) that share two or more cells.
  const inter = [];
  units.forEach((b, bi) => {
    if (b.kind !== "box") return;
    units.forEach((l, li) => {
      if (l.kind === "box") return;
      const common = l.cells.filter(c => inUnit[bi][c]);
      if (common.length >= 2) inter.push({
        box: bi,
        line: li
      });
    });
  });
  // Hidden singles are looked for in boxes first, the way people scan.
  const boxFirst = units.map((_, i) => i).sort((a, b) => (units[a].kind === "box" ? 0 : 1) - (units[b].kind === "box" ? 0 : 1) || a - b);
  const geo = {
    n,
    br,
    bc,
    boxes,
    across,
    down,
    N2,
    ALL: (1 << n) - 1,
    diagonal: !!diagonal,
    units,
    inUnit,
    cellUnits,
    peers,
    sees,
    inter,
    boxFirst
  };
  geoCache[key] = geo;
  return geo;
}

// ---------------------------------------------------------------------
// words
// ---------------------------------------------------------------------

const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

// "a 5", "an 8", "an A": the article as the symbol is said aloud.
function aSym(v) {
  const s = symbol(v);
  return (s === "8" || s === "A" || s === "E" || s === "F" ? "an " : "a ") + s;
}
function listWords(items, joiner = "and") {
  if (items.length <= 1) return items.join("");
  return items.slice(0, -1).join(", ") + " " + joiner + " " + items[items.length - 1];
}
function valueWords(values, joiner) {
  return listWords(values.map(symbol), joiner);
}
function boxName(geo, b) {
  if (geo.across > 3 || geo.down > 3) return "box " + (b + 1);
  const row = Math.floor(b / geo.across);
  const col = b % geo.across;
  const rowWord = geo.down === 2 ? ["top", "bottom"][row] : ["top", "middle", "bottom"][row];
  const colWord = geo.across === 2 ? ["left", "right"][col] : ["left", "middle", "right"][col];
  if (rowWord === "middle" && colWord === "middle") return "the centre box";
  return "the " + rowWord + "-" + colWord + " box";
}
function unitName(geo, ui) {
  const u = geo.units[ui];
  if (u.kind === "row") return "row " + (u.index + 1);
  if (u.kind === "col") return "column " + (u.index + 1);
  if (u.kind === "box") return boxName(geo, u.index);
  return u.index === 0 ? "the top-left to bottom-right diagonal" : "the top-right to bottom-left diagonal";
}
function unitKindWord(u) {
  return u.kind === "row" ? "row" : u.kind === "col" ? "column" : u.kind === "box" ? "box" : "diagonal";
}
function cellName(geo, c) {
  return "row " + (Math.floor(c / geo.n) + 1) + ", column " + (c % geo.n + 1);
}

// "row 2, columns 5 and 7", "column 3, rows 1 and 4", or a list of squares.
function cellList(geo, cells) {
  const n = geo.n;
  const list = cells.slice().sort((a, b) => a - b);
  if (list.length === 1) return cellName(geo, list[0]);
  const rows = new Set(list.map(c => Math.floor(c / n)));
  const cols = new Set(list.map(c => c % n));
  if (rows.size === 1) return "row " + (Math.floor(list[0] / n) + 1) + ", columns " + listWords(list.map(c => String(c % n + 1)));
  if (cols.size === 1) return "column " + (list[0] % n + 1) + ", rows " + listWords(list.map(c => String(Math.floor(c / n) + 1)));
  // Square names contain commas, so a longer list is split with semicolons.
  const names = list.map(c => cellName(geo, c));
  return names.length === 2 ? names[0] + " and " + names[1] : names.slice(0, -1).join("; ") + "; and " + names[names.length - 1];
}

// Squares on one line, named by the other coordinate: "columns 3 and 5" in a row.
function alongLine(geo, ui, cells) {
  const u = geo.units[ui];
  const list = cells.slice().sort((a, b) => a - b);
  if (u.kind === "row") return (list.length === 1 ? "column " : "columns ") + listWords(list.map(c => String(c % geo.n + 1)));
  if (u.kind === "col") return (list.length === 1 ? "row " : "rows ") + listWords(list.map(c => String(Math.floor(c / geo.n) + 1)));
  return cellList(geo, list);
}

// Eliminations grouped by value: "4 from row 2, columns 5 and 7; 9 from row 3, column 1".
function elimWords(geo, elim) {
  const byValue = new Map();
  for (const [c, v] of elim) {
    if (!byValue.has(v)) byValue.set(v, []);
    byValue.get(v).push(c);
  }
  return Array.from(byValue.entries()).sort((a, b) => a[0] - b[0]).map(([v, cells]) => symbol(v) + " from " + cellList(geo, cells)).join("; ");
}

// The houses a cell's value must be unique in, as words.
function houseWords(geo, c) {
  const onDiag = geo.cellUnits[c].some(ui => geo.units[ui].kind === "diag");
  const houses = geo.boxes ? ["row", "column", "box"] : ["row", "column"];
  if (onDiag) houses.push("diagonal");
  return listWords(houses, "or");
}

// ---------------------------------------------------------------------
// clashing givens
// ---------------------------------------------------------------------

// Every unit where one value appears more than once.
function findConflicts(geo, grid) {
  const out = [];
  geo.units.forEach((u, ui) => {
    const seen = new Map();
    for (const c of u.cells) {
      const v = grid[c];
      if (!v) continue;
      if (!seen.has(v)) seen.set(v, []);
      seen.get(v).push(c);
    }
    for (const [v, cells] of seen) if (cells.length > 1) out.push({
      unit: ui,
      value: v,
      cells
    });
  });
  return out;
}
function conflictText(geo, k) {
  const count = k.cells.length;
  const times = count === 2 ? "two" : count === 3 ? "three" : String(count);
  return cap(unitName(geo, k.unit)) + " has " + times + " " + symbol(k.value) + "s";
}

// ---------------------------------------------------------------------
// the logical solver
// ---------------------------------------------------------------------

// Technique names and levels: 1 Easy (singles), 2 Medium (subsets and
// intersections), 3 Hard (basic fish, wings and single-value patterns),
// 4 Expert (finned fish, colouring and chains), 5 Extreme (unique rectangles
// and almost locked sets), 6 a search.
const TECHNIQUES = {
  nakedSingle: {
    name: "naked single",
    level: 1
  },
  hiddenSingle: {
    name: "hidden single",
    level: 1
  },
  pointing: {
    name: "pointing",
    level: 2
  },
  boxLine: {
    name: "box-line reduction",
    level: 2
  },
  nakedPair: {
    name: "naked pair",
    level: 2
  },
  hiddenPair: {
    name: "hidden pair",
    level: 2
  },
  nakedTriple: {
    name: "naked triple",
    level: 2
  },
  hiddenTriple: {
    name: "hidden triple",
    level: 2
  },
  nakedQuad: {
    name: "naked quad",
    level: 2
  },
  hiddenQuad: {
    name: "hidden quad",
    level: 2
  },
  xWing: {
    name: "X-Wing",
    level: 3
  },
  skyscraper: {
    name: "Skyscraper",
    level: 3
  },
  kite: {
    name: "2-String Kite",
    level: 3
  },
  xyWing: {
    name: "XY-Wing",
    level: 3
  },
  xyzWing: {
    name: "XYZ-Wing",
    level: 3
  },
  wWing: {
    name: "W-Wing",
    level: 3
  },
  swordfish: {
    name: "Swordfish",
    level: 3
  },
  emptyRectangle: {
    name: "Empty Rectangle",
    level: 3
  },
  jellyfish: {
    name: "Jellyfish",
    level: 3
  },
  finnedXWing: {
    name: "finned X-Wing",
    level: 4
  },
  sashimiXWing: {
    name: "sashimi X-Wing",
    level: 4
  },
  finnedSwordfish: {
    name: "finned Swordfish",
    level: 4
  },
  sashimiSwordfish: {
    name: "sashimi Swordfish",
    level: 4
  },
  colourWrap: {
    name: "simple colouring (colour wrap)",
    level: 4
  },
  colourTrap: {
    name: "simple colouring (colour trap)",
    level: 4
  },
  xChain: {
    name: "X-Chain",
    level: 4
  },
  xyChain: {
    name: "XY-Chain",
    level: 4
  },
  ur1: {
    name: "unique rectangle (type 1)",
    level: 5
  },
  ur2: {
    name: "unique rectangle (type 2)",
    level: 5
  },
  ur4: {
    name: "unique rectangle (type 4)",
    level: 5
  },
  alsXZ: {
    name: "ALS-XZ",
    level: 5
  },
  search: {
    name: "search",
    level: 6
  },
  contradiction: {
    name: "contradiction",
    level: 0
  }
};
const LEVEL_NAMES = ["", "Easy", "Medium", "Hard", "Expert", "Extreme", "Needs guessing"];
const GUESS_LEVEL = 6;

// Candidates for every empty cell: the values none of its peers hold.
function initialCandidates(geo, vals) {
  const cand = new Int32Array(geo.N2);
  for (let c = 0; c < geo.N2; c++) {
    if (vals[c]) continue;
    let seen = 0;
    for (const p of geo.peers[c]) if (vals[p]) seen |= 1 << vals[p] - 1;
    cand[c] = geo.ALL & ~seen;
  }
  return cand;
}
function placeValue(geo, vals, cand, c, v) {
  const bit = 1 << v - 1;
  vals[c] = v;
  cand[c] = 0;
  for (const p of geo.peers[c]) cand[p] &= ~bit;
}

// Applies recorded steps to a grid: the state the solver saw after them.
function applyStep(geo, vals, cand, step) {
  if (step.place) placeValue(geo, vals, cand, step.place[0], step.place[1]);
  if (step.fill) for (const [c, v] of step.fill) placeValue(geo, vals, cand, c, v);
  for (const [c, v] of step.elim) cand[c] &= ~(1 << v - 1);
}
function replaySteps(n, diagonal, grid, steps, count) {
  const geo = geometry(n, diagonal);
  const vals = Int8Array.from(grid);
  const cand = initialCandidates(geo, vals);
  for (let i = 0; i < count && i < steps.length; i++) applyStep(geo, vals, cand, steps[i]);
  return {
    vals,
    cand
  };
}
function findNakedSingle(geo, vals, cand) {
  for (let c = 0; c < geo.N2; c++) {
    if (vals[c] || popcount(cand[c]) !== 1) continue;
    const v = bitValue(cand[c]);
    let seen = 0;
    for (const p of geo.peers[c]) if (vals[p]) seen |= 1 << vals[p] - 1;
    const plain = (seen | cand[c]) === geo.ALL;
    const where = houseWords(geo, c);
    return {
      t: "nakedSingle",
      place: [c, v],
      elim: [],
      cells: [c],
      units: geo.cellUnits[c].slice(),
      text: cap(cellName(geo, c)) + " can only be " + symbol(v) + ": " + (plain ? "every other number is already in its " + where + "." : "the other numbers are already in its " + where + " or were ruled out by earlier steps.")
    };
  }
  return null;
}
function findHiddenSingle(geo, vals, cand) {
  for (const ui of geo.boxFirst) {
    const u = geo.units[ui];
    let placed = 0;
    for (const c of u.cells) if (vals[c]) placed |= 1 << vals[c] - 1;
    for (let v = 1; v <= geo.n; v++) {
      const bit = 1 << v - 1;
      if (placed & bit) continue;
      let pos = -1,
        count = 0;
      for (const c of u.cells) if (!vals[c] && cand[c] & bit) {
        pos = c;
        count++;
      }
      if (count !== 1) continue;
      return {
        t: "hiddenSingle",
        place: [pos, v],
        elim: [],
        cells: [pos],
        units: [ui],
        text: "In " + unitName(geo, ui) + ", " + symbol(v) + " can only go in " + cellName(geo, pos) + ": every other square in the " + unitKindWord(u) + " is filled or can't take " + aSym(v) + "."
      };
    }
  }
  return null;
}
function valueCells(geo, vals, cand, ui, bit) {
  const out = [];
  for (const c of geo.units[ui].cells) if (!vals[c] && cand[c] & bit) out.push(c);
  return out;
}

// Pointing: a box's places for a value all lie on one line, so the value is
// ruled out from the rest of that line.
function findPointing(geo, vals, cand) {
  for (const it of geo.inter) {
    for (let v = 1; v <= geo.n; v++) {
      const bit = 1 << v - 1;
      const pos = valueCells(geo, vals, cand, it.box, bit);
      if (pos.length < 2 || !pos.every(c => geo.inUnit[it.line][c])) continue;
      const elim = valueCells(geo, vals, cand, it.line, bit).filter(c => !geo.inUnit[it.box][c]).map(c => [c, v]);
      if (!elim.length) continue;
      const box = unitName(geo, it.box),
        line = unitName(geo, it.line);
      return {
        t: "pointing",
        place: null,
        elim,
        cells: pos,
        units: [it.box, it.line],
        text: "In " + box + ", " + symbol(v) + " can only go in " + line + " (" + alongLine(geo, it.line, pos) + "). So the " + symbol(v) + " of " + line + " must be in this box, and " + symbol(v) + " is ruled out from the rest of " + line + ": " + alongLine(geo, it.line, elim.map(e => e[0])) + "."
      };
    }
  }
  return null;
}

// Box-line reduction: a line's places for a value all lie in one box, so the
// value is ruled out from the rest of that box.
function findBoxLine(geo, vals, cand) {
  for (const it of geo.inter) {
    for (let v = 1; v <= geo.n; v++) {
      const bit = 1 << v - 1;
      const pos = valueCells(geo, vals, cand, it.line, bit);
      if (pos.length < 2 || !pos.every(c => geo.inUnit[it.box][c])) continue;
      const elim = valueCells(geo, vals, cand, it.box, bit).filter(c => !geo.inUnit[it.line][c]).map(c => [c, v]);
      if (!elim.length) continue;
      const box = unitName(geo, it.box),
        line = unitName(geo, it.line);
      return {
        t: "boxLine",
        place: null,
        elim,
        cells: pos,
        units: [it.line, it.box],
        text: "In " + line + ", " + symbol(v) + " can only go inside " + box + " (" + alongLine(geo, it.line, pos) + "). So the " + symbol(v) + " of " + box + " must be on " + line + ", and " + symbol(v) + " is ruled out from the rest of the box: " + cellList(geo, elim.map(e => e[0])) + "."
      };
    }
  }
  return null;
}

// Calls fn(combo) for every k-element combination of items until it returns something.
function eachCombo(items, k, fn) {
  const idx = [];
  const rec = start => {
    if (idx.length === k) return fn(idx.map(i => items[i]));
    for (let i = start; i <= items.length - (k - idx.length); i++) {
      idx.push(i);
      const r = rec(i + 1);
      idx.pop();
      if (r) return r;
    }
    return null;
  };
  return rec(0);
}
const COUNT_WORDS = ["", "one", "two", "three", "four"];
const NAKED_T = ["", "", "nakedPair", "nakedTriple", "nakedQuad"];
const HIDDEN_T = ["", "", "hiddenPair", "hiddenTriple", "hiddenQuad"];
function findNakedSubset(geo, vals, cand, k) {
  const t = NAKED_T[k];
  for (let ui = 0; ui < geo.units.length; ui++) {
    const u = geo.units[ui];
    const cells = u.cells.filter(c => !vals[c] && popcount(cand[c]) >= 2 && popcount(cand[c]) <= k);
    if (cells.length < k) continue;
    const step = eachCombo(cells, k, combo => {
      let union = 0;
      for (const c of combo) union |= cand[c];
      if (popcount(union) !== k) return null;
      const elim = [];
      for (const c of u.cells) {
        if (vals[c] || combo.indexOf(c) !== -1) continue;
        for (const v of maskValues(cand[c] & union)) elim.push([c, v]);
      }
      if (!elim.length) return null;
      const values = maskValues(union);
      return {
        t,
        place: null,
        elim,
        cells: combo,
        units: [ui],
        text: cap(cellList(geo, combo)) + " can only hold " + valueWords(values) + " between them, so no other square in " + unitName(geo, ui) + " can be " + valueWords(values, "or") + ". Ruled out: " + elimWords(geo, elim) + "."
      };
    });
    if (step) return step;
  }
  return null;
}
function findHiddenSubset(geo, vals, cand, k) {
  const t = HIDDEN_T[k];
  for (let ui = 0; ui < geo.units.length; ui++) {
    const u = geo.units[ui];
    let placed = 0;
    for (const c of u.cells) if (vals[c]) placed |= 1 << vals[c] - 1;
    const options = [];
    for (let v = 1; v <= geo.n; v++) {
      const bit = 1 << v - 1;
      if (placed & bit) continue;
      let pos = 0;
      u.cells.forEach((c, i) => {
        if (!vals[c] && cand[c] & bit) pos |= 1 << i;
      });
      const count = popcount(pos);
      if (count >= 2 && count <= k) options.push({
        v,
        pos
      });
    }
    if (options.length < k) continue;
    const step = eachCombo(options, k, combo => {
      let union = 0,
        keep = 0;
      for (const o of combo) {
        union |= o.pos;
        keep |= 1 << o.v - 1;
      }
      if (popcount(union) !== k) return null;
      const cells = u.cells.filter((_, i) => union & 1 << i);
      const elim = [];
      for (const c of cells) for (const v of maskValues(cand[c] & ~keep)) elim.push([c, v]);
      if (!elim.length) return null;
      const values = combo.map(o => o.v);
      return {
        t,
        place: null,
        elim,
        cells,
        units: [ui],
        text: "In " + unitName(geo, ui) + ", " + valueWords(values) + " can only go in " + alongLine(geo, ui, cells) + ", so those " + COUNT_WORDS[k] + " squares hold " + valueWords(values) + " and nothing else. Ruled out: " + elimWords(geo, elim) + "."
      };
    });
    if (step) return step;
  }
  return null;
}

// X-Wing (k = 2), Swordfish (k = 3) and Jellyfish (k = 4), on rows and on columns.
function findFish(geo, vals, cand, k) {
  const n = geo.n;
  const t = k === 2 ? "xWing" : k === 3 ? "swordfish" : "jellyfish";
  for (let v = 1; v <= n; v++) {
    const bit = 1 << v - 1;
    for (const base of ["row", "col"]) {
      const cellAt = (i, j) => base === "row" ? i * n + j : j * n + i;
      const lines = [];
      for (let i = 0; i < n; i++) {
        let mask = 0;
        for (let j = 0; j < n; j++) {
          const c = cellAt(i, j);
          if (!vals[c] && cand[c] & bit) mask |= 1 << j;
        }
        const count = popcount(mask);
        if (count >= 2 && count <= k) lines.push({
          i,
          mask
        });
      }
      if (lines.length < k) continue;
      const step = eachCombo(lines, k, combo => {
        let union = 0;
        for (const l of combo) union |= l.mask;
        if (popcount(union) !== k) return null;
        const chosen = new Set(combo.map(l => l.i));
        const crosses = [];
        for (let j = 0; j < n; j++) if (union & 1 << j) crosses.push(j);
        const elim = [];
        for (const j of crosses) {
          for (let i = 0; i < n; i++) {
            if (chosen.has(i)) continue;
            const c = cellAt(i, j);
            if (!vals[c] && cand[c] & bit) elim.push([c, v]);
          }
        }
        if (!elim.length) return null;
        const corners = [];
        for (const l of combo) for (const j of crosses) if (l.mask & 1 << j) corners.push(cellAt(l.i, j));
        const baseWord = base === "row" ? "rows" : "columns";
        const crossWord = base === "row" ? "columns" : "rows";
        const baseList = listWords(combo.map(l => String(l.i + 1)));
        const crossList = listWords(crosses.map(j => String(j + 1)));
        const unitsHit = combo.map(l => base === "row" ? l.i : n + l.i).concat(crosses.map(j => base === "row" ? n + j : j));
        return {
          t,
          place: null,
          elim,
          cells: corners,
          units: unitsHit,
          text: "In " + baseWord + " " + baseList + ", " + symbol(v) + " can only go in " + crossWord + " " + crossList + ". Each of those " + baseWord + " needs " + aSym(v) + ", so together they take the " + symbol(v) + " of every one of " + crossWord + " " + crossList + ", and " + symbol(v) + " is ruled out from the rest of those " + crossWord + ": " + cellList(geo, elim.map(e => e[0])) + "."
        };
      });
      if (step) return step;
    }
  }
  return null;
}

// XY-Wing: a pivot with candidates {a, b} sees one square with {a, c} and one
// with {b, c}. Whatever the pivot is, one of the two is c, so c is ruled out
// from every square that sees both.
function findXYWing(geo, vals, cand) {
  const {
    N2,
    sees,
    peers
  } = geo;
  for (let pivot = 0; pivot < N2; pivot++) {
    if (vals[pivot] || popcount(cand[pivot]) !== 2) continue;
    const pm = cand[pivot];
    const a = pm & -pm;
    const b = pm ^ a;
    const withA = [],
      withB = [];
    for (const p of peers[pivot]) {
      if (vals[p] || popcount(cand[p]) !== 2) continue;
      const m = cand[p];
      if (m & a && !(m & b)) withA.push(p);else if (m & b && !(m & a)) withB.push(p);
    }
    for (const pa of withA) {
      const z = cand[pa] & ~a;
      for (const pb of withB) {
        if ((cand[pb] & ~b) !== z) continue;
        const elim = [];
        const v = bitValue(z);
        for (let c = 0; c < N2; c++) {
          if (vals[c] || c === pa || c === pb || c === pivot || !(cand[c] & z)) continue;
          if (sees[pa * N2 + c] && sees[pb * N2 + c]) elim.push([c, v]);
        }
        if (!elim.length) continue;
        const av = bitValue(a),
          bv = bitValue(b);
        return {
          t: "xyWing",
          place: null,
          elim,
          cells: [pivot, pa, pb],
          units: [],
          text: cap(cellName(geo, pivot)) + " can only be " + symbol(av) + " or " + symbol(bv) + ". If it is " + symbol(av) + ", " + cellName(geo, pa) + " (" + symbol(av) + " or " + symbol(v) + ") must be " + symbol(v) + "; if it is " + symbol(bv) + ", " + cellName(geo, pb) + " (" + symbol(bv) + " or " + symbol(v) + ") must be " + symbol(v) + ". Either way one of those two is " + symbol(v) + ", so " + symbol(v) + " is ruled out from every square that sees both: " + cellList(geo, elim.map(e => e[0])) + "."
        };
      }
    }
  }
  return null;
}

// ---- shared pieces for the pattern techniques ----

// "row 3, column 4 (2 or 7)": a square with what it could still be.
function candName(geo, cand, c) {
  return cellName(geo, c) + " (" + valueWords(maskValues(cand[c]), "or") + ")";
}

// Units where a value has exactly two places: one of the two must be it.
function strongLinks(geo, vals, cand, bit) {
  const out = [];
  for (let ui = 0; ui < geo.units.length; ui++) {
    let a = -1,
      b = -1,
      k = 0;
    for (const c of geo.units[ui].cells) {
      if (vals[c] || !(cand[c] & bit)) continue;
      if (k === 0) a = c;else b = c;
      if (++k > 2) break;
    }
    if (k === 2) out.push({
      a,
      b,
      ui
    });
  }
  return out;
}

// The first unit two squares share (rows, then columns, boxes, diagonals).
function sharedUnit(geo, a, b) {
  for (const ui of geo.cellUnits[a]) if (geo.inUnit[ui][b]) return ui;
  return -1;
}

// Squares that still have the value and see every square in `ends`.
function seenByAll(geo, vals, cand, bit, ends, skip) {
  const {
    N2,
    sees
  } = geo;
  const v = bitValue(bit);
  const out = [];
  for (let c = 0; c < N2; c++) {
    if (vals[c] || !(cand[c] & bit) || skip && skip.indexOf(c) !== -1) continue;
    let ok = true;
    for (const e of ends) if (!sees[e * N2 + c]) {
      ok = false;
      break;
    }
    if (ok) out.push([c, v]);
  }
  return out;
}
const elimCells = elim => elim.map(e => e[0]);
const boxOf = (geo, c) => {
  for (const ui of geo.cellUnits[c]) if (geo.units[ui].kind === "box") return ui;
  return -1;
};

// XYZ-Wing: a pivot with {x, y, z} sees one square with {x, z} and one with
// {y, z}. Whichever the pivot is, one of the three is z.
function findXYZWing(geo, vals, cand) {
  const {
    N2,
    peers
  } = geo;
  for (let pivot = 0; pivot < N2; pivot++) {
    if (vals[pivot] || popcount(cand[pivot]) !== 3) continue;
    const pm = cand[pivot];
    const wings = peers[pivot].filter(p => !vals[p] && popcount(cand[p]) === 2 && (cand[p] & ~pm) === 0);
    for (let i = 0; i < wings.length; i++) {
      for (let j = i + 1; j < wings.length; j++) {
        const w1 = wings[i],
          w2 = wings[j];
        if (cand[w1] === cand[w2]) continue;
        const z = cand[w1] & cand[w2];
        const elim = seenByAll(geo, vals, cand, z, [pivot, w1, w2], [pivot, w1, w2]);
        if (!elim.length) continue;
        const zv = symbol(bitValue(z));
        return {
          t: "xyzWing",
          place: null,
          elim,
          cells: [pivot, w1, w2],
          units: [],
          text: cap(candName(geo, cand, pivot)) + " sees " + candName(geo, cand, w1) + " and " + candName(geo, cand, w2) + ". If it is " + zv + " it is the " + zv + "; if it is " + symbol(bitValue(cand[w1] & ~z)) + ", " + cellName(geo, w1) + " is " + zv + "; if it is " + symbol(bitValue(cand[w2] & ~z)) + ", " + cellName(geo, w2) + " is " + zv + ". One of the three is " + zv + ", so " + zv + " is ruled out from every square that sees all three: " + cellList(geo, elimCells(elim)) + "."
        };
      }
    }
  }
  return null;
}

// W-Wing: two squares that can only be x or y, joined by a unit where x has
// just two places, one seeing each square. They can't both be x, so one is y.
function findWWing(geo, vals, cand) {
  const {
    N2,
    sees
  } = geo;
  const bi = [];
  for (let c = 0; c < N2; c++) if (!vals[c] && popcount(cand[c]) === 2) bi.push(c);
  if (bi.length < 2) return null;
  const linksFor = {};
  for (let i = 0; i < bi.length; i++) {
    for (let j = i + 1; j < bi.length; j++) {
      const A = bi[i],
        B = bi[j];
      if (cand[A] !== cand[B] || sees[A * N2 + B]) continue;
      for (const x of maskValues(cand[A])) {
        const xb = 1 << x - 1;
        const yb = cand[A] ^ xb;
        const links = linksFor[x] || (linksFor[x] = strongLinks(geo, vals, cand, xb));
        for (const l of links) {
          if (l.a === A || l.a === B || l.b === A || l.b === B) continue;
          let P = -1,
            Q = -1;
          if (sees[l.a * N2 + A] && sees[l.b * N2 + B]) {
            P = l.a;
            Q = l.b;
          } else if (sees[l.b * N2 + A] && sees[l.a * N2 + B]) {
            P = l.b;
            Q = l.a;
          } else continue;
          const elim = seenByAll(geo, vals, cand, yb, [A, B], [A, B]);
          if (!elim.length) continue;
          const xs = symbol(x),
            ys = symbol(bitValue(yb));
          return {
            t: "wWing",
            place: null,
            elim,
            cells: [A, B, P, Q],
            units: [l.ui],
            text: cap(cellName(geo, A)) + " and " + cellName(geo, B) + " can both only be " + xs + " or " + ys + ". In " + unitName(geo, l.ui) + ", " + xs + " can only go in " + cellName(geo, P) + ", which sees the first, or " + cellName(geo, Q) + ", which sees the second. If both squares were " + xs + ", " + unitName(geo, l.ui) + " would have nowhere left for " + aSym(x) + ", so one of them is " + ys + ", and " + ys + " is ruled out from every square that sees both: " + cellList(geo, elimCells(elim)) + "."
          };
        }
      }
    }
  }
  return null;
}

// Skyscraper and 2-String Kite: two units each with the value in just two
// places, with one end of each seeing the other. Those two ends can't both be
// the value, so one of the far ends is.
function findTurbot(geo, vals, cand, kind) {
  const n = geo.n;
  if (kind === "kite" && !geo.boxes) return null;
  for (let v = 1; v <= n; v++) {
    const bit = 1 << v - 1;
    const links = strongLinks(geo, vals, cand, bit);
    const rows = links.filter(l => geo.units[l.ui].kind === "row");
    const cols = links.filter(l => geo.units[l.ui].kind === "col");
    const pairs = [];
    if (kind === "skyscraper") {
      for (const set of [rows, cols]) for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) pairs.push([set[i], set[j]]);
    } else {
      for (const r of rows) for (const c of cols) pairs.push([r, c]);
    }
    for (const [L1, L2] of pairs) {
      for (const [a1, b1] of [[L1.a, L1.b], [L1.b, L1.a]]) {
        for (const [a2, b2] of [[L2.a, L2.b], [L2.b, L2.a]]) {
          const four = [a1, b1, a2, b2];
          if (new Set(four).size < 4) continue;
          let joint;
          if (kind === "skyscraper") {
            const rowLinks = geo.units[L1.ui].kind === "row";
            const line = c => rowLinks ? c % n : Math.floor(c / n);
            if (line(a1) !== line(a2) || line(b1) === line(b2)) continue;
            joint = rowLinks ? n + a1 % n : Math.floor(a1 / n);
          } else {
            joint = boxOf(geo, a1);
            if (joint < 0 || joint !== boxOf(geo, a2)) continue;
          }
          const elim = seenByAll(geo, vals, cand, bit, [b1, b2], four);
          if (!elim.length) continue;
          const vs = symbol(v);
          const u1 = unitName(geo, L1.ui),
            u2 = unitName(geo, L2.ui);
          const opening = kind === "skyscraper" ? cap(u1.replace(/ \d+$/, "s")) + " " + (geo.units[L1.ui].index + 1) + " and " + (geo.units[L2.ui].index + 1) + " each have " + vs + " in only two places, and one place of each is in " + unitName(geo, joint) + ": " + cellName(geo, a1) + " and " + cellName(geo, a2) + "." : cap(u1) + " has " + vs + " only in " + alongLine(geo, L1.ui, [a1, b1]) + ", and " + u2 + " has it only in " + alongLine(geo, L2.ui, [a2, b2]) + ". " + cap(cellName(geo, a1)) + " and " + cellName(geo, a2) + " share " + unitName(geo, joint) + ".";
          return {
            t: kind,
            place: null,
            elim,
            cells: four,
            units: [L1.ui, L2.ui],
            text: opening + " Those two can't both be " + vs + ", so at least one of the other ends, " + cellName(geo, b1) + " and " + cellName(geo, b2) + ", is " + vs + ", and " + vs + " is ruled out from every square that sees both: " + cellList(geo, elimCells(elim)) + "."
          };
        }
      }
    }
  }
  return null;
}

// Empty Rectangle: a box's places for a value all lie on one row and one
// column of it (the box's value is on one line or the other), and a unit
// outside the box has the value in just two places.
function findEmptyRectangle(geo, vals, cand) {
  if (!geo.boxes) return null;
  const {
    n,
    br,
    bc
  } = geo;
  for (let v = 1; v <= n; v++) {
    const bit = 1 << v - 1;
    let links = null;
    for (let ui = 0; ui < geo.units.length; ui++) {
      const u = geo.units[ui];
      if (u.kind !== "box") continue;
      const pos = valueCells(geo, vals, cand, ui, bit);
      if (pos.length < 2) continue;
      const top = Math.floor(u.cells[0] / n),
        left = u.cells[0] % n;
      const rowOf = c => Math.floor(c / n),
        colOf = c => c % n;
      const inBoxRows = r => r >= top && r < top + br;
      const inBoxCols = c => c >= left && c < left + bc;
      for (let r = top; r < top + br; r++) {
        for (let c = left; c < left + bc; c++) {
          if (!pos.every(p => rowOf(p) === r || colOf(p) === c)) continue;
          if (pos.every(p => rowOf(p) === r) || pos.every(p => colOf(p) === c)) continue;
          if (!links) links = strongLinks(geo, vals, cand, bit);
          for (const l of links) {
            const kind = geo.units[l.ui].kind;
            if (kind !== "row" && kind !== "col") continue;
            for (const [A, B] of [[l.a, l.b], [l.b, l.a]]) {
              let T;
              if (kind === "col") {
                if (inBoxCols(colOf(A)) || rowOf(A) !== r || inBoxRows(rowOf(B))) continue;
                T = rowOf(B) * n + c;
              } else {
                if (inBoxRows(rowOf(A)) || colOf(A) !== c || inBoxCols(colOf(B))) continue;
                T = r * n + colOf(B);
              }
              if (vals[T] || !(cand[T] & bit)) continue;
              const vs = symbol(v);
              const box = unitName(geo, ui),
                rowW = "row " + (r + 1),
                colW = "column " + (c + 1);
              const hingeLine = kind === "col" ? rowW : colW,
                otherLine = kind === "col" ? colW : rowW;
              return {
                t: "emptyRectangle",
                place: null,
                elim: [[T, v]],
                cells: pos.concat([A, B]),
                units: [ui, l.ui],
                text: "In " + box + ", " + vs + " can only go in " + rowW + " or " + colW + ", so the box's " + vs + " is on one of those lines. In " + unitName(geo, l.ui) + ", " + vs + " can only go in " + cellName(geo, A) + " or " + cellName(geo, B) + ". If " + cellName(geo, T) + " were " + vs + ", " + cellName(geo, B) + " couldn't be, so " + cellName(geo, A) + " would be, which takes " + hingeLine + " away from the box's " + vs + " and puts it on " + otherLine + " as well. That's two " + vs + "s in " + otherLine + ", so " + cellName(geo, T) + " can't be " + vs + "."
              };
            }
          }
        }
      }
    }
  }
  return null;
}

// Finned and sashimi X-Wing (k = 2) and Swordfish (k = 3): a fish with a few
// extra places (fins) for the value. Either a fin is the value, or the fish
// holds; squares in the fish's cover lines that see every fin lose it both ways.
function findFinnedFish(geo, vals, cand, k) {
  if (!geo.boxes) return null;
  const n = geo.n;
  for (let v = 1; v <= n; v++) {
    const bit = 1 << v - 1;
    for (const base of ["row", "col"]) {
      const cellAt = (i, j) => base === "row" ? i * n + j : j * n + i;
      // Boxes are jw wide across the cover lines and iw deep across the base lines.
      const jw = base === "row" ? geo.bc : geo.br,
        iw = base === "row" ? geo.br : geo.bc;
      const lines = [];
      for (let i = 0; i < n; i++) {
        let mask = 0;
        for (let j = 0; j < n; j++) {
          const c = cellAt(i, j);
          if (!vals[c] && cand[c] & bit) mask |= 1 << j;
        }
        const count = popcount(mask);
        if (count >= 2 && count <= k + jw) lines.push({
          i,
          mask
        });
      }
      if (lines.length < k) continue;
      const step = eachCombo(lines, k, combo => {
        let union = 0;
        for (const l of combo) union |= l.mask;
        if (popcount(union) <= k) return null;
        const chosen = new Set(combo.map(l => l.i));
        // The fins all sit in one box: the cover takes every position outside its stack.
        for (let g = 0; g < n / jw; g++) {
          const group = (1 << jw) - 1 << g * jw;
          const outside = union & ~group;
          const need = k - popcount(outside);
          if (need < 0) continue;
          const inside = maskValues(union & group).map(x => x - 1);
          if (need > inside.length) continue;
          const step = eachCombo(inside, need, picked => {
            let cm = outside;
            for (const j of picked) cm |= 1 << j;
            if (popcount(cm) !== k || (union & ~cm) === 0) return null;
            const fins = [];
            let sashimi = false,
              band = -1;
            for (const l of combo) {
              const inCover = popcount(l.mask & cm);
              if (inCover === 0) return null;
              if (inCover === 1) sashimi = true;
              const extra = l.mask & ~cm;
              if (!extra) continue;
              const b = Math.floor(l.i / iw);
              if (band >= 0 && band !== b) return null;
              band = b;
              for (const j of maskValues(extra)) fins.push(cellAt(l.i, j - 1));
            }
            const cover = maskValues(cm).map(x => x - 1);
            const elim = [];
            for (const j of cover) {
              if (!(group & 1 << j)) continue;
              for (let i = band * iw; i < band * iw + iw; i++) {
                if (chosen.has(i)) continue;
                const c = cellAt(i, j);
                if (!vals[c] && cand[c] & bit) elim.push([c, v]);
              }
            }
            if (!elim.length) return null;
            return fishStep(geo, v, base, combo, cover, fins, sashimi, elim, cellAt, k);
          });
          if (step) return step;
        }
        return null;
      });
      if (step) return step;
    }
  }
  return null;
}
function fishStep(geo, v, base, combo, cover, fins, sashimi, elim, cellAt, k) {
  const n = geo.n;
  const body = [];
  for (const l of combo) for (const j of cover) if (l.mask & 1 << j) body.push(cellAt(l.i, j));
  const vs = symbol(v);
  const baseWord = base === "row" ? "rows" : "columns",
    crossWord = base === "row" ? "columns" : "rows";
  const baseList = listWords(combo.map(l => String(l.i + 1)));
  const crossList = listWords(cover.map(j => String(j + 1)));
  const one = fins.length === 1;
  const box = unitName(geo, boxOf(geo, fins[0]));
  return {
    t: (sashimi ? "sashimi" : "finned") + (k === 2 ? "XWing" : "Swordfish"),
    place: null,
    elim,
    cells: body.concat(fins),
    units: combo.map(l => base === "row" ? l.i : n + l.i).concat(cover.map(j => base === "row" ? n + j : j)),
    text: "In " + baseWord + " " + baseList + ", " + vs + " can only go in " + crossWord + " " + crossList + ", apart from " + (one ? "the fin at " + cellName(geo, fins[0]) : "the fins at " + cellList(geo, fins)) + " in " + box + ". If " + (one ? "the fin isn't " : "no fin is ") + vs + ", those " + baseWord + " take the " + vs + " of every one of " + crossWord + " " + crossList + "; if " + (one ? "the fin is" : "a fin is") + ", the rest of " + box + " can't be " + vs + ". Either way " + vs + " is ruled out from " + cellList(geo, elimCells(elim)) + ", in those " + crossWord + " and in " + box + "."
  };
}

// Simple colouring: the squares where a value has just two places in a unit
// link up, and colouring along the links splits them into two sets, one all
// the value and the other none of it.
function findColouring(geo, vals, cand, kind) {
  const {
    N2,
    sees,
    n
  } = geo;
  for (let v = 1; v <= n; v++) {
    const bit = 1 << v - 1;
    const links = strongLinks(geo, vals, cand, bit);
    if (links.length < 2) continue;
    const adj = new Map();
    for (const l of links) {
      if (!adj.has(l.a)) adj.set(l.a, []);
      if (!adj.has(l.b)) adj.set(l.b, []);
      adj.get(l.a).push(l.b);
      adj.get(l.b).push(l.a);
    }
    const colour = new Int8Array(N2).fill(-1);
    for (const start of adj.keys()) {
      if (colour[start] >= 0) continue;
      const sets = [[], []];
      let ok = true;
      colour[start] = 0;
      const queue = [start];
      while (queue.length) {
        const x = queue.shift();
        sets[colour[x]].push(x);
        for (const y of adj.get(x)) {
          if (colour[y] < 0) {
            colour[y] = 1 - colour[x];
            queue.push(y);
          } else if (colour[y] === colour[x]) ok = false;
        }
      }
      if (!ok || sets[0].length + sets[1].length < 4) continue;
      const vs = symbol(v);
      const houses = ["row", "column"].concat(geo.boxes ? ["box"] : [], geo.diagonal ? ["diagonal"] : []);
      const intro = "Where " + vs + " has only two places in a " + listWords(houses, "or") + ", one of the two is " + vs + " and the other isn't. Following those pairs from square to square splits these squares into two sets: set A, " + cellList(geo, sets[0]) + "; and set B, " + cellList(geo, sets[1]) + ". One set is all " + vs + "s and the other has none. ";
      const all = sets[0].concat(sets[1]);
      if (kind === "colourWrap") {
        for (let s = 0; s < 2; s++) {
          const set = sets[s];
          for (let i = 0; i < set.length; i++) {
            for (let j = i + 1; j < set.length; j++) {
              if (!sees[set[i] * N2 + set[j]]) continue;
              const elim = set.map(c => [c, v]);
              const name = s ? "B" : "A",
                other = s ? "A" : "B";
              return {
                t: kind,
                place: null,
                elim,
                cells: all,
                units: [sharedUnit(geo, set[i], set[j])],
                text: intro + cap(cellName(geo, set[i])) + " and " + cellName(geo, set[j]) + " are both in set " + name + " and share " + unitName(geo, sharedUnit(geo, set[i], set[j])) + ", so they can't both be " + vs + ". Set " + name + " isn't the " + vs + "s, set " + other + " is, and " + vs + " is ruled out from every square of set " + name + "."
              };
            }
          }
        }
      } else {
        const elim = [];
        for (let c = 0; c < N2; c++) {
          if (vals[c] || !(cand[c] & bit) || colour[c] >= 0) continue;
          if (sets[0].some(a => sees[a * N2 + c]) && sets[1].some(b => sees[b * N2 + c])) elim.push([c, v]);
        }
        if (!elim.length) continue;
        return {
          t: kind,
          place: null,
          elim,
          cells: all,
          units: [],
          text: intro + cap(cellList(geo, elimCells(elim))) + (elim.length === 1 ? " sees" : " each see") + " a square of both sets, so whichever set holds the " + vs + "s, " + (elim.length === 1 ? "it" : "they") + " can't be " + vs + "."
        };
      }
    }
  }
  return null;
}
const MAX_CHAIN_LINKS = 11;
const MAX_XY_CELLS = 12;

// Walks back through `prev` (state → previous state) to the start.
function chainPath(prev, state) {
  const out = [];
  for (let s = state; s >= 0; s = prev[s]) out.push(s);
  return out.reverse();
}

// X-Chain: one value, alternating "only two places" links (one of the pair is
// the value) and "sees" links (not both are). If the first square isn't the
// value the last one is, so every square that sees both ends loses it.
function findXChain(geo, vals, cand) {
  const {
    N2,
    n,
    peers
  } = geo;
  let best = null;
  for (let v = 1; v <= n; v++) {
    const bit = 1 << v - 1;
    const links = strongLinks(geo, vals, cand, bit);
    if (links.length < 2) continue;
    const strong = new Map();
    for (const l of links) {
      if (!strong.has(l.a)) strong.set(l.a, []);
      if (!strong.has(l.b)) strong.set(l.b, []);
      strong.get(l.a).push([l.b, l.ui]);
      strong.get(l.b).push([l.a, l.ui]);
    }
    // States: cell * 2 + 1 when the cell is the value (if the start isn't), cell * 2 when it isn't.
    const prev = new Int32Array(N2 * 2);
    const via = new Int32Array(N2 * 2);
    for (const s of strong.keys()) {
      prev.fill(-2);
      prev[s * 2] = -1;
      let frontier = [s * 2];
      let found = null;
      const limit = best ? Math.min(MAX_CHAIN_LINKS, best.len - 1) : MAX_CHAIN_LINKS;
      for (let d = 0; d < limit && frontier.length && !found; d++) {
        const next = [];
        for (const st of frontier) {
          const x = st >> 1;
          if ((st & 1) === 0) {
            for (const [y, ui] of strong.get(x) || []) {
              const ns = y * 2 + 1;
              if (prev[ns] !== -2) continue;
              prev[ns] = st;
              via[ns] = ui;
              next.push(ns);
              if (d + 1 < 3 || y === s) continue;
              const path = chainPath(prev, ns).map(q => q >> 1);
              if (new Set(path).size !== path.length) continue;
              const elim = seenByAll(geo, vals, cand, bit, [s, y], path);
              if (elim.length) {
                found = {
                  v,
                  len: d + 1,
                  end: ns,
                  elim,
                  prev: prev.slice(),
                  via: via.slice()
                };
                break;
              }
            }
          } else {
            for (const y of peers[x]) {
              if (vals[y] || !(cand[y] & bit)) continue;
              const ns = y * 2;
              if (prev[ns] !== -2) continue;
              prev[ns] = st;
              via[ns] = -1;
              next.push(ns);
            }
          }
          if (found) break;
        }
        frontier = next;
      }
      if (found && (!best || found.len < best.len)) best = found;
    }
  }
  if (!best) return null;
  const states = chainPath(best.prev, best.end);
  const cells = states.map(q => q >> 1);
  const vs = symbol(best.v);
  const parts = [];
  for (let i = 1; i < states.length; i++) {
    const c = cells[i];
    if (states[i] & 1) parts.push(cellName(geo, c) + " is (the only other place for " + vs + " in " + unitName(geo, best.via[states[i]]) + ")");else parts.push(cellName(geo, c) + " isn't (it shares " + unitName(geo, sharedUnit(geo, cells[i - 1], c)) + ")");
  }
  const s = cells[0],
    e = cells[cells.length - 1];
  return {
    t: "xChain",
    place: null,
    elim: best.elim,
    cells,
    units: [],
    text: "A chain of " + (cells.length - 1) + " links on " + vs + ". If " + cellName(geo, s) + " isn't " + vs + ", then " + parts.join(", so ") + ". So at least one of the two ends, " + cellName(geo, s) + " and " + cellName(geo, e) + ", is " + vs + ", and " + vs + " is ruled out from every square that sees both: " + cellList(geo, elimCells(best.elim)) + "."
  };
}

// XY-Chain: squares with two candidates each, every one seeing the next and
// sharing a value with it. If the first isn't a, the chain forces the last to
// be a, so every square that sees both ends loses a.
function findXYChain(geo, vals, cand) {
  const {
    N2,
    n,
    peers
  } = geo;
  const bi = new Uint8Array(N2);
  let count = 0;
  for (let c = 0; c < N2; c++) if (!vals[c] && popcount(cand[c]) === 2) {
    bi[c] = 1;
    count++;
  }
  if (count < 3) return null;
  // States: cell * n + (value - 1), the value the cell takes if the start isn't a.
  const prev = new Int32Array(N2 * n);
  let best = null;
  for (let s = 0; s < N2; s++) {
    if (!bi[s]) continue;
    for (const a of maskValues(cand[s])) {
      const abit = 1 << a - 1;
      prev.fill(-2);
      const st0 = s * n + bitValue(cand[s] ^ abit) - 1;
      prev[st0] = -1;
      let frontier = [st0];
      let found = null;
      const limit = best ? Math.min(MAX_XY_CELLS, best.len - 1) : MAX_XY_CELLS;
      for (let len = 1; len < limit && frontier.length && !found; len++) {
        const next = [];
        for (const st of frontier) {
          const x = Math.floor(st / n),
            on = 1 << st % n;
          for (const y of peers[x]) {
            if (!bi[y] || !(cand[y] & on)) continue;
            const yOn = cand[y] ^ on;
            const ns = y * n + bitValue(yOn) - 1;
            if (prev[ns] !== -2) continue;
            prev[ns] = st;
            next.push(ns);
            if (yOn !== abit || y === s || len + 1 < 3) continue;
            const path = chainPath(prev, ns).map(q => Math.floor(q / n));
            if (new Set(path).size !== path.length) continue;
            const elim = seenByAll(geo, vals, cand, abit, [s, y], path);
            if (elim.length) {
              found = {
                a,
                len: len + 1,
                cells: path,
                elim
              };
              break;
            }
          }
          if (found) break;
        }
        frontier = next;
      }
      if (found && (!best || found.len < best.len)) best = found;
    }
  }
  if (!best) return null;
  const {
    cells,
    a,
    elim
  } = best;
  const as = symbol(a);
  const parts = [];
  let on = cand[cells[0]] ^ 1 << a - 1;
  for (let i = 1; i < cells.length; i++) {
    on = cand[cells[i]] ^ on;
    parts.push(candName(geo, cand, cells[i]) + " is " + symbol(bitValue(on)));
  }
  const s = cells[0],
    e = cells[cells.length - 1];
  return {
    t: "xyChain",
    place: null,
    elim,
    cells,
    units: [],
    text: "A chain of " + cells.length + " squares that can each only be one of two numbers. If " + candName(geo, cand, s) + " isn't " + as + ", it is " + symbol(bitValue(cand[s] ^ 1 << a - 1)) + ", so " + parts.join(", so ") + ". So at least one of the two ends, " + cellName(geo, s) + " and " + cellName(geo, e) + ", is " + as + ", and " + as + " is ruled out from every square that sees both: " + cellList(geo, elimCells(elim)) + "."
  };
}

// Unique rectangles: four squares in two rows, two columns and two boxes
// (any rectangle when there are no boxes) that could all end up holding just
// a and b. Then the a's and b's could be swapped for a second solution, so in
// a puzzle known to have only one solution, that can't happen. With Diagonal
// on, no corner may lie on a diagonal (a swap would upset it).
function findUniqueRectangle(geo, vals, cand, type, ctx) {
  if (!ctx || !ctx.unique) return null;
  const {
    n,
    N2
  } = geo;
  const onDiag = c => geo.diagonal && (Math.floor(c / n) === c % n || Math.floor(c / n) + c % n === n - 1);
  // Every type has two corners in one row or column that can only be a or b,
  // so rectangles are built from those.
  for (let A = 0; A < N2; A++) {
    if (vals[A] || popcount(cand[A]) !== 2 || onDiag(A)) continue;
    const pair = cand[A];
    const rA = Math.floor(A / n),
      cA = A % n;
    for (let B = A + 1; B < N2; B++) {
      const rB = Math.floor(B / n),
        cB = B % n;
      if (rB !== rA && cB !== cA || vals[B] || cand[B] !== pair || onDiag(B)) continue;
      for (let k = 0; k < n; k++) {
        let r1, r2, c1, c2;
        if (rA === rB) {
          if (k === rA) continue;
          r1 = Math.min(rA, k);
          r2 = Math.max(rA, k);
          c1 = cA;
          c2 = cB;
        } else {
          if (k === cA) continue;
          c1 = Math.min(cA, k);
          c2 = Math.max(cA, k);
          r1 = rA;
          r2 = rB;
        }
        const q = [r1 * n + c1, r1 * n + c2, r2 * n + c1, r2 * n + c2];
        if (q.some(c => vals[c] || onDiag(c) || (cand[c] & pair) !== pair)) continue;
        if (geo.boxes && new Set(q.map(c => boxOf(geo, c))).size !== 2) continue;
        const where = "The four squares where rows " + (r1 + 1) + " and " + (r2 + 1) + " cross columns " + (c1 + 1) + " and " + (c2 + 1) + (geo.boxes ? " lie in just two boxes" : " form a rectangle");
        const [a, b] = maskValues(pair).map(symbol);
        const floor = q.filter(c => cand[c] === pair),
          roof = q.filter(c => cand[c] !== pair);
        const swap = "the " + a + "s and " + b + "s could be swapped around the rectangle for a second solution";
        if (type === 1 && floor.length === 3) {
          const x = roof[0];
          const elim = maskValues(pair).map(v => [x, v]);
          return {
            t: "ur1",
            place: null,
            elim,
            cells: q,
            units: [],
            text: where + ". Three of them can only be " + a + " or " + b + ". If " + cellName(geo, x) + " were " + a + " or " + b + " too, " + swap + ". This puzzle has only one solution, so " + cellName(geo, x) + " isn't " + a + " or " + b + "."
          };
        }
        if (floor.length !== 2) continue;
        const [R1, R2] = roof;
        if (type === 2) {
          const extra = cand[R1] & ~pair;
          if (popcount(extra) !== 1 || (cand[R2] & ~pair) !== extra) continue;
          const elim = seenByAll(geo, vals, cand, extra, [R1, R2], q);
          if (!elim.length) continue;
          const z = symbol(bitValue(extra));
          return {
            t: "ur2",
            place: null,
            elim,
            cells: q,
            units: [],
            text: where + ". " + cap(cellList(geo, floor)) + " can only be " + a + " or " + b + ", and " + cellList(geo, roof) + " can only be " + a + ", " + b + " or " + z + ". If neither of the last two were " + z + ", " + swap + ". This puzzle has only one solution, so one of them is " + z + ", and " + z + " is ruled out from every square that sees both: " + cellList(geo, elimCells(elim)) + "."
          };
        }
        if (type === 4) {
          for (const ui of geo.cellUnits[R1]) {
            if (!geo.inUnit[ui][R2]) continue;
            for (const x of maskValues(pair)) {
              const xb = 1 << x - 1;
              if (valueCells(geo, vals, cand, ui, xb).length !== 2) continue;
              const y = bitValue(pair ^ xb);
              const elim = [[R1, y], [R2, y]];
              return {
                t: "ur4",
                place: null,
                elim,
                cells: q,
                units: [ui],
                text: where + ". " + cap(cellList(geo, floor)) + " can only be " + a + " or " + b + ". In " + unitName(geo, ui) + ", " + symbol(x) + " can only go in the other two, " + cellList(geo, roof) + ", so one of them is " + symbol(x) + ". If the other were " + symbol(y) + ", " + swap + ". This puzzle has only one solution, so neither is " + symbol(y) + "."
              };
            }
          }
        }
      }
    }
  }
  return null;
}

// Bit sets over the squares, for the almost locked sets.
function peerBits(geo) {
  if (geo.peerBits) return geo.peerBits;
  const W = Math.ceil(geo.N2 / 32);
  const out = new Int32Array(geo.N2 * W);
  for (let c = 0; c < geo.N2; c++) for (const p of geo.peers[c]) out[c * W + (p >> 5)] |= 1 << (p & 31);
  geo.peerBits = out;
  geo.W = W;
  return out;
}

// ALS-XZ: two almost locked sets (N squares in one unit holding N + 1
// values). If every x in one sees every x in the other, at most one set has
// its x; the other is then locked and must hold its z. So one set holds a z,
// and any square seeing all their z's can't be z.
function findALSXZ(geo, vals, cand) {
  const {
    N2,
    n,
    units
  } = geo;
  const PB = peerBits(geo),
    W = geo.W;
  const maxSize = n <= 9 ? 4 : 3;
  const seen = new Set();
  const list = [];
  units.forEach((u, ui) => {
    const free = u.cells.filter(c => !vals[c]);
    for (let k = 1; k <= Math.min(maxSize, free.length - 1); k++) {
      eachCombo(free, k, combo => {
        let m = 0;
        for (const c of combo) m |= cand[c];
        if (popcount(m) !== k + 1) return null;
        const key = combo.join(",");
        if (seen.has(key)) return null;
        seen.add(key);
        const bits = new Int32Array(W);
        for (const c of combo) bits[c >> 5] |= 1 << (c & 31);
        // Per value: which squares hold it, and which squares see all of those.
        const has = {},
          see = {};
        for (const v of maskValues(m)) {
          const b = 1 << v - 1;
          const h = new Int32Array(W),
            s = new Int32Array(W).fill(-1);
          for (const c of combo) if (cand[c] & b) {
            h[c >> 5] |= 1 << (c & 31);
            for (let w = 0; w < W; w++) s[w] &= PB[c * W + w];
          }
          has[v] = h;
          see[v] = s;
        }
        list.push({
          cells: combo,
          mask: m,
          ui,
          bits,
          has,
          see
        });
        return null;
      });
    }
  });
  const within = (x, y) => {
    for (let w = 0; w < W; w++) if (x[w] & ~y[w]) return false;
    return true;
  };
  for (let i = 0; i < list.length; i++) {
    const A = list[i];
    for (let j = i + 1; j < list.length; j++) {
      const B = list[j];
      const common = A.mask & B.mask;
      if (popcount(common) < 2) continue;
      let overlap = false;
      for (let w = 0; w < W; w++) if (A.bits[w] & B.bits[w]) {
        overlap = true;
        break;
      }
      if (overlap) continue;
      const vs = maskValues(common);
      for (const x of vs) {
        if (!within(A.has[x], B.see[x])) continue;
        for (const z of vs) {
          if (z === x) continue;
          const zb = 1 << z - 1;
          const elim = [];
          for (let c = 0; c < N2; c++) {
            if (vals[c] || !(cand[c] & zb)) continue;
            const w = c >> 5,
              b = 1 << (c & 31);
            if ((A.bits[w] | B.bits[w]) & b) continue;
            if (A.see[z][w] & b && B.see[z][w] & b) elim.push([c, z]);
          }
          if (!elim.length) continue;
          const setWords = S => {
            const kind = units[S.ui].kind;
            return cellList(geo, S.cells) + (S.cells.length > 1 && (kind === "box" || kind === "diag") ? " in " + unitName(geo, S.ui) : "") + " (" + valueWords(maskValues(S.mask), "or") + ")";
          };
          const xs = symbol(x),
            zs = symbol(z);
          return {
            t: "alsXZ",
            place: null,
            elim,
            cells: A.cells.concat(B.cells),
            units: [A, B].filter(S => S.cells.length > 1).map(S => S.ui),
            text: "Two almost locked sets, each with one more possible number than squares: " + setWords(A) + ", and " + setWords(B) + ". Every square that could be " + xs + " in one set sees every one in the other, so at most one set has its " + xs + ". The other set then has exactly as many numbers as squares, so it must use all of them, " + zs + " included. So one of the sets has " + aSym(z) + ", and " + zs + " is ruled out from every square that sees all their possible " + zs + "s: " + cellList(geo, elimCells(elim)) + "."
          };
        }
      }
    }
  }
  return null;
}

// Easiest first. The unique rectangles only run when a search has already
// shown the puzzle has exactly one solution (ctx.unique).
const FINDERS = [findNakedSingle, findHiddenSingle, findPointing, findBoxLine, (g, v, c) => findNakedSubset(g, v, c, 2), (g, v, c) => findHiddenSubset(g, v, c, 2), (g, v, c) => findNakedSubset(g, v, c, 3), (g, v, c) => findHiddenSubset(g, v, c, 3), (g, v, c) => findNakedSubset(g, v, c, 4), (g, v, c) => findHiddenSubset(g, v, c, 4), (g, v, c) => findFish(g, v, c, 2), (g, v, c) => findTurbot(g, v, c, "skyscraper"), (g, v, c) => findTurbot(g, v, c, "kite"), findXYWing, findXYZWing, findWWing, (g, v, c) => findFish(g, v, c, 3), findEmptyRectangle, (g, v, c) => findFish(g, v, c, 4), (g, v, c) => findFinnedFish(g, v, c, 2), (g, v, c) => findFinnedFish(g, v, c, 3), (g, v, c) => findColouring(g, v, c, "colourWrap"), (g, v, c) => findColouring(g, v, c, "colourTrap"), findXChain, findXYChain, (g, v, c, x) => findUniqueRectangle(g, v, c, 1, x), (g, v, c, x) => findUniqueRectangle(g, v, c, 2, x), (g, v, c, x) => findUniqueRectangle(g, v, c, 4, x), findALSXZ];

// A cell with no candidate left, or a unit with nowhere left for a value.
function findContradiction(geo, vals, cand) {
  for (let c = 0; c < geo.N2; c++) if (!vals[c] && !cand[c]) return {
    kind: "cell",
    cell: c
  };
  for (let ui = 0; ui < geo.units.length; ui++) {
    const u = geo.units[ui];
    let placed = 0,
      possible = 0;
    for (const c of u.cells) {
      if (vals[c]) placed |= 1 << vals[c] - 1;else possible |= cand[c];
    }
    const missing = geo.ALL & ~placed & ~possible;
    if (missing) return {
      kind: "unit",
      unit: ui,
      value: bitValue(missing & -missing)
    };
  }
  return null;
}
function contradictionStep(geo, vals, contra, stepsSoFar) {
  if (contra.kind === "cell") {
    const c = contra.cell;
    let seen = 0;
    for (const p of geo.peers[c]) if (vals[p]) seen |= 1 << vals[p] - 1;
    const plain = seen === geo.ALL;
    return {
      t: "contradiction",
      place: null,
      elim: [],
      cells: [c],
      units: geo.cellUnits[c].slice(),
      text: cap(cellName(geo, c)) + " has no number left that can go there" + (plain ? ": every number already appears in its " + houseWords(geo, c) + "." : stepsSoFar ? " after the steps before it." : ".")
    };
  }
  return {
    t: "contradiction",
    place: null,
    elim: [],
    cells: [],
    units: [contra.unit],
    text: cap(unitName(geo, contra.unit)) + " has nowhere left for " + aSym(contra.value) + "."
  };
}

// Runs the techniques to a finish, a dead end or a contradiction.
// status: "solved", "stuck" or "contradiction". o.unique: the puzzle is known
// to have exactly one solution, which lets the unique rectangles run.
function solveLogic(geo, grid, o = {}) {
  const ctx = {
    unique: !!o.unique
  };
  const vals = Int8Array.from(grid);
  const cand = initialCandidates(geo, vals);
  const steps = [];
  let hardest = 0;
  let last = 0;
  const total = geo.N2;
  for (;;) {
    const contra = findContradiction(geo, vals, cand);
    if (contra) return {
      status: "contradiction",
      contra: contradictionStep(geo, vals, contra, steps.length),
      steps,
      vals,
      cand,
      hardest
    };
    let filled = 0;
    for (let c = 0; c < total; c++) if (vals[c]) filled++;
    if (filled === total) return {
      status: "solved",
      steps,
      vals,
      cand,
      hardest
    };
    if (o.onProgress) {
      const now = Date.now();
      if (now - last >= 100) {
        last = now;
        o.onProgress({
          phase: "logic",
          fraction: filled / total
        });
      }
    }
    let step = null;
    for (const find of FINDERS) {
      step = find(geo, vals, cand, ctx);
      if (step) break;
    }
    if (!step) return {
      status: "stuck",
      steps,
      vals,
      cand,
      hardest
    };
    applyStep(geo, vals, cand, step);
    steps.push(step);
    hardest = Math.max(hardest, TECHNIQUES[step.t].level);
  }
}

// ---------------------------------------------------------------------
// the full search
// ---------------------------------------------------------------------

// Finds up to `limit` solutions of the givens. complete: false when the work
// budget or the clock ran out first, so fewer solutions than exist may be listed.
function searchSolutions(geo, grid, o = {}) {
  const {
    N2,
    ALL,
    peers,
    units
  } = geo;
  const limit = o.limit || 2;
  const budget = o.budget || WORK_BUDGET;
  const deadline = Date.now() + (o.timeCapMs || TIME_CAP_MS);
  const onProgress = o.onProgress || null;
  const unitCells = units.map(u => Int32Array.from(u.cells));
  const peerCells = peers.map(p => Int32Array.from(p));
  const queue = new Int32Array(N2 + 1);
  let qlen = 0;
  let work = 0,
    nodes = 0,
    capped = false,
    lastReport = 0;
  const solutions = [];
  const assign = (vals, cand, c, v) => {
    const bit = 1 << v - 1;
    vals[c] = v;
    cand[c] = 0;
    const ps = peerCells[c];
    work += ps.length;
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      if (vals[p]) {
        if (vals[p] === v) return false;
        continue;
      }
      let m = cand[p];
      if (m & bit) {
        m ^= bit;
        cand[p] = m;
        if (m === 0) return false;
        if ((m & m - 1) === 0) queue[qlen++] = p;
      }
    }
    return true;
  };
  const drain = (vals, cand) => {
    while (qlen) {
      const p = queue[--qlen];
      if (vals[p]) continue;
      const m = cand[p];
      if (m === 0) return false;
      if (m & m - 1) continue;
      if (!assign(vals, cand, p, bitValue(m))) return false;
    }
    return true;
  };

  // Naked singles (through the queue) and hidden singles, to a fixed point.
  const propagate = (vals, cand) => {
    if (!drain(vals, cand)) {
      qlen = 0;
      return false;
    }
    for (;;) {
      let changed = false;
      for (let ui = 0; ui < unitCells.length; ui++) {
        const cells = unitCells[ui];
        let once = 0,
          twice = 0,
          placed = 0;
        for (let i = 0; i < cells.length; i++) {
          const c = cells[i];
          const v = vals[c];
          if (v) placed |= 1 << v - 1;else {
            const m = cand[c];
            twice |= once & m;
            once |= m;
          }
        }
        work += cells.length;
        if ((once | placed) !== ALL) {
          qlen = 0;
          return false;
        }
        let hidden = once & ~twice & ~placed;
        while (hidden) {
          const b = hidden & -hidden;
          hidden ^= b;
          const bv = bitValue(b);
          let target = -1,
            done = false;
          for (let i = 0; i < cells.length; i++) {
            const c = cells[i];
            if (vals[c]) {
              if (vals[c] === bv) {
                done = true;
                break;
              }
            } else if (cand[c] & b) {
              target = c;
              break;
            }
          }
          if (done) continue;
          if (target < 0 || !assign(vals, cand, target, bv) || !drain(vals, cand)) {
            qlen = 0;
            return false;
          }
          changed = true;
        }
      }
      if (!changed) return true;
    }
  };
  const dfs = (vals, cand) => {
    nodes++;
    if (work > budget) {
      capped = true;
      return;
    }
    if ((nodes & 255) === 0) {
      const now = Date.now();
      if (now > deadline) {
        capped = true;
        return;
      }
      if (onProgress && now - lastReport >= 100) {
        lastReport = now;
        onProgress({
          phase: "search",
          fraction: Math.min(1, work / budget),
          nodes,
          found: solutions.length
        });
      }
    }
    let best = -1,
      bestCount = 99;
    for (let c = 0; c < N2; c++) {
      if (vals[c]) continue;
      const k = popcount(cand[c]);
      if (k < bestCount) {
        bestCount = k;
        best = c;
        if (k === 2) break;
      }
    }
    if (best < 0) {
      solutions.push(Array.from(vals));
      return;
    }
    let m = cand[best];
    while (m) {
      const b = m & -m;
      m ^= b;
      const v2 = vals.slice();
      const c2 = cand.slice();
      qlen = 0;
      if (assign(v2, c2, best, bitValue(b)) && propagate(v2, c2)) {
        dfs(v2, c2);
        if (solutions.length >= limit || capped) return;
      }
    }
  };
  const vals = Int8Array.from(grid);
  let ok = true;
  for (let c = 0; c < N2 && ok; c++) {
    if (!vals[c]) continue;
    for (const p of peers[c]) if (vals[p] === vals[c]) {
      ok = false;
      break;
    }
  }
  const cand = ok ? initialCandidates(geo, vals) : null;
  if (ok) {
    qlen = 0;
    for (let c = 0; c < N2; c++) {
      if (vals[c]) continue;
      if (!cand[c]) {
        ok = false;
        break;
      }
      if ((cand[c] & cand[c] - 1) === 0) queue[qlen++] = c;
    }
  }
  if (ok && propagate(vals, cand)) dfs(vals, cand);
  return {
    solutions,
    count: solutions.length,
    complete: !capped,
    work,
    nodes
  };
}

// ---------------------------------------------------------------------
// one solve: the logic, then the search, then a report
// ---------------------------------------------------------------------

function isValidSolution(geo, grid, sol) {
  if (!sol || sol.length !== geo.N2) return false;
  for (let c = 0; c < geo.N2; c++) {
    if (!(sol[c] >= 1 && sol[c] <= geo.n)) return false;
    if (grid[c] && grid[c] !== sol[c]) return false;
  }
  for (const u of geo.units) {
    let seen = 0;
    for (const c of u.cells) seen |= 1 << sol[c] - 1;
    if (seen !== geo.ALL) return false;
  }
  return true;
}
function readGrid(n, grid) {
  if (!validSize(n) || !grid || grid.length !== n * n) return null;
  const out = new Array(n * n);
  for (let i = 0; i < n * n; i++) {
    const v = Number(grid[i]) || 0;
    if (!Number.isInteger(v) || v < 0 || v > n) return null;
    out[i] = v;
  }
  return out;
}

// job: { n, diagonal, grid } with 0 for empty. options: budget, mainThread,
// timeCapMs, onProgress({ phase, fraction }). Returns a plain object (it
// crosses from the worker). status:
//   "solved"   one solution, shown in `solution`; unique is true when proven
//              (null when the budget ran out before a second one was ruled out)
//   "multiple" at least two solutions, in `solution` and `solution2`
//   "none"     no solution, with `reason`
//   "open"     the budget ran out before any solution was found
//   "invalid"  the givens clash (`conflicts`) or the input is malformed
function solveJob(job, o = {}) {
  const t0 = Date.now();
  const n = Number(job && job.n);
  const grid = readGrid(n, job && job.grid);
  const budget = o.budget || (o.mainThread ? MAIN_THREAD_BUDGET : WORK_BUDGET);
  const base = {
    n,
    diagonal: !!(job && job.diagonal),
    budget,
    steps: [],
    work: 0,
    nodes: 0,
    ms: 0
  };
  if (!grid) return {
    ...base,
    status: "invalid",
    reason: "That isn't a grid this tool can read.",
    conflicts: []
  };
  const geo = geometry(n, !!job.diagonal);
  const conflicts = findConflicts(geo, grid);
  if (conflicts.length) return {
    ...base,
    status: "invalid",
    conflicts,
    reason: conflictText(geo, conflicts[0]) + "."
  };
  const givens = grid.filter(v => v).length;

  // The search runs first: when it proves the solution is unique, the logic
  // may use the unique rectangles, which are only sound then.
  const search = searchSolutions(geo, grid, {
    limit: 2,
    budget,
    timeCapMs: o.timeCapMs || (o.mainThread ? MAIN_THREAD_TIME_CAP_MS : TIME_CAP_MS),
    onProgress: o.onProgress
  });
  const logic = solveLogic(geo, grid, {
    onProgress: o.onProgress,
    unique: search.complete && search.count === 1
  });
  const steps = logic.steps.slice();
  const logicSteps = steps.length;
  const out = {
    ...base,
    givens,
    logicSteps,
    work: search.work,
    nodes: search.nodes,
    logicStatus: logic.status,
    hardest: logic.hardest,
    hardestName: null,
    level: 0,
    difficulty: null,
    solution: null,
    solution2: null,
    unique: null,
    guessed: false,
    reason: null
  };
  for (const s of steps) if (TECHNIQUES[s.t].level === logic.hardest) {
    out.hardestName = TECHNIQUES[s.t].name;
    break;
  }
  if (logic.status === "solved") {
    // Every logic step is forced, so a finished logic solve is the only solution.
    out.status = "solved";
    out.solution = Array.from(logic.vals);
    out.unique = true;
    out.level = logic.hardest;
    out.difficulty = LEVEL_NAMES[logic.hardest];
    // The search must agree; if it ever doesn't, trust the search.
    if (search.complete && (search.count !== 1 || search.solutions[0].join() !== out.solution.join())) {
      out.logicMismatch = true;
      if (search.count === 0) {
        out.status = "none";
        out.solution = null;
        out.reason = "No solution.";
      } else {
        out.solution = search.solutions[0];
        if (search.count > 1) {
          out.status = "multiple";
          out.solution2 = search.solutions[1];
          out.unique = false;
        }
      }
    }
  } else if (search.count === 0) {
    out.status = search.complete || logic.status === "contradiction" ? "none" : "open";
    if (logic.status === "contradiction") {
      steps.push(logic.contra);
      out.reason = logicSteps ? "After " + logicSteps + " logical " + (logicSteps === 1 ? "step" : "steps") + ", " + logic.contra.text.charAt(0).toLowerCase() + logic.contra.text.slice(1) : logic.contra.text;
    } else if (out.status === "none") {
      out.reason = logicSteps ? "Logic made " + logicSteps + " " + (logicSteps === 1 ? "step" : "steps") + " and then got stuck, and a full search of every possibility found no way to finish the grid." : "No single square or number is forced, and a full search of every possibility found no way to finish the grid.";
    }
  } else {
    out.guessed = true;
    out.level = GUESS_LEVEL;
    out.difficulty = LEVEL_NAMES[GUESS_LEVEL];
    out.solution = search.solutions[0];
    if (search.count > 1) {
      out.status = "multiple";
      out.solution2 = search.solutions[1];
      out.unique = false;
    } else {
      out.status = "solved";
      out.unique = search.complete ? true : null;
    }
    // The search finishes what the logic couldn't.
    const fill = [];
    for (let c = 0; c < geo.N2; c++) if (!logic.vals[c]) fill.push([c, out.solution[c]]);
    steps.push({
      t: "search",
      place: null,
      fill,
      elim: [],
      cells: fill.map(f => f[0]),
      units: [],
      text: "No technique here finds another step, so a search tried the possibilities and filled in the remaining " + fill.length + (fill.length === 1 ? " square." : " squares.") + (out.status === "multiple" ? " This is one of several solutions." : "")
    });
  }
  if (out.solution && !isValidSolution(geo, grid, out.solution)) {
    out.status = "error";
    out.reason = "The solver produced an invalid grid. Please report this puzzle.";
  }
  out.steps = steps;
  out.ms = Date.now() - t0;
  return out;
}

// ---------------------------------------------------------------------
// share links: one character per square
// ---------------------------------------------------------------------

function encodeGrid(grid) {
  return grid.map(v => v ? symbol(v) : ".").join("");
}
function decodeGrid(text, n) {
  if (typeof text !== "string" || text.length !== n * n) return null;
  const out = new Array(n * n);
  for (let i = 0; i < text.length; i++) {
    const v = parseSymbol(text[i], n);
    if (v < 0) return null;
    out[i] = v;
  }
  return out;
}

// { n, g, d } → { n, diagonal, grid }, or null for a link this tool can't use.
function decodeShared(state) {
  if (!state || typeof state !== "object") return null;
  const n = state.n;
  if (!validSize(n)) return null;
  if (state.d !== undefined && state.d !== 0 && state.d !== 1) return null;
  const grid = decodeGrid(state.g, n);
  if (!grid) return null;
  return {
    n,
    diagonal: state.d === 1,
    grid
  };
}
function shareState(n, diagonal, grid) {
  return {
    n,
    g: encodeGrid(grid),
    ...(diagonal ? {
      d: 1
    } : null)
  };
}

// ---------------------------------------------------------------------
// ui
// ---------------------------------------------------------------------

// Phones and touch screens get a number pad under the board.
const PAD_QUERY = "(max-width: 560px), (pointer: coarse)";
const ZOOM_MIN = 16;
const ZOOM_MAX = 56;
const ZOOM_STEP = 6;
// Big grids get + Fit − buttons, for phones.
const ZOOM_FROM = 12;
const PHASE_TEXT = {
  logic: "Working through the logic",
  search: "Searching"
};
const ARROWS = {
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0]
};

// Number pad columns: whichever of 3, 4 or 5 leaves the last row fullest.
function padColumns(n) {
  if (n <= 5) return n;
  let best = 3,
    bestGap = 99;
  for (const k of [3, 4, 5]) {
    const gap = (k - n % k) % k;
    if (gap < bestGap || gap === bestGap && k > best) {
      best = k;
      bestGap = gap;
    }
  }
  return best;
}
function emptyGrids() {
  const out = {};
  for (let n = MIN_SIZE; n <= MAX_SIZE; n++) out[n] = new Array(n * n).fill(0);
  return out;
}
function useMedia(query) {
  const get = () => {
    try {
      return window.matchMedia(query).matches;
    } catch (e) {
      return false;
    }
  };
  const [on, setOn] = useState(get);
  useEffect(() => {
    let mq;
    try {
      mq = window.matchMedia(query);
    } catch (e) {
      return undefined;
    }
    const sync = () => setOn(mq.matches);
    sync();
    if (mq.addEventListener) mq.addEventListener("change", sync);else mq.addListener(sync);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener("change", sync);else mq.removeListener(sync);
    };
  }, [query]);
  return on;
}
const plural = (k, word, many) => k + " " + (k === 1 ? word : many || word + "s");

// The words under the board for a finished solve.
function resultMessage(r) {
  const N2 = r.n * r.n;
  if (r.status === "error" || r.status === "invalid") return {
    kind: "error",
    text: r.reason
  };
  // The reason itself goes in the popup, so the line under the board stays short.
  if (r.status === "none") return {
    kind: "error",
    text: "No solution."
  };
  if (r.status === "open") {
    return {
      kind: "warn",
      text: "No solution found within the work budget, and none ruled out either. Keep Searching gives it twice as much work."
    };
  }
  if (r.status === "multiple") {
    return {
      kind: "warn",
      text: "This puzzle has more than one solution. Showing one; Solution 2 shows another, with the squares that differ outlined." + (r.logicSteps ? " Logic got " + plural(r.logicSteps, "step") + " in before a guess was needed." : "") + (r.n === 9 && r.givens < 17 ? " A 9×9 sudoku needs at least 17 givens to have only one solution." : "")
    };
  }
  if (r.givens === N2) return {
    kind: "success",
    text: "The grid is already complete, and every row, column and box checks out."
  };
  const hardest = r.level >= 2 && r.level < GUESS_LEVEL && r.hardestName ? " (hardest step: " + r.hardestName + ")" : r.level === 1 ? " (singles only)" : "";
  if (!r.guessed) {
    return {
      kind: "success",
      text: "Solved by logic in " + plural(r.logicSteps, "step") + ". It is the only solution. Difficulty: " + r.difficulty + hardest + "."
    };
  }
  return {
    kind: r.unique === null ? "warn" : "success",
    text: "Solved, using a guess after " + plural(r.logicSteps, "logical step") + ". " + (r.unique ? "It is the only solution." : "The search ran out of work before it could rule out a second solution.") + " Difficulty: Needs guessing."
  };
}
function SudokuSolverTool() {
  // Follows the page theme: the accent maths in the kit is read at render.
  const theme = Kit.useTheme();
  const {
    colors,
    fonts,
    btn
  } = Kit;
  const [n, setN] = useState(DEFAULT_SIZE);
  const [diagonal, setDiagonal] = useState(false);
  const [grids, setGrids] = useState(emptyGrids);
  // Squares filled in by Hint rather than typed, shown in the accent.
  const [hinted, setHinted] = useState(() => new Set());
  const [selected, setSelected] = useState(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [zoom, setZoom] = useState(null);
  // The last finished job: { key, result, revealed }. Hint runs the same
  // job without revealing the answer; Solve reveals it.
  const [solved, setSolved] = useState(null);
  const [busy, setBusy] = useState(null);
  const [progress, setProgress] = useState(null);
  const [cancelled, setCancelled] = useState(false);
  const [showSteps, setShowSteps] = useState(false);
  const [view, setView] = useState(0);
  const [hint, setHint] = useState(null);
  // The reason a puzzle can't be solved at all, shown in a popup over the page.
  const [impossible, setImpossible] = useState(null);
  const touchPad = useMedia(PAD_QUERY);
  const workerRef = useRef(null);
  const jobRef = useRef(0);
  const boardRef = useRef(null);
  const fitRef = useRef(null);
  const grid = grids[n];
  const N2 = n * n;
  const geo = geometry(n, diagonal);
  const {
    br,
    bc
  } = geo;
  const key = n + "|" + (diagonal ? 1 : 0) + "|" + encodeGrid(grid);
  const conflicts = useMemo(() => findConflicts(geo, grid), [geo, grid]);
  const conflictCells = useMemo(() => {
    const s = new Set();
    for (const k of conflicts) for (const c of k.cells) s.add(c);
    return s;
  }, [conflicts]);
  const stopWorker = () => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
  };

  // Any edit stops a search in progress and closes the replay.
  const busyRef = useRef(null);
  busyRef.current = busy;
  useEffect(() => {
    jobRef.current++;
    // An idle worker is kept: it has already loaded the solver.
    if (busyRef.current) stopWorker();
    setBusy(null);
    setProgress(null);
    setCancelled(false);
    setShowSteps(false);
    setView(0);
    // Editing the puzzle answers the popup, so it goes.
    setImpossible(null);
  }, [key]);
  useEffect(() => () => {
    jobRef.current++;
    stopWorker();
  }, []);
  // Start the worker early, so the first Solve doesn't wait for it to load.
  useEffect(() => {
    const id = setTimeout(() => {
      if (workerRef.current || typeof Worker === "undefined") return;
      try {
        workerRef.current = new Worker("sudoku-worker.js");
      } catch (err) {
        workerRef.current = null;
      }
    }, 400);
    return () => clearTimeout(id);
  }, []);
  Kit.useSharedLoad(state => {
    const s = decodeShared(state);
    if (!s) return false;
    setN(s.n);
    setDiagonal(s.diagonal);
    setGrids(prev => ({
      ...prev,
      [s.n]: s.grid
    }));
    return true;
  });
  const setGrid = next => setGrids(prev => ({
    ...prev,
    [n]: typeof next === "function" ? next(prev[n]) : next
  }));
  const setCell = (c, v) => {
    if (c === null || c < 0 || c >= N2) return;
    setGrid(prev => {
      if (prev[c] === v) return prev;
      const out = prev.slice();
      out[c] = v;
      return out;
    });
    setHinted(prev => {
      if (!prev.has(c)) return prev;
      const s = new Set(prev);
      s.delete(c);
      return s;
    });
  };
  const focusCell = c => {
    setSelected(c);
    const el = boardRef.current && boardRef.current.querySelector('[data-idx="' + c + '"]');
    if (el && document.activeElement !== el) el.focus();
  };

  // ---- solving: in a worker when the browser allows it ----
  const current = solved && solved.key === key ? solved : null;
  const applyHint = (r, input) => {
    if (r.status === "invalid" || r.status === "error") {
      setHint({
        key: input.key,
        kind: "error",
        text: r.reason
      });
      return;
    }
    if (r.status === "none") {
      setHint({
        key: input.key,
        kind: "error",
        text: "No hint: this puzzle has no solution."
      });
      return;
    }
    if (r.status === "open") {
      setHint({
        key: input.key,
        kind: "warn",
        text: "No hint yet: the search ran out of work before it could check this puzzle has a solution."
      });
      return;
    }
    if (input.grid.every(v => v)) {
      setHint({
        key: input.key,
        kind: "success",
        text: "The grid is already complete."
      });
      return;
    }
    const idx = r.steps.findIndex(s => s.place);
    if (idx < 0) {
      setHint({
        key: input.key,
        kind: "warn",
        text: "No technique here can place a number, so this puzzle needs a guess from here" + (r.status === "multiple" ? ", and it has more than one solution." : ". Solve finishes it with a search.")
      });
      return;
    }
    const step = r.steps[idx];
    const prior = r.steps.slice(0, idx);
    const [c, v] = step.place;
    const next = input.grid.slice();
    next[c] = v;
    const names = Array.from(new Set(prior.map(s => TECHNIQUES[s.t].name)));
    setGrids(prev => ({
      ...prev,
      [input.n]: next
    }));
    setHinted(prev => new Set(prev).add(c));
    setSelected(c);
    setHint({
      key: input.n + "|" + (input.diagonal ? 1 : 0) + "|" + encodeGrid(next),
      kind: "success",
      step,
      text: step.text + (prior.length ? " This builds on " + plural(prior.length, "earlier step") + " that only rule out candidates (" + listWords(names) + "); Solve and Show Steps walk through them." : "")
    });
  };
  const finish = (id, input, purpose, result) => {
    if (jobRef.current !== id) return;
    setBusy(null);
    setProgress(null);
    setSolved({
      key: input.key,
      result,
      revealed: purpose === "solve"
    });
    // Proved there is no way to fill the grid: say so in a popup, with the reason.
    if (result.status === "none" && result.reason) setImpossible(result.reason);
    if (purpose === "hint") applyHint(result, input);
  };

  // Without a worker the search shares the page's thread, so it gets a
  // smaller budget and a short clock.
  const solveHere = (id, input, purpose, budget) => {
    setTimeout(() => {
      if (jobRef.current !== id) return;
      let r;
      try {
        r = solveJob(input, {
          mainThread: true,
          budget: Math.round(budget * MAIN_THREAD_BUDGET / WORK_BUDGET)
        });
      } catch (err) {
        r = {
          n: input.n,
          status: "error",
          reason: "Something went wrong while solving: " + String(err && err.message ? err.message : err),
          steps: []
        };
      }
      finish(id, input, purpose, r);
    }, 30);
  };
  const startJob = (purpose, budget = WORK_BUDGET) => {
    const input = {
      key,
      n,
      diagonal,
      grid: grid.slice()
    };
    const id = ++jobRef.current;
    setBusy(purpose);
    setCancelled(false);
    setProgress(null);
    setShowSteps(false);
    let worker = workerRef.current;
    if (!worker && typeof Worker !== "undefined") {
      try {
        worker = workerRef.current = new Worker("sudoku-worker.js");
      } catch (err) {
        worker = null;
      }
    }
    if (!worker) {
      solveHere(id, input, purpose, budget);
      return;
    }
    worker.onmessage = e => {
      const d = e.data;
      if (!d || d.id !== jobRef.current) return;
      if (d.progress) {
        setProgress(d.progress);
        return;
      }
      finish(d.id, input, purpose, d.error ? {
        n,
        status: "error",
        reason: "Something went wrong while solving: " + d.error,
        steps: []
      } : d.result);
    };
    worker.onerror = e => {
      if (e && e.preventDefault) e.preventDefault();
      stopWorker();
      if (jobRef.current === id) solveHere(id, input, purpose, budget);
    };
    worker.postMessage({
      id,
      job: {
        n: input.n,
        diagonal: input.diagonal,
        grid: input.grid
      },
      budget
    });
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
  const clashText = () => "Fix the clash first: " + conflictText(geo, conflicts[0]) + ".";
  // The same clash, written out as the reason nothing can be filled in.
  const clashReason = () => conflictText(geo, conflicts[0]) + "." + (conflicts.length > 1 ? " " + cap(plural(conflicts.length - 1, "more clash", "more clashes")) + " marked red." : "") + " Each number can only appear once in a row, column, box or diagonal, so no filling of the grid can work.";
  const solve = () => {
    if (busy) return;
    setHint(null);
    if (conflicts.length) {
      setImpossible(clashReason());
      return;
    }
    if (current && !current.revealed && current.result.status !== "open") {
      setSolved({
        ...current,
        revealed: true
      });
      return;
    }
    startJob("solve");
  };
  const giveHint = () => {
    if (busy) return;
    setHint(null);
    if (conflicts.length) {
      setHint({
        key,
        kind: "error",
        text: clashText()
      });
      setImpossible(clashReason());
      return;
    }
    if (current && current.result.status !== "open") {
      applyHint(current.result, {
        key,
        n,
        diagonal,
        grid
      });
      return;
    }
    startJob("hint");
  };
  const keepSearching = () => {
    if (busy || !current) return;
    startJob("solve", (current.result.budget || WORK_BUDGET) * 2);
  };
  const cancel = () => {
    jobRef.current++;
    stopWorker();
    setBusy(null);
    setProgress(null);
    setCancelled(true);
  };
  const clearGrid = () => {
    setGrid(new Array(N2).fill(0));
    setHinted(new Set());
    setHint(null);
    setSelected(null);
  };
  const changeSize = m => {
    if (m === n) return;
    setN(m);
    setHinted(new Set());
    setHint(null);
    setSelected(null);
    setZoom(null);
  };

  // ---- typing on the grid ----
  const typeKey = e => {
    const sel = selected;
    if (e.key === "Escape") {
      if (sel === null) return false;
      setSelected(null);
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      return true;
    }
    if (sel === null) return false;
    const mv = ARROWS[e.key];
    if (mv) {
      const r = Math.min(n - 1, Math.max(0, Math.floor(sel / n) + mv[0]));
      const c = Math.min(n - 1, Math.max(0, sel % n + mv[1]));
      focusCell(r * n + c);
      return true;
    }
    if (e.key === "Backspace") {
      if (grid[sel]) setCell(sel, 0);else if (sel > 0) {
        setCell(sel - 1, 0);
        focusCell(sel - 1);
      }
      return true;
    }
    if (e.key === "Delete") {
      setCell(sel, 0);
      return true;
    }
    if (e.key.length !== 1) return false;
    const v = parseSymbol(e.key, n);
    if (v < 0) return false;
    setCell(sel, v);
    if (sel < N2 - 1) focusCell(sel + 1);
    return true;
  };
  const typeRef = useRef(typeKey);
  typeRef.current = typeKey;

  // Only while a square, the page itself or the number pad has focus, so
  // typing in other boxes and pressing other buttons work as usual.
  const typingTarget = () => {
    const a = document.activeElement;
    if (!a || a === document.body) return true;
    if (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT" || a.isContentEditable) return false;
    return !!(a.closest && (a.closest("[data-board]") || a.closest("[data-pad]")));
  };
  useEffect(() => {
    const onKey = e => {
      if (e.ctrlKey || e.metaKey || e.altKey || !typingTarget()) return;
      if (typeRef.current(e)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Pasting a whole puzzle (81 characters for 9×9; dots or 0 for empty
  // squares) onto the grid loads it, switching size to match.
  const pasteRef = useRef(null);
  pasteRef.current = text => {
    const chars = String(text).replace(/[\s|+\-_,]/g, "");
    const m = Math.round(Math.sqrt(chars.length));
    if (m * m !== chars.length || !validSize(m)) return false;
    const g = decodeGrid(chars, m);
    if (!g) return false;
    if (m !== n) changeSize(m);
    setGrids(prev => ({
      ...prev,
      [m]: g
    }));
    setHinted(new Set());
    setHint(null);
    return true;
  };
  useEffect(() => {
    const onPaste = e => {
      if (!typingTarget()) return;
      const text = e.clipboardData ? e.clipboardData.getData("text") : "";
      if (text && pasteRef.current(text)) e.preventDefault();
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);
  const padPress = v => {
    let sel = selected;
    if (sel === null) sel = Math.max(0, grid.indexOf(0));
    setCell(sel, v);
    setSelected(v && sel < N2 - 1 ? sel + 1 : sel);
  };

  // ---- what the board shows ----
  const res = current && current.revealed ? current.result : null;
  const steps = res && res.steps ? res.steps : [];
  const playback = Kit.usePlayback(steps.length, 650);
  const replaying = showSteps && steps.length > 0;
  const stepNow = replaying && playback.step ? steps[playback.step - 1] : null;
  const replay = useMemo(() => replaying ? replaySteps(n, diagonal, grid, steps, Math.max(0, playback.step - 1)) : null, [replaying, n, diagonal, grid, steps, playback.step]);
  const shownSolution = res && res.solution ? view === 1 && res.solution2 ? res.solution2 : res.solution : null;
  const display = useMemo(() => {
    if (replay) {
      const v = Array.from(replay.vals);
      if (stepNow && stepNow.place) v[stepNow.place[0]] = stepNow.place[1];
      if (stepNow && stepNow.fill) for (const [c, x] of stepNow.fill) v[c] = x;
      return v;
    }
    return shownSolution || grid;
  }, [replay, stepNow, shownSolution, grid]);
  const diffCells = useMemo(() => {
    const s = new Set();
    if (res && res.solution && res.solution2 && !replaying) for (let c = 0; c < N2; c++) if (res.solution[c] !== res.solution2[c]) s.add(c);
    return s;
  }, [res, replaying, N2]);

  // Highlights: the step being replayed, or the last hint.
  const hintNow = hint && hint.key === key && hint.step && !res ? hint.step : null;
  const focusStep = stepNow || hintNow;
  const stepUnits = useMemo(() => {
    const s = new Set();
    if (focusStep) for (const ui of focusStep.units) for (const c of geo.units[ui].cells) s.add(c);
    return s;
  }, [focusStep, geo]);
  const stepCells = useMemo(() => new Set(focusStep && focusStep.t !== "search" ? focusStep.cells : []), [focusStep]);
  const stepElims = useMemo(() => {
    const m = new Map();
    if (stepNow) for (const [c, v] of stepNow.elim) m.set(c, (m.get(c) || 0) | 1 << v - 1);
    return m;
  }, [stepNow]);
  const placedCell = focusStep && focusStep.place ? focusStep.place[0] : -1;
  const fillCells = useMemo(() => new Set(stepNow && stepNow.fill ? stepNow.fill.map(f => f[0]) : []), [stepNow]);
  const showCands = replaying && n <= 9;
  const selValue = selected !== null ? display[selected] : 0;
  const editing = !shownSolution && !replaying;

  // ---- sizes and colours ----
  const fitMax = n >= 13 ? 42 : n >= 10 ? 46 : n >= 7 ? 54 : 66;
  const fitSize = Kit.useFitCellSize(fitRef, {
    count: n,
    gap: 0,
    min: ZOOM_MIN,
    max: fitMax,
    extra: 6
  });
  const cell = n >= ZOOM_FROM && zoom !== null ? zoom : fitSize;
  const valueFont = Math.max(10, Math.round(cell * (n >= 10 ? 0.5 : 0.56)));
  // Candidates sit in a small grid: 2×2 up to 4, 3 across up to 9.
  const candCols = n <= 4 ? 2 : 3;
  const candRows = Math.ceil(n / candCols);
  const candFont = Math.max(7, Math.floor((cell - 4) / (candCols + 0.5)));
  const accent = Kit.accent;
  const ink = Kit.accentInk;
  const light = theme === "light";
  const thick = light ? "rgba(20,24,32,.62)" : "rgba(236,237,238,.55)";
  const thin = light ? "rgba(20,24,32,.16)" : "rgba(236,237,238,.13)";
  const tint = {
    unit: Kit.accentRgba(light ? 0.13 : 0.1),
    key: Kit.accentRgba(light ? 0.34 : 0.3),
    same: Kit.accentRgba(light ? 0.2 : 0.17),
    peer: light ? "rgba(20,24,32,.045)" : "rgba(236,237,238,.045)",
    diag: light ? "rgba(20,24,32,.05)" : "rgba(236,237,238,.05)",
    bad: light ? "rgba(224,60,50,.2)" : "rgba(255,90,80,.24)",
    elim: light ? "rgba(224,60,50,.14)" : "rgba(255,90,80,.16)"
  };
  const onDiagonal = c => diagonal && (Math.floor(c / n) === c % n || Math.floor(c / n) + c % n === n - 1);
  const cells = [];
  for (let c = 0; c < N2; c++) {
    const r = Math.floor(c / n),
      col = c % n;
    const v = display[c];
    const isGiven = grid[c] > 0 && !hinted.has(c);
    const isHinted = grid[c] > 0 && hinted.has(c);
    const isBad = editing && conflictCells.has(c);
    const isSel = selected === c;
    let bg = onDiagonal(c) ? tint.diag : "transparent";
    if (editing && selected !== null && !isSel && geo.sees[selected * N2 + c]) bg = tint.peer;
    if (stepUnits.has(c)) bg = tint.unit;
    if (v && selValue && v === selValue && !isSel && !replaying) bg = tint.same;
    if (stepElims.has(c)) bg = tint.elim;
    if (stepCells.has(c) || fillCells.has(c)) bg = tint.key;
    if (isBad) bg = tint.bad;
    const ring = isSel || c === placedCell ? "inset 0 0 0 2px " + ink : diffCells.has(c) ? "inset 0 0 0 2px " + colors.amber : "none";
    let content = null;
    if (v) {
      content = /*#__PURE__*/React.createElement("span", {
        "data-kind": isGiven ? "given" : isHinted ? "hint" : "solved",
        style: {
          font: (isGiven ? "700 " : "400 ") + valueFont + "px/1 " + fonts.display,
          color: isBad ? colors.red : isGiven ? "var(--iXffffff)" : ink,
          textShadow: isGiven || light ? "none" : "0 0 10px " + Kit.accentRgba(0.35)
        }
      }, symbol(v));
    } else if (showCands && replay) {
      const m = replay.cand[c];
      const struck = stepElims.get(c) || 0;
      content = /*#__PURE__*/React.createElement("span", {
        "aria-hidden": "true",
        "data-cands": true,
        style: {
          display: "grid",
          gridTemplateColumns: "repeat(" + candCols + ", 1fr)",
          gridTemplateRows: "repeat(" + candRows + ", 1fr)",
          width: "100%",
          height: "100%",
          padding: 2,
          boxSizing: "border-box"
        }
      }, Array.from({
        length: n
      }, (_, i) => {
        const bit = 1 << i;
        const on = m & bit;
        const gone = struck & bit;
        return /*#__PURE__*/React.createElement("span", {
          key: i,
          "data-struck": gone ? "" : undefined,
          style: {
            display: "grid",
            placeItems: "center",
            font: (gone ? "700 " : "400 ") + candFont + "px/1 " + fonts.mono,
            color: gone ? colors.red : on ? "var(--iN55)" : "transparent",
            textDecoration: gone ? "line-through" : "none"
          }
        }, on || gone ? symbol(i + 1) : "");
      }));
    }
    const label = "Row " + (r + 1) + ", column " + (col + 1) + ": " + (v ? symbol(v) + (isGiven ? " (given)" : isHinted ? " (from a hint)" : " (solved)") : "empty") + (isBad ? ", clashes" : "");
    const boxRight = (col + 1) % bc === 0 && col !== n - 1;
    const boxBottom = (r + 1) % br === 0 && r !== n - 1;
    cells.push(/*#__PURE__*/React.createElement("button", {
      key: c,
      type: "button",
      "data-idx": c,
      "data-given": isGiven ? "" : undefined,
      "data-value": v ? symbol(v) : "",
      "data-bad": isBad ? "" : undefined,
      "data-step": stepCells.has(c) ? "key" : stepElims.has(c) ? "elim" : stepUnits.has(c) ? "unit" : undefined,
      tabIndex: c === (selected === null ? 0 : selected) ? 0 : -1,
      "aria-label": label,
      "aria-pressed": isSel,
      onFocus: () => setSelected(c),
      onClick: () => focusCell(c),
      style: {
        width: cell,
        height: cell,
        padding: 0,
        margin: 0,
        boxSizing: "border-box",
        display: "grid",
        placeItems: "center",
        overflow: "hidden",
        cursor: "pointer",
        border: "none",
        borderRight: col === n - 1 ? "none" : (boxRight ? 2 : 1) + "px solid " + (boxRight ? thick : thin),
        borderBottom: r === n - 1 ? "none" : (boxBottom ? 2 : 1) + "px solid " + (boxBottom ? thick : thin),
        backgroundColor: bg,
        boxShadow: ring,
        outline: "none",
        touchAction: "manipulation",
        transition: "background-color .12s ease"
      }
    }, content));
  }

  // ---- the legend in the information panel ----
  // Each entry is a square drawn with the board's own colours, so the legend
  // can't drift from what the grid shows.
  const LEG = 26;
  const legendSquare = (inner, extra) => /*#__PURE__*/React.createElement("span", {
    style: {
      width: LEG,
      height: LEG,
      boxSizing: "border-box",
      display: "grid",
      placeItems: "center",
      overflow: "hidden",
      border: "1px solid " + thin,
      backgroundColor: "transparent",
      ...extra
    }
  }, inner);
  const legendValue = (v, kind) => /*#__PURE__*/React.createElement("span", {
    style: {
      font: (kind === "given" ? "700 " : "400 ") + Math.round(LEG * 0.56) + "px/1 " + fonts.display,
      color: kind === "bad" ? colors.red : kind === "given" ? "var(--iXffffff)" : ink,
      textShadow: kind === "solved" && !light ? "0 0 10px " + Kit.accentRgba(0.35) : "none"
    }
  }, symbol(v));
  const legendCands = /*#__PURE__*/React.createElement("span", {
    "aria-hidden": "true",
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(3, 1fr)",
      gridTemplateRows: "repeat(2, 1fr)",
      width: "100%",
      height: "100%",
      padding: 2,
      boxSizing: "border-box"
    }
  }, [1, 2, 3, 5, 0, 0].map((d, i) => /*#__PURE__*/React.createElement("span", {
    key: i,
    style: {
      display: "grid",
      placeItems: "center",
      font: (i === 3 ? "700 " : "400 ") + 7 + "px/1 " + fonts.mono,
      color: i === 3 ? colors.red : d ? "var(--iN55)" : "transparent",
      textDecoration: i === 3 ? "line-through" : "none"
    }
  }, d ? symbol(d) : "")));
  const legendItems = [{
    symbol: legendSquare(legendValue(7, "given")),
    name: "Given",
    text: "a number you typed in, in bold."
  }, {
    symbol: legendSquare(legendValue(4, "solved")),
    name: "Solved",
    text: "filled in by Solve or Hint, in the accent colour."
  }, {
    symbol: legendSquare(legendValue(4, "solved"), {
      boxShadow: "inset 0 0 0 2px " + ink
    }),
    name: "Selected",
    text: "the square your typing goes into."
  }, {
    symbol: legendSquare(legendValue(7, "bad"), {
      backgroundColor: tint.bad
    }),
    name: "Clash",
    text: "the same number twice in one row, column, box or diagonal."
  }, {
    symbol: legendSquare(legendCands),
    name: "Pencil marks",
    text: "in Show Steps, what a square could still be; a red struck-out one is being ruled out."
  }, {
    symbol: legendSquare(legendValue(4, "solved"), {
      backgroundColor: tint.key
    }),
    name: "Step highlight",
    text: "the squares a step works on; the row, column or box it uses is shaded more faintly."
  }, {
    symbol: legendSquare(legendValue(10, "given")),
    name: "Letters",
    text: "numbers above 9 are single keys: A is 10, B is 11, up to G for 16."
  }];

  // ---- words ----
  let status = "";
  let statusKind = "neutral";
  if (busy) {
    const p = progress;
    status = p ? (PHASE_TEXT[p.phase] || "Solving") + "… " + Math.round(p.fraction * 100) + "%" : busy === "hint" ? "Finding a hint…" : "Solving…";
  } else if (conflicts.length && res && res.status === "invalid") {
    status = res.reason;
    statusKind = "error";
  } else if (conflicts.length) {
    status = conflictText(geo, conflicts[0]) + "." + (conflicts.length > 1 ? " " + plural(conflicts.length - 1, "more clash", "more clashes") + " marked red." : "");
    statusKind = "warn";
  } else if (cancelled) {
    status = "Search cancelled.";
    statusKind = "warn";
  } else if (hint && hint.key === key) {
    status = hint.text;
    statusKind = hint.kind;
  } else if (res) {
    const m = resultMessage(res);
    status = m.text;
    statusKind = m.kind;
  }
  const sectionTitle = {
    margin: 0,
    textAlign: "center",
    font: "700 clamp(1.5rem,4vw,1.9rem)/1.1 " + fonts.display,
    letterSpacing: ".05em",
    color: "var(--iXffffff)",
    textShadow: Kit.sectionTitleGlow()
  };
  const padCols = padColumns(n);
  return /*#__PURE__*/React.createElement(Kit.ToolPage, null, /*#__PURE__*/React.createElement(Kit.ToolHeader, {
    title: "Sudoku Solver",
    infoOpen: infoOpen,
    onToggleInfo: () => setInfoOpen(!infoOpen)
  }), /*#__PURE__*/React.createElement(Kit.InfoPanel, {
    open: infoOpen
  }, /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "What it does"
  }, "Type in a sudoku and it solves it the way a person would, one explained step at a time, then says how hard it was and whether the solution is the only one. When logic runs out it finishes with a full search, and it can give you a single hint instead of the whole answer."), /*#__PURE__*/React.createElement(Kit.InfoSteps, {
    items: ["Set the Size, anything from 4×4 to 16×16. The boxes are the squarest rectangle that fits: 3×3 on a 9×9, 2×3 on a 6×6, 3×4 on a 12×12, 4×4 on a 16×16. Sizes with no box shape (5, 7, 11 and 13) are Latin squares, with rows and columns only. Turn on Diagonal for X-Sudoku, where both long diagonals also hold every number once.", "Click a square and type its number. The next square is selected, so you can type a row straight through, with 0 or . for empty squares. Backspace or Delete clears a square and the arrow keys move. On a phone, tap a square and use the number pad under the board. You can also paste a whole puzzle as one line (81 characters for a 9×9) and the size follows it.", "Press Solve to see the answer, or Hint to fill in just the next square a person could work out, with the reason.", "Press Show Steps to replay the solve. Each step highlights the squares and the row, column or box it uses, and explains itself."]
  }), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Legend"
  }, /*#__PURE__*/React.createElement(Kit.LegendList, {
    items: legendItems
  })), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Good to know"
  }, "Your numbers are bold; solved ones are in the accent colour. Two of the same number in a row, column, box or diagonal turn red straight away. Difficulty is the hardest technique needed. Easy: naked and hidden singles. Medium: pointing, box-line reduction, and naked and hidden pairs, triples and quads. Hard: X-Wing, Swordfish, Jellyfish, XY-Wing, XYZ-Wing, W-Wing, Skyscraper, 2-String Kite and Empty Rectangle. Expert: finned and sashimi X-Wings and Swordfish, simple colouring, X-Chains and XY-Chains. Extreme: unique rectangles and ALS-XZ (almost locked sets). A puzzle none of them can finish Needs guessing. Unique rectangles assume the puzzle has only one solution, so they are only used once the search has proved that. It always looks for a second solution; when there is one, Solution 2 shows it with the squares that differ outlined in amber. In Show Steps the small numbers are what each square could still be, and a red, struck-through one is being ruled out. Numbers above 9 are letters, so each one is a single key: A is 10, B is 11, up to G for 16. Boxes are named by position (the top-left box) up to three boxes a side; on bigger grids they are numbered left to right, top to bottom. Each size keeps its own puzzle, so changing the size and coming back finds it again. Copy Link makes a link that reopens this puzzle, and the last puzzle is remembered on this device."), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Limits"
  }, "The search has a fixed amount of work, the same on every device; real puzzles, 16\xD716 included, take about a second at most, and if one ever runs out Keep Searching tries again with twice as much. Chains are kept to 11 links (XY-Chains to 12 squares) so the logic stays quick, and the very hardest puzzles are finished by the search, and it says so. Show Steps draws the small candidate numbers up to 9\xD79; on bigger grids it highlights the squares and explains each step in words.")), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true,
    "data-panel": "settings"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 12,
      alignItems: "center",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement(Kit.Stepper, {
    id: "sudoku-size",
    label: "Size",
    accent: colors.blue,
    value: n,
    min: MIN_SIZE,
    max: MAX_SIZE,
    onChange: changeSize,
    disabled: !!busy
  }), /*#__PURE__*/React.createElement("button", {
    type: "button",
    "data-action": "diagonal",
    "aria-pressed": diagonal,
    onClick: () => setDiagonal(d => !d),
    disabled: !!busy,
    title: "X-Sudoku: both long diagonals also hold every number once",
    style: {
      ...btn(diagonal),
      minHeight: 42,
      padding: "0 14px"
    }
  }, /*#__PURE__*/React.createElement(DiagonalIcon, null), "Diagonal")), geo.boxes ? null : /*#__PURE__*/React.createElement("span", {
    "data-latin": true,
    style: {
      textAlign: "center",
      font: "500 12.5px/1.4 " + fonts.body,
      color: colors.inkDim
    }
  }, "No boxes at this size: rows and columns only.")), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true,
    "data-panel": "board",
    "data-ms": res && res.ms !== undefined ? res.ms : undefined
  }, /*#__PURE__*/React.createElement("h2", {
    style: sectionTitle
  }, "Board"), n >= ZOOM_FROM ? /*#__PURE__*/React.createElement("div", {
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
  }, "\u2212")) : null, /*#__PURE__*/React.createElement("div", {
    ref: fitRef,
    "data-board-scroll": true,
    style: {
      width: "100%",
      maxWidth: "100%",
      minWidth: 0,
      overflowX: "auto"
    }
  }, /*#__PURE__*/React.createElement("div", {
    ref: boardRef,
    "data-board": true,
    role: "group",
    "aria-label": n + "×" + n + " sudoku grid",
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(" + n + ", " + cell + "px)",
      width: "max-content",
      margin: "0 auto",
      border: "2px solid " + thick,
      background: light ? "rgba(255,255,255,.6)" : "rgba(10,10,12,.35)",
      boxShadow: light ? "0 6px 18px rgba(20,24,32,.08)" : "0 10px 26px rgba(0,0,0,.28)",
      userSelect: "none",
      WebkitUserSelect: "none"
    }
  }, cells)), touchPad ? /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Number pad",
    "data-pad": true,
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(" + padCols + ", 1fr)",
      gap: 6,
      width: padCols >= 4 ? "min(" + padCols * 66 + "px, 100%)" : "min(260px, 100%)"
    }
  }, Array.from({
    length: n
  }, (_, i) => i + 1).map(v => /*#__PURE__*/React.createElement("button", {
    key: v,
    type: "button",
    "data-pad-value": symbol(v),
    "aria-label": "Enter " + symbol(v),
    onMouseDown: e => e.preventDefault(),
    onClick: () => padPress(v),
    style: {
      ...btn(false),
      minHeight: 44,
      font: "700 17px/1 " + fonts.display
    }
  }, symbol(v))), /*#__PURE__*/React.createElement("button", {
    type: "button",
    "data-pad-value": "erase",
    "aria-label": "Erase",
    onMouseDown: e => e.preventDefault(),
    onClick: () => padPress(0),
    style: {
      ...btn(false),
      minHeight: 44,
      gridColumn: "1 / -1",
      font: "600 13px/1 " + fonts.mono,
      color: colors.red
    }
  }, "Erase")) : null, res && res.solution2 && !replaying ? /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Solution",
    style: {
      display: "flex"
    }
  }, [0, 1].map(k => /*#__PURE__*/React.createElement("button", {
    key: k,
    type: "button",
    "data-solution": k + 1,
    "aria-pressed": view === k,
    onClick: () => setView(k),
    style: {
      ...btn(view === k),
      minHeight: 34,
      padding: "0 12px",
      marginLeft: k ? -1 : 0
    }
  }, "Solution ", k + 1))) : null, /*#__PURE__*/React.createElement(Kit.ActionBar, null, /*#__PURE__*/React.createElement(Kit.SolveButton, {
    onClick: solve,
    busy: !!busy,
    busyLabel: busy === "hint" ? "Thinking" : "Solving"
  }), busy ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "cancel",
    onClick: cancel,
    title: "Stop the search"
  }, "Cancel") : /*#__PURE__*/React.createElement(Kit.ClearButton, {
    onClick: clearGrid,
    title: "Empty the grid"
  })), /*#__PURE__*/React.createElement(Kit.ActionBar, null, /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "hint",
    onClick: giveHint,
    disabled: !!busy,
    title: "Fill in the next square logic can find, and explain why"
  }, "Hint"), steps.length ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "steps",
    pressed: showSteps,
    onClick: () => {
      setShowSteps(s => !s);
      playback.reset();
    },
    title: "Replay the solve one step at a time"
  }, "Show Steps") : null, res && !busy && (res.status === "open" || res.status === "solved" && res.unique === null) ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "keep-searching",
    onClick: keepSearching,
    title: "Search again with twice the work budget"
  }, "Keep Searching") : null, /*#__PURE__*/React.createElement(Kit.CopyLinkButton, {
    getState: () => shareState(n, diagonal, grid)
  })), replaying ? /*#__PURE__*/React.createElement("div", {
    "data-replay": true,
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: 10,
      width: "100%"
    }
  }, /*#__PURE__*/React.createElement(Kit.Playback, {
    step: playback.step,
    total: steps.length,
    playing: playback.playing,
    setStep: playback.setStep,
    togglePlay: playback.togglePlay
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: 6,
      maxWidth: "40rem"
    }
  }, stepNow ? /*#__PURE__*/React.createElement("span", {
    "data-step-technique": true,
    style: {
      font: "700 11px/1.2 " + fonts.mono,
      letterSpacing: ".1em",
      textTransform: "uppercase",
      color: stepNow.t === "contradiction" ? colors.red : ink
    }
  }, TECHNIQUES[stepNow.t].name) : null, /*#__PURE__*/React.createElement("p", {
    "data-step-text": true,
    style: {
      margin: 0,
      textAlign: "center",
      font: "600 13.5px/1.6 " + fonts.body,
      color: colors.ink,
      textWrap: "pretty"
    }
  }, stepNow ? stepNow.text : "The start: only the givens." + (n <= 9 ? " The small numbers are what each empty square could still be." : "")))) : null, busy && progress ? /*#__PURE__*/React.createElement("div", {
    role: "progressbar",
    "aria-label": PHASE_TEXT[progress.phase] || "Solving",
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
      background: accent,
      transition: "width .1s linear"
    }
  })) : null, /*#__PURE__*/React.createElement(Kit.Status, {
    kind: statusKind
  }, status)), /*#__PURE__*/React.createElement(Kit.Dialog, {
    open: !!impossible,
    title: "This puzzle is impossible to solve",
    tone: "error",
    onClose: closeImpossible
  }, impossible));
}

// Two crossing diagonals on a 3×3 grid, for the Diagonal button.
function DiagonalIcon() {
  const line = "currentColor";
  return /*#__PURE__*/React.createElement("svg", {
    "aria-hidden": "true",
    viewBox: "0 0 16 16",
    width: "15",
    height: "15",
    style: {
      flex: "none"
    }
  }, /*#__PURE__*/React.createElement("rect", {
    x: "1",
    y: "1",
    width: "14",
    height: "14",
    fill: "none",
    stroke: line,
    strokeOpacity: ".45",
    strokeWidth: "1"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M5.67 1v14M10.33 1v14M1 5.67h14M1 10.33h14",
    stroke: line,
    strokeOpacity: ".25",
    strokeWidth: "1"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M2 2l12 12M14 2L2 14",
    stroke: line,
    strokeWidth: "1.6",
    strokeLinecap: "round"
  }));
}
module.exports = {
  SudokuSolverTool,
  solveJob,
  solveLogic,
  searchSolutions,
  geometry,
  findConflicts,
  conflictText,
  replaySteps,
  isValidSolution,
  encodeGrid,
  decodeGrid,
  decodeShared,
  shareState,
  symbol,
  parseSymbol,
  TECHNIQUES,
  LEVEL_NAMES,
  GUESS_LEVEL,
  FINDERS,
  initialCandidates,
  boxShape,
  validSize,
  MIN_SIZE,
  MAX_SIZE,
  WORK_BUDGET,
  MAIN_THREAD_BUDGET
};