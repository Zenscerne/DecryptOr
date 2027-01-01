// Generated from sokoban-solver.jsx by tools/site/solvers.mjs. Don't edit it.
// Sokoban Solver: draw the warehouse, press Solve, watch the answer played
// back. The search itself lives in /tools/sokoban-worker.js, which runs off
// the main thread so a long search can be cancelled; this file is the level,
// the drawing, the checks it can make on its own, and the playback.
//
// A square is one character:
//   o outside   # wall   _ floor   . goal
//   $ box   * box on a goal   @ player   + player on a goal
// which is the standard XSB text a level is pasted in and copied out as,
// give or take the outside squares, which XSB writes as spaces.

const {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback
} = React;
const Kit = typeof window !== "undefined" && window.createToolKit ? window.createToolKit(React) : null;
const MIN_W = 5,
  MAX_W = 30;
const MIN_H = 5,
  MAX_H = 20;
const START_W = 11,
  START_H = 9;
// Positions the search may store. It is counted in positions, not seconds,
// so the same level gives the same answer on every device.
const WORK_BUDGET = 1000000;
const OUTSIDE = "o",
  WALL = "#",
  FLOOR = "_",
  GOAL = ".",
  BOX = "$",
  BOX_GOAL = "*",
  MAN = "@",
  MAN_GOAL = "+";
const CODES = [OUTSIDE, WALL, FLOOR, GOAL, BOX, BOX_GOAL, MAN, MAN_GOAL];
const isWall = ch => ch === WALL || ch === OUTSIDE;
const hasGoal = ch => ch === GOAL || ch === BOX_GOAL || ch === MAN_GOAL;
const hasBox = ch => ch === BOX || ch === BOX_GOAL;
const hasMan = ch => ch === MAN || ch === MAN_GOAL;
// What is left on a square once whatever stands on it moves off.
const under = ch => hasGoal(ch) ? GOAL : ch === OUTSIDE ? OUTSIDE : ch === WALL ? WALL : FLOOR;
const withBox = ch => hasGoal(ch) ? BOX_GOAL : BOX;
const withMan = ch => hasGoal(ch) ? MAN_GOAL : MAN;
const DIRS = {
  u: [-1, 0],
  r: [0, 1],
  d: [1, 0],
  l: [0, -1]
};
const DIR_ORDER = ["u", "r", "d", "l"];
// With Diagonal Walk on the player may also step diagonally, but only when
// both squares the step passes between are clear, and it never pushes. Each
// diagonal is written as its two letters joined with a dot — u.l, u.r, d.r,
// d.l — so it can never be read as two separate steps.
const DIAG_ORDER = ["u.l", "u.r", "d.r", "d.l"];
const DIAG_STEPS = DIAG_ORDER.map(t => [t[0], t[2]]);

// The move written at `s`: { d, between, push, len }, or null if it isn't one.
function readMove(text, s, diag) {
  const ch = text[s];
  const low = ch.toLowerCase();
  const straight = DIRS[low];
  if (!straight) return null;
  if (text[s + 1] !== ".") return {
    d: straight,
    between: null,
    push: ch !== low,
    len: 1
  };
  const side = text[s + 2];
  // a diagonal: the vertical letter, a dot, then the horizontal one, lowercase
  if (!diag || ch !== low || low !== "u" && low !== "d" || side !== "l" && side !== "r") return null;
  return {
    d: [straight[0], DIRS[side][1]],
    between: [[straight[0], 0], [0, DIRS[side][1]]],
    push: false,
    len: 3
  };
}

// ---------------------------------------------------------------------
// levels as text
// ---------------------------------------------------------------------

function emptyLevel(w, h) {
  const out = new Array(w * h);
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) out[r * w + c] = r === 0 || c === 0 || r === h - 1 || c === w - 1 ? WALL : FLOOR;
  }
  return out.join("");
}

// Floor squares joined to the edge of the board are outside the level: XSB
// draws them as spaces, and the solver treats them as walls.
function markOutside(w, h, arr) {
  const stack = [];
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      if ((r === 0 || c === 0 || r === h - 1 || c === w - 1) && arr[i] === FLOOR) {
        arr[i] = OUTSIDE;
        stack.push(i);
      }
    }
  }
  while (stack.length) {
    const i = stack.pop();
    const r = Math.floor(i / w),
      c = i % w;
    for (const [dr, dc] of Object.values(DIRS)) {
      const rr = r + dr,
        cc = c + dc;
      if (rr < 0 || rr >= h || cc < 0 || cc >= w) continue;
      const n = rr * w + cc;
      if (arr[n] === FLOOR) {
        arr[n] = OUTSIDE;
        stack.push(n);
      }
    }
  }
  return arr;
}

// Reads a level in the standard XSB text. Returns { w, h, cells } or null.
function parseLevel(text) {
  if (typeof text !== "string") return null;
  let lines = text.replace(/\r/g, "").split("\n");
  // A level written on one line with | between the rows.
  if (lines.filter(l => l.trim()).length === 1 && /\|/.test(text)) lines = text.replace(/\r/g, "").split("|");
  const rows = [];
  for (const line of lines) {
    const l = line.replace(/\t/g, "    ").replace(/\s+$/, "");
    if (!/^[#@+$*.\-_ ]*$/.test(l) || !l.trim()) {
      if (rows.length) break; // the block of level text has ended
      continue; // titles and comments before it
    }
    rows.push(l);
  }
  while (rows.length && !/[#]/.test(rows[rows.length - 1])) rows.pop();
  if (rows.length < 2) return null;
  const w = Math.max(...rows.map(l => l.length));
  const h = rows.length;
  if (w < 3 || w > MAX_W || h > MAX_H) return null;
  let walls = 0,
    men = 0;
  const arr = [];
  for (const line of rows) {
    for (let c = 0; c < w; c++) {
      const ch = line[c] || " ";
      const code = ch === " " || ch === "-" || ch === "_" ? FLOOR : ch;
      if (code === WALL) walls++;
      if (hasMan(code)) men++;
      arr.push(code);
    }
  }
  if (!walls || !men) return null;
  markOutside(w, h, arr);
  return {
    w: Math.max(MIN_W, w),
    h: Math.max(MIN_H, h),
    cells: fit(w, h, arr.join(""), Math.max(MIN_W, w), Math.max(MIN_H, h))
  };
}

// The level as XSB text: outside squares and floor are spaces.
function levelText(w, h, cells) {
  const rows = [];
  for (let r = 0; r < h; r++) {
    let line = "";
    for (let c = 0; c < w; c++) {
      const ch = cells[r * w + c];
      line += ch === OUTSIDE || ch === FLOOR ? " " : ch;
    }
    rows.push(line.replace(/\s+$/, ""));
  }
  while (rows.length && !rows[rows.length - 1]) rows.pop();
  while (rows.length && !rows[0]) rows.shift();
  return rows.join("\n");
}

// Keeps whatever fits when the board is resized; new squares are wall.
function fit(w, h, cells, nw, nh) {
  const out = new Array(nw * nh).fill(WALL);
  for (let r = 0; r < Math.min(h, nh); r++) {
    for (let c = 0; c < Math.min(w, nw); c++) out[r * nw + c] = cells[r * w + c];
  }
  return out.join("");
}

// ---------------------------------------------------------------------
// what the page can work out on its own
// ---------------------------------------------------------------------

// Squares the player can walk to or push a box through, boxes ignored:
// everything joined to the player through squares that aren't walls. With
// diagonal walking the diagonal steps are walked too; since both squares such
// a step passes between have to be clear, it never reaches a square the
// straight steps miss, so this answer is the same either way.
function reachable(w, h, cells, diag) {
  const man = cells.indexOf(MAN) >= 0 ? cells.indexOf(MAN) : cells.indexOf(MAN_GOAL);
  const seen = new Uint8Array(w * h);
  if (man < 0) return seen;
  const stack = [man];
  seen[man] = 1;
  while (stack.length) {
    const i = stack.pop();
    const r = Math.floor(i / w),
      c = i % w;
    for (const k of DIR_ORDER) {
      const [dr, dc] = DIRS[k];
      const rr = r + dr,
        cc = c + dc;
      if (rr < 0 || rr >= h || cc < 0 || cc >= w) continue;
      const n = rr * w + cc;
      if (seen[n] || isWall(cells[n])) continue;
      seen[n] = 1;
      stack.push(n);
    }
    if (!diag) continue;
    for (const [kv, kh] of DIAG_STEPS) {
      const rr = r + DIRS[kv][0],
        cc = c + DIRS[kh][1];
      if (rr < 0 || rr >= h || cc < 0 || cc >= w) continue;
      const n = rr * w + cc;
      if (seen[n] || isWall(cells[n]) || isWall(cells[rr * w + c]) || isWall(cells[r * w + cc])) continue;
      seen[n] = 1;
      stack.push(n);
    }
  }
  return seen;
}
const place = (w, i) => "row " + (Math.floor(i / w) + 1) + ", column " + (i % w + 1);
const plural = (k, word, many) => k + " " + (k === 1 ? word : many || word + "s");

// The checks worth making as the level is drawn: everything here is about
// the level itself, never about whether it can be solved.
function checkLevel(w, h, cells, diag) {
  const men = [],
    boxes = [],
    goals = [];
  for (let i = 0; i < cells.length; i++) {
    if (hasMan(cells[i])) men.push(i);
    if (hasBox(cells[i])) boxes.push(i);
    if (hasGoal(cells[i])) goals.push(i);
  }
  const out = {
    men,
    boxes,
    goals,
    error: null,
    warn: null,
    ready: false
  };
  if (!men.length) {
    out.error = "There is no player on the board. A level has exactly one.";
    return out;
  }
  if (men.length > 1) {
    out.error = "There are " + men.length + " players on the board. A level has exactly one.";
    return out;
  }
  if (!boxes.length) {
    out.error = "There are no boxes on the board. A level needs at least one box, and a goal for it.";
    return out;
  }
  if (boxes.length !== goals.length) {
    out.error = "There " + (boxes.length === 1 ? "is " : "are ") + plural(boxes.length, "box", "boxes") + " and " + plural(goals.length, "goal") + ". They have to match" + (boxes.length > goals.length ? ": add " + plural(boxes.length - goals.length, "goal") + " or take a box off." : ": add " + plural(goals.length - boxes.length, "box", "boxes") + " or take a goal off.");
    return out;
  }
  const seen = reachable(w, h, cells, diag);
  const lostBox = boxes.find(i => !seen[i] && !hasGoal(cells[i]));
  if (lostBox !== undefined) {
    out.error = "The box at " + place(w, lostBox) + " is walled off from the player, who can never reach it.";
    return out;
  }
  const lostGoal = goals.find(i => !seen[i] && !hasBox(cells[i]));
  if (lostGoal !== undefined) {
    out.error = "The goal at " + place(w, lostGoal) + " is walled off from the player, so no box can ever get there.";
    return out;
  }
  out.ready = true;
  // The level is open to the edge of the board: playable, but say so.
  let open = false;
  for (let i = 0; i < cells.length && !open; i++) {
    if (!seen[i]) continue;
    const r = Math.floor(i / w),
      c = i % w;
    if (r === 0 || c === 0 || r === h - 1 || c === w - 1) open = true;
    for (const k of DIR_ORDER) {
      const [dr, dc] = DIRS[k];
      const rr = r + dr,
        cc = c + dc;
      if (rr >= 0 && rr < h && cc >= 0 && cc < w && cells[rr * w + cc] === OUTSIDE) open = true;
    }
  }
  if (open) out.warn = "The level isn't closed in by walls. The edge of the board and the empty squares around it count as walls.";
  return out;
}

// ---------------------------------------------------------------------
// playing a solution back
// ---------------------------------------------------------------------

// Every position the solution passes through. states[i] is the level after
// i moves, with the box each move pushed and the move itself, so playback can
// point at them. A diagonal step is one move like any other, and is only
// walked when both squares it passes between are clear.
function replayStates(w, h, cells, lurd, diag) {
  const states = [{
    cells,
    pushed: -1,
    pushes: 0,
    move: ""
  }];
  if (!lurd) return states;
  let cur = cells;
  let pushes = 0;
  for (let s = 0; s < lurd.length;) {
    const mv = readMove(lurd, s, diag);
    if (!mv) break;
    const text = lurd.slice(s, s + mv.len);
    s += mv.len;
    const arr = cur.split("");
    const man = arr.findIndex(hasMan);
    const mr = Math.floor(man / w),
      mc = man % w;
    const r = mr + mv.d[0],
      c = mc + mv.d[1];
    if (r < 0 || r >= h || c < 0 || c >= w) break;
    const next = r * w + c;
    if (isWall(arr[next])) break;
    let pushed = -1;
    if (mv.between) {
      if (hasBox(arr[next])) break; // a diagonal step never pushes
      let squeezed = false;
      for (const [dr, dc] of mv.between) {
        const br = mr + dr,
          bc = mc + dc;
        if (br < 0 || br >= h || bc < 0 || bc >= w || isWall(arr[br * w + bc]) || hasBox(arr[br * w + bc])) squeezed = true;
      }
      if (squeezed) break;
    } else if (hasBox(arr[next])) {
      const r2 = r + mv.d[0],
        c2 = c + mv.d[1];
      if (r2 < 0 || r2 >= h || c2 < 0 || c2 >= w) break;
      const far = r2 * w + c2;
      if (isWall(arr[far]) || hasBox(arr[far])) break;
      arr[far] = withBox(arr[far]);
      arr[next] = under(arr[next]);
      pushed = far;
      pushes++;
    }
    arr[man] = under(arr[man]);
    arr[next] = withMan(arr[next]);
    cur = arr.join("");
    states.push({
      cells: cur,
      pushed,
      pushes,
      move: text
    });
  }
  return states;
}

// The same, for Free Walk: the answer is a list of pushes and the walking in
// between costs nothing, so the player jumps straight to each push. states[i]
// is the level after i pushes, with `from` the square the player left behind.
function pushStates(w, h, cells, list) {
  const states = [{
    cells,
    pushed: -1,
    pushes: 0,
    from: -1,
    move: ""
  }];
  if (!list || !list.length) return states;
  let cur = cells;
  for (let n = 0; n < list.length; n++) {
    const step = list[n] || {};
    const dir = DIRS[step.dir];
    const box = step.box;
    if (!dir || !Number.isInteger(box) || box < 0 || box >= w * h) break;
    const arr = cur.split("");
    const man = arr.findIndex(hasMan);
    if (!hasBox(arr[box])) break;
    const br = Math.floor(box / w),
      bc = box % w;
    const tr = br + dir[0],
      tc = bc + dir[1];
    const pr = br - dir[0],
      pc = bc - dir[1];
    if (tr < 0 || tr >= h || tc < 0 || tc >= w || pr < 0 || pr >= h || pc < 0 || pc >= w) break;
    const to = tr * w + tc,
      behind = pr * w + pc;
    if (isWall(arr[to]) || hasBox(arr[to]) || isWall(arr[behind]) || hasBox(arr[behind])) break;
    arr[man] = under(arr[man]);
    arr[to] = withBox(arr[to]);
    arr[box] = withMan(arr[box]);
    cur = arr.join("");
    states.push({
      cells: cur,
      pushed: to,
      pushes: n + 1,
      from: man === behind ? -1 : man,
      move: step.dir.toUpperCase()
    });
  }
  return states;
}
const solvedNow = cells => !cells.split("").some(ch => ch === BOX);

// ---------------------------------------------------------------------
// share links
// ---------------------------------------------------------------------

function shareState(w, h, cells, mode, walk) {
  return {
    w,
    h,
    c: cells,
    ...(mode === "moves" && walk !== "free" ? {
      m: 1
    } : null),
    ...(walk === "diagonal" ? {
      d: 1
    } : null),
    ...(walk === "free" ? {
      f: 1
    } : null)
  };
}

// A link made before these options existed has neither d nor f, so it opens
// with the player walking straight, and the level plays exactly as it did.
function decodeShared(state) {
  if (!state || typeof state !== "object") return null;
  const {
    w,
    h,
    c
  } = state;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < MIN_W || w > MAX_W || h < MIN_H || h > MAX_H) return null;
  if (typeof c !== "string" || c.length !== w * h) return null;
  for (const ch of c) if (CODES.indexOf(ch) < 0) return null;
  const walk = state.f === 1 ? "free" : state.d === 1 ? "diagonal" : "straight";
  return {
    w,
    h,
    cells: c,
    mode: state.m === 1 && walk !== "free" ? "moves" : "pushes",
    walk
  };
}

// ---------------------------------------------------------------------
// drawing a square
// ---------------------------------------------------------------------

// The colours the board is drawn in. A crate is wooden in the tool's accent
// and turns green once it is home, the goals are rings in the accent, the
// player is a figure in blue, and the walls are brick. Every piece has its
// own shape as well as its own colour.
function boardSkin(light, accent, mix) {
  return {
    wall: light ? "#b8bdc9" : "#454b5c",
    wallLine: light ? "#98a0af" : "#2f3442",
    wallTop: light ? "#d7dbe3" : "#5c6377",
    goal: accent,
    crate: light ? mix(accent, "#ffffff", 0.42) : accent,
    crateEdge: light ? mix(accent, "#120a02", 0.4) : mix(accent, "#2a1806", 0.55),
    home: light ? "#5cba81" : "#63c98c",
    homeEdge: light ? "#1c5836" : "#2f7a4d",
    man: light ? "#3f9bdc" : "#8fd0ff",
    manLine: light ? "#0d3a63" : "#0b2740"
  };
}

// One square, drawn to fill its button. `ghost` draws the player as a dashed
// outline: with Free Walk on, that is where they stood before this push.
function CellArt({
  code,
  skin,
  ghost
}) {
  if (code === OUTSIDE && !ghost) return null;
  const parts = [];
  const goal = hasGoal(code);
  if (code === WALL) {
    parts.push(/*#__PURE__*/React.createElement("rect", {
      key: "w",
      x: "0",
      y: "0",
      width: "100",
      height: "100",
      fill: skin.wall
    }));
    parts.push(/*#__PURE__*/React.createElement("path", {
      key: "wl",
      d: "M0 33h100M0 67h100M50 0v33M20 33v34M80 33v34M50 67v33",
      stroke: skin.wallLine,
      strokeWidth: "5"
    }));
    parts.push(/*#__PURE__*/React.createElement("path", {
      key: "wh",
      d: "M0 1h100M1 0v100",
      stroke: skin.wallTop,
      strokeWidth: "2"
    }));
  } else if (goal && !hasBox(code)) {
    parts.push(/*#__PURE__*/React.createElement("circle", {
      key: "g",
      cx: "50",
      cy: "50",
      r: "22",
      fill: "none",
      stroke: skin.goal,
      strokeWidth: "7",
      strokeDasharray: "10 7"
    }));
    parts.push(/*#__PURE__*/React.createElement("circle", {
      key: "g2",
      cx: "50",
      cy: "50",
      r: "7",
      fill: skin.goal
    }));
  }
  if (hasBox(code)) {
    const face = goal ? skin.home : skin.crate;
    const edge = goal ? skin.homeEdge : skin.crateEdge;
    parts.push(/*#__PURE__*/React.createElement("rect", {
      key: "b",
      x: "8",
      y: "8",
      width: "84",
      height: "84",
      rx: "6",
      fill: face,
      stroke: edge,
      strokeWidth: "6"
    }));
    parts.push(/*#__PURE__*/React.createElement("path", {
      key: "bp",
      d: "M14 14L86 86M86 14L14 86",
      stroke: edge,
      strokeWidth: "5",
      opacity: ".75"
    }));
    parts.push(/*#__PURE__*/React.createElement("rect", {
      key: "bi",
      x: "28",
      y: "28",
      width: "44",
      height: "44",
      rx: "3",
      fill: "none",
      stroke: edge,
      strokeWidth: "5",
      opacity: ".9"
    }));
  }
  if (hasMan(code)) {
    parts.push(/*#__PURE__*/React.createElement("circle", {
      key: "mh",
      cx: "50",
      cy: "30",
      r: "15",
      fill: skin.man,
      stroke: skin.manLine,
      strokeWidth: "5"
    }));
    parts.push(/*#__PURE__*/React.createElement("path", {
      key: "mb",
      d: "M30 84c0-14 9-24 20-24s20 10 20 24z",
      fill: skin.man,
      stroke: skin.manLine,
      strokeWidth: "5",
      strokeLinejoin: "round"
    }));
  } else if (ghost) {
    parts.push(/*#__PURE__*/React.createElement("g", {
      key: "gh",
      fill: "none",
      stroke: skin.man,
      strokeWidth: "6",
      strokeDasharray: "11 9",
      opacity: ".55"
    }, /*#__PURE__*/React.createElement("circle", {
      cx: "50",
      cy: "30",
      r: "15"
    }), /*#__PURE__*/React.createElement("path", {
      d: "M30 84c0-14 9-24 20-24s20 10 20 24z",
      strokeLinejoin: "round"
    })));
  }
  return /*#__PURE__*/React.createElement("svg", {
    "aria-hidden": "true",
    viewBox: "0 0 100 100",
    width: "100%",
    height: "100%",
    style: {
      display: "block"
    }
  }, parts);
}

// The marks on the three walking buttons: a step along the squares, a step
// across their corner, and a route that goes wherever it likes.
const ICON = {
  "aria-hidden": "true",
  viewBox: "0 0 16 16",
  width: 15,
  height: 15,
  style: {
    flex: "none"
  }
};
function StraightWalkIcon() {
  return /*#__PURE__*/React.createElement("svg", ICON, /*#__PURE__*/React.createElement("path", {
    d: "M2.6 13.4h6.8V4.2",
    stroke: "currentColor",
    strokeWidth: "1.9",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    fill: "none"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M6.9 6.6l2.5-2.8 2.5 2.8",
    stroke: "currentColor",
    strokeWidth: "1.9",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    fill: "none"
  }));
}
function DiagonalWalkIcon() {
  const line = "currentColor";
  return /*#__PURE__*/React.createElement("svg", ICON, /*#__PURE__*/React.createElement("path", {
    d: "M2.5 13.5L12.4 3.6",
    stroke: line,
    strokeWidth: "1.9",
    strokeLinecap: "round"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M7.4 3.2h5.6v5.6",
    stroke: line,
    strokeWidth: "1.9",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    fill: "none"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M2.6 13.4h5.2M2.6 13.4V8.2",
    stroke: line,
    strokeOpacity: ".4",
    strokeWidth: "1.4",
    strokeLinecap: "round"
  }));
}
function FreeWalkIcon() {
  return /*#__PURE__*/React.createElement("svg", ICON, /*#__PURE__*/React.createElement("circle", {
    cx: "2.9",
    cy: "13.1",
    r: "1.6",
    fill: "currentColor"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M4.6 11.8C7.2 9.4 6.4 6 11.4 4.4",
    stroke: "currentColor",
    strokeWidth: "1.8",
    strokeLinecap: "round",
    strokeDasharray: "2.3 2.3",
    fill: "none"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M8.7 2.9l3.6 1.4-1.5 3.3",
    stroke: "currentColor",
    strokeWidth: "1.8",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    fill: "none"
  }));
}

// How the player may walk. Exactly one is on at a time.
const WALKS = [{
  key: "straight",
  label: "Straight Walk",
  Icon: StraightWalkIcon,
  title: "The classic: the player walks up, down, left and right, and every step counts"
}, {
  key: "diagonal",
  label: "Diagonal Walk",
  Icon: DiagonalWalkIcon,
  title: "The player may also step diagonally, when both squares the step passes between are clear. Pushes stay straight"
}, {
  key: "free",
  label: "Free Walk",
  Icon: FreeWalkIcon,
  title: "The player walks anywhere it can reach and the walking costs nothing, so only the pushes are counted. Walls and boxes still block the way"
}];

// ---------------------------------------------------------------------
// the page
// ---------------------------------------------------------------------

const ZOOM_MIN = 12;
const ZOOM_MAX = 64;
const ZOOM_STEP = 6;
const PAD_QUERY = "(max-width: 700px), (pointer: coarse)";
const SPEEDS = [{
  key: "slow",
  label: "Slow",
  ms: 420
}, {
  key: "normal",
  label: "Normal",
  ms: 190
}, {
  key: "fast",
  label: "Fast",
  ms: 90
}, {
  key: "vfast",
  label: "Very Fast",
  ms: 35
}];
const SPEED_STORE = "zen-sokoban-speed";
const PAINTS = [{
  key: "cycle",
  label: "Cycle",
  title: "Tap a square to step it through the pieces; right-click steps back"
}, {
  key: WALL,
  label: "Wall",
  title: "Paint walls"
}, {
  key: FLOOR,
  label: "Floor",
  title: "Paint plain floor"
}, {
  key: GOAL,
  label: "Goal",
  title: "Paint a goal. Painting a goal under a box or the player keeps them"
}, {
  key: BOX,
  label: "Box",
  title: "Paint a box. A box painted on a goal starts home"
}, {
  key: MAN,
  label: "Player",
  title: "Paint the player. There is only ever one, so it moves"
}, {
  key: OUTSIDE,
  label: "Erase",
  title: "Clear the square: outside the level, and a wall to the solver"
}];
// Tapping a square steps through these.
const CYCLE = [FLOOR, WALL, GOAL, BOX, BOX_GOAL, MAN, MAN_GOAL, OUTSIDE];
const TYPE_KEYS = {
  "#": WALL,
  " ": FLOOR,
  "-": FLOOR,
  _: FLOOR,
  ".": GOAL,
  $: BOX,
  "*": BOX_GOAL,
  "@": MAN,
  "+": MAN_GOAL
};
const PHASE_TEXT = {
  scan: "Looking for a way backwards from the finished level",
  pushes: "Searching",
  moves: "Searching",
  tiebreak: "Tidying up the walking",
  fallback: "Looking for any solution that works"
};
function readSpeed() {
  try {
    const v = window.localStorage.getItem(SPEED_STORE);
    if (SPEEDS.some(s => s.key === v)) return v;
  } catch (e) {/* storage blocked */}
  return "normal";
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
    if (mq.addEventListener) {
      mq.addEventListener("change", sync);
      return () => mq.removeEventListener("change", sync);
    }
    mq.addListener(sync);
    return () => mq.removeListener(sync);
  }, [query]);
  return on;
}
const count = n => n >= 1000000 ? (n / 1000000).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1000 ? Math.round(n / 1000) + "k" : String(n);

// The words under the board for a finished search.
function resultMessage(r, mode, free) {
  if (r.status === "invalid") return {
    kind: "error",
    text: r.reason
  };
  if (r.status === "error") return {
    kind: "error",
    text: r.reason
  };
  // The reason itself goes in the popup, so the line under the board stays short.
  if (r.status === "impossible") return {
    kind: "error",
    text: "Impossible."
  };
  if (r.status === "open") {
    return {
      kind: "warn",
      text: "The search ran out of positions to work with before it found an answer, and it can't rule one out either." + (r.bound ? " Any solution needs at least " + plural(r.bound, mode === "moves" ? "move" : "push") + "." : "") + " Keep Searching gives it twice as much to work with."
    };
  }
  if (!r.pushes) return {
    kind: "success",
    text: "Every box is already home: no pushes needed."
  };
  // Free Walk: the walking costs nothing, so there are only pushes to report.
  if (free) {
    const free_note = " Walking is free, so moves are not counted.";
    return r.proven ? {
      kind: "success",
      text: "Solved in " + plural(r.pushes, "push", "pushes") + ", proven fewest: no solution uses fewer." + free_note
    } : {
      kind: "warn",
      text: "Solved in " + plural(r.pushes, "push", "pushes") + ", not proven fewest: the optimal search ran out" + (r.bound ? ", which leaves the fewest somewhere between " + r.bound + " and " + r.pushes + " pushes" : "") + ". Keep Searching tries again with twice the budget." + free_note
    };
  }
  const counts = plural(r.pushes, "push", "pushes") + " (" + plural(r.moves, "move") + ")";
  if (mode === "moves") {
    return r.proven ? {
      kind: "success",
      text: "Solved in " + plural(r.moves, "move") + " (" + plural(r.pushes, "push", "pushes") + "), proven fewest moves: nothing walks less."
    } : {
      kind: "warn",
      text: "Solved in " + plural(r.moves, "move") + " (" + plural(r.pushes, "push", "pushes") + "), not proven fewest: the optimal search ran out of positions, so this is an answer that works rather than the shortest one. Keep Searching tries again with twice as many."
    };
  }
  if (!r.proven) {
    return {
      kind: "warn",
      text: "Solved in " + counts + ", not proven fewest: the optimal search ran out" + (r.bound ? ", which leaves the fewest somewhere between " + r.bound + " and " + r.pushes + " pushes" : "") + ". Keep Searching tries again with twice the budget."
    };
  }
  return {
    kind: "success",
    text: "Solved in " + counts + ", proven fewest pushes: no solution uses fewer." + (r.movesBest ? " The walking is the shortest for that many pushes." : " The walking is short but not proven shortest.")
  };
}
function SokobanSolverTool() {
  // Follows the page theme: the accent maths in the kit is read at render.
  const theme = Kit.useTheme();
  const {
    colors,
    fonts,
    btn
  } = Kit;
  const [w, setW] = useState(START_W);
  const [h, setH] = useState(START_H);
  const [cells, setCells] = useState(() => emptyLevel(START_W, START_H));
  const [mode, setMode] = useState("pushes");
  // Off by default, so every level solves exactly as it did before.
  // How the player walks: "straight" (the classic four ways), "diagonal" or
  // "free". Straight to begin with, so every level solves as it always did.
  const [walk, setWalk] = useState("straight");
  const [paint, setPaint] = useState("cycle");
  const [zoom, setZoom] = useState(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [solved, setSolved] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [cancelled, setCancelled] = useState(false);
  // The reason a level can't be solved at all, shown in a popup over the page.
  const [impossible, setImpossible] = useState(null);
  const [copied, setCopied] = useState({});
  const [speed, setSpeedRaw] = useState(readSpeed);
  const [focusIdx, setFocusIdx] = useState(0);
  const touch = useMedia(PAD_QUERY);
  const workerRef = useRef(null);
  const jobRef = useRef(0);
  const boardRef = useRef(null);
  const fitRef = useRef(null);
  const hoverRef = useRef(null);
  const diag = walk === "diagonal";
  const free = walk === "free";
  const key = w + "x" + h + "|" + (free ? "pushes" : mode) + "|" + walk + "|" + cells;
  const check = useMemo(() => checkLevel(w, h, cells, diag), [w, h, cells, diag]);
  const result = solved && solved.key === key ? solved.result : null;
  const setSpeed = k => {
    setSpeedRaw(k);
    try {
      window.localStorage.setItem(SPEED_STORE, k);
    } catch (e) {/* storage blocked */}
  };
  const stopWorker = () => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
  };
  useEffect(() => () => {
    jobRef.current++;
    stopWorker();
  }, []);

  // Any edit drops the answer and stops a search in progress.
  const busyRef = useRef(false);
  busyRef.current = busy;
  useEffect(() => {
    jobRef.current++;
    if (busyRef.current) stopWorker();
    setBusy(false);
    setProgress(null);
    setCancelled(false);
    // Editing the level answers the popup, so it goes.
    setImpossible(null);
  }, [key]);
  Kit.useSharedLoad(state => {
    const s = decodeShared(state);
    if (!s) return false;
    setW(s.w);
    setH(s.h);
    setCells(s.cells);
    setMode(s.mode);
    setWalk(s.walk);
    return true;
  });

  // ---- editing the level ----
  const setCell = useCallback((i, code) => {
    setCells(prev => {
      if (i < 0 || i >= prev.length || prev[i] === code) return prev;
      const arr = prev.split("");
      // There is only ever one player: painting one moves it.
      if (hasMan(code)) for (let j = 0; j < arr.length; j++) if (hasMan(arr[j])) arr[j] = under(arr[j]);
      arr[i] = code;
      return arr.join("");
    });
  }, []);

  // What painting `pick` onto the square at i gives.
  const paintedValue = (i, pick, back) => {
    const ch = cells[i];
    if (pick === "cycle") {
      const at = CYCLE.indexOf(ch);
      const next = CYCLE[((at < 0 ? 0 : at) + (back ? CYCLE.length - 1 : 1)) % CYCLE.length];
      return next;
    }
    if (back) return OUTSIDE;
    if (pick === GOAL) return hasBox(ch) ? BOX_GOAL : hasMan(ch) ? MAN_GOAL : GOAL;
    if (pick === BOX) return withBox(ch);
    if (pick === MAN) return withMan(ch);
    return pick;
  };
  const resize = (nw, nh) => {
    setCells(prev => fit(w, h, prev, nw, nh));
    setW(nw);
    setH(nh);
  };
  const clearBoard = () => {
    setCells(emptyLevel(w, h));
    setSolved(null);
  };
  const loadLevel = lv => {
    setW(lv.w);
    setH(lv.h);
    setCells(lv.cells);
    setSolved(null);
    return true;
  };

  // A drag paints every square it crosses with the value the first one got.
  const dragRef = useRef(null);
  const pointerHandled = useRef(false);
  const onPointerDown = (e, i) => {
    if (busy) return;
    // With Cycle a touch is left as a click, so a zoomed board still scrolls.
    if (e.pointerType === "touch" && paint === "cycle") return;
    if (e.button !== 0 && e.button !== 2) return;
    const code = paintedValue(i, paint, e.button === 2);
    pointerHandled.current = true;
    setCell(i, code);
    dragRef.current = {
      code,
      last: i,
      id: e.pointerId,
      pick: paint,
      back: e.button === 2
    };
  };
  useEffect(() => {
    const move = e => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.id) return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const cell = el && el.closest ? el.closest("[data-idx]") : null;
      if (!cell) return;
      const i = Number(cell.getAttribute("data-idx"));
      if (i === d.last) return;
      d.last = i;
      // Cycle drags paint what the first square became; the player follows
      // the finger instead of being left behind.
      setCell(i, d.pick === "cycle" ? d.code : paintedValueRef.current(i, d.pick, d.back));
    };
    const up = e => {
      if (!dragRef.current || e.pointerId !== dragRef.current.id) return;
      dragRef.current = null;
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
  const paintedValueRef = useRef(paintedValue);
  paintedValueRef.current = paintedValue;
  const onClick = i => {
    if (busy) return;
    if (pointerHandled.current) {
      pointerHandled.current = false;
      return;
    }
    setCell(i, paintedValue(i, paint, false));
  };
  const onContextMenu = (e, i) => {
    e.preventDefault();
    if (busy) return;
    if (pointerHandled.current) {
      pointerHandled.current = false;
      return;
    }
    setCell(i, paintedValue(i, paint, true));
  };

  // ---- solving ----
  const finish = (id, r) => {
    if (jobRef.current !== id) return;
    setBusy(false);
    setProgress(null);
    setSolved({
      key,
      result: r
    });
    // Proved no order of pushes gets every box home: say so in a popup.
    if (r.status === "impossible") setImpossible(r.reason || "No arrangement of pushes puts every box on a goal: every position the level can reach was tried.");
  };
  const startJob = budget => {
    const job = {
      w,
      h,
      cells,
      mode,
      walk
    };
    const id = ++jobRef.current;
    setBusy(true);
    setCancelled(false);
    setProgress(null);
    setSolved(null);
    let worker = workerRef.current;
    if (!worker && typeof Worker !== "undefined") {
      try {
        worker = workerRef.current = new Worker("sokoban-worker.js");
      } catch (err) {
        worker = null;
      }
    }
    if (!worker) {
      solveHere(id, job, budget);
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
        status: "error",
        reason: "Something went wrong while solving: " + d.error
      } : d.result);
    };
    worker.onerror = e => {
      if (e && e.preventDefault) e.preventDefault();
      stopWorker();
      if (jobRef.current === id) solveHere(id, job, budget);
    };
    worker.postMessage({
      id,
      job,
      budget
    });
  };

  // No workers in this browser: the same solver runs on the page's own
  // thread, on a smaller budget so it can't lock the page up for long.
  const solveHere = (id, job, budget) => {
    const run = () => {
      if (jobRef.current !== id) return;
      let r;
      try {
        r = window.SokobanSolver.solveJob(job, {
          budget: Math.min(budget, 120000)
        });
      } catch (err) {
        r = {
          status: "error",
          reason: "Something went wrong while solving: " + String(err && err.message ? err.message : err)
        };
      }
      finish(id, r);
    };
    if (window.SokobanSolver) {
      setTimeout(run, 30);
      return;
    }
    const script = document.createElement("script");
    script.src = "sokoban-worker.js";
    script.onload = () => setTimeout(run, 10);
    script.onerror = () => finish(id, {
      status: "error",
      reason: "The solver could not be loaded."
    });
    document.head.appendChild(script);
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
  const solve = () => {
    if (busy) return;
    if (!check.ready) {
      setSolved({
        key,
        result: {
          status: "invalid",
          reason: check.error
        }
      });
      return;
    }
    startJob(WORK_BUDGET);
  };
  const keepSearching = () => {
    if (busy || !result) return;
    startJob((result.budget || WORK_BUDGET) * 2);
  };
  const cancel = () => {
    jobRef.current++;
    stopWorker();
    setBusy(false);
    setProgress(null);
    setCancelled(true);
  };

  // ---- playback ----
  const lurd = result && result.status === "solved" ? result.lurd : "";
  const pushList = result && result.status === "solved" && free ? result.pushList : null;
  const states = useMemo(() => free ? pushStates(w, h, cells, pushList) : replayStates(w, h, cells, lurd, diag), [w, h, cells, lurd, diag, free, pushList]);
  const total = states.length - 1;
  const speedMs = (SPEEDS.find(s => s.key === speed) || SPEEDS[1]).ms;
  const playback = Kit.usePlayback(total, speedMs);
  const {
    step,
    setStep,
    togglePlay
  } = playback;
  const shown = states[Math.min(step, states.length - 1)];
  const view = shown.cells;
  const pushedCell = shown.pushed;
  // With Free Walk, where the player stood before jumping to this push.
  const ghostCell = free && shown.from !== undefined ? shown.from : -1;

  // ← and → step, space plays and pauses, unless a text box or a square has
  // the keyboard.
  useEffect(() => {
    if (!total) return undefined;
    const typing = el => {
      if (!el || !el.tagName) return false;
      const tag = el.tagName.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable || !!(el.hasAttribute && el.hasAttribute("data-idx"));
    };
    const onKey = e => {
      if (e.altKey || e.ctrlKey || e.metaKey || typing(e.target)) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setStep(s => s - 1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setStep(s => s + 1);
      } else if (e.key === " " || e.key === "Spacebar") {
        e.preventDefault();
        if (!e.repeat) togglePlay();
      }
    };
    const onKeyUp = e => {
      if ((e.key === " " || e.key === "Spacebar") && !typing(e.target) && !e.altKey && !e.ctrlKey && !e.metaKey) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [total, setStep, togglePlay]);

  // ---- typing and pasting on the board ----
  const ARROWS = {
    ArrowLeft: [0, -1],
    ArrowRight: [0, 1],
    ArrowUp: [-1, 0],
    ArrowDown: [1, 0]
  };
  const focusCell = i => {
    setFocusIdx(i);
    const el = boardRef.current && boardRef.current.querySelector('[data-idx="' + i + '"]');
    if (el) el.focus();
  };
  const onCellKeyDown = (e, i) => {
    const mv = ARROWS[e.key];
    if (mv) {
      e.preventDefault();
      const r = Math.min(h - 1, Math.max(0, Math.floor(i / w) + mv[0]));
      const c = Math.min(w - 1, Math.max(0, i % w + mv[1]));
      focusCell(r * w + c);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const at = hoverRef.current !== null && hoverRef.current !== undefined ? hoverRef.current : i;
    const code = TYPE_KEYS[e.key];
    if (code !== undefined) {
      e.preventDefault();
      setCell(at, code);
    } else if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      setCell(at, OUTSIDE);
    }
  };
  // Typing over a square with the mouse, without clicking it first.
  useEffect(() => {
    const onKey = e => {
      const i = hoverRef.current;
      if (i === null || i === undefined || e.ctrlKey || e.metaKey || e.altKey) return;
      const a = document.activeElement;
      if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable || a.hasAttribute && a.hasAttribute("data-idx"))) return;
      const code = TYPE_KEYS[e.key];
      if (code !== undefined) {
        e.preventDefault();
        setCell(i, code);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setCell]);
  const pasteRef = useRef(null);
  pasteRef.current = text => {
    const lv = parseLevel(text);
    if (!lv) return false;
    loadLevel(lv);
    return true;
  };
  useEffect(() => {
    const onPaste = e => {
      const a = document.activeElement;
      if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable)) return;
      const text = e.clipboardData ? e.clipboardData.getData("text") : "";
      if (text && pasteRef.current(text)) e.preventDefault();
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);
  const copy = (name, text) => {
    Kit.copyText(text).then(ok => {
      setCopied(prev => ({
        ...prev,
        [name]: ok ? "Copied" : "Copy Failed"
      }));
      setTimeout(() => setCopied(prev => ({
        ...prev,
        [name]: null
      })), 1600);
    });
  };
  const DIR_WORDS = {
    u: "up",
    r: "right",
    d: "down",
    l: "left"
  };
  const movesText = () => {
    const r = result;
    // Free Walk: the walking isn't part of the answer, so the pushes are the
    // answer -- each one as the box it moves and the way it goes.
    if (free) {
      const head = "Sokoban " + w + "×" + h + ", " + plural(r.pushes, "push", "pushes") + ", " + (r.proven ? "proven fewest pushes" : "not proven fewest") + ". Free Walk was on: the player walks anywhere it can reach for nothing, so only the pushes are listed and moves are not counted.";
      const lines = (r.pushList || []).map((p, i) => i + 1 + ". box at " + place(w, p.box) + " pushed " + (DIR_WORDS[p.dir] || p.dir));
      return [head, ...lines, ""].join("\n");
    }
    const head = "Sokoban " + w + "×" + h + ", " + plural(r.pushes, "push", "pushes") + ", " + plural(r.moves, "move") + ", " + (r.proven ? mode === "moves" ? "proven fewest moves" : "proven fewest pushes" : "not proven fewest") + ". Lowercase walks, uppercase pushes (L U R D)." + (diag ? " Diagonal walking was on: u.l, u.r, d.r and d.l are diagonal steps, one move each." : "");
    return head + "\n" + r.lurd + "\n";
  };

  // ---- sizes and colours ----
  const fitSize = Kit.useFitCellSize(fitRef, {
    count: w,
    gap: 0,
    min: ZOOM_MIN,
    max: 52,
    extra: 6
  });
  const cell = zoom !== null ? zoom : fitSize;
  const accent = Kit.accent;
  const ink = Kit.accentInk;
  const light = theme === "light";
  const grid = light ? "rgba(20,24,32,.10)" : "rgba(236,237,238,.09)";
  const skin = boardSkin(light, light ? Kit.accent : ink, Kit.mixHex);
  const floorBg = light ? "rgba(255,255,255,.72)" : "rgba(255,255,255,.045)";

  // ---- the legend in the information panel ----
  // Every entry is drawn by the board's own CellArt, so the legend can't
  // drift from the squares themselves.
  const LEG = 26;
  const legendCell = (code, extra, ghost) => /*#__PURE__*/React.createElement("span", {
    style: {
      width: LEG,
      height: LEG,
      boxSizing: "border-box",
      display: "block",
      overflow: "hidden",
      border: "1px solid " + (code === WALL ? "transparent" : grid),
      background: code === WALL ? "transparent" : floorBg,
      ...extra
    }
  }, /*#__PURE__*/React.createElement(CellArt, {
    code: code,
    skin: skin,
    ghost: ghost
  }));
  const legendItems = [{
    symbol: legendCell(WALL),
    name: "Wall",
    text: "blocks the player and the boxes. Erased squares and the edge count as walls too."
  }, {
    symbol: legendCell(FLOOR),
    name: "Floor",
    text: "a square the player can walk on."
  }, {
    symbol: legendCell(GOAL),
    name: "Goal",
    text: "where a box has to end up. The goals are the end state."
  }, {
    symbol: legendCell(BOX),
    name: "Box",
    text: "a crate: the player pushes it, never pulls."
  }, {
    symbol: legendCell(BOX_GOAL),
    name: "Box on a goal",
    text: "home, and green. Every box home finishes the level."
  }, {
    symbol: legendCell(MAN),
    name: "Player",
    text: "there is only ever one."
  }, {
    symbol: legendCell(MAN_GOAL),
    name: "Player on a goal",
    text: "the player standing on an empty goal."
  }, {
    symbol: legendCell(BOX, {
      boxShadow: "inset 0 0 0 3px " + ink + ", 0 0 10px " + Kit.accentRgba(0.5)
    }),
    name: "Being pushed",
    text: "outlined during playback: the box this move moves."
  }, {
    symbol: /*#__PURE__*/React.createElement("span", {
      style: {
        font: "700 12px/1 " + fonts.mono,
        color: colors.inkDim,
        whiteSpace: "nowrap"
      }
    }, "l ", /*#__PURE__*/React.createElement("span", {
      style: {
        color: ink
      }
    }, "L")),
    name: "Moves",
    text: "lowercase l, u, r, d is a step; uppercase L, U, R, D is a push."
  }, {
    symbol: /*#__PURE__*/React.createElement("span", {
      style: {
        font: "700 12px/1 " + fonts.mono,
        color: ink,
        whiteSpace: "nowrap"
      }
    }, "u.r"),
    name: "Diagonal step",
    text: "with Diagonal Walk on, u.l, u.r, d.r and d.l are the diagonal steps, one move each. The dot keeps u.r from being read as u then r."
  }, {
    symbol: legendCell(FLOOR, null, true),
    name: "Jumped from",
    text: "with Free Walk on the walking costs nothing, so playback goes from push to push: the dashed figure is where the player stood before this one."
  }, {
    symbol: /*#__PURE__*/React.createElement("span", {
      style: {
        font: "700 12px/1 " + fonts.mono,
        color: ink,
        whiteSpace: "nowrap"
      }
    }, "1. \u2191"),
    name: "Pushes",
    text: "with Free Walk on there are no moves to write down, so Copy Moves lists the pushes instead: the box each one moves and the way it goes."
  }];

  // ---- words ----
  let status = "";
  let statusKind = "neutral";
  if (busy) {
    const p = progress;
    const label = p ? PHASE_TEXT[p.phase] || "Searching" : "Searching";
    status = p ? label + (p.bound ? " " + plural(p.bound, mode === "moves" ? "move" : "push") : "") + "… " + count(p.nodes) + " positions" : "Searching…";
  } else if (cancelled) {
    status = "Search cancelled. Press Solve to start again.";
    statusKind = "warn";
  } else if (result) {
    const m = resultMessage(result, mode, free);
    status = m.text;
    statusKind = m.kind;
  } else if (check.error) {
    status = check.error;
    statusKind = "warn";
  } else if (check.warn) {
    status = check.warn;
    statusKind = "warn";
  }
  const sectionTitle = {
    margin: 0,
    textAlign: "center",
    font: "700 clamp(1.5rem,4vw,1.9rem)/1.1 " + fonts.display,
    letterSpacing: ".05em",
    color: "var(--iXffffff)",
    textShadow: Kit.sectionTitleGlow()
  };
  const playing = total > 0;
  const atEnd = playing && step === total;
  const squares = [];
  for (let i = 0; i < w * h; i++) {
    const code = view[i] || OUTSIDE;
    const r = Math.floor(i / w),
      c = i % w;
    const isPushed = i === pushedCell;
    const isGhost = i === ghostCell;
    const label = "Row " + (r + 1) + ", column " + (c + 1) + ": " + (code === OUTSIDE ? "outside the level" : code === WALL ? "wall" : code === BOX ? "box" : code === BOX_GOAL ? "box on a goal" : code === MAN ? "player" : code === MAN_GOAL ? "player on a goal" : code === GOAL ? "goal" : "floor") + (isGhost ? ", where the player jumped from" : "");
    squares.push(/*#__PURE__*/React.createElement("button", {
      key: i,
      type: "button",
      "data-idx": i,
      "data-code": code,
      "data-pushed": isPushed ? "" : undefined,
      "data-ghost": isGhost ? "" : undefined,
      tabIndex: i === Math.min(focusIdx, w * h - 1) ? 0 : -1,
      "aria-label": label,
      title: label,
      onFocus: () => setFocusIdx(i),
      onPointerDown: e => onPointerDown(e, i),
      onPointerEnter: () => {
        hoverRef.current = i;
      },
      onClick: () => onClick(i),
      onContextMenu: e => onContextMenu(e, i),
      onKeyDown: e => onCellKeyDown(e, i),
      style: {
        width: cell,
        height: cell,
        padding: 0,
        margin: 0,
        boxSizing: "border-box",
        display: "block",
        overflow: "hidden",
        cursor: busy ? "default" : "pointer",
        border: code === OUTSIDE || code === WALL ? "1px solid transparent" : "1px solid " + grid,
        background: code === OUTSIDE ? "transparent" : code === WALL ? "transparent" : floorBg,
        boxShadow: isPushed ? "inset 0 0 0 3px " + ink + ", 0 0 14px " + Kit.accentRgba(0.5) : "none",
        outlineOffset: -2,
        touchAction: paint === "cycle" ? "manipulation" : "none",
        transition: "box-shadow .12s ease"
      }
    }, /*#__PURE__*/React.createElement(CellArt, {
      code: code,
      skin: skin,
      ghost: isGhost
    })));
  }
  const paintButton = (p, extra) => /*#__PURE__*/React.createElement("button", {
    key: p.key,
    type: "button",
    "data-paint": p.key,
    "aria-pressed": paint === p.key,
    title: p.title,
    onClick: () => setPaint(p.key),
    style: {
      ...btn(paint === p.key),
      minHeight: 36,
      ...extra
    }
  }, p.label);
  return /*#__PURE__*/React.createElement(Kit.ToolPage, null, /*#__PURE__*/React.createElement(Kit.ToolHeader, {
    title: "Sokoban Solver",
    infoOpen: infoOpen,
    onToggleInfo: () => setInfoOpen(!infoOpen)
  }), /*#__PURE__*/React.createElement(Kit.InfoPanel, {
    open: infoOpen
  }, /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "What it does"
  }, "Sokoban is the warehouse puzzle: you push crates, one at a time, never pulling, until every crate stands on a goal. Draw a level, or paste one, and this finds a way through it and plays it back \u2014 by default with the fewest pushes there is, and it says so when that is proven."), /*#__PURE__*/React.createElement(Kit.InfoSteps, {
    items: ["Set the Width and Height, and pick what to count: Fewest Pushes (with the walking kept short too) or Fewest Moves, where every step the player takes counts. Then pick how the player walks: Straight Walk, Diagonal Walk or Free Walk. It starts on Straight Walk, so levels play the classic way until you ask for more.", "Draw the level. Pick Wall, Floor, Goal, Box, Player or Erase and click or drag across the board; with Cycle a click steps a square through the pieces and a right-click steps back. A box painted on a goal starts home, and painting a goal under a box or the player keeps them where they are. There is only ever one player, so painting one moves it. You can also point at a square and type #, ., $, *, @, + or space.", "Or paste a level in the usual text form anywhere on the page: # wall, space floor, . goal, $ box, * box on a goal, @ player, + player on a goal. The board resizes to fit it. Copy Level copies what you have drawn back out in the same form.", "Press Solve. Hard levels show how far the search has got and can be cancelled; Keep Searching gives it twice as much to work with.", "Play the answer back with the controls, the ← and → keys, or space to play and pause. The crate being pushed is outlined, and the move being made is named under the board. Copy Moves copies the solution as LURD text."]
  }), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Legend"
  }, /*#__PURE__*/React.createElement(Kit.LegendList, {
    items: legendItems
  })), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "How the player walks"
  }, "Three choices, and exactly one is on at a time. ", /*#__PURE__*/React.createElement("b", null, "Straight Walk"), " is the classic game: the player walks up, down, left and right, one square a step, and every step is a move. ", /*#__PURE__*/React.createElement("b", null, "Diagonal Walk"), " adds the four diagonal steps, but only when both squares the step passes between are clear, so there is no squeezing past the corner of a wall, past a box, or between two boxes. Pushes stay straight: a diagonal step never moves a crate. Each one counts as one move and is written as its two letters joined with a dot \u2014 u.l, u.r, d.r, d.l \u2014 so it can't be read as two separate steps. ", /*#__PURE__*/React.createElement("b", null, "Free Walk"), " goes further: the player walks anywhere it can get to and the walking costs nothing, so only the pushes are counted. Walls and boxes still block the way, so the player must still have a real path to the square it pushes from; what goes is the counting. Fewest Moves is switched off while it is on, because there are no moves to count, playback jumps straight from push to push with a dashed figure left where the player was, and Copy Moves lists the pushes instead of LURD text."), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Why the answer doesn't change"
  }, "Whichever of the three is on, the player can reach exactly the same squares: a diagonal step only exists when both squares beside it are clear, so it is a short cut the player could have walked the long way round, and free walking is that same walking with the counting turned off. So the same levels can be solved, the same pushes are on offer, and the fewest pushes is the same number in all three. What changes is the walking \u2014 and with it the move count, which Free Walk drops altogether. The choice travels in Copy Link and is remembered with the level, and a link made before these options existed opens on Straight Walk."), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "The end state"
  }, "The goals are the end state: the level is finished the moment every box stands on a goal, so painting goals is how you set what the puzzle has to reach. Paint a goal under a box for one that starts home, or under the player to keep them both. A level needs as many goals as boxes."), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Good to know"
  }, "Solutions are written the standard way, one letter a move: l, u, r and d are steps, and L, U, R and D are pushes, so LURD text pastes straight into other Sokoban programs; with Diagonal Walk on the diagonal steps join them as u.l, u.r, d.r and d.l, and with Free Walk on Copy Moves lists the pushes as the box each one moves and the way it goes. Either way the top line says which walking was on. Fewest pushes means no solution moves crates fewer times; among those, the tool also looks for the one with the least walking, and says when it has proved that too. Squares you erase are outside the level and count as walls, and so does the edge of the board. Copy Link makes a link that reopens this level, and the last level is remembered on this device."), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Limits"
  }, "Sokoban is one of the hardest puzzles to solve by machine, and the number of positions grows very fast with the number of crates. The search is given a fixed number of positions, the same on every device, so answers don't change from one machine to another; a hard level can take half a minute of it, with the count shown as it goes. Levels up to about seven crates are usually proven; beyond that the tool falls back to a search that runs the level backwards from the finished position, which is good at rooms that have to be packed in the right order but only finds a good answer rather than the best, and it says \"not proven fewest\" when that happens. \"Impossible\" is only ever said when a crate is provably stuck or a search has been through every position that could still lead anywhere. Fewest Moves is the harder of the two to prove, because the player's exact square matters as well as the crates.")), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true,
    "data-panel": "settings"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 14,
      alignItems: "stretch",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement(Kit.Stepper, {
    id: "sokoban-width",
    label: "Width",
    accent: colors.blue,
    value: w,
    min: MIN_W,
    max: MAX_W,
    disabled: busy,
    onChange: v => resize(v, h)
  }), /*#__PURE__*/React.createElement(Kit.Stepper, {
    id: "sokoban-height",
    label: "Height",
    accent: colors.green,
    value: h,
    min: MIN_H,
    max: MAX_H,
    disabled: busy,
    onChange: v => resize(w, v)
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 8,
      justifyContent: "center",
      alignItems: "stretch"
    }
  }, /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "What to count",
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 8,
      justifyContent: "center"
    }
  }, [["pushes", "Fewest Pushes", "Count crate pushes, and keep the walking short as well"], ["moves", "Fewest Moves", "Count every step the player takes, walking included"]].map(([k, label, title]) => /*#__PURE__*/React.createElement("button", {
    key: k,
    type: "button",
    "data-mode": k,
    "aria-pressed": (free ? "pushes" : mode) === k,
    disabled: busy || free && k === "moves",
    title: free && k === "moves" ? "Free Walk doesn't count the walking, so there are no moves to count: pick Straight Walk or Diagonal Walk to count them" : title,
    onClick: () => setMode(k),
    style: {
      ...btn((free ? "pushes" : mode) === k),
      minHeight: 38,
      padding: "0 14px",
      ...(free && k === "moves" ? {
        opacity: 0.45,
        cursor: "default"
      } : null)
    }
  }, label))), /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Walking",
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 8,
      justifyContent: "center"
    }
  }, WALKS.map(wk => /*#__PURE__*/React.createElement("button", {
    key: wk.key,
    type: "button",
    "data-walk": wk.key,
    "data-action": wk.key === "diagonal" ? "diagonal" : undefined,
    "aria-pressed": walk === wk.key,
    title: wk.title,
    disabled: busy,
    onClick: () => {
      setWalk(wk.key);
      if (wk.key === "free") setMode("pushes");
    },
    style: {
      ...btn(walk === wk.key),
      minHeight: 38,
      padding: "0 14px"
    }
  }, /*#__PURE__*/React.createElement(wk.Icon, null), wk.label)))), touch ? null : /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Paint",
    "data-paints": true,
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 8,
      justifyContent: "center"
    }
  }, PAINTS.map(p => paintButton(p)))), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true,
    "data-panel": "board",
    "data-ms": result && result.ms !== undefined ? result.ms : undefined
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
  }, "\u2212")), /*#__PURE__*/React.createElement("div", {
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
    "aria-label": "Sokoban level, " + w + " by " + h,
    onContextMenu: e => e.preventDefault(),
    onPointerLeave: () => {
      hoverRef.current = null;
    },
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(" + w + ", " + cell + "px)",
      width: "max-content",
      margin: "0 auto",
      padding: 4,
      background: light ? "rgba(20,24,32,.05)" : "rgba(8,9,12,.4)",
      border: "1px solid " + (light ? "rgba(20,24,32,.16)" : "rgba(236,237,238,.12)"),
      boxShadow: light ? "0 6px 18px rgba(20,24,32,.08)" : "0 10px 26px rgba(0,0,0,.28)",
      userSelect: "none",
      WebkitUserSelect: "none"
    }
  }, squares)), touch ? /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Paint",
    "data-pad": true,
    style: {
      display: "grid",
      gridTemplateColumns: "repeat(3, 1fr)",
      gap: 6,
      width: "min(320px, 100%)"
    }
  }, PAINTS.map(p => paintButton(p, {
    minHeight: 44,
    ...(p.key === "cycle" ? {
      gridColumn: "1 / -1"
    } : null)
  }))) : null, /*#__PURE__*/React.createElement(Kit.ActionBar, null, /*#__PURE__*/React.createElement(Kit.SolveButton, {
    onClick: solve,
    busy: busy,
    busyLabel: "Searching"
  }), busy ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "cancel",
    onClick: cancel,
    title: "Stop the search"
  }, "Cancel") : /*#__PURE__*/React.createElement(Kit.ClearButton, {
    onClick: clearBoard,
    title: "Empty the board back to four walls and a floor"
  })), /*#__PURE__*/React.createElement(Kit.ActionBar, null, playing ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "copy-moves",
    onClick: () => copy("moves", movesText()),
    title: free ? "Copy the pushes as a list: the box each one moves and the way it goes" : "Copy the solution as LURD text"
  }, copied.moves || "Copy Moves") : null, /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "copy-level",
    onClick: () => copy("level", levelText(w, h, cells) + "\n"),
    title: "Copy the level as standard Sokoban text"
  }, copied.level || "Copy Level"), !busy && result && (result.status === "open" || result.status === "solved" && result.proven === false) ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "keep-searching",
    onClick: keepSearching,
    title: "Search again with twice as many positions, to try to prove the answer is the fewest"
  }, "Keep Searching") : null, /*#__PURE__*/React.createElement(Kit.CopyLinkButton, {
    getState: () => shareState(w, h, cells, mode, walk),
    disabled: busy
  })), playing ? /*#__PURE__*/React.createElement("div", {
    "data-playback": true,
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: 8,
      width: "100%"
    }
  }, /*#__PURE__*/React.createElement(Kit.Playback, {
    step: step,
    total: total,
    playing: playback.playing,
    setStep: setStep,
    togglePlay: togglePlay
  }), /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Playback speed",
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 6,
      justifyContent: "center"
    }
  }, SPEEDS.map(s => /*#__PURE__*/React.createElement("button", {
    key: s.key,
    type: "button",
    "data-speed": s.key,
    "aria-pressed": speed === s.key,
    onClick: () => setSpeed(s.key),
    style: {
      ...btn(speed === s.key),
      minHeight: 32
    }
  }, s.label))), /*#__PURE__*/React.createElement("span", {
    "data-pushes": true,
    style: {
      ...Kit.smallLabel,
      color: atEnd && solvedNow(view) ? colors.green : colors.inkDim
    }
  }, "Push " + shown.pushes + " of " + result.pushes + (atEnd && solvedNow(view) ? " — every box home" : "")), free ? null : /*#__PURE__*/React.createElement("span", {
    "data-move": true,
    style: {
      ...Kit.smallLabel,
      color: colors.inkDim
    }
  }, step > 0 ? "Move " + step + " of " + total + ": " + shown.move : "Start of " + plural(total, "move"))) : null, busy ? /*#__PURE__*/React.createElement("div", {
    role: "progressbar",
    "aria-label": "Searching",
    style: {
      width: "min(320px, 100%)",
      height: 4,
      background: "var(--bN12)",
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      width: "100%",
      height: "100%",
      background: accent,
      animation: "pulse 1.1s ease infinite"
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
module.exports = {
  SokobanSolverTool,
  parseLevel,
  levelText,
  emptyLevel,
  fit,
  markOutside,
  checkLevel,
  replayStates,
  pushStates,
  reachable,
  readMove,
  shareState,
  decodeShared,
  MIN_W,
  MAX_W,
  MIN_H,
  MAX_H,
  WORK_BUDGET
};