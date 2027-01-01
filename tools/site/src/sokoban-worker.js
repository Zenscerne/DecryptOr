// Sokoban Solver: the search. It runs off the main thread (the page starts
// this file as a Web Worker, and terminates it to cancel), and the same file
// loads in Node for the tests and as a plain script when a browser has no
// workers.
//
// How it searches
//   A position is the set of box squares plus where the player can get to.
//   Pushes are the only moves that matter: the walking in between is worked
//   out afterwards with a shortest path. For the fewest pushes, the player's
//   whole reachable area is one state, named by its top-left square, and an
//   A* search runs over pushes with a transposition table (Zobrist hashes,
//   every hit checked square by square, so a hash collision can never merge
//   two different positions).
//
//   The lower bound is the cheapest way to send each box to its own goal,
//   counting pushes on an empty board (the Hungarian algorithm over push
//   distances). Other boxes and the player are ignored, so it never
//   overestimates, and one push changes it by at most one, so the first
//   solution A* takes off the queue has the fewest pushes possible. Boxes
//   that are home for good count as walls in that sum, which both raises it
//   and catches a goal room whose way in has been blocked off.
//
//   A second, smaller search then keeps the exact player square and looks,
//   among the solutions with that many pushes, for the fewest moves. For
//   "Fewest Moves" it is that exact-square search from the start, ordered by
//   moves and then pushes.
//
//   Before all that, a short search runs backwards from the finished level,
//   pulling boxes towards where they started. It costs an eighth of the
//   budget and earns it back twice over: running out of positions there is
//   a proof that the level can't be solved, and a way through found there
//   is kept, both as the answer if the proper search runs out and as a
//   ceiling that lets the proof stop as soon as its bound reaches it.
//
// What it prunes (each rule only ever removes positions that can't be solved,
// or, for the corrals, only ever removes ways of reaching the same position
// with the same number of pushes)
//   - dead squares: a box pushed onto a square from which no push sequence
//     reaches any goal, even on an empty board;
//   - freeze deadlocks: a box that can move along neither axis (a wall, or a
//     box that is itself stuck, on either side of each axis, or dead squares
//     on both sides) while that box or one it leans on is off a goal. A 2×2
//     block of boxes and walls is a special case of this;
//   - bipartite deadlocks: positions where the boxes can't each reach a
//     different goal (the matching has no finite cost);
//   - PI-corral pruning: when the player is fenced out of an unfinished
//     area and every push of the fence the player could ever make goes into
//     it and can be made now, only those pushes are tried (see corral()).
//
// Diagonal walking (job.diag, off by default)
//   With it on the player may also step diagonally, but only when both
//   squares the step passes between are clear: no squeezing past a wall
//   corner, past a box, or between two boxes. A diagonal step never pushes,
//   and counts as one move.
//
//   Because both of those squares are clear, every diagonal step could also
//   be walked as the two straight steps through either of them. So the set of
//   squares the player can reach is exactly the same either way, and with it
//   the pushes on offer, the state normalisation, the deadlocks and whether
//   the level can be solved at all. Only the walking distances get shorter,
//   which is what the move counts are made of: the fewest pushes and the
//   proof behind it never change, the fewest moves does. (The Node tests
//   check the reachable sets really are identical, level by level.)
//
// Free Walk (job.walk === "free")
//   The other option: the player walks anywhere it can get to and the walking
//   costs nothing, so only the pushes are counted. Walls and boxes still block
//   the route, which is exactly the condition the push search already uses --
//   a push is only on offer when the player can reach the square behind the
//   box -- so this is the fewest-pushes search unchanged, with the walking
//   left out of the answer instead of worked out afterwards. The same levels
//   can be solved and the fewest pushes is the same number as with either kind
//   of walking; what goes is the move count, the tie-break search that
//   shortens the walking, and the LURD text, which becomes a list of pushes.
//   walkPushes() checks each push the way the page plays it: the box is there,
//   the square in front is clear, and the player really can walk to the square
//   behind it.
//
// Budgets are counted in positions stored, never in time, so the same level
// gives the same answer on every device.

(function () {
  "use strict";

  const DIR_LETTERS = "urdl";
  const DR = [-1, 0, 1, 0];
  const DC = [0, 1, 0, -1];
  // The four diagonals, each as the two straight directions it lies between:
  // those are also the two squares the step passes between, which both have
  // to be clear. Written vertical letter first, joined with a dot, so a
  // diagonal step can never be read as two straight ones.
  const DIAG = [[0, 3], [0, 1], [2, 1], [2, 3]];
  const DIAG_TEXT = ["u.l", "u.r", "d.r", "d.l"];
  // straight direction pair -> diagonal number
  const DIAG_OF = {};
  for (let j = 0; j < 4; j++) DIAG_OF[DIAG[j][0] * 4 + DIAG[j][1]] = j;
  const INF = 0xffff;
  const BIG = 1e6;
  const DEFAULT_BUDGET = 1000000;
  const FALLBACK_WEIGHT = 5;
  const REVERSE_WEIGHT = 3;
  const TIE_BUDGET_MIN = 120000;
  const MAX_W = 30;
  const MAX_H = 20;

  // One character per square:
  //   o outside   # wall   _ floor   . goal
  //   $ box   * box on a goal   @ player   + player on a goal
  const hasGoal = (ch) => ch === "." || ch === "*" || ch === "+";
  const hasBox = (ch) => ch === "$" || ch === "*";
  const hasPlayer = (ch) => ch === "@" || ch === "+";
  const blocks = (ch) => ch === "#" || ch === "o";
  const where = (w, i) => "row " + (Math.floor(i / w) + 1) + ", column " + ((i % w) + 1);

  // ---------------------------------------------------------------------
  // the level: squares the player can reach, push distances, dead squares
  // ---------------------------------------------------------------------

  function prepare(w, h, cells, diag) {
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > MAX_W || h > MAX_H ||
      typeof cells !== "string" || cells.length !== w * h || /[^o#_.$*@+]/.test(cells)) {
      return { error: "That isn't a level this tool can read." };
    }
    const players = [];
    let boxCount = 0, goalCount = 0;
    for (let i = 0; i < cells.length; i++) {
      if (hasPlayer(cells[i])) players.push(i);
      if (hasBox(cells[i])) boxCount++;
      if (hasGoal(cells[i])) goalCount++;
    }
    if (players.length === 0) return { error: "Place the player (@) first." };
    if (players.length > 1) return { error: "There are " + players.length + " players; a level has exactly one." };
    if (boxCount === 0) return { error: "Add at least one box and one goal." };
    if (boxCount !== goalCount) return { error: "There are " + boxCount + (boxCount === 1 ? " box" : " boxes") + " but " + goalCount + (goalCount === 1 ? " goal" : " goals") + "; they must match." };

    // The squares the player could ever stand on or push a box through:
    // everything joined to the player by squares that aren't walls. Squares
    // off the board count as walls.
    const inside = new Uint8Array(w * h);
    const stack = [players[0]];
    inside[players[0]] = 1;
    while (stack.length) {
      const c = stack.pop();
      const r = Math.floor(c / w), col = c % w;
      for (let d = 0; d < 4; d++) {
        const rr = r + DR[d], cc = col + DC[d];
        if (rr < 0 || rr >= h || cc < 0 || cc >= w) continue;
        const n = rr * w + cc;
        if (inside[n] || blocks(cells[n])) continue;
        inside[n] = 1;
        stack.push(n);
      }
    }
    // Boxes sealed off on goals are finished already and play no part.
    for (let i = 0; i < cells.length; i++) {
      if (inside[i]) continue;
      if (hasBox(cells[i]) && !hasGoal(cells[i])) return { error: "The box at " + where(w, i) + " can never be reached: it is walled off from the player." };
      if (hasGoal(cells[i]) && !hasBox(cells[i])) return { error: "The goal at " + where(w, i) + " can never be reached: it is walled off from the player." };
    }

    const cellOf = [];
    const idxOf = new Int32Array(w * h).fill(-1);
    for (let i = 0; i < cells.length; i++) if (inside[i]) { idxOf[i] = cellOf.length; cellOf.push(i); }
    const N = cellOf.length;
    const nb = new Int32Array(N * 4).fill(-1);
    const goal = new Uint8Array(N);
    const goals = [], boxes = [];
    for (let k = 0; k < N; k++) {
      const c = cellOf[k];
      const r = Math.floor(c / w), col = c % w;
      for (let d = 0; d < 4; d++) {
        const rr = r + DR[d], cc = col + DC[d];
        if (rr < 0 || rr >= h || cc < 0 || cc >= w) continue;
        nb[k * 4 + d] = idxOf[rr * w + cc];
      }
      if (hasGoal(cells[c])) { goal[k] = 1; goals.push(k); }
      if (hasBox(cells[c])) boxes.push(k);
    }
    const G = goals.length;

    // The diagonal steps, for when diagonal walking is on. dTo[x * 4 + j] is
    // where diagonal j from x lands, and dA/dB are the two squares it passes
    // between; all three must be on the board and off a wall for the step to
    // exist at all, and the two between squares must also be free of boxes
    // when the step is taken.
    const dTo = new Int32Array(N * 4).fill(-1);
    const dA = new Int32Array(N * 4).fill(-1);
    const dB = new Int32Array(N * 4).fill(-1);
    for (let x = 0; x < N; x++) {
      for (let j = 0; j < 4; j++) {
        const pa = nb[x * 4 + DIAG[j][0]], pb = nb[x * 4 + DIAG[j][1]];
        if (pa < 0 || pb < 0) continue;
        const t = nb[pa * 4 + DIAG[j][1]];
        if (t < 0) continue;
        dTo[x * 4 + j] = t; dA[x * 4 + j] = pa; dB[x * 4 + j] = pb;
      }
    }

    // dist[g * N + x]: the fewest pushes that take a box from x to goal g on
    // an otherwise empty board. Worked backwards from the goal: a box now at
    // p came from p - d if the player could stand at p - 2d to push it.
    const dist = new Uint16Array(G * N).fill(INF);
    const queue = new Int32Array(N);
    for (let g = 0; g < G; g++) {
      const base = g * N;
      let head = 0, tail = 0;
      dist[base + goals[g]] = 0;
      queue[tail++] = goals[g];
      while (head < tail) {
        const p = queue[head++];
        for (let d = 0; d < 4; d++) {
          const x = nb[p * 4 + (d ^ 2)];
          if (x < 0) continue;
          const y = nb[x * 4 + (d ^ 2)];
          if (y < 0 || dist[base + x] !== INF) continue;
          dist[base + x] = dist[base + p] + 1;
          queue[tail++] = x;
        }
      }
    }
    const dead = new Uint8Array(N);
    for (let x = 0; x < N; x++) {
      let ok = false;
      for (let g = 0; g < G && !ok; g++) if (dist[g * N + x] !== INF) ok = true;
      if (!ok) dead[x] = 1;
    }

    // Fixed pseudo-random Zobrist keys, so runs are repeatable.
    let seed = 0x2545f491;
    const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed | 0; };
    const zBox = new Int32Array(N), zPlayer = new Int32Array(N);
    for (let x = 0; x < N; x++) { zBox[x] = rnd(); zPlayer[x] = rnd(); }

    return {
      w, h, cells, N, cellOf, idxOf, nb, goal, goals, G, dist, dead, zBox, zPlayer,
      diag: !!diag, dTo, dA, dB,
      boxes: boxes.sort((a, b) => a - b), player: idxOf[players[0]], k: boxes.length
    };
  }

  // ---------------------------------------------------------------------
  // positions, stored in flat typed arrays
  // ---------------------------------------------------------------------

  function makeStore(k) {
    const S = {
      k, stride: k + 1, count: 0, cap: 0,
      data: new Uint16Array(0), parent: new Int32Array(0), from: new Uint16Array(0), dir: new Uint8Array(0),
      g: new Int32Array(0), m: new Int32Array(0), h: new Uint16Array(0), hash: new Int32Array(0), closed: new Uint8Array(0),
      table: new Int32Array(1 << 12), mask: (1 << 12) - 1, slot: 0
    };
    grow(S, 1 << 12);
    return S;
  }

  function grow(S, cap) {
    const copy = (old, Type, size) => { const a = new Type(size); a.set(old); return a; };
    S.data = copy(S.data, Uint16Array, cap * S.stride);
    S.parent = copy(S.parent, Int32Array, cap);
    S.from = copy(S.from, Uint16Array, cap);
    S.dir = copy(S.dir, Uint8Array, cap);
    S.g = copy(S.g, Int32Array, cap);
    S.m = copy(S.m, Int32Array, cap);
    S.h = copy(S.h, Uint16Array, cap);
    S.hash = copy(S.hash, Int32Array, cap);
    S.closed = copy(S.closed, Uint8Array, cap);
    S.cap = cap;
  }

  function rehash(S) {
    const size = S.table.length * 2;
    const table = new Int32Array(size);
    const mask = size - 1;
    for (let id = 0; id < S.count; id++) {
      let s = S.hash[id] & mask;
      while (table[s]) s = (s + 1) & mask;
      table[s] = id + 1;
    }
    S.table = table;
    S.mask = mask;
  }

  // The id of the stored position with these boxes and this player square,
  // or -1 (leaving S.slot at the empty slot where it would go).
  function find(S, hash, boxes, player) {
    const { table, mask, data, stride, k } = S;
    let s = hash & mask;
    for (;;) {
      const e = table[s];
      if (!e) { S.slot = s; return -1; }
      const id = e - 1;
      if (S.hash[id] === hash) {
        const o = id * stride;
        if (data[o + k] === player) {
          let same = true;
          for (let i = 0; i < k; i++) if (data[o + i] !== boxes[i]) { same = false; break; }
          if (same) return id;
        }
      }
      s = (s + 1) & mask;
    }
  }

  function insert(S, hash, boxes, player) {
    if (S.count >= S.cap) grow(S, S.cap * 2);
    const id = S.count++;
    const o = id * S.stride;
    for (let i = 0; i < S.k; i++) S.data[o + i] = boxes[i];
    S.data[o + S.k] = player;
    S.hash[id] = hash;
    S.table[S.slot] = id + 1;
    if (S.count * 2 > S.table.length) rehash(S);
    return id;
  }

  // ---------------------------------------------------------------------
  // the search machinery shared by every search: flood fills, the freeze
  // test, and the matching lower bound
  // ---------------------------------------------------------------------

  function makeTools(L) {
    const { N, k, nb, goal, dead, dist, G, dTo, dA, dB } = L;
    const diag = !!L.diag;
    const boxAt = new Uint8Array(N);
    const stamp = new Int32Array(N);
    const stamp2 = new Int32Array(N);
    const walk = new Int32Array(N);
    const stack = new Int32Array(N);
    let st = 0, st2 = 0;

    // Marks every square the player can reach from `start` (stamp === st).
    //
    // Diagonal walking doesn't change which squares these are. A diagonal step
    // is only legal when both squares it passes between are clear, and each of
    // those is a straight step from where the player stands and a straight
    // step from where it lands, so anywhere a diagonal reaches the straight
    // steps reach too. So this stays a four-way fill whichever way the player
    // walks, and the searches that only ask *which* squares -- the pushes on
    // offer, the corral pruning, the area a position is named by -- are the
    // same either way, at the same speed. Only the walking *distances* differ,
    // and those come from reachDist below, which does walk the diagonals.
    // (soko-diag/compare.js checks the two fills really do agree, level by
    // level, and the page's own reachable() is written the same way.)
    function reach(start) {
      st++;
      let top = 0;
      stack[top++] = start;
      stamp[start] = st;
      while (top) {
        const c = stack[--top];
        const o = c * 4;
        for (let d = 0; d < 4; d++) {
          const n = nb[o + d];
          if (n < 0 || stamp[n] === st || boxAt[n]) continue;
          stamp[n] = st;
          stack[top++] = n;
        }
      }
    }

    // The same, as a breadth-first search that also records the walking
    // distance to each square (walk[x], valid where stamp[x] === st).
    function reachDist(start) {
      st++;
      let head = 0, tail = 0;
      stack[tail++] = start;
      stamp[start] = st;
      walk[start] = 0;
      while (head < tail) {
        const c = stack[head++];
        const o = c * 4;
        for (let d = 0; d < 4; d++) {
          const n = nb[o + d];
          if (n < 0 || stamp[n] === st || boxAt[n]) continue;
          stamp[n] = st;
          walk[n] = walk[c] + 1;
          stack[tail++] = n;
        }
        if (!diag) continue;
        // A diagonal step is one move like any other, so plain breadth-first
        // order still gives the fewest moves to each square.
        for (let j = 0; j < 4; j++) {
          const n = dTo[o + j];
          if (n < 0 || stamp[n] === st || boxAt[n] || boxAt[dA[o + j]] || boxAt[dB[o + j]]) continue;
          stamp[n] = st;
          walk[n] = walk[c] + 1;
          stack[tail++] = n;
        }
      }
    }

    // The top-left square the player can reach from `start`: the name of the
    // whole area, which for the reason given above is the same square whether
    // or not the player may walk diagonally. Uses its own marks, so it can run between reach() and use.
    const stackB = new Int32Array(N);
    function topLeft(start) {
      st2++;
      let top = 0, min = start;
      stackB[top++] = start;
      stamp2[start] = st2;
      while (top) {
        const c = stackB[--top];
        if (c < min) min = c;
        const o = c * 4;
        for (let d = 0; d < 4; d++) {
          const n = nb[o + d];
          if (n < 0 || stamp2[n] === st2 || boxAt[n]) continue;
          stamp2[n] = st2;
          stackB[top++] = n;
        }
      }
      return min;
    }

    // Freeze test for the box at c. Returns 0 if it might still move, 1 if
    // it can never move but every box that keeps it stuck is on a goal, and
    // 2 if it can never move and it, or a box pinning it, is off a goal: a
    // deadlock. While a box is being tested it counts as a wall for its
    // neighbours, and a neighbour's answer is only used if the box itself
    // turns out to be stuck, so every "stuck" answer used is really true.
    const asWall = new Uint8Array(N);
    let work = 0;
    function axis(c, dA, dB) {
      const a = nb[c * 4 + dA], b = nb[c * 4 + dB];
      if (a < 0 || b < 0 || asWall[a] || asWall[b]) return 1;
      if (dead[a] && dead[b]) return 1;
      if (boxAt[a]) { const r = frozen(a); if (r) return r; }
      if (boxAt[b]) { const r = frozen(b); if (r) return r; }
      return 0;
    }
    function frozen(c) {
      if (++work > 400) return 0; // too tangled to be sure: assume it can move
      asWall[c] = 1;
      const hz = axis(c, 1, 3);
      if (!hz) { asWall[c] = 0; return 0; }
      const vt = axis(c, 0, 2);
      asWall[c] = 0;
      if (!vt) return 0;
      return !goal[c] || hz === 2 || vt === 2 ? 2 : 1;
    }
    function freezeDead(c) {
      work = 0;
      return frozen(c) === 2;
    }

    // Hungarian algorithm (O(n³)) on push distances: the cheapest way to give
    // each of n boxes its own goal. INF means no such assignment exists.
    const cost = new Float64Array(k * k);
    const u = new Float64Array(k + 1), v = new Float64Array(k + 1), minv = new Float64Array(k + 1);
    const p = new Int32Array(k + 1), way = new Int32Array(k + 1);
    const used = new Uint8Array(k + 1);
    function hungarian(n, list, table, goalCount) {
      if (n === 0) return 0;
      for (let i = 0; i < n; i++) {
        const b = list[i];
        let any = false;
        for (let j = 0; j < goalCount; j++) {
          const d = table[j * N + b];
          if (d === INF) cost[i * n + j] = BIG; else { cost[i * n + j] = d; any = true; }
        }
        if (!any) return INF;
      }
      u.fill(0); v.fill(0); p.fill(0); way.fill(0);
      for (let i = 1; i <= n; i++) {
        p[0] = i;
        let j0 = 0;
        minv.fill(Infinity);
        used.fill(0);
        do {
          used[j0] = 1;
          const i0 = p[j0];
          let delta = Infinity, j1 = 0;
          const row = (i0 - 1) * n;
          for (let j = 1; j <= n; j++) {
            if (used[j]) continue;
            const cur = cost[row + j - 1] - u[i0] - v[j];
            if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
            if (minv[j] < delta) { delta = minv[j]; j1 = j; }
          }
          for (let j = 0; j <= n; j++) {
            if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
          }
          j0 = j1;
        } while (p[j0] !== 0);
        do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
      }
      const total = -v[0];
      return total >= BIG ? INF : Math.round(total);
    }
    const matching = (boxes) => hungarian(k, boxes, dist, G);

    // The lower bound used by the searches. A box on a goal that can never
    // move again is as good as a wall from then on, so those boxes and their
    // goals are set aside and the other boxes are matched to the other goals
    // with push distances worked out around them. That both raises the
    // bound and catches a goal room whose entrance has been sealed by boxes
    // already parked on goals. A box is only ever frozen for good, so along
    // any line of play the set only grows and the bound still drops by at
    // most one per push. Needs boxAt to hold the position.
    const fixedCache = new Map();
    const free = new Int32Array(k);
    const fixedMark = new Uint8Array(N);
    const bq = new Int32Array(N);
    function tableFor(fixed) {
      const key = fixed.join(",");
      let t = fixedCache.get(key);
      if (t) return t;
      if (fixedCache.size > 4000) fixedCache.clear();
      for (const c of fixed) fixedMark[c] = 1;
      const goalsFree = [];
      for (const gl of L.goals) if (!fixedMark[gl]) goalsFree.push(gl);
      const table = new Uint16Array(goalsFree.length * N).fill(INF);
      for (let g = 0; g < goalsFree.length; g++) {
        const base = g * N;
        let head = 0, tail = 0;
        table[base + goalsFree[g]] = 0;
        bq[tail++] = goalsFree[g];
        while (head < tail) {
          const q = bq[head++];
          for (let d = 0; d < 4; d++) {
            const x = nb[q * 4 + (d ^ 2)];
            if (x < 0 || fixedMark[x]) continue;
            const y = nb[x * 4 + (d ^ 2)];
            if (y < 0 || fixedMark[y] || table[base + x] !== INF) continue;
            table[base + x] = table[base + q] + 1;
            bq[tail++] = x;
          }
        }
      }
      for (const c of fixed) fixedMark[c] = 0;
      t = { table, count: goalsFree.length };
      fixedCache.set(key, t);
      return t;
    }
    function bound(boxes) {
      let fixed = null, nf = 0;
      for (let i = 0; i < k; i++) {
        const b = boxes[i];
        if (goal[b]) {
          work = 0;
          const fz = frozen(b);
          if (fz === 2) return INF;
          if (fz === 1) { (fixed || (fixed = [])).push(b); continue; }
        }
        free[nf++] = b;
      }
      if (!fixed) return hungarian(k, boxes, dist, G);
      const t = tableFor(fixed);
      return hungarian(nf, free, t.table, t.count);
    }

    // PI-corral pruning. Call right after reach(): squares with stamp === st
    // are the player's. A corral is an area the player can't get into, fenced
    // by boxes the player can touch (the barrier). It is a PI-corral when
    // every push of a barrier box the player could ever make from outside
    // goes into the corral, and every such push can be made right now. If
    // the corral isn't finished, some box in or around it has to move at
    // some point, and the first to move must be a barrier box pushed in;
    // that push can be made first instead, with everything else unchanged
    // and the same number of pushes. So only barrier pushes need trying, and
    // the fewest pushes stays the fewest. (The moves can change, so the
    // move-counting searches don't use this.) Sets inBarrier for the chosen
    // corral's boxes and returns true, or returns false if there is none.
    const comp = new Int32Array(N).fill(-1);
    const compStamp = new Int32Array(N);
    const inBarrier = new Uint8Array(N);
    const barrierList = new Int32Array(N);
    const cq = new Int32Array(N);
    let compGen = 0;
    const touchesPlayer = (x) => {
      for (let d = 0; d < 4; d++) { const n = nb[x * 4 + d]; if (n >= 0 && stamp[n] === st && !boxAt[n]) return true; }
      return false;
    };
    function corral() {
      let best = -1, bestCount = Infinity;
      const bestList = [];
      let label = 0;
      compGen++;
      for (let s0 = 0; s0 < N; s0++) {
        if (compStamp[s0] === compGen || stamp[s0] === st && !boxAt[s0]) continue;
        // corral squares: unreachable floor, and boxes the player can't touch
        if (boxAt[s0] ? touchesPlayer(s0) : false) continue;
        if (boxAt[s0]) continue; // start from floor only; boxes join through it
        let top = 0, count = 0;
        cq[top++] = s0; compStamp[s0] = compGen; comp[s0] = label;
        let unfinished = false, ok = true;
        const members = [];
        while (top) {
          const c = cq[--top];
          members.push(c);
          if (boxAt[c] ? !goal[c] : goal[c]) unfinished = true;
          for (let d = 0; d < 4; d++) {
            const n = nb[c * 4 + d];
            if (n < 0 || compStamp[n] === compGen) continue;
            if (stamp[n] === st && !boxAt[n]) { ok = false; continue; } // can't happen for floor; safety
            if (boxAt[n] && touchesPlayer(n)) {
              if (inBarrier[n] !== 2) { inBarrier[n] = 2; barrierList[count++] = n; }
              continue;
            }
            compStamp[n] = compGen; comp[n] = label; cq[top++] = n;
          }
        }
        for (let i = 0; i < count; i++) {
          const x = barrierList[i];
          if (!goal[x]) unfinished = true;
          for (let d = 0; ok && d < 4; d++) {
            const p = nb[x * 4 + (d ^ 2)], t = nb[x * 4 + d];
            if (p < 0 || t < 0) continue;
            if (compStamp[p] === compGen && comp[p] === label) continue; // pushing from inside
            if (boxAt[p] && inBarrier[p] === 2) continue; // stands on another barrier box
            if (compStamp[t] === compGen && comp[t] === label) {
              if (boxAt[t]) continue; // into a box inside: blocked until the corral opens
              if (!(stamp[p] === st && !boxAt[p])) ok = false; // into the corral but not possible now
              continue;
            }
            if (boxAt[t] && inBarrier[t] === 2) continue; // blocked by the barrier itself
            ok = false; // a push out of or along the fence could come first
          }
        }
        for (let i = 0; i < count; i++) inBarrier[barrierList[i]] = 0;
        if (ok && unfinished && count > 0 && count < bestCount) {
          best = label; bestCount = count;
          bestList.length = 0;
          for (let i = 0; i < count; i++) bestList.push(barrierList[i]);
        }
        label++;
      }
      if (best < 0) return false;
      for (const x of bestList) inBarrier[x] = 1;
      lastBarrier = bestList.slice();
      return true;
    }
    let lastBarrier = [];
    const clearBarrier = () => { for (const x of lastBarrier) inBarrier[x] = 0; lastBarrier = []; };

    return { boxAt, stamp, walk, reach, reachDist, topLeft, inArea: (x) => stamp2[x] === st2, hungarian, freezeDead, frozen: (c) => { work = 0; return frozen(c); }, matching, bound, corral, inBarrier, clearBarrier, getSt: () => st };
  }

  function boxHash(L, boxes) {
    let x = 0;
    for (let i = 0; i < boxes.length; i++) x ^= L.zBox[boxes[i]];
    return x;
  }

  // Child box list: the parent's with box i moved to t, kept sorted.
  function moveBox(parent, k, i, t, out) {
    for (let j = 0; j < k; j++) out[j] = parent[j];
    let j = i;
    out[j] = t;
    while (j > 0 && out[j - 1] > out[j]) { const x = out[j]; out[j] = out[j - 1]; out[j - 1] = x; j--; }
    while (j < k - 1 && out[j + 1] < out[j]) { const x = out[j]; out[j] = out[j + 1]; out[j + 1] = x; j++; }
  }

  function loadState(S, id, boxes) {
    const o = id * S.stride;
    for (let i = 0; i < S.k; i++) boxes[i] = S.data[o + i];
    return S.data[o + S.k];
  }

  // The pushes that lead to a stored position: [{ from, dir }] in order.
  function pushPath(S, id) {
    const out = [];
    while (S.parent[id] >= 0) { out.push({ from: S.from[id], dir: S.dir[id] }); id = S.parent[id]; }
    return out.reverse();
  }

  // ---------------------------------------------------------------------
  // search 1: pushes only, the player's area as one state
  // ---------------------------------------------------------------------
  //
  // weight 1 is A* (fewest pushes, proven when it finishes); a bigger weight
  // is the quick fallback, which leans on the bound to find some solution.
  function searchPushes(L, o) {
    const { k, nb, dead, zBox, zPlayer } = L;
    const T = makeTools(L);
    const { boxAt, stamp } = T;
    const S = makeStore(k);
    const weight = o.weight || 1;
    const budget = o.budget;
    // A solution already in hand from the search backwards. Once the bound
    // reaches its length, nothing shorter exists and it is the fewest.
    const upper = o.upper || Infinity;
    const cur = new Int32Array(k), child = new Int32Array(k);
    const buckets = [];
    // The queue key, kept in S.m: g + h for the proof, g + weight × h for
    // the fallback, which leans harder on the bound.
    const keyFor = (g, h) => g + h * weight;
    // A weighted bound can drop after a push, so the scan restarts lower.
    let f = 0;
    // buckets[f][h] is a stack: the lowest f first, and within it the lowest
    // h (the position nearest to done), newest first.
    const push = (key, id) => {
      const byH = buckets[key] || (buckets[key] = { min: INF, stacks: [], size: 0 });
      const hh = S.h[id];
      (byH.stacks[hh] || (byH.stacks[hh] = [])).push(id);
      if (hh < byH.min) byH.min = hh;
      byH.size++;
      if (key < f) f = key;
    };
    const pop = (byH) => {
      let st = byH.stacks[byH.min];
      while (!st || !st.length) st = byH.stacks[++byH.min];
      byH.size--;
      return st.pop();
    };

    // start
    for (let i = 0; i < k; i++) cur[i] = L.boxes[i];
    for (let i = 0; i < k; i++) boxAt[cur[i]] = 1;
    const p0 = T.topLeft(L.player);
    const h0 = T.bound(cur);
    for (let i = 0; i < k; i++) boxAt[cur[i]] = 0;
    if (h0 === INF) return { status: "impossible", nodes: 1, why: "matching" };
    const hash0 = boxHash(L, cur) ^ zPlayer[p0];
    find(S, hash0, cur, p0);
    const s0 = insert(S, hash0, cur, p0);
    S.parent[s0] = -1; S.g[s0] = 0; S.h[s0] = h0;
    S.m[s0] = keyFor(0, h0);
    f = S.m[s0];
    push(f, s0);
    let lastReport = 0;
    const report = () => {
      if (o.onProgress) o.onProgress({ phase: o.phase || "pushes", bound: weight === 1 ? f : null, nodes: S.count });
    };
    report();

    for (;;) {
      while (f < buckets.length && (!buckets[f] || !buckets[f].size)) f++;
      if (f >= buckets.length) return { status: "impossible", nodes: S.count };
      if (weight === 1 && f >= upper) return { status: "bounded", nodes: S.count, bound: f };
      const id = pop(buckets[f]);
      if (S.closed[id] || S.m[id] !== f) continue;
      if (S.h[id] === 0) return { status: "solved", pushes: pushPath(S, id), nodes: S.count, bound: S.g[id] };
      S.closed[id] = 1;
      const player = loadState(S, id, cur);
      const g1 = S.g[id] + 1;
      for (let i = 0; i < k; i++) boxAt[cur[i]] = 1;
      T.reach(player);
      const mark = T.getSt();
      const hb = boxHash(L, cur);
      const pi = !o.noCorral && T.corral();
      for (let i = 0; i < k; i++) {
        const b = cur[i];
        if (pi && !T.inBarrier[b]) continue;
        for (let d = 0; d < 4; d++) {
          const t = nb[b * 4 + d];
          if (t < 0 || boxAt[t] || dead[t]) continue;
          const behind = nb[b * 4 + (d ^ 2)];
          if (behind < 0 || stamp[behind] !== mark) continue;
          boxAt[b] = 0; boxAt[t] = 1;
          if (!T.freezeDead(t)) {
            moveBox(cur, k, i, t, child);
            const np = T.topLeft(b);
            const hash = hb ^ zBox[b] ^ zBox[t] ^ zPlayer[np];
            let cid = find(S, hash, child, np);
            if (cid < 0) {
              if (S.count >= budget) {
                boxAt[t] = 0; boxAt[b] = 1;
                for (let j = 0; j < k; j++) boxAt[cur[j]] = 0;
                return { status: "open", nodes: S.count, bound: f };
              }
              const hc = T.bound(child);
              cid = insert(S, hash, child, np);
              S.parent[cid] = id; S.from[cid] = b; S.dir[cid] = d; S.g[cid] = g1; S.h[cid] = hc;
              if (hc === INF) S.closed[cid] = 1; // a bipartite deadlock: never expanded
              else {
                // A solution as cheap as the current bound can't be beaten.
                if (hc === 0 && weight === 1 && g1 === f) {
                  for (let j = 0; j < k; j++) boxAt[cur[j]] = 0;
                  boxAt[t] = 0;
                  return { status: "solved", pushes: pushPath(S, cid), nodes: S.count, bound: g1 };
                }
                S.m[cid] = keyFor(g1, hc);
                push(S.m[cid], cid);
              }
            } else if (weight === 1 && S.h[cid] !== INF && g1 < S.g[cid]) {
              // Found more cheaply (can't happen with this bound, but safe).
              S.g[cid] = g1; S.parent[cid] = id; S.from[cid] = b; S.dir[cid] = d; S.closed[cid] = 0;
              S.m[cid] = g1 + S.h[cid];
              push(S.m[cid], cid);
            }
          }
          boxAt[t] = 0; boxAt[b] = 1;
        }
      }
      if (pi) T.clearBarrier();
      for (let i = 0; i < k; i++) boxAt[cur[i]] = 0;
      if (S.count - lastReport >= 20000) { lastReport = S.count; report(); }
    }
  }

  // ---------------------------------------------------------------------
  // search 1b: the same search run backwards, for the quick fallback
  // ---------------------------------------------------------------------
  //
  // From the finished level, boxes are pulled back towards where they
  // started. Goal rooms come apart in the order they have to be filled,
  // which is what the forward search finds hardest, so this often finds an
  // answer where the forward one is still wandering. The pushes it returns
  // are checked by replaying them like any other, and nothing it says is
  // ever called proven.
  function searchReverse(L, o) {
    const { N, k, nb, zBox, zPlayer } = L;
    const T = makeTools(L);
    const { boxAt, stamp } = T;
    const S = makeStore(k);
    const weight = o.weight || 5;
    const budget = o.budget;
    const cur = new Int32Array(k), child = new Int32Array(k);

    // pull[i * N + x]: pushes to get a box from the level's i-th starting
    // square to x on an empty board, which is also the pulls to bring it
    // back. Squares no starting square reaches are dead for pulling.
    const starts = L.boxes;
    const pull = new Uint16Array(k * N).fill(INF);
    const q = new Int32Array(N);
    for (let i = 0; i < k; i++) {
      const base = i * N;
      let head = 0, tail = 0;
      pull[base + starts[i]] = 0;
      q[tail++] = starts[i];
      while (head < tail) {
        const p = q[head++];
        for (let d = 0; d < 4; d++) {
          const x = nb[p * 4 + d], behind = nb[p * 4 + (d ^ 2)];
          if (x < 0 || behind < 0 || pull[base + x] !== INF) continue;
          pull[base + x] = pull[base + p] + 1;
          q[tail++] = x;
        }
      }
    }
    const pullDead = new Uint8Array(N);
    for (let x = 0; x < N; x++) {
      let ok = false;
      for (let i = 0; i < k && !ok; i++) if (pull[i * N + x] !== INF) ok = true;
      if (!ok) pullDead[x] = 1;
    }
    const startSet = new Uint8Array(N);
    for (const b of starts) startSet[b] = 1;
    const hOf = (boxes) => T.hungarian(k, boxes, pull, k);

    const buckets = [];
    let f = 0;
    const push = (key, id) => { (buckets[key] || (buckets[key] = [])).push(id); if (key < f) f = key; };

    // Every distinct place the player could be standing once the level is
    // done is a starting point for the search backwards.
    const goalBoxes = L.goals.slice().sort((a, b) => a - b);
    for (let i = 0; i < k; i++) cur[i] = goalBoxes[i];
    for (let i = 0; i < k; i++) boxAt[cur[i]] = 1;
    const h0 = hOf(cur);
    const seenArea = new Uint8Array(N);
    const roots = [];
    if (h0 !== INF) {
      for (let x = 0; x < N; x++) {
        if (boxAt[x] || seenArea[x]) continue;
        const min = T.topLeft(x);
        for (let y = 0; y < N; y++) if (T.inArea(y)) seenArea[y] = 1;
        roots.push(min);
      }
    }
    for (let i = 0; i < k; i++) boxAt[cur[i]] = 0;
    if (!roots.length) return { status: "impossible", nodes: 0 };
    const hash00 = boxHash(L, cur);
    for (const p0 of roots) {
      const hash = hash00 ^ zPlayer[p0];
      find(S, hash, cur, p0);
      const id = insert(S, hash, cur, p0);
      S.parent[id] = -1; S.g[id] = 0; S.h[id] = h0;
      f = h0 * weight;
      push(h0 * weight, id);
    }

    let lastReport = 0;
    const solutionFrom = (id) => {
      // the pulls, read back from the finished level, are the pushes
      // forwards in the other order
      const out = [];
      for (let x = id; S.parent[x] >= 0; x = S.parent[x]) out.push({ from: S.from[x], dir: S.dir[x] });
      return out;
    };
    for (;;) {
      while (f < buckets.length && (!buckets[f] || !buckets[f].length)) f++;
      if (f >= buckets.length) return { status: "open", nodes: S.count, exhausted: true };
      const id = buckets[f].pop();
      if (S.closed[id] || S.g[id] + S.h[id] * weight !== f) continue;
      S.closed[id] = 1;
      const player = loadState(S, id, cur);
      const g1 = S.g[id] + 1;
      for (let i = 0; i < k; i++) boxAt[cur[i]] = 1;
      if (S.h[id] === 0) {
        // every box home: the player's area must also hold the real player
        T.topLeft(player);
        if (T.inArea(L.player)) {
          for (let i = 0; i < k; i++) boxAt[cur[i]] = 0;
          return { status: "solved", pushes: solutionFrom(id), nodes: S.count };
        }
      }
      T.reach(player);
      const mark = T.getSt();
      const hb = boxHash(L, cur);
      for (let i = 0; i < k; i++) {
        const b = cur[i];
        for (let d = 0; d < 4; d++) {
          // the player stands next to the box and steps back, pulling it
          const p = nb[b * 4 + d];
          if (p < 0 || boxAt[p] || stamp[p] !== mark) continue;
          const q2 = nb[p * 4 + d];
          if (q2 < 0 || boxAt[q2] || pullDead[p]) continue;
          boxAt[b] = 0; boxAt[p] = 1;
          moveBox(cur, k, i, p, child);
          const np = T.topLeft(q2);
          const hash = hb ^ zBox[b] ^ zBox[p] ^ zPlayer[np];
          let cid = find(S, hash, child, np);
          if (cid < 0) {
            if (S.count >= budget) {
              boxAt[p] = 0; boxAt[b] = 1;
              for (let j = 0; j < k; j++) boxAt[cur[j]] = 0;
              return { status: "open", nodes: S.count };
            }
            const hc = hOf(child);
            cid = insert(S, hash, child, np);
            // stored as the push that undoes this pull: box from p to b
            S.parent[cid] = id; S.from[cid] = p; S.dir[cid] = d ^ 2; S.g[cid] = g1; S.h[cid] = hc;
            if (hc === INF) S.closed[cid] = 1;
            else push(g1 + hc * weight, cid);
          }
          boxAt[p] = 0; boxAt[b] = 1;
        }
      }
      for (let i = 0; i < k; i++) boxAt[cur[i]] = 0;
      if (S.count - lastReport >= 20000) {
        lastReport = S.count;
        if (o.onProgress) o.onProgress({ phase: o.phase || "fallback", bound: null, nodes: S.count });
      }
    }
  }

  // ---------------------------------------------------------------------
  // search 2: the exact player square, ordered by (pushes, moves) or by
  // (moves, pushes)
  // ---------------------------------------------------------------------
  //
  // o.order: "pushes" (fewest pushes, then fewest moves; o.maxPushes caps
  // the pushes) or "moves" (fewest moves, then fewest pushes).
  function searchExact(L, o) {
    const { k, nb, dead, zBox, zPlayer } = L;
    const T = makeTools(L);
    const { boxAt, stamp, walk } = T;
    const S = makeStore(k);
    const budget = o.budget;
    const byMoves = o.order === "moves";
    const maxPushes = o.maxPushes === undefined ? Infinity : o.maxPushes;
    const SCALE = 1048576;
    const cur = new Int32Array(k), child = new Int32Array(k);

    // binary heap of ids by key
    let hIds = new Int32Array(1 << 12), hKeys = new Float64Array(1 << 12), hn = 0;
    const heapPush = (key, id) => {
      if (hn === hIds.length) {
        const a = new Int32Array(hn * 2); a.set(hIds); hIds = a;
        const b = new Float64Array(hn * 2); b.set(hKeys); hKeys = b;
      }
      let i = hn++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (hKeys[p] <= key) break;
        hIds[i] = hIds[p]; hKeys[i] = hKeys[p]; i = p;
      }
      hIds[i] = id; hKeys[i] = key;
    };
    const heapPop = () => {
      const top = hIds[0];
      const key = hKeys[0];
      hn--;
      if (hn > 0) {
        const lid = hIds[hn], lkey = hKeys[hn];
        let i = 0;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= hn) break;
          if (c + 1 < hn && hKeys[c + 1] < hKeys[c]) c++;
          if (hKeys[c] >= lkey) break;
          hIds[i] = hIds[c]; hKeys[i] = hKeys[c]; i = c;
        }
        hIds[i] = lid; hKeys[i] = lkey;
      }
      popped = key;
      return top;
    };
    let popped = 0;
    // Pushes and moves still to come are each at least the bound h.
    const keyOf = (id) => {
      const hp = S.h[id];
      return byMoves ? (S.m[id] + hp) * SCALE + (S.g[id] + hp) : (S.g[id] + hp) * SCALE + (S.m[id] + hp);
    };

    for (let i = 0; i < k; i++) cur[i] = L.boxes[i];
    for (let i = 0; i < k; i++) boxAt[cur[i]] = 1;
    const h0 = T.bound(cur);
    for (let i = 0; i < k; i++) boxAt[cur[i]] = 0;
    if (h0 === INF || h0 > maxPushes) return { status: "impossible", nodes: 1 };
    const hash0 = boxHash(L, cur) ^ zPlayer[L.player];
    find(S, hash0, cur, L.player);
    const s0 = insert(S, hash0, cur, L.player);
    S.parent[s0] = -1; S.g[s0] = 0; S.m[s0] = 0; S.h[s0] = h0;
    heapPush(keyOf(s0), s0);

    let lastReport = 0;
    let bound = byMoves ? h0 : h0;
    const report = () => { if (o.onProgress) o.onProgress({ phase: o.phase || (byMoves ? "moves" : "tiebreak"), bound, nodes: S.count }); };
    report();

    while (hn) {
      const id = heapPop();
      if (S.closed[id] || popped !== keyOf(id)) continue;
      bound = Math.floor(popped / SCALE);
      if (S.h[id] === 0) return { status: "solved", pushes: pushPath(S, id), nodes: S.count, moves: S.m[id], pushCount: S.g[id] };
      S.closed[id] = 1;
      const player = loadState(S, id, cur);
      const g1 = S.g[id] + 1;
      for (let i = 0; i < k; i++) boxAt[cur[i]] = 1;
      T.reachDist(player);
      const mark = T.getSt();
      const hb = boxHash(L, cur);
      const m0 = S.m[id];
      for (let i = 0; i < k; i++) {
        const b = cur[i];
        for (let d = 0; d < 4; d++) {
          const t = nb[b * 4 + d];
          if (t < 0 || boxAt[t] || dead[t]) continue;
          const behind = nb[b * 4 + (d ^ 2)];
          if (behind < 0 || stamp[behind] !== mark) continue;
          const m1 = m0 + walk[behind] + 1;
          boxAt[b] = 0; boxAt[t] = 1;
          if (!T.freezeDead(t)) {
            moveBox(cur, k, i, t, child);
            const hash = hb ^ zBox[b] ^ zBox[t] ^ zPlayer[b];
            let cid = find(S, hash, child, b);
            if (cid < 0) {
              if (S.count >= budget) {
                boxAt[t] = 0; boxAt[b] = 1;
                for (let j = 0; j < k; j++) boxAt[cur[j]] = 0;
                return { status: "open", nodes: S.count, bound };
              }
              const hc = T.bound(child);
              cid = insert(S, hash, child, b);
              S.parent[cid] = id; S.from[cid] = b; S.dir[cid] = d; S.g[cid] = g1; S.m[cid] = m1; S.h[cid] = hc;
              if (hc === INF || g1 + hc > maxPushes) S.closed[cid] = 1;
              else heapPush(keyOf(cid), cid);
            } else if (S.h[cid] !== INF && g1 + S.h[cid] <= maxPushes) {
              const better = byMoves ? (m1 < S.m[cid] || (m1 === S.m[cid] && g1 < S.g[cid])) : (g1 < S.g[cid] || (g1 === S.g[cid] && m1 < S.m[cid]));
              if (better) {
                S.g[cid] = g1; S.m[cid] = m1; S.parent[cid] = id; S.from[cid] = b; S.dir[cid] = d; S.closed[cid] = 0;
                heapPush(keyOf(cid), cid);
              }
            }
          }
          boxAt[t] = 0; boxAt[b] = 1;
        }
      }
      for (let i = 0; i < k; i++) boxAt[cur[i]] = 0;
      if (S.count - lastReport >= 20000) { lastReport = S.count; report(); }
    }
    return { status: "impossible", nodes: S.count };
  }

  // ---------------------------------------------------------------------
  // turning pushes into moves, and checking a solution
  // ---------------------------------------------------------------------

  // Walks the player to each push by a shortest path. Returns the LURD text
  // (lowercase walks, uppercase pushes, and with diagonal walking on the
  // diagonal steps as u.l, u.r, d.r, d.l), or null if a push isn't possible.
  function toLurd(L, pushes) {
    const { N, nb, dTo, dA, dB } = L;
    const diag = !!L.diag;
    const boxAt = new Uint8Array(N);
    for (const b of L.boxes) boxAt[b] = 1;
    let player = L.player;
    const prev = new Int32Array(N), prevDir = new Int8Array(N), seen = new Uint8Array(N), queue = new Int32Array(N);
    let out = "";
    for (const { from, dir } of pushes) {
      const target = nb[from * 4 + (dir ^ 2)];
      const to = nb[from * 4 + dir];
      if (target < 0 || to < 0 || !boxAt[from] || boxAt[to]) return null;
      seen.fill(0);
      let head = 0, tail = 0;
      queue[tail++] = player; seen[player] = 1; prev[player] = -1;
      while (head < tail && !seen[target]) {
        const c = queue[head++];
        const o = c * 4;
        for (let d = 0; d < 4; d++) {
          const n = nb[o + d];
          if (n < 0 || seen[n] || boxAt[n]) continue;
          seen[n] = 1; prev[n] = c; prevDir[n] = d; queue[tail++] = n;
        }
        if (!diag) continue;
        for (let j = 0; j < 4; j++) {
          const n = dTo[o + j];
          if (n < 0 || seen[n] || boxAt[n] || boxAt[dA[o + j]] || boxAt[dB[o + j]]) continue;
          seen[n] = 1; prev[n] = c; prevDir[n] = 4 + j; queue[tail++] = n;
        }
      }
      if (!seen[target]) return null;
      let path = "";
      for (let c = target; c !== player; c = prev[c]) {
        const pd = prevDir[c];
        path = (pd < 4 ? DIR_LETTERS[pd] : DIAG_TEXT[pd - 4]) + path;
      }
      out += path + DIR_LETTERS[dir].toUpperCase();
      boxAt[from] = 0; boxAt[to] = 1; player = from;
    }
    return out;
  }

  // The move written at `s`: one letter for a straight step or a push, or
  // three (u.l, u.r, d.r, d.l) for a diagonal step. Returns null if it isn't
  // a move, so a stray letter is caught rather than half-read.
  function readMove(text, s, diag) {
    const ch = text[s];
    const lower = ch.toLowerCase();
    const d = DIR_LETTERS.indexOf(lower);
    if (d < 0) return null;
    if (text[s + 1] !== ".") return { diag: false, d, push: ch !== lower, len: 1 };
    // a diagonal: vertical letter, dot, horizontal letter, and never a push
    if (!diag || ch !== lower || (d !== 0 && d !== 2)) return null;
    const hd = text[s + 2] === undefined ? -1 : DIR_LETTERS.indexOf(text[s + 2]);
    if (hd !== 1 && hd !== 3) return null;
    return { diag: true, j: DIAG_OF[d * 4 + hd], d, hd, len: 3 };
  }

  // Free Walk: the player may stand anywhere it can walk to, so a solution is
  // just its pushes. This walks through them the way the page plays them back
  // and checks each one: the box is where it should be, the square in front is
  // clear, and the player can genuinely reach the square behind it -- four
  // ways, with walls and boxes blocking. Returns the pushes as board squares.
  function walkPushes(L, pushes) {
    const { N, nb } = L;
    const boxAt = new Uint8Array(N);
    for (const b of L.boxes) boxAt[b] = 1;
    let player = L.player;
    const seen = new Uint8Array(N), queue = new Int32Array(N);
    const list = [];
    for (const { from, dir } of pushes) {
      const behind = nb[from * 4 + (dir ^ 2)];
      const to = nb[from * 4 + dir];
      if (behind < 0 || to < 0 || !boxAt[from] || boxAt[to]) return { ok: false, reason: "a push that can't be made" };
      seen.fill(0);
      let head = 0, tail = 0;
      queue[tail++] = player; seen[player] = 1;
      while (head < tail && !seen[behind]) {
        const c = queue[head++];
        for (let d = 0; d < 4; d++) {
          const n = nb[c * 4 + d];
          if (n < 0 || seen[n] || boxAt[n]) continue;
          seen[n] = 1; queue[tail++] = n;
        }
      }
      if (!seen[behind]) return { ok: false, reason: "the player can't walk to the square behind a box" };
      list.push({ box: L.cellOf[from], dir: DIR_LETTERS[dir] });
      boxAt[from] = 0; boxAt[to] = 1; player = from;
    }
    let solved = true;
    for (let x = 0; x < N; x++) if (boxAt[x] && !L.goal[x]) solved = false;
    return { ok: true, solved, pushes: list.length, list };
  }

  // Plays LURD text on the level as drawn. Returns { ok, solved, pushes,
  // moves, reason }. Case is checked: a lowercase letter must be a plain
  // step and an uppercase one a push. With diagonal walking on, a diagonal
  // step is allowed only when both squares it passes between are clear, and
  // it never pushes.
  function replay(w, h, cells, lurd, diag) {
    const box = new Uint8Array(w * h);
    let player = -1, pushes = 0, moves = 0;
    for (let i = 0; i < cells.length; i++) { if (hasBox(cells[i])) box[i] = 1; if (hasPlayer(cells[i])) player = i; }
    if (player < 0) return { ok: false, reason: "no player" };
    const free = (r, c) => r >= 0 && r < h && c >= 0 && c < w && !blocks(cells[r * w + c]) && !box[r * w + c];
    for (let s = 0; s < lurd.length;) {
      const mv = readMove(lurd, s, diag);
      if (!mv) return { ok: false, reason: "bad move at move " + (moves + 1) + ": " + lurd.slice(s, s + 3) };
      s += mv.len;
      const pr = Math.floor(player / w), pc = player % w;
      if (mv.diag) {
        const r = pr + DR[mv.d], c = pc + DC[mv.hd];
        // both squares the step passes between, and where it lands
        if (!free(pr + DR[mv.d], pc) || !free(pr, pc + DC[mv.hd])) return { ok: false, reason: "a diagonal step squeezing past a corner or a box at move " + (moves + 1) };
        if (!free(r, c)) return { ok: false, reason: "a diagonal step into a wall or a box at move " + (moves + 1) };
        player = r * w + c;
        moves++;
        continue;
      }
      const d = mv.d;
      const r = pr + DR[d], c = pc + DC[d];
      if (r < 0 || r >= h || c < 0 || c >= w || blocks(cells[r * w + c])) return { ok: false, reason: "walks into a wall at move " + (moves + 1) };
      const n = r * w + c;
      if (box[n]) {
        if (!mv.push) return { ok: false, reason: "a push written as a walk at move " + (moves + 1) };
        const r2 = r + DR[d], c2 = c + DC[d];
        if (r2 < 0 || r2 >= h || c2 < 0 || c2 >= w || blocks(cells[r2 * w + c2]) || box[r2 * w + c2]) return { ok: false, reason: "a blocked push at move " + (moves + 1) };
        box[n] = 0; box[r2 * w + c2] = 1; pushes++;
      } else if (mv.push) return { ok: false, reason: "a walk written as a push at move " + (moves + 1) };
      player = n; moves++;
    }
    let solved = true;
    for (let i = 0; i < cells.length; i++) if (box[i] && !hasGoal(cells[i])) solved = false;
    return { ok: true, solved, pushes, moves };
  }

  // ---------------------------------------------------------------------
  // the job
  // ---------------------------------------------------------------------

  // job: { w, h, cells, mode: "pushes" | "moves" }. Returns
  //   status "solved":     lurd, pushes, moves, proven (the count the mode
  //                        asks for is the fewest), movesBest (in "pushes"
  //                        mode: the moves are the fewest for that many pushes)
  //   status "impossible": reason
  //   status "open":       the budget ran out with no solution; bound is
  //                        the proven lower bound on the answer
  //   status "invalid":    reason
  function solveJob(job, o = {}) {
    const t0 = Date.now();
    const budget = Math.max(1000, Math.floor(o.budget || DEFAULT_BUDGET));
    // How the player walks: straight (the classic four ways), diagonal, or
    // free. job.diag is the older name for the diagonal one.
    const walk = job && (job.walk === "free" || job.free) ? "free"
      : job && (job.walk === "diagonal" || job.diag) ? "diagonal" : "straight";
    const free = walk === "free";
    const diag = walk === "diagonal";
    // Counting moves means nothing when the walking is free.
    const mode = !free && job && job.mode === "moves" ? "moves" : "pushes";
    const base = { mode, walk, diag, free, budget, nodes: 0, ms: 0 };
    const L = prepare(job && job.w, job && job.h, job && job.cells, diag);
    if (L.error) return { ...base, status: "invalid", reason: L.error };
    const done = (r) => { r.ms = Date.now() - t0; return r; };
    const cellWhere = (x) => where(L.w, L.cellOf[x]);

    if (L.boxes.every((b) => L.goal[b])) return done({ ...base, status: "solved", lurd: "", pushList: [], pushes: 0, moves: free ? undefined : 0, proven: true, movesBest: true });

    // Reasons that can be named up front.
    for (const b of L.boxes) {
      if (L.dead[b]) return done({ ...base, status: "impossible", reason: "The box at " + cellWhere(b) + " is stuck: it can never reach a goal." });
    }
    {
      const T = makeTools(L);
      for (const b of L.boxes) T.boxAt[b] = 1;
      for (const b of L.boxes) {
        if (!L.goal[b] && T.frozen(b)) return done({ ...base, status: "impossible", reason: "The box at " + cellWhere(b) + " is stuck: it is wedged against walls or other boxes and can never move, and it isn't on a goal." });
      }
      for (const b of L.boxes) {
        if (T.frozen(b) === 2) return done({ ...base, status: "impossible", reason: "The box at " + cellWhere(b) + " can never move, and it holds another box off its goal." });
      }
      if (T.matching(L.boxes) === INF) return done({ ...base, status: "impossible", reason: "No arrangement gets every box onto a goal: some boxes can only ever reach the same few goals, and there aren't enough of those goals to go round." });
    }

    // A quick look backwards from the finished level first. It costs a
    // small slice of the budget and pays for itself twice: when it runs out
    // of positions the level is impossible and that is the whole proof, and
    // when it finds a way it is kept as a safety net in case the proper
    // search runs out later.
    const finishSolved = (pushes, extra) => {
      if (free) {
        // no walking to work out: the pushes are the answer, checked the way
        // the page will play them
        const walked = walkPushes(L, pushes);
        if (!walked.ok || !walked.solved) return { ...base, status: "error", reason: "The solver produced a solution that doesn't replay. Please report this level." };
        return { ...base, status: "solved", lurd: "", pushList: walked.list, pushes: walked.pushes, ...extra };
      }
      const lurd = toLurd(L, pushes);
      const check = lurd === null ? null : replay(L.w, L.h, L.cells, lurd, diag);
      if (!check || !check.ok || !check.solved) return { ...base, status: "error", reason: "The solver produced a solution that doesn't replay. Please report this level." };
      return { ...base, status: "solved", lurd, pushes: check.pushes, moves: check.moves, ...extra };
    };
    const exhausted = (nodes, backwards) => done({
      ...base, status: "impossible", nodes,
      reason: backwards
        ? "Working backwards from the finished level, every way the boxes could have got there was tried (" + nodes.toLocaleString("en-US") + " positions), and none of them starts from this one."
        : "Every reachable arrangement was tried (" + nodes.toLocaleString("en-US") + " positions), and none gets every box onto a goal."
    });
    // When the proof runs out of budget: the backwards search first, which is
    // the better of the two on levels with a goal room to pack, then the
    // forward one with the bound weighted. Neither answer is called proven.
    const fallback = (bound, spent) => {
      if (quick) return done({ ...finishSolved(quick, { proven: false, movesBest: false, bound }), nodes: spent + pre.nodes });
      const rev = searchReverse(L, { weight: REVERSE_WEIGHT, budget, onProgress: o.onProgress, phase: "fallback" });
      if (rev.status === "solved") return done({ ...finishSolved(rev.pushes, { proven: false, movesBest: false, bound }), nodes: spent + rev.nodes });
      if (rev.exhausted) return exhausted(rev.nodes, true);
      const r = searchPushes(L, { weight: FALLBACK_WEIGHT, budget, onProgress: o.onProgress, phase: "fallback" });
      if (r.status === "solved") return done({ ...finishSolved(r.pushes, { proven: false, movesBest: false, bound }), nodes: spent + rev.nodes + r.nodes });
      if (r.status === "impossible") return exhausted(spent + rev.nodes + r.nodes);
      return done({ ...base, status: "open", bound, nodes: spent + rev.nodes + r.nodes });
    };

    const pre = searchReverse(L, { weight: REVERSE_WEIGHT, budget: Math.max(20000, Math.floor(budget / 8)), onProgress: o.onProgress, phase: "scan" });
    if (pre.exhausted) return exhausted(pre.nodes, true);
    const quick = pre.status === "solved" ? pre.pushes : null;

    if (mode === "pushes") {
      const r = searchPushes(L, { weight: 1, budget, upper: quick ? quick.length : 0, onProgress: o.onProgress, phase: "pushes" });
      if (r.status === "impossible") return exhausted(pre.nodes + r.nodes);
      if (r.status === "open") return fallback(r.bound, pre.nodes + r.nodes);
      // The proof caught up with the answer already found backwards: that
      // one has the fewest pushes after all.
      const pushes = r.status === "bounded" ? quick : r.pushes;
      const best = pushes.length;
      // Free Walk stops here: there is no walking to shorten.
      if (free) return done({ ...finishSolved(pushes, { proven: true }), nodes: pre.nodes + r.nodes });
      // The tie-break keeps the exact player square, so it has far more
      // positions to get through than the proof did. It gets a budget in
      // proportion to what the proof cost, and when that runs out the answer
      // still has the fewest pushes, just not the fewest walking.
      const tieBudget = Math.min(budget, Math.max(TIE_BUDGET_MIN, r.nodes * 20));
      const r2 = searchExact(L, { order: "pushes", maxPushes: best, budget: tieBudget, onProgress: o.onProgress, phase: "tiebreak" });
      if (r2.status === "solved" && r2.pushes.length === best) {
        return done({ ...finishSolved(r2.pushes, { proven: true, movesBest: true }), nodes: pre.nodes + r.nodes + r2.nodes });
      }
      return done({ ...finishSolved(pushes, { proven: true, movesBest: false }), nodes: pre.nodes + r.nodes + r2.nodes });
    }

    const r = searchExact(L, { order: "moves", budget, onProgress: o.onProgress, phase: "moves" });
    if (r.status === "impossible") return exhausted(pre.nodes + r.nodes);
    if (r.status === "open") return fallback(r.bound, pre.nodes + r.nodes);
    return done({ ...finishSolved(r.pushes, { proven: true, movesBest: true }), nodes: pre.nodes + r.nodes });
  }

  const api = { solveJob, prepare, replay, readMove, toLurd, walkPushes, searchPushes, searchReverse, searchExact, makeTools, DIAG_TEXT, DEFAULT_BUDGET, INF, MAX_W, MAX_H };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else if (typeof importScripts === "function") {
    // A worker: one job per message. A new phase is always reported; within
    // one, at most ten updates a second.
    self.onmessage = function (event) {
      const { id, job, budget } = event.data || {};
      let last = 0, lastPhase = "";
      const onProgress = function (p) {
        const now = Date.now();
        if (p.phase === lastPhase && now - last < 100) return;
        last = now;
        lastPhase = p.phase;
        self.postMessage({ id, progress: p });
      };
      try {
        self.postMessage({ id, result: solveJob(job, { budget, onProgress }) });
      } catch (err) {
        self.postMessage({ id, error: String(err && err.message ? err.message : err) });
      }
    };
  } else if (typeof window !== "undefined") {
    window.SokobanSolver = api;
  }
})();
