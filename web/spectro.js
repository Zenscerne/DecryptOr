"use strict";
// ---- pictures of sound ----
const Spectro = (() => {
  const tables = {};
  function fft(re, im) {
    const n = re.length, T = tables[n] ||= { c: Float32Array.from({ length: n / 2 }, (_, i) => Math.cos(2 * Math.PI * i / n)), s: Float32Array.from({ length: n / 2 }, (_, i) => Math.sin(2 * Math.PI * i / n)) };
    for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let l = 2; l <= n; l <<= 1) { const h = l >> 1, step = n / l; for (let i = 0; i < n; i += l) for (let k = 0; k < h; k++) { const c = T.c[k * step], s = T.s[k * step], p = i + k, q = p + h, a = re[q] * c + im[q] * s, b = im[q] * c - re[q] * s; re[q] = re[p] - a; im[q] = im[p] - b; re[p] += a; im[p] += b; } }
  }
  const windows = n => tables["w" + n] ||= Float32Array.from({ length: n }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / n));
  // column gives the strength of every frequency at one moment. Two moments are done at once.
  function columns(x, times, N, each) {
    const re = new Float32Array(N), im = new Float32Array(N), w = windows(N), a = new Float32Array(N / 2), b = new Float32Array(N / 2);
    for (let c = 0; c < times.length; c += 2) {
      const p = Math.round(times[c] - N / 2), q = Math.round((times[c + 1] ?? times[c]) - N / 2);
      for (let i = 0; i < N; i++) { re[i] = (x[p + i] || 0) * w[i]; im[i] = (x[q + i] || 0) * w[i]; }
      fft(re, im);
      for (let i = 1; i < N / 2; i++) { const k = N - i, r0 = re[i] + re[k], i0 = im[i] - im[k], r1 = im[i] + im[k], i1 = re[k] - re[i]; a[i] = r0 * r0 + i0 * i0; b[i] = r1 * r1 + i1 * i1; }
      a[0] = a[1]; b[0] = b[1]; each(c, a); if (c + 1 < times.length) each(c + 1, b);
    }
  }
  // levels draws a part of the sound into W by H decibels.
  function levels(x, rate, { from, to, low, high, W, H, N, toF }) {
    const o = new Float32Array(W * H), times = Array.from({ length: W }, (_, c) => from + (c + .5) / W * (to - from)); toF ||= y => low + (high - low) * (1 - y / H);
    const rows = Array.from({ length: H }, (_, y) => [toF(y + 1) / rate * N, toF(y) / rate * N].map(v => Math.max(0, Math.min(N / 2 - 1, v))));
    columns(x, times, N, (c, s) => { for (let y = 0; y < H; y++) { const [p, q] = rows[y]; let m = 0; if (q - p < 1) { const f = (p + q) / 2, i = Math.floor(f); m = s[i] * (1 - f + i) + s[Math.min(i + 1, N / 2 - 1)] * (f - i); } else for (let i = Math.ceil(p); i <= q; i++) if (s[i] > m) m = s[i]; o[y * W + c] = 10 * Math.log10(m + 1e-16); } });
    return o;
  }
  const middle = (v, q = .5) => { const s = Float32Array.from(v).sort(); return s[Math.floor((s.length - 1) * q)]; };

  // ---- what is drawn into it ----
  // plain turns levels into black on white: every frequency is compared with how loud
  // it usually is, so that a hiss that is louder low down doesn't matter.
  function plain(l, W, H, usual) {
    const v = new Float32Array(W * H); let i = 0;
    for (let y = 0; y < H; y++) { const m = usual[y]; for (let x = 0; x < W; x++, i++) v[i] = l[i] - m; }
    const lo = middle(v, .08), hi = middle(v, .985), k = 255 / Math.max(12, hi - lo), o = new Uint8Array(W * H);
    for (i = 0; i < o.length; i++) o[i] = 255 - Math.max(0, Math.min(255, (v[i] - lo) * k)); return o;
  }
  // pictures are the parts of a sound where something could be drawn, the likeliest first.
  function pictures(x, rate, most = 8) {
    const n = x.length, half = rate / 2, long = n / rate, N = rate > 16000 ? 2048 : 1024, W = Math.min(3000, Math.max(60, Math.round(long * 24))), H = 128;
    const l = levels(x, rate, { from: 0, to: n, low: 0, high: half, W, H, N }), top = middle(l, .999), usual = [];
    for (let y = 0; y < H; y++) usual.push(Math.max(middle(l.subarray(y * W, (y + 1) * W), .3), top - 95));
    // Drawing has hard edges both ways: it starts and stops at once at many frequencies.
    const on = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let c = 0; c < W; c++) on[y * W + c] = l[y * W + c] > usual[y] + 11 && l[y * W + c] > top - 62 ? 1 : 0;
    const tries = [], sec = c => c / W * long, at = s => s / long * W;
    const lengths = long < 13 ? [long] : [9, 26].filter(s => s < long * .8).concat(long < 45 ? [long] : []), bands = [[0, 1], [0, .3], [.2, .6], [.55, 1]];
    for (const s of lengths) for (let a = 0; a + s <= long + .01; a += s / 2 + .001) for (const [p, q] of bands) {
      const c0 = Math.floor(at(a)), c1 = Math.min(W, Math.ceil(at(a + s))), y0 = Math.floor((1 - q) * H), y1 = Math.ceil((1 - p) * H), col = new Float32Array(c1 - c0), row = new Float32Array(y1 - y0); let all = 0, edge = 0;
      for (let y = y0; y < y1; y++) for (let c = c0; c < c1; c++) if (on[y * W + c]) { all++; col[c - c0]++; row[y - y0]++; if (c && !on[y * W + c - 1]) edge++; }
      const area = (c1 - c0) * (y1 - y0), share = all / area; if (share < .006 || share > .75) continue;
      // Only the part that has something in it.
      const cut = (v, least) => { let i = 0, j = v.length; const m = middle(v, .95) * least; while (i < j && v[i] <= m) i++; while (j > i && v[j - 1] <= m) j--; return [i, j]; };
      const [i, j] = cut(col, .1), [u, w] = cut(row, .12); if (j - i < 8 || w - u < 7) continue;
      const box = { t0: Math.max(0, sec(c0 + i) - .15), t1: Math.min(long, sec(c0 + j) + .15), low: Math.max(0, (1 - (y0 + w + 1) / H) * half), high: Math.min(half, (1 - (y0 + u - 1) / H) * half) };
      // Letters fill their box evenly and have gaps between them.
      let gaps = 0, blank = true; for (let c = i; c < j; c++) { const b = col[c] < (w - u) * .06; if (b && !blank) gaps++; blank = b; }
      let busy = 0; for (let y = u; y < w; y++) if (row[y] > (j - i) * .1) busy++;
      const fill = all / ((j - i) * (w - u)), worth = busy / (w - u) + Math.min(gaps, 12) * .05 - Math.abs(fill - .35) * 1.2 + (p > .5 ? .25 : 0) + (long > 20 ? 0 : p === 0 && q === 1 ? .3 : 0);
      tries.push({ ...box, worth });
    }
    tries.sort((a, b) => b.worth - a.worth);
    const kept = []; for (const t of tries) { if (kept.length === most) break; if (!kept.some(o => { const a = Math.min(o.t1, t.t1) - Math.max(o.t0, t.t0), b = Math.min(o.high, t.high) - Math.max(o.low, t.low); return a > 0 && b > 0 && a * b > .72 * Math.max((o.t1 - o.t0) * (o.high - o.low), (t.t1 - t.t0) * (t.high - t.low)); })) kept.push(t); }
    const out = [];
    for (const t of kept) {
      const make = (t, w, h) => { const tall = t.high - t.low, N = [512, 1024, 2048, 4096].find(k => rate / k < tall / 45) || 4096; return levels(x, rate, { from: t.t0 * rate, to: t.t1 * rate, low: t.low, high: t.high, W: w, H: h, N }); };
      // Now that it is known how loud it is there, the frame can be drawn closer.
      let w = 300, h = 120, l = make(t, w, h), loud = middle(l, .99); const floor = middle(l, .1), cut = Math.max(loud - 30, (loud + floor) / 2), col = new Float32Array(w), row = new Float32Array(h);
      for (let y = 0; y < h; y++) for (let c = 0; c < w; c++) if (l[y * w + c] > cut) { col[c]++; row[y]++; }
      const ends = (v, least) => { let a = 0, b = v.length; while (a < b && v[a] < least) a++; while (b > a && v[b - 1] < least) b--; return [a, b]; }, [a, b] = ends(col, 3), [u, q] = ends(row, 5); if (b - a < 12 || q - u < 8) continue;
      const dt = (t.t1 - t.t0) / w, df = (t.high - t.low) / h, f = { t0: Math.max(0, t.t0 + (a - 5) * dt), t1: Math.min(long, t.t0 + (b + 5) * dt), low: Math.max(0, t.high - (q + 5) * df), high: Math.min(half, t.high - (u - 5) * df), worth: t.worth };
      w = Math.max(240, Math.min(1500, Math.round((f.t1 - f.t0) * 110))); h = 200; l = make(f, w, h); loud = middle(l, .99);
      const usual = []; for (let y = 0; y < h; y++) usual.push(middle(l.subarray(y * w, (y + 1) * w), .1));
      const even = usual.map((_, y) => Math.max(loud - 45, middle(usual.slice(Math.max(0, y - 12), y + 13)))); for (let y = 0, i = 0; y < h; y++) for (let c = 0; c < w; c++, i++) if (l[i] < even[y]) l[i] = even[y];
      if (!out.some(o => Math.abs(o.t0 - f.t0) + Math.abs(o.t1 - f.t1) < .3 && Math.abs(o.low - f.low) + Math.abs(o.high - f.high) < (f.high - f.low) * .15)) out.push({ ...f, w, h, g: plain(l, w, h, even) });
    }
    return out;
  }
  // again draws one with its pitches spaced like music.
  function again(x, rate, p) {
    const { w, h } = p, low = Math.max(60, p.low), l = levels(x, rate, { from: p.t0 * rate, to: p.t1 * rate, low, high: p.high, W: w, H: h, N: 2048, toF: y => low * (p.high / low) ** (1 - y / h) }), loud = middle(l, .99), even = [];
    for (let y = 0; y < h; y++) even.push(Math.max(loud - 40, middle(l.subarray(y * w, (y + 1) * w), .1))); for (let y = 0, i = 0; y < h; y++) for (let c = 0; c < w; c++, i++) if (l[i] < even[y]) l[i] = even[y];
    return { ...p, g: plain(l, w, h, even) };
  }
  return { again, fft, columns, levels, plain, pictures, middle };
})();
