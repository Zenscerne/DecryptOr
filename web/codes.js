"use strict";
// ---- finding codes that a phone can't ----
// A reader of codes wants dark squares on white. This makes such pictures out of
// everything a code can hide in: one bit of a colour, what two colours have in
// common, colours that are equally bright, noise, or dots that were punched in metal.
const Codes = (() => {
  // A view is one number for every pixel, with what it was made from.
  const view = (g, w, h, where = "") => ({ g, w, h, where });
  const clamp = v => v < 0 ? 0 : v > 255 ? 255 : v;
  const negative = v => { const o = new Uint8ClampedArray(v.g.length); for (let i = 0; i < o.length; i++) o[i] = 255 - v.g[i]; return view(o, v.w, v.h, v.where); };
  const bars = { formats: ["AllLinear", "PDF417", "MaxiCode"] }; // the reader tries only the others as light on dark
  function image({ g, w, h }, pad = 0) {
    const W = w + 2 * pad, d = new Uint32Array(W * (h + 2 * pad)).fill(0xffffffff);
    for (let y = 0; y < h; y++) for (let x = 0, i = y * w, o = (y + pad) * W + pad; x < w; x++, i++, o++) { const v = clamp(g[i] | 0); d[o] = 0xff000000 | v << 16 | v << 8 | v; }
    return new ImageData(new Uint8ClampedArray(d.buffer), W, h + 2 * pad);
  }

  // ---- working on views ----
  function sums(g, w, h) { // the sum of everything above and to the left, for quick averages
    const s = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += g[y * w + x]; s[(y + 1) * (w + 1) + x + 1] = s[y * (w + 1) + x + 1] + row; } }
    return s;
  }
  function blur(v, rx, ry = rx) {
    const { g, w, h } = v, s = sums(g, w, h), o = new Float32Array(w * h), W = w + 1;
    for (let y = 0; y < h; y++) {
      const a = Math.max(0, y - ry) * W, b = Math.min(h, y + ry + 1) * W, n = (b - a) / W;
      for (let x = 0; x < w; x++) { const l = Math.max(0, x - rx), r = Math.min(w, x + rx + 1); o[y * w + x] = (s[b + r] - s[a + r] - s[b + l] + s[a + l]) / (n * (r - l)); }
    }
    return view(o, w, h, v.where);
  }
  const smooth = (v, r) => blur(blur(v, r), r); // close to a bell curve
  function scale(v, fx, fy = fx) { // smaller by averages, larger by repeating
    const { g, w, h } = v, W = Math.max(1, Math.round(w * fx)), H = Math.max(1, Math.round(h * fy)), o = new Float32Array(W * H);
    if (fx >= 1 && fy >= 1) { for (let y = 0; y < H; y++) { const i = Math.min(h - 1, Math.floor(y / fy)) * w; for (let x = 0; x < W; x++) o[y * W + x] = g[i + Math.min(w - 1, Math.floor(x / fx))]; } return view(o, W, H, v.where); }
    const s = sums(g, w, h);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const x0 = Math.min(w - 1, Math.floor(x / fx)), x1 = Math.max(x0 + 1, Math.min(w, Math.floor((x + 1) / fx))), y0 = Math.min(h - 1, Math.floor(y / fy)), y1 = Math.max(y0 + 1, Math.min(h, Math.floor((y + 1) / fy)));
      o[y * W + x] = (s[y1 * (w + 1) + x1] - s[y0 * (w + 1) + x1] - s[y1 * (w + 1) + x0] + s[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
    }
    return view(o, W, H, v.where);
  }
  function stretch(v) { // from the darkest to the lightest
    const { g } = v; let lo = Infinity, hi = -Infinity;
    const n = Math.min(4000, g.length), some = new Float32Array(n), step = g.length / n; for (let i = 0; i < n; i++) some[i] = g[Math.floor(i * step)];
    some.sort(); lo = some[Math.floor(n * .005)]; hi = some[Math.floor(n * .995)];
    if (hi - lo < 1e-6) for (const x of g) { if (x < lo) lo = x; if (x > hi) hi = x; }
    if (hi - lo < 1e-6) return null;
    const k = 255 / (hi - lo), o = new Uint8ClampedArray(g.length); for (let i = 0; i < g.length; i++) o[i] = (g[i] - lo) * k;
    return view(o, v.w, v.h, v.where);
  }
  function level(v, r) { // the same light and the same contrast everywhere
    const { g, w, h } = v, m = blur(v, r).g, q = new Float32Array(g.length); for (let i = 0; i < q.length; i++) q[i] = (g[i] - m[i]) ** 2;
    const s = blur(view(q, w, h), r).g; let usual = 0; for (const x of s) usual += x; usual = Math.sqrt(usual / s.length);
    const o = new Uint8ClampedArray(g.length); for (let i = 0; i < o.length; i++) o[i] = 128 + (g[i] - m[i]) / (Math.sqrt(s[i]) + usual * .25 + 1e-6) * 60;
    return view(o, w, h, v.where);
  }
  function halves(g) { // the best place to split into dark and light
    let lo = Infinity, hi = -Infinity; for (const x of g) { if (x < lo) lo = x; if (x > hi) hi = x; }
    const n = 128, H = new Float64Array(n), k = (n - 1) / (hi - lo || 1); for (const x of g) H[(x - lo) * k | 0]++;
    let all = 0; for (let i = 0; i < n; i++) all += i * H[i];
    let a = 0, sa = 0, best = -1, at = 0, to = 0;
    for (let i = 0; i < n - 1; i++) { a += H[i]; sa += i * H[i]; const b = g.length - a; if (!a || !b) continue; const d = sa / a - (all - sa) / b, s = a * b * d * d; if (s > best * (1 + 1e-9)) { best = s; at = to = i; } else if (s >= best * (1 - 1e-9)) to = i; }
    return lo + ((at + to) / 2 + 1) / k;
  }
  const split = (v, t = halves(v.g)) => { const o = new Uint8Array(v.g.length); for (let i = 0; i < o.length; i++) o[i] = v.g[i] < t ? 0 : 255; return view(o, v.w, v.h, v.where); };
  function crop({ g, w, h, where }, x0, y0, x1, y1) { const W = x1 - x0, H = y1 - y0, o = new Float32Array(W * H); for (let y = 0; y < H; y++) o.set(g.subarray((y + y0) * w + x0, (y + y0) * w + x1), y * W); return view(o, W, H, where); }
  function spread(v, r, dark) { // lets the dark parts, or the light ones, grow
    let { g, w, h } = v; const pick = dark ? Math.min : Math.max, a = new Float32Array(g.length), b = new Float32Array(g.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let m = g[y * w + x]; for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) m = pick(m, g[y * w + k]); a[y * w + x] = m; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let m = a[y * w + x]; for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) m = pick(m, a[k * w + x]); b[y * w + x] = m; }
    return view(b, w, h, v.where);
  }

  // ---- one bit at a time ----
  // order says whether a view of single bits holds anything but noise or nothing.
  function order({ g, w, h }) {
    let good = 0, some = 0;
    for (let y = 0; y + 16 < h; y += 16) for (let x = 0; x + 16 < w; x += 16) {
      let t = 0; for (let j = 0; j < 16; j++) for (let i = 0, k = (y + j) * w + x; i < 16; i++, k++) t += (g[k] !== g[k + 1]) + (g[k] !== g[k + w]);
      if (t > 4) { some++; if (t < 200) good++; } // noise has about 256
    }
    return some ? { good, share: good / some } : { good: w < 40 || h < 40 ? 99 : 0, share: 1 };
  }
  const NAMES = ["red", "green", "blue", "transparency"];
  function* planes(d, w, h, same) {
    const n = w * h, make = (f, where) => { const g = new Uint8Array(n); let ones = 0; for (let i = 0, j = 0; i < n; i++, j += 4) ones += g[i] = f(d, j); if (ones < 40 || n - ones < 40) return null; for (let i = 0; i < n; i++) g[i] *= 255; const v = view(g, w, h, where), o = order(v); return o.good >= 6 ? Object.assign(v, { share: o.share }) : null; };
    const list = same ? [0, 3] : [0, 1, 2, 3], name = c => same && c === 0 ? "grey" : NAMES[c];
    for (const bit of [0, 1, 2]) {
      for (const c of list) yield make((d, j) => d[j + c] >> bit & 1, `in bit ${bit} of the ${name(c)}`);
      if (!same) {
        for (const [a, b] of [[1, 2], [0, 1], [0, 2]]) yield make((d, j) => (d[j + a] ^ d[j + b]) >> bit & 1, `where bit ${bit} of the ${NAMES[a]} and the ${NAMES[b]} differ`);
        yield make((d, j) => (d[j] ^ d[j + 1] ^ d[j + 2]) >> bit & 1, `in bit ${bit} of all the colours together`);
      }
    }
    for (const c of list) yield make((d, j) => (d[j + c] ^ d[j + c] >> 1) & 1, `where bits 0 and 1 of the ${name(c)} differ`);
    if (!same) for (const c of [0, 1, 2]) for (const k of [0, 1, 2]) if (c !== k) yield make((d, j) => (d[j + c] ^ d[j + k] >> 1) & 1, `where bit 0 of the ${NAMES[c]} and bit 1 of the ${NAMES[k]} differ`);
    for (const bit of [3, 4, 5, 6, 7]) for (const c of list) yield make((d, j) => d[j + c] >> bit & 1, `in bit ${bit} of the ${name(c)}`);
  }

  // ---- colours ----
  function* colours(d, w, h) {
    const n = w * h, make = (f, where) => { const g = new Float32Array(n); for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = f(d[j], d[j + 1], d[j + 2]); return view(g, w, h, where); };
    yield make((r, g, b) => r - g, "between the red and the green");
    yield make((r, g, b) => g - b, "between the green and the blue");
    yield make((r, g, b) => r - b, "between the red and the blue");
    // The directions in which the colours vary the most.
    const m = [0, 0, 0], c = [0, 0, 0, 0, 0, 0]; let k = 0;
    for (let j = 0; j < 4 * n; j += 4 * Math.max(1, n >> 16), k++) for (let q = 0; q < 3; q++) m[q] += d[j + q];
    for (let q = 0; q < 3; q++) m[q] /= k;
    for (let j = 0; j < 4 * n; j += 4 * Math.max(1, n >> 16)) { const x = d[j] - m[0], y = d[j + 1] - m[1], z = d[j + 2] - m[2]; c[0] += x * x; c[1] += x * y; c[2] += x * z; c[3] += y * y; c[4] += y * z; c[5] += z * z; }
    const times = v => [c[0] * v[0] + c[1] * v[1] + c[2] * v[2], c[1] * v[0] + c[3] * v[1] + c[4] * v[2], c[2] * v[0] + c[4] * v[1] + c[5] * v[2]], unit = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); }, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], found = [];
    for (let a = 0; a < 3; a++) { let v = unit([1, .3 + a, .7 - a]); for (let i = 0; i < 60; i++) { v = times(v); for (const f of found) { const p = dot(v, f); v = v.map((x, q) => x - p * f[q]); } v = unit(v); } found.push(v); }
    for (const v of found) yield make((r, g, b) => r * v[0] + g * v[1] + b * v[2], "in a mix of the colours");
    yield make((r, g, b) => { const hi = Math.max(r, g, b), lo = Math.min(r, g, b); return hi ? (hi - lo) / hi * 255 : 0; }, "in how strong the colours are");
    yield make((r, g, b) => Math.sin(Math.atan2(1.732 * (g - b), 2 * r - g - b)) * 127, "in which colours there are");
  }

  // ---- codes made of dots ----
  // spots are the middles of dark dots, or light ones, of about one size.
  function spots(v, r, sign) {
    const { w, h } = v, a = smooth(v, Math.max(0, Math.round(r * .5))), b = smooth(v, Math.round(r * 2) + 1), q = new Float32Array(w * h), out = [];
    for (let i = 0; i < q.length; i++) q[i] = (b.g[i] - a.g[i]) * sign;
    const R = Math.max(1, Math.round(r)); let top = [];
    for (let y = R; y < h - R; y++) next: for (let x = R; x < w - R; x++) {
      const i = y * w + x, m = q[i]; if (m <= 0) continue;
      for (let j = -R; j <= R; j++) for (let k = -R; k <= R; k++) { const o = q[i + j * w + k]; if (o > m || o === m && (j < 0 || j === 0 && k < 0)) continue next; }
      const e = (l, c, r) => { const d = 2 * (2 * c - l - r); return d > 1e-9 ? Math.max(-.5, Math.min(.5, (r - l) / d)) : 0; };
      out.push({ x: x + e(q[i - 1], m, q[i + 1]), y: y + e(q[i - w], m, q[i + w]), m }); top.push(m);
    }
    if (out.length < 24) return null;
    // Real dots all stand out about as much. Whatever stands out less is the metal.
    top.sort((a, b) => b - a);
    const high = top[Math.min(top.length - 1, 30)];
    let cut = high * .3, gap = 1.12; for (let i = 24; i + 1 < top.length && top[i] > high * .15; i++) { const k = top[i] / Math.max(top[i + 1], 1e-9), y = 1 + (k - 1) * Math.sqrt(Math.min(i, 400)) / 6; if (y > gap && top[i + 1] < high * .8) { gap = y; cut = (top[i] + top[i + 1]) / 2; } }
    return { list: [cut, high * .3, high * .5].filter((c, i, a) => a.findIndex(o => Math.abs(o - c) < high * .05) === i).map(c => out.filter(p => p.m > c)).filter(l => l.length >= 24 && l.length < 22000), q };
  }
  // A flat grid seen from an angle: eight numbers that take a place in the grid to a pixel.
  function fit(ps, plain) {
    const n = plain ? 6 : 8, A = Array.from({ length: n }, () => new Float64Array(n + 1)); let mx = 0, my = 0; for (const p of ps) { mx += p.x; my += p.y; } mx /= ps.length; my /= ps.length;
    let s = 0; for (const p of ps) s += Math.hypot(p.x - mx, p.y - my); s = s / ps.length || 1;
    const put = (row, b) => { for (let i = 0; i < n; i++) { if (!row[i]) continue; for (let j = 0; j < n; j++) A[i][j] += row[i] * row[j]; A[i][n] += row[i] * b; } };
    for (const p of ps) { const x = (p.x - mx) / s, y = (p.y - my) / s; put([p.i, p.j, 1, 0, 0, 0, -p.i * x, -p.j * x].slice(0, n), x); put([0, 0, 0, p.i, p.j, 1, -p.i * y, -p.j * y].slice(0, n), y); }
    for (let i = 0; i < n; i++) A[i][i] += 1e-9 * ps.length;
    for (let i = 0; i < n; i++) { let k = i; for (let j = i + 1; j < n; j++) if (Math.abs(A[j][i]) > Math.abs(A[k][i])) k = j; [A[i], A[k]] = [A[k], A[i]]; if (Math.abs(A[i][i]) < 1e-12) return null; for (let j = 0; j < n; j++) if (j !== i) { const f = A[j][i] / A[i][i]; for (let q = i; q <= n; q++) A[j][q] -= f * A[i][q]; } }
    const c = A.map((r, i) => r[n] / r[i]), g = c[6] || 0, k = c[7] || 0;
    const to = (i, j) => { const d = g * i + k * j + 1; return [(c[0] * i + c[1] * j + c[2]) / d * s + mx, (c[3] * i + c[4] * j + c[5]) / d * s + my]; };
    const back = (X, Y) => { const x = (X - mx) / s, y = (Y - my) / s, a = c[0] - g * x, b = c[1] - k * x, e = x - c[2], q = c[3] - g * y, r = c[4] - k * y, f = y - c[5], d = a * r - b * q; return [(e * r - b * f) / d, (a * f - e * q) / d]; };
    return { to, back };
  }
  function lattice(ps) {
    // Who is next to whom.
    const near = ps.map(() => []), cell = Math.max(4, Math.sqrt((Math.max(...ps.map(p => p.x)) - Math.min(...ps.map(p => p.x))) * (Math.max(...ps.map(p => p.y)) - Math.min(...ps.map(p => p.y))) / ps.length)), bins = new Map(), key = (x, y) => x * 65536 + y;
    ps.forEach((p, i) => { const k = key(Math.floor(p.x / cell), Math.floor(p.y / cell)); bins.has(k) ? bins.get(k).push(i) : bins.set(k, [i]); });
    ps.forEach((p, i) => { const X = Math.floor(p.x / cell), Y = Math.floor(p.y / cell); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const j of bins.get(key(X + a, Y + b)) || []) if (j !== i) { const x = ps[j].x - p.x, y = ps[j].y - p.y; near[i].push({ j, x, y, d: Math.hypot(x, y) }); } near[i].sort((a, b) => a.d - b.d); });
    const ds = near.filter(l => l.length).map(l => l[0].d).sort((a, b) => a - b); if (ds.length < 20) return null;
    const pitch = ds[Math.floor(ds.length * .5)]; if (pitch < 2.5) return null;
    // The two directions of the grid are those most neighbours lie in.
    let sx = 0, sy = 0; for (const l of near) for (const o of l) if (o.d < pitch * 1.25) { const a = 4 * Math.atan2(o.y, o.x); sx += Math.cos(a); sy += Math.sin(a); }
    const t = Math.atan2(sy, sx) / 4, aim = (ux, uy) => { let x = 0, y = 0, n = 0; for (const l of near) for (const o of l) if (Math.hypot(o.x - ux, o.y - uy) < pitch * .34) { x += o.x; y += o.y; n++; } return n > 5 ? [x / n, y / n] : [ux, uy]; };
    let u = aim(pitch * Math.cos(t), pitch * Math.sin(t)), v = aim(-pitch * Math.sin(t), pitch * Math.cos(t));
    if (Math.abs(u[0] * v[1] - u[1] * v[0]) < pitch * pitch * .4) return null;
    // Grow from one dot to the next, letting the steps change slowly on the way.
    let best = []; const seen = new Uint8Array(ps.length);
    for (let s = 0; s < ps.length && best.length < ps.length * .5; s++) {
      if (seen[s]) continue;
      const part = [], q = [{ k: s, i: 0, j: 0, u, v }]; seen[s] = 1;
      while (q.length) {
        const o = q.shift(), p = ps[o.k]; part.push({ x: p.x, y: p.y, k: o.k, i: o.i, j: o.j });
        for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const x = a * o.u[0] + b * o.v[0], y = a * o.u[1] + b * o.v[1], n = near[o.k].find(n => Math.hypot(n.x - x, n.y - y) < pitch * .28); if (!n || seen[n.j]) continue; seen[n.j] = 1;
          const e = .12, turn = (w, c) => c ? [w[0] * (1 - e) + n.x / c * e, w[1] * (1 - e) + n.y / c * e] : w; q.push({ k: n.j, i: o.i + a, j: o.j + b, u: turn(o.u, a), v: turn(o.v, b) });
        }
      }
      if (part.length > best.length) best = part;
    }
    if (best.length < 9) return null;
    // Then the whole grid at once, taking in what isn't joined to it.
    let H = null;
    for (let turn = 0; turn < 14; turn++) {
      const plain = best.length < 16 || turn < 1; H = fit(best, plain); if (!H) return null;
      let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity; for (const p of best) { i0 = Math.min(i0, p.i); i1 = Math.max(i1, p.i); j0 = Math.min(j0, p.j); j1 = Math.max(j1, p.j); }
      const at = new Map(); ps.forEach((p, k) => { const [a, b] = H.back(p.x, p.y), i = Math.round(a), j = Math.round(b), off = Math.hypot(a - i, b - j); if (!(off < .33) || i < i0 - 3 || i > i1 + 3 || j < j0 - 3 || j > j1 + 3) return; const q = i * 1e5 + j, o = at.get(q); if (!o || o.off > off) at.set(q, { x: p.x, y: p.y, k, i, j, off }); });
      const now = [...at.values()], done = now.length === best.length && turn > 2; if (now.length < 9) return null; best = now; if (done) break;
    }
    return best.length >= 20 && best.length >= ps.length * .3 ? { ps: best, H, pitch, off: best.reduce((s, p) => s + p.off, 0) / best.length } : null;
  }
  const drawn = (m, w, h, k = 4) => { const o = new Uint8Array(w * h * k * k).fill(255); for (let y = 0; y < h * k; y++) for (let x = 0; x < w * k; x++) if (m[Math.floor(y / k) * w + Math.floor(x / k)]) o[y * w * k + x] = 0; return view(o, w * k, h * k); };
  // grids are the squares a grid of dots stands for, the likeliest first.
  function* grids(L, q, w, h) {
    let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity; for (const p of L.ps) { i0 = Math.min(i0, p.i); i1 = Math.max(i1, p.i); j0 = Math.min(j0, p.j); j1 = Math.max(j1, p.j); }
    const W = i1 - i0 + 1, H = j1 - j0 + 1; if (W < 8 || H < 8 || W > 200 || H > 200) return;
    const m = new Uint8Array(W * H), usual = L.ps.map(p => q[Math.round(p.y) * w + Math.round(p.x)]).sort((a, b) => a - b)[L.ps.length >> 1];
    for (const p of L.ps) m[(p.j - j0) * W + p.i - i0] = 1;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) if (!m[j * W + i]) { const [x, y] = L.H.to(i + i0, j + j0).map(Math.round); if (x > 0 && y > 0 && x < w - 1 && y < h - 1) { let s = 0; for (const o of [0, 1, -1, w, -w]) s = Math.max(s, q[y * w + x + o]); if (s > usual * .62) m[j * W + i] = 1; } }
    const cut = (a, b, c, d) => { const o = new Uint8Array((c - a) * (d - b)); for (let y = b; y < d; y++) for (let x = a; x < c; x++) o[(y - b) * (c - a) + x - a] = m[y * W + x]; return drawn(o, c - a, d - b); };
    yield cut(0, 0, W, H);
    const col = Array.from({ length: W }, (_, x) => { let n = 0; for (let y = 0; y < H; y++) n += m[y * W + x]; return n; }), row = Array.from({ length: H }, (_, y) => { let n = 0; for (let x = 0; x < W; x++) n += m[y * W + x]; return n; });
    // Dots that aren't part of it make the grid too large.
    for (const few of [.08, .16, .25]) { let a = 0, b = 0, c = W, d = H; while (c - a > 8 && col[a] <= few * H) a++; while (c - a > 8 && col[c - 1] <= few * H) c--; while (d - b > 8 && row[b] <= few * W) b++; while (d - b > 8 && row[d - 1] <= few * W) d--; if (c - a < W || d - b < H) yield cut(a, b, c, d); }
    // Every code has a frame that is always the same. Where most of it is there, the rest is drawn in.
    const at = (x, y) => x >= 0 && y >= 0 && x < W && y < H ? m[y * W + x] : 0, found = [];
    const frame = (x0, y0, cw, ch, want) => { let good = 0, n = 0, o = null; const sides = [0, 0, 0, 0], of = [0, 0, 0, 0]; for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const k = want(x, y); if (k < 0) continue; const hit = at(x0 + x, y0 + y) === k; n++; good += hit; const side = y === 0 ? 0 : y === ch - 1 ? 1 : x === 0 ? 2 : 3; of[side]++; sides[side] += hit; } if (good / n > .8 && sides.every((s, i) => s / of[i] > .62)) { o = new Uint8Array(cw * ch); for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const k = want(x, y); o[y * cw + x] = k < 0 ? at(x0 + x, y0 + y) : k; } found.push([good / n + Math.min(cw * ch, 400) / 4000, o, cw, ch]); } };
    const boxes = [[8, 18], [8, 32], [12, 26], [12, 36], [16, 36], [16, 48]]; for (let a = 10; a <= 26; a += 2) boxes.push([a, a]); for (const a of [32, 36, 40, 44, 48, 52, 64, 72, 80, 88, 96, 104, 120, 132, 144]) boxes.push([a, a]);
    for (const [a, b] of boxes) for (const [cw, ch] of a === b ? [[a, b]] : [[b, a], [a, b]]) if (cw <= W + 2 && ch <= H + 2) for (let y0 = -2; y0 <= H - ch + 2; y0++) for (let x0 = -2; x0 <= W - cw + 2; x0++) {
      const full = (x, y) => at(x0 + x, y0 + y), mid = [full(0, ch >> 1) + full(0, (ch >> 1) + 1), full(cw - 1, ch >> 1) + full(cw - 1, (ch >> 1) + 1), full(cw >> 1, 0) + full((cw >> 1) + 1, 0), full(cw >> 1, ch - 1) + full((cw >> 1) + 1, ch - 1)];
      for (const left of [true, false]) for (const down of [true, false]) { if (mid[left ? 0 : 1] + mid[down ? 3 : 2] < 3) continue; frame(x0, y0, cw, ch, (x, y) => { const X = left ? x : cw - 1 - x, Y = down ? ch - 1 - y : y; return X === 0 || Y === 0 ? 1 : X === cw - 1 ? 1 - Y % 2 : Y === ch - 1 ? 1 - X % 2 : -1; }); }
    }
    for (let n = 21; n <= Math.min(W, H) + 2 && n <= 177; n += 4) for (let y0 = -2; y0 <= H - n + 2; y0++) for (let x0 = -2; x0 <= W - n + 2; x0++) for (let turn = 0; turn < 4; turn++) {
      const eye = (x, y) => { const d = Math.max(Math.abs(x - 3), Math.abs(y - 3)); return d === 4 ? 0 : d === 2 ? 0 : d < 4 ? 1 : -1; }, want = (x, y) => { let X = x, Y = y; for (let t = 0; t < turn; t++) [X, Y] = [Y, n - 1 - X]; for (const [a, b] of [[X, Y], [n - 1 - X, Y], [X, n - 1 - Y]]) if (a < 8 && b < 8) return eye(a, b); return Y === 6 ? 1 - X % 2 : X === 6 ? 1 - Y % 2 : -1; };
      let k = 0; for (const [a, b] of [[3, 3], [n - 4, 3], [3, n - 4], [n - 4, n - 4]]) { let c = 0; for (let y = -1; y < 2; y++) for (let x = -1; x < 2; x++) c += at(x0 + a + x, y0 + b + y); k += c > 6; } if (k < 3) break;
      let good = 0, all = 0; const o = new Uint8Array(n * n); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const k = want(x, y), v = at(x0 + x, y0 + y); if (k >= 0) { all++; good += v === k; } o[y * n + x] = k < 0 ? v : k; } if (good / all > .78) found.push([good / all, o, n, n]);
    }
    found.sort((a, b) => b[0] - a[0]); for (const [, o, a, b] of found.slice(0, 6)) yield drawn(o, a, b);
  }
  // Every square holds a mark, and there are two kinds of marks, such as letters.
  function kinds(L, v) {
    let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity; for (const p of L.ps) { i0 = Math.min(i0, p.i); i1 = Math.max(i1, p.i); j0 = Math.min(j0, p.j); j1 = Math.max(j1, p.j); }
    const W = i1 - i0 + 1, H = j1 - j0 + 1; if (W < 10 || H < 10 || W > 180 || H > 180 || L.ps.length < W * H * .8) return null;
    const N = 7, f = []; for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const p = new Float32Array(N * N); for (let b = 0; b < N; b++) for (let a = 0; a < N; a++) { const [x, y] = L.H.to(i + (a + .5) / N - .5, j + (b + .5) / N - .5); p[b * N + a] = v.g[Math.max(0, Math.min(v.h - 1, Math.round(y))) * v.w + Math.max(0, Math.min(v.w - 1, Math.round(x)))]; } f.push(p); }
    const far = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return s; };
    let A = f[0], B = f.reduce((m, p) => far(p, A) > far(m, A) ? p : m, f[0]), m = new Uint8Array(f.length); A = f.reduce((m, p) => far(p, B) > far(m, B) ? p : m, f[0]);
    for (let t = 0; t < 12; t++) { const a = new Float32Array(N * N), b = new Float32Array(N * N); let na = 0, nb = 0; f.forEach((p, i) => { const k = m[i] = far(p, A) > far(p, B) ? 1 : 0; const o = k ? b : a; k ? nb++ : na++; for (let q = 0; q < p.length; q++) o[q] += p[q]; }); if (!na || !nb) return null; A = a.map(x => x / na); B = b.map(x => x / nb); }
    return drawn(m, W, H);
  }

  // ---- all of it together ----
  const linear = /^(EAN|UPC|Code|ITF|Codabar|DataBar|Telepen|DX|MSI|Pharma|Channel)/, weak = /^(MicroQR|Codabar|ITF|Code39|Code32|DXFilm|DataBarLimited|DataBarOmni|DataBar$|EAN8|EAN2|EAN5|UPCE|Telepen|MSI|Pharma)/;
  async function scan(read, d, w, h, quick, limit = 12000) {
    const out = [], maybe = new Map(), start = Date.now(), late = part => Date.now() - start > limit * part, n = w * h;
    // Noise can look like the simplest kinds of code, so those have to be seen twice.
    const add = async (list, where, v) => { let any = false; for (const r of list) {
      const id = r.format + r.text; if (!r.text && !r.bytes?.length) continue;
      if (v && weak.test(r.format) && r.text.length < 8) { const k = maybe.get(id) || new Set(); k.add(where); maybe.set(id, k); if (k.size < 2 && !await clean(v, r)) continue; }
      any = true; if (!out.some(o => o.format + o.text === id)) out.push({ format: r.format, text: r.text, bytes: r.bytes, level: r.ecLevel, where });
    } return any; };
    // A real one is still there when everything around it is cut away.
    const clean = async (v, { position: p, format, text, lineCount }) => { const xs = Object.values(p).map(q => q.x).filter(q => q >= 0), ys = Object.values(p).map(q => q.y).filter(q => q >= 0), x0 = Math.max(0, Math.min(...xs)), x1 = Math.min(v.w, Math.max(...xs) + 1), y0 = Math.max(0, Math.min(...ys)), y1 = Math.min(v.h, Math.max(...ys) + 1); if (!(x1 - x0 > 8 && y1 - y0 > 5)) return false; const c = split(crop(v, x0, y0, x1, y1)); if (linear.test(format)) return lineCount > 24; for (const t of [c, negative(c)]) if ((await read(image(t, 8), { isPure: true })).some(r => r.text === text)) return true; return false; };
    const look = async (v, options, where, pad = 0, both) => v ? await add(await read(image(v, pad), options), where ?? v.where, v) || !!both && await add(await read(image(negative(v), pad), { ...options, ...bars }), where ?? v.where, v) : false;

    // As it is.
    await add(await read(new ImageData(d, w, h)), "");
    const g = new Float32Array(n); let clear = false, same = true;
    for (let i = 0, j = 0; i < n; i++, j += 4) { const a = d[j + 3] / 255; if (a < 1) clear = true; if (same && (d[j] !== d[j + 1] || d[j] !== d[j + 2])) same = false; g[i] = (d[j] * .3 + d[j + 1] * .59 + d[j + 2] * .11) * a + 255 * (1 - a); }
    const grey = view(g, w, h);
    if (clear || !out.length) await look(grey, {}, "", 0);
    if (!out.length) await look(stretch(grey), {}, "", 20);
    if (quick) return out;
    if (!out.length && Math.max(w, h) < 700) await look(scale(grey, Math.max(w, h) < 200 ? 4 : 2), {}, "", 20);

    // Every bit of every colour, and what they have in common.
    const channels = []; for (const c of same ? [0, 3] : [0, 1, 2, 3]) { const o = new Float32Array(n); let lo = 255, hi = 0; for (let i = 0; i < n; i++) { const x = o[i] = d[4 * i + c]; if (x < lo) lo = x; if (x > hi) hi = x; } if (hi > lo) channels.push(view(o, w, h, same && !c ? "" : `in the ${NAMES[c]} alone`)); }
    if (n < 9e6) for (const v of planes(d, w, h, same)) {
      if (late(.45)) break; if (!v) continue;
      const lines = { minLineCount: Math.max(6, Math.min(20, h >> 5)) };
      if (await look(v, lines, undefined, 0, v.share > .6)) continue;
      if (v.share < .75 || out.length) { if (out.length) continue; } // a code with noise around it, or in it
      if (await look(split(blur(v, 1), 127.5), lines)) continue; if (!late(.4)) await look(split(smooth(v, 1), 127.5), lines) || await look(split(smooth(v, 2), 127.5), lines);
    }
    if (out.length) return out;

    // Colours apart, evened out.
    const small = n > 1.6e6 ? Math.sqrt(1.6e6 / n) : 1, size = v => small < 1 ? scale(v, small) : v, W = Math.min(w, h) * small;
    const views = [size(grey), ...(same ? [] : channels.slice(0, 3).map(size)), ...(same ? [] : [...colours(d, w, h)].map(size))].map(stretch).filter(Boolean);
    for (const v of views) { if (await look(v, {}, undefined, 0, v === views[0]) || await look(level(v, Math.max(12, W >> 3)))) return out; if (late(.55)) break; }
    const few = same ? views : [views[0], ...views.slice(4)];
    // A little lighter or darker than what is around it.
    for (const v of few) { if (late(.6)) break; for (const r of [7, 16, 30]) if (r * 6 < W && await look(level(blur(level(v, r), 1), r * 2))) return out; }
    // Dots, large and small.
    for (const v of few.slice(0, 4)) for (const r of [1.5, 2.2, 3.2, 4.6, 6.6, 9.5, 14]) for (const sign of [1, -1]) {
      if (r * 20 > W || late(1)) continue;
      const s = spots(v, r, sign); if (!s) continue;
      for (const list of s.list) { const L = lattice(list); if (!L) continue;
        for (const m of grids(L, s.q, v.w, v.h)) if (await look(m, {}, "in dots", 16) || await look(m, { isPure: true }, "in dots", 16)) return out;
        const k = kinds(L, v); if (k && await look(k, {}, "in marks of two kinds", 16)) return out;
      }
    }
    // Without the noise, and with gaps closed. Bars are averaged along their length.
    for (const r of [1, 2, 3, 5, 8]) for (const v of few.slice(0, r > 3 ? 1 : 6)) {
      if (r * 14 > W || late(.65)) break;
      const b = smooth(v, r); if (await look(stretch(b)) || await look(split(b)) || await look(level(b, Math.max(12, W >> 3)))) return out;
      if (r < 4 && (await look(scale(b, 1 / (r + 1)), {}, undefined, 6))) return out;
    }
    const main = views[0];
    const edges = v => { const b = split(v), keep = []; for (const tone of [0, 255]) { let x0 = v.w, x1 = 0, y0 = v.h, y1 = 0; for (let y = 0; y < v.h; y++) { let k = 0; for (let x = 0; x < v.w; x++) k += b.g[y * v.w + x] === tone; if (k > v.w * .02) { y0 = Math.min(y0, y); y1 = y + 1; } } for (let x = 0; x < v.w; x++) { let k = 0; for (let y = 0; y < v.h; y++) k += b.g[y * v.w + x] === tone; if (k > v.h * .02) { x0 = Math.min(x0, x); x1 = x + 1; } } if (x1 - x0 > 9 && y1 - y0 > 9) keep.push(crop(v, x0, y0, x1, y1)); } return keep; };
    for (const v of [main, smooth(main, 1), smooth(main, 2)]) for (const c of edges(v)) if (await look(c, {}, "", 20) || await look(split(c), { isPure: true }, "", 4) || await look(split(c), { isPure: true, tryInvert: true })) return out;
    for (const v of few.slice(0, 3)) for (const [x, y] of [[0, 9], [9, 0], [1, 24], [24, 1]]) if (await look(stretch(blur(v, x, y)), { minLineCount: 8 })) return out;
    for (const [x, y] of [[1, 2], [1, 3], [2, 1], [3, 1], [.5, 1], [1, .5], [1 / 3, 1], [1, 1 / 3], [.25, 1], [1, .25]]) if (await look(stretch(scale(scale(main, Math.max(x, 1), Math.max(y, 1)), Math.min(x, 1), Math.min(y, 1))), {}, "", 10)) return out;
    for (const r of [1, 2, 3, 4]) for (const dark of [true, false]) { if (late(.75)) break; const v = spread(main, r, dark); if (await look(stretch(v), {}, "", 10) || await look(split(smooth(v, 1)), {}, "", 10)) return out; }
    // Bars at an angle.
    for (const a of [15, 30, 45, 60, 75, 105, 120, 135, 150, 165]) { if (late(1)) break; if (await look(stretch(blur(turned(main, a), 0, 8)), { minLineCount: 10 })) return out; }
    return out;
  }
  function turned(v, deg) {
    const t = deg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t), { g, w, h } = v, W = Math.ceil(Math.abs(w * c) + Math.abs(h * s)), H = Math.ceil(Math.abs(w * s) + Math.abs(h * c)), o = new Float32Array(W * H).fill(255);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const X = Math.round((x - W / 2) * c + (y - H / 2) * s + w / 2), Y = Math.round(-(x - W / 2) * s + (y - H / 2) * c + h / 2); if (X >= 0 && Y >= 0 && X < w && Y < h) o[y * W + x] = g[Y * w + X]; }
    return view(o, W, H, v.where);
  }
  return { scan, image, spots, lattice, grids, view, order, planes, smooth, blur, scale, stretch, level };
})();
