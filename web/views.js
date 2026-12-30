"use strict";
// ---- other ways to look at a picture ----
// Every view makes new pixels out of the picture's own. The page shows them all
// side by side, and the worker looks through them for something hidden.
const Views = (() => {
  const NAMES = ["Red", "Green", "Blue", "Transparency"], all = [], byId = {};
  const put = (group, id, name, make) => all.push(byId[id] = { group, id, name, make });
  // each makes a view one pixel at a time: f gets the pixels and a place in them and fills in o.
  const each = f => (p, w, h) => { const o = new Uint8ClampedArray(p.length); for (let i = 0; i < p.length; i += 4) { f(p, i, o); o[i + 3] = 255; } return o; };
  const grey = f => each((p, i, o) => { o[i] = o[i + 1] = o[i + 2] = f(p, i); });
  const evened = g => (p, w, h) => { // the same light and contrast everywhere
    const v = new Float32Array(w * h); for (let i = 0; i < v.length; i++) v[i] = g(p, 4 * i);
    const l = Codes.level(Codes.view(v, w, h), Math.max(8, Math.min(w, h) >> 4)).g, o = new Uint8ClampedArray(p.length); for (let i = 0; i < v.length; i++) { o[4 * i] = o[4 * i + 1] = o[4 * i + 2] = l[i]; o[4 * i + 3] = 255; } return o;
  };
  const light = (p, i) => p[i] * .3 + p[i + 1] * .59 + p[i + 2] * .11;
  put("Contrast", "full", "Full range", (p, w, h) => { const lo = [255, 255, 255], hi = [0, 0, 0]; for (let i = 0; i < p.length; i += 4) for (let k = 0; k < 3; k++) { const v = p[i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } return each((p, i, o) => { for (let k = 0; k < 3; k++) o[i + k] = hi[k] > lo[k] ? (p[i + k] - lo[k]) * 255 / (hi[k] - lo[k]) : p[i + k]; })(p, w, h); });
  put("Contrast", "even", "Evened out", evened(light));
  put("Contrast", "edges", "Small differences", (p, w, h) => { const o = new Uint8ClampedArray(p.length), W = 4 * w; for (let i = 0; i < p.length; i += 4) { for (let k = 0; k < 3; k++) { const v = p[i + k], l = i % W ? p[i + k - 4] : v, u = i >= W ? p[i + k - W] : v; o[i + k] = Math.min(255, (Math.abs(v - l) + Math.abs(v - u)) * 40); } o[i + 3] = 255; } return o; });
  put("Contrast", "invert", "Inverted", each((p, i, o) => { for (let k = 0; k < 3; k++) o[i + k] = 255 - p[i + k]; }));
  put("Contrast", "opaque", "Without transparency", each((p, i, o) => { for (let k = 0; k < 3; k++) o[i + k] = p[i + k]; }));
  for (let n = 1; n <= 4; n++) put("Random Colours", "random" + n, "Random " + n, (p) => { // the same colour always turns into the same other one
    const o = new Uint32Array(p.length / 4), q = new Uint32Array(p.buffer.slice(p.byteOffset, p.byteOffset + p.length)); for (let i = 0; i < o.length; i++) { let x = (q[i] & 0xffffff) + n * 0x9e3779b1 | 0; x = Math.imul(x ^ x >>> 15, 0x85ebca6b); x = Math.imul(x ^ x >>> 13, 0xc2b2ae35); o[i] = (x ^ x >>> 16) & 0xffffff | 0xff000000; } return new Uint8ClampedArray(o.buffer); });
  for (const b of [0, 1, 2, 3, 4, 5, 6, 7]) put("All Colours at Once", "s" + b, "Bit " + b, each((p, i, o) => { for (let k = 0; k < 3; k++) o[i + k] = (p[i + k] >> b & 1) * 255; }));
  for (const [a, b] of [[1, 2], [0, 1], [0, 2]]) put("Where Two Differ", `x${a}${b}`, `${NAMES[a]} and ${NAMES[b].toLowerCase()}, bit 0`, grey((p, i) => ((p[i + a] ^ p[i + b]) & 1) * 255));
  put("Where Two Differ", "x3", "All three, bit 0", grey((p, i) => ((p[i] ^ p[i + 1] ^ p[i + 2]) & 1) * 255));
  for (const [a, b] of [[1, 2], [0, 1], [0, 2]]) put("Where Two Differ", `y${a}${b}`, `${NAMES[a]} and ${NAMES[b].toLowerCase()}, bit 1`, grey((p, i) => ((p[i + a] ^ p[i + b]) >> 1 & 1) * 255));
  for (const c of [0, 1, 2]) put("Where Two Differ", `z${c}`, `${NAMES[c]}, bits 0 and 1`, grey((p, i) => ((p[i + c] ^ p[i + c] >> 1) & 1) * 255));
  for (const c of [0, 1, 2, 3]) { put(NAMES[c], "c" + c, "All bits", grey((p, i) => p[i + c])); for (const b of [0, 1, 2, 3, 4, 5, 6, 7]) put(NAMES[c], `b${c}${b}`, "Bit " + b, grey((p, i) => (p[i + c] >> b & 1) * 255)); }
  put("Colour", "hue", "Which colour", each((p, i, o) => { const a = Math.atan2(1.732 * (p[i + 1] - p[i + 2]), 2 * p[i] - p[i + 1] - p[i + 2]), g = p[i] === p[i + 1] && p[i] === p[i + 2]; for (let k = 0; k < 3; k++) o[i + k] = g ? 0 : 128 + 127 * Math.cos(a - k * 2.0944); }));
  put("Colour", "strength", "How strong", grey((p, i) => { const hi = Math.max(p[i], p[i + 1], p[i + 2]), lo = Math.min(p[i], p[i + 1], p[i + 2]); return hi ? (hi - lo) / hi * 255 : 0; }));
  put("Colour", "bright", "How bright", grey(light));
  for (const [a, b] of [[0, 1], [1, 2], [0, 2]]) put("Colour", `d${a}${b}`, `${NAMES[a]} minus ${NAMES[b].toLowerCase()}`, evened((p, i) => p[i + a] - p[i + b]));
  // small makes a view little, by averages, so that a few hidden dots are still seen.
  function small(p, w, h, W, H) {
    const o = new Uint8ClampedArray(4 * W * H);
    for (let y = 0; y < H; y++) { const y0 = Math.floor(y * h / H), y1 = Math.max(y0 + 1, Math.floor((y + 1) * h / H)); for (let x = 0; x < W; x++) { const x0 = Math.floor(x * w / W), x1 = Math.max(x0 + 1, Math.floor((x + 1) * w / W)); let r = 0, g = 0, b = 0, n = 0; for (let j = y0; j < y1; j++) for (let i = 4 * (j * w + x0), e = 4 * (j * w + x1); i < e; i += 4) { r += p[i]; g += p[i + 1]; b += p[i + 2]; n++; } const i = 4 * (y * W + x); o[i] = r / n; o[i + 1] = g / n; o[i + 2] = b / n; o[i + 3] = 255; } }
    return o;
  }

  // ---- signs that something is hidden ----
  // In an untouched picture, neighbours that differ by one are as often 6 and 7 as
  // they are 7 and 8. Writing into the lowest bit only ever makes the first kind.
  function touched(p, w, h, c, bit) {
    const one = 1 << bit, B = 16; let changed = 0, plain = 0, seen = 0, tidy = 0, ones = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    for (let y = 0; y + B <= h; y += B) for (let x = 0; x + B < w; x += B) {
      let same = 0, carry = 0, end = 0, lo = 255, hi = 0, moves = 0, turns = 0; for (let j = 0; j < B; j++) for (let i = 4 * ((y + j) * w + x) + c, e = i + 4 * B; i < e; i += 4) { const a = p[i], b = p[i + 4], d = a - b; if (a < lo) lo = a; if (a > hi) hi = a; ones += a & one; if (d) { moves++; if ((a ^ b) & one) turns++; } if (d !== one && d !== -one) continue; if ((a ^ b) !== one) carry++; else if (a + b <= one || a + b >= 510 - one) end++; else same++; }
      if (hi - lo < 4 * one) same += end; // the soft edge of something black or white ends like this too
      if (!bit && moves > 90 && turns < moves * .15) tidy++; // a busy place whose lowest bit is not
      if (same + carry < 24) continue; seen++;
      if (same > .86 * (same + carry)) { changed++; x0 = Math.min(x0, x); x1 = Math.max(x1, x + B); y0 = Math.min(y0, y); y1 = Math.max(y1, y + B); } else if (carry > .86 * (same + carry)) plain++;
    }
    return changed >= (bit ? 24 : 6) && changed > 4 * plain + 5 && changed > seen * (bit ? .3 : .1) || tidy > 8 && ones > one * w * h * .003 && ones < one * w * h * .997 ? { changed, box: [x0, y0, x1, y1] } : null;
  }
  // Faint is a colour that comes and goes on another that is almost the same.
  function faint(p, w, h) {
    let flat = 0; const pairs = new Map();
    for (let y = 0; y < h; y++) {
      let from = 0, last = -1, long = 0, wait = 0; const q = x => { const i = 4 * (y * w + x); return p[i] << 16 | p[i + 1] << 8 | p[i + 2]; };
      for (let x = 1, cur = q(0); x <= w; x++) { const v = x < w ? q(x) : -2; if (v === cur) continue; const n = x - from;
        if (n > 15) flat += n;
        if (wait && n > 3) { const o = pairs.get(wait) || { n: 0, rows: new Set(), cols: new Set() }; o.n++; o.rows.add(y >> 1); o.cols.add(x >> 3); pairs.set(wait, o); } wait = 0;
        if (v === last && n > 1 && n < 60 && long > 7) { const d = Math.max(Math.abs((v >> 16) - (cur >> 16)), Math.abs((v >> 8 & 255) - (cur >> 8 & 255)), Math.abs((v & 255) - (cur & 255))); if (d && d < 7) wait = v * 16777216 + cur + 1; }
        last = cur; long = n; cur = v; from = x; }
    }
    return flat > w * h * .4 && [...pairs.values()].some(o => o.n > 60 && o.rows.size > 8 && o.cols.size > 5);
  }
  function clues(p, w, h, exact) {
    const out = [], show = (title, note, id, rows) => out.push({ title, note, id, name: byId[id].name, group: byId[id].group, rows });
    const lo = [255, 255, 255, 255], hi = [0, 0, 0, 0]; let under = 0, gone = 0, first = -1, grey = true;
    for (let i = 0; i < p.length; i += 4) { for (let k = 0; k < 4; k++) { const v = p[i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } if (grey && (p[i] !== p[i + 1] || p[i] !== p[i + 2])) grey = false; if (p[i + 3] < 6) { gone++; const v = p[i] << 16 | p[i + 1] << 8 | p[i + 2]; if (first < 0) first = v; else if (v !== first) under++; } }
    const range = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    if (gone > 200 && under > gone * .02) show("Something is under the transparency", "These parts are see-through, but they still have colours.", "opaque");
    if (lo[3] < hi[3] && lo[3] > 200) show("The transparency changes a little", "It can't be seen, so something may be drawn with it.", "c3");
    if (range && range < 48) show("Almost everything has the same colour", "This is what is there with the contrast turned up.", "full");
    else if (exact && faint(p, w, h)) show("Something faint is drawn on it", "It is only a few shades away from what is around it.", "edges");
    if (!exact) return out;
    const hit = {}; for (const c of grey ? [0] : [0, 1, 2]) for (const b of [0, 1]) { const t = touched(p, w, h, c, b); if (t) hit[`${c}${b}`] = t; }
    const pict = id => { const o = byId[id].make(p, w, h), g = new Uint8Array(w * h); for (let i = 0; i < g.length; i++) g[i] = o[4 * i]; const v = Codes.order(Codes.view(g, w, h)); return v; };
    const bits = Object.keys(hit).filter(k => k[1] === "0"), high = Object.keys(hit).filter(k => k[1] === "1" && !hit[k[0] + "0"]);
    const box = k => { const [x0, y0, x1, y1] = hit[k].box; return x1 > x0 && (x1 - x0 < w * .9 || y1 - y0 < h * .9) ? [["Where", `${x0} to ${x1} across, ${y0} to ${y1} down`]] : []; };
    // Two that are noise apart can be a picture together.
    if (bits.length > 1) for (const [a, b, id] of [[1, 2, "x12"], [0, 1, "x01"], [0, 2, "x02"]]) if (hit[a + "0"] && hit[b + "0"]) { const t = pict(id), u = pict(`b${a}0`); if (t.good >= 6 && t.share > .8 && u.share < .6) { show("Two colours hide something together", `The lowest bits of the ${NAMES[a].toLowerCase()} and the ${NAMES[b].toLowerCase()} are noise on their own. Where they differ is not.`, id, box(a + "0")); return out; } }
    for (const k of [...bits, ...high]) { const [c, b] = k, id = `b${c}${b}`, t = pict(id), who = grey ? "the grey" : "the " + NAMES[c].toLowerCase(); show(`Something was written into bit ${b} of ${who}`, t.good >= 6 && t.share > .7 ? "It looks like a picture." : "It looks like data. Low Bits can read it.", id, box(k)); }
    return out;
  }
  return { all, byId, small, clues };
})();
