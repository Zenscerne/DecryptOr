"use strict";
// ---- recordings ----
const S = { bytes: null, name: "", data: [], rate: 0, n: 0, info: null, song: null, job: 0, tool: "found", view: [0, 1], channel: "all", low: 0, high: 0, gain: 0, detail: 2048, log: false, range: 85, even: false, look: "heat", speed: 1, back: false };
const STOOLS = [["found", "Found"], ["view", "Spectrogram"], ["sides", "Left and Right"], ["bits", "Hidden Data"], ["notes", "Notes"]];
$("s-tools").append(...STOOLS.map(([k, name]) => el("label", {}, el("input", { type: "radio", name: "s-tool", value: k, checked: k === "found", onchange: () => useSound(k) }), el("span", { textContent: name }))));
const spanel = $("s-panel"), scanvas = $("s-canvas"), player = new Audio();
const extOf = n => /\.(\w+)$/.exec(n)?.[1].toLowerCase() || "";

async function openSound(f, bytes) {
  bytes ||= new Uint8Array(await f.arrayBuffer());
  const job = ++S.job; startOver();
  stopSound();
  Object.assign(S, { bytes, name: f.name || "recording", data: [], n: 0, info: null, song: null, found: null, view: [0, 1], channel: "all", speed: 1, back: false, low: 0, high: 0 });
  $("s-name").textContent = `${S.name}, ${size(bytes.length)}`; scanvas.hidden = true; $("s-play").disabled = true; $("s-at").textContent = "";
  $("s-intro").hidden = true; $("s-hint").hidden = false; $("s-hint").textContent = "Opening…";
  try {
    const [info, d] = await sendForData("sound/open", bytes);
    if (job !== S.job) return;
    S.info = info;
    if (info.song) { S.song = info.song; playable(info.song); }
    else { const all = new Float32Array(d.slice().buffer), n = all.length / info.channels; S.data = Array.from({ length: info.channels }, (_, c) => all.subarray(c * n, (c + 1) * n)); S.rate = info.rate; }
  } catch (e) { // MP3, Ogg and the like, which the browser knows
    try {
      const rate = rateOf(bytes), b = await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes.slice().buffer);
      if (job !== S.job) return;
      S.data = Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c)); S.rate = b.sampleRate; S.info = { format: extOf(S.name).toUpperCase(), channels: S.data.length };
    } catch { if (job !== S.job) return; $("s-hint").textContent = "This isn't a recording that can be read. What is in the file is on the right."; }
  }
  S.n = S.data[0]?.length || 0; S.high = S.rate / 2;
  if (S.n) {
    $("s-hint").hidden = true; scanvas.hidden = false; $("s-play").disabled = false;
    const kinds = [S.info.format, S.song ? "" : (S.rate / 1000) + " kHz", S.info.bits ? S.info.bits + " bits" : "", S.song ? "" : S.data.length === 1 ? "mono" : S.data.length === 2 ? "stereo" : S.data.length + " channels"].filter(Boolean);
    $("s-name").textContent = `${S.name}, ${kinds.join(", ")}`; $("s-at").textContent = time(S.n / S.rate);
    paintSound();
  }
  $("s-tools").querySelector(`[value=${S.song ? "notes" : "found"}]`).checked = true; useSound(S.song ? "notes" : "found");
}
accepts.audio = openSound;
$("s-open").onclick = () => pickFile("", takeFile);
shown.audio = () => { if (S.n) paintSound(); };
const time = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

// The rate a compressed file was made with. The browser would change it otherwise,
// and with it everything above what people hear.
function rateOf(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), text = (i, n) => String.fromCharCode(...b.subarray(i, i + n));
  if (text(0, 4) === "OggS") { const i = 28; return text(i + 1, 6) === "vorbis" ? v.getUint32(i + 12, true) : 48000; }
  let i = 0; if (text(0, 3) === "ID3") i = 10 + (b[6] << 21 | b[7] << 14 | b[8] << 7 | b[9]);
  for (const end = Math.min(b.length - 4, i + 100000); i < end; i++) if (b[i] === 0xff && (b[i + 1] & 0xe0) === 0xe0 && (b[i + 1] & 6) && (b[i + 2] & 12) !== 12 && (b[i + 1] & 24) !== 8) return [44100, 48000, 32000][b[i + 2] >> 2 & 3] >> { 3: 0, 2: 1, 0: 2 }[b[i + 1] >> 3 & 3];
  return 48000;
}

// samples of the channel that is chosen
function mix(which = S.channel) {
  const [l, r] = S.data;
  if (which === "0" || S.data.length === 1) return l;
  if (+which > 0) return S.data[+which];
  const o = new Float32Array(S.n), k = which === "minus" ? -1 : 1;
  for (let i = 0; i < S.n; i++) o[i] = (l[i] + k * r[i]) / 2;
  return o;
}

// ---- the spectrogram ----
const HEAT = Array.from({ length: 256 }, (_, i) => { const t = i / 255, at = [[0, 6, 6, 9], [.25, 24, 34, 74], [.5, 40, 104, 170], [.72, 90, 190, 230], [.88, 255, 226, 140], [1, 255, 255, 255]], k = at.findIndex(p => p[0] >= t) || 1, [a, b] = [at[k - 1], at[k]], f = (t - a[0]) / (b[0] - a[0]); return [1, 2, 3].map(c => a[c] + (b[c] - a[c]) * f); });
let painting = 0;
const toY = (f, h) => S.log ? h * (1 - Math.log(Math.max(f, 20) / Math.max(S.low, 20)) / Math.log(S.high / Math.max(S.low, 20))) : h * (1 - (f - S.low) / (S.high - S.low));
const toF = (y, h) => S.log ? Math.max(S.low, 20) * (S.high / Math.max(S.low, 20)) ** (1 - y / h) : S.low + (S.high - S.low) * (1 - y / h);
async function paintSound() {
  const v = $("s-view"), w = v.clientWidth, h = v.clientHeight, mine = ++painting;
  if (!w || !S.n) return;
  if (S.song) return paintNotes(w, h);
  const x = mix(), N = S.detail, a = S.view[0] * S.n, long = (S.view[1] - S.view[0]) * S.n, W = Math.min(Math.round(w * Math.min(2, devicePixelRatio || 1)), 2000), img = new ImageData(W, h), level = new Float32Array(W * h);
  let t0 = performance.now();
  for (let c = 0; c < W; c += 48) {
    const n = Math.min(48, W - c), part = Spectro.levels(x, S.rate, { from: a + c / W * long, to: a + (c + n) / W * long, low: S.low, high: S.high, W: n, H: h, N, toF: y => toF(y, h) });
    for (let y = 0; y < h; y++) level.set(part.subarray(y * n, (y + 1) * n), y * W + c);
    if (performance.now() - t0 > 30) { await new Promise(r => setTimeout(r)); t0 = performance.now(); if (mine !== painting) return; }
  }
  if (S.even) for (let y = 0; y < h; y++) { const r = level.subarray(y * W, (y + 1) * W), m = Spectro.middle(r); for (let i = 0; i < W; i++) r[i] -= m; } // every pitch against how loud it usually is
  const top = S.even ? Spectro.middle(level, .998) : level.reduce((m, v) => Math.max(m, v), -200), range = S.even ? S.range / 2.2 : S.range;
  for (let i = 0; i < level.length; i++) { const v = Math.max(0, Math.min(255, Math.round((1 + (level[i] - top + S.gain) / range) * 255))), k = S.look === "heat" ? HEAT[v] : S.look === "grey" ? [v, v, v] : [255 - v, 255 - v, 255 - v]; img.data[4 * i] = k[0]; img.data[4 * i + 1] = k[1]; img.data[4 * i + 2] = k[2]; img.data[4 * i + 3] = 255; }
  S.seen = { pix: img.data.slice(), w: W, h };
  scanvas.width = W; scanvas.height = h; Object.assign(scanvas.style, { width: w + "px", height: h + "px", left: 0, top: 0 });
  const g = scanvas.getContext("2d"); g.putImageData(img, 0, 0);
  g.font = "12px Zekton, Tektur, sans-serif"; g.fillStyle = "#fffc"; g.strokeStyle = "#ffffff20";
  const step = [100, 200, 500, 1000, 2000, 5000, 10000].find(s => (S.high - S.low) / s < 9) || 20000;
  for (let f = S.log ? 50 : Math.ceil(S.low / step) * step || step; f < S.high; f = S.log ? f * (f.toString()[0] === "2" ? 2.5 : 2) : f + step) { const y = toY(f, h); if (y < 12) break; g.beginPath(); g.moveTo(0, y + .5); g.lineTo(W, y + .5); g.stroke(); g.fillText(f >= 1000 ? f / 1000 + " kHz" : f + " Hz", 6, y - 3); }
  if (S.high > 20000 && S.low < 20000) { const y = toY(20000, h); g.strokeStyle = "#ffd27a90"; g.setLineDash([5, 5]); g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); g.setLineDash([]); g.fillStyle = "#ffd27a"; g.fillText("Too high to hear above this", W - 168, y - 4); }
}
let sdrag = null, slater;
const later = () => { clearTimeout(slater); slater = setTimeout(paintSound, 40); };
$("s-view").addEventListener("wheel", e => {
  if (!S.n) return; e.preventDefault();
  const r = $("s-view").getBoundingClientRect(), p = (e.clientX - r.left) / r.width, [a, b] = S.view, at = a + (b - a) * p, k = e.deltaY < 0 ? .75 : 1 / .75, long = Math.min(1, Math.max((b - a) * k, 200 / S.n));
  const from = Math.max(0, Math.min(1 - long, at - long * p)); S.view = [from, from + long]; later(); moveHead();
}, { passive: false });
$("s-view").onpointerdown = e => { if (!S.n) return; $("s-view").setPointerCapture(e.pointerId); sdrag = { x: e.clientX, view: S.view, moved: false }; };
$("s-view").onpointermove = e => {
  if (!S.n) return;
  const r = $("s-view").getBoundingClientRect(), w = r.width;
  if (sdrag) { const d = (sdrag.x - e.clientX) / w * (sdrag.view[1] - sdrag.view[0]); if (Math.abs(sdrag.x - e.clientX) > 3) sdrag.moved = true; if (sdrag.moved) { const long = sdrag.view[1] - sdrag.view[0], from = Math.max(0, Math.min(1 - long, sdrag.view[0] + d)); S.view = [from, from + long]; later(); moveHead(); } }
  const t = (S.view[0] + (S.view[1] - S.view[0]) * (e.clientX - r.left) / w) * S.n / S.rate, f = toF(e.clientY - r.top, r.height);
  $("s-at").textContent = `${time(t)}, ${S.song ? "" : f >= 1000 ? (f / 1000).toFixed(2) + " kHz" : Math.round(f) + " Hz"}`.replace(/, $/, "");
};
$("s-view").onpointerup = e => { if (sdrag && !sdrag.moved) { const r = $("s-view").getBoundingClientRect(), p = S.view[0] + (S.view[1] - S.view[0]) * (e.clientX - r.left) / r.width; seek(p); } sdrag = null; };
$("s-view").onpointerleave = () => { if (S.n) $("s-at").textContent = time(S.n / S.rate); };
addEventListener("resize", () => { if (currentPage === "audio") later(); });

// ---- playing ----
function wav(x, rate) {
  const b = new DataView(new ArrayBuffer(44 + 2 * x.length)), put = (i, s) => [...s].forEach((c, k) => b.setUint8(i + k, c.charCodeAt(0)));
  put(0, "RIFF"); b.setUint32(4, 36 + 2 * x.length, true); put(8, "WAVEfmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); put(36, "data"); b.setUint32(40, 2 * x.length, true);
  for (let i = 0; i < x.length; i++) b.setInt16(44 + 2 * i, Math.max(-1, Math.min(1, x[i])) * 32767, true);
  return new Uint8Array(b.buffer);
}
const heard = () => {
  let x = mix(); if (S.back) x = x.slice().reverse();
  if (S.channel === "minus") { let m = 1e-9; for (const v of x) m = Math.max(m, Math.abs(v)); const k = .8 / m; x = x.map(v => v * k); } // what is left is often very quiet
  return wav(x, Math.max(3000, Math.round(S.rate * S.speed)));
};
let playUrl = null, ticking;
function stopSound() { player.pause(); player.removeAttribute("src"); if (playUrl) URL.revokeObjectURL(playUrl); playUrl = null; $("s-play").textContent = "Play"; $("s-now").hidden = true; clearInterval(ticking); }
const position = () => { const p = player.currentTime * S.speed * S.rate / S.n; return S.back ? 1 - p : p; };
function seek(p) { ready(); player.currentTime = (S.back ? 1 - p : p) * S.n / S.rate / S.speed; moveHead(); }
function ready() { if (!playUrl) { playUrl = URL.createObjectURL(new Blob([heard()], { type: "audio/wav" })); player.src = playUrl; } }
function moveHead() { const p = (position() - S.view[0]) / (S.view[1] - S.view[0]); $("s-now").hidden = !playUrl || p < 0 || p > 1; $("s-now").style.left = p * 100 + "%"; }
$("s-play").onclick = () => { if (!player.paused) { player.pause(); return; } ready(); player.play().catch(() => say("There is nothing to play sound with")); };
player.onplay = () => { $("s-play").textContent = "Pause"; clearInterval(ticking); ticking = setInterval(moveHead, 40); };
player.onpause = player.onended = () => { $("s-play").textContent = "Play"; clearInterval(ticking); };

// ---- the tools ----
const spanels = {};
function useSound(name) {
  S.tool = name; spanel.scrollTop = 0;
  if (!S.bytes || !S.n && name !== "found") { spanel.replaceChildren(el("p", { className: "hint", textContent: S.bytes ? "This needs a recording." : "Open a recording first." })); return; }
  spanels[name]();
}
const pickSound = name => { $("s-tools").querySelector(`[value=${name}]`).checked = true; useSound(name); };
const planar = () => { const o = new Float32Array(S.n * S.data.length); S.data.forEach((c, i) => o.set(c, i * S.n)); return o; };
const lower = () => { S.speed = .125; S.low = 0; stopSound(); pickSound("view"); $("s-play").click(); };

spanels.found = async () => {
  if (S.found) { spanel.replaceChildren(...S.found); return; }
  const job = S.job, list = S.found = [], wait = el("p", { className: "hint", textContent: "Listening…" });
  let left = 1;
  const show = () => { if (job === S.job && S.tool === "found") spanel.replaceChildren(...list, ...(left ? [wait] : list.length ? [] : [el("p", { className: "hint", textContent: "Nothing found." })])); };
  const add = (found, first) => { if (job !== S.job) return; const cards = found.sort((a, b) => !!b.look - !!a.look).map(f => f instanceof Element ? Object.assign(f, { rank: 1 }) : Object.assign(card({ ...f, more: f.title === "Something too high to hear" ? [small("Hear It Lower", lower)] : f.title === "Left and right differ" ? [small("Show the Difference", () => { S.channel = "minus"; stopSound(); paintSound(); pickSound("sides"); })] : [] }), { rank: +!!f.look })); first ? list.unshift(...cards) : list.push(...cards); list.sort((a, b) => b.rank - a.rank); show(); };
  show();
  if (S.song) add([...S.song.words.map(([k, v]) => ({ title: k, text: v, look: k !== "Instrument" && k !== "Track Name" }))]);
  let picture = false; // a picture that was sent as sound has nothing else drawn in it
  const drawn = S.n && !S.song && (async () => { // what is drawn in the spectrogram
    const parts = S.data.length === 2 ? [S.data[0], S.data[1], mix("minus")] : S.data.slice(0, 4), names = S.data.length === 2 ? ["left", "right", "left minus right"] : S.data.map((_, i) => String(i + 1)), seen = new Set();
    const same = S.data.length === 2 && S.data[0].every((v, i) => v === S.data[1][i]);
    for (const [i, x] of parts.entries()) {
      if (i && same || job !== S.job) break;
      const list = await toWorker({ pix: new Uint8Array(0), sound: x, rate: S.rate }), where = parts.length > 1 && !same ? [["Channel", names[i]]] : [];
      const place = p => [...where, ["Where", `${time(p.t0)} to ${time(p.t1)}`], ["Pitch", `${(p.low / 1000).toFixed(1)} to ${(p.high / 1000).toFixed(1)} kHz`]];
      const show = (p, title, text, flip) => {
        if (job !== S.job || seen.has(text)) return; seen.add(text);
        const c = el("canvas", { width: p.w, height: p.h }), d = new ImageData(p.w, p.h); for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) { const v = p.g[y * p.w + (flip ? p.w - 1 - x : x)], k = 4 * (y * p.w + x); d.data[k] = d.data[k + 1] = d.data[k + 2] = v; d.data[k + 3] = 255; } c.getContext("2d").putImageData(d, 0, 0);
        const e = card({ title, text, look: true, rows: [...place(p), ...(flip ? [["Note", "It is backwards"]] : [])], more: [small("Show It", () => { const long = S.n / S.rate, m = (p.t1 - p.t0) * .06; Object.assign(S, { view: [Math.max(0, (p.t0 - m) / long), Math.min(1, (p.t1 + m) / long)], low: Math.max(0, p.low - 200), high: Math.min(S.rate / 2, p.high + 200), log: false, channel: parts.length > 1 && !same ? ["0", "1", "minus"][i] || String(i) : S.channel }); paintSound(); pickSound("view"); })] });
        e.insertBefore(c, e.children[1]); add([e], true);
      };
      for (const p of list) for (const c of p.codes) show(p, codeName(c.format) + " in the spectrogram", c.text);
      if (coarse || list.some(p => p.codes.length)) continue;
      let best = null;
      const ink = (p, flip, wide) => { const w = Math.round(p.w * wide), o = new Uint8ClampedArray(4 * w * p.h); for (let y = 0; y < p.h; y++) for (let x = 0; x < w; x++) { const f = Math.min(p.w - 1, x / wide), i = Math.floor(f), at = i => p.g[y * p.w + (flip ? p.w - 1 - i : i)], k = 4 * (y * w + x); o[k] = o[k + 1] = o[k + 2] = at(i) + (at(Math.min(p.w - 1, i + 1)) - at(i)) * (f - i); o[k + 3] = 255; } return [o, w, p.h]; };
      const tryIt = async (p, flip, wide = 1) => { if (job !== S.job || picture || best?.sure > 80) return; const t = await textIn(...ink(p, flip, wide), 55, true); if (t.text && (!best || t.sure > best.sure + 4)) best = { ...t, p, flip }; };
      const top = list.slice(0, 5); for (const p of top) await tryIt(p, false); for (const p of top.slice(0, 3)) await tryIt(p, true);
      if (!best) for (const p of top.slice(0, 2)) { await tryIt(p, false, 1.8); if (p.low < 1500 && p.high > 4 * p.low) await tryIt(Spectro.again(x, S.rate, p), false); } // narrow letters, or pitches spaced like music
      if (best && !picture) show(best.p, "Text in the spectrogram", best.text, best.flip);
    }
  })();
  await Promise.all([send("sound/about", S.bytes).then(r => r.json()).then(f => add(f)), S.n && !S.song && send("sound/report", planar(), { rate: S.rate, channels: S.data.length }).then(r => r.json()).then(f => { picture = f.some(f => f.name === "sstv.png"); add(f, true); }), drawn].map(p => p && p.catch(e => say(e.message))));
  left = 0; show();
};

spanels.view = () => {
  const set = (k, v) => { S[k] = v; later(); }, half = S.rate / 2;
  const range = (label, k) => slide(label, 0, half, 50, S[k], v => { S[k] = v; if (S.high < S.low + 200) k === "low" ? S.high = Math.min(half, S.low + 200) : S.low = Math.max(0, S.high - 200); later(); }, v => v >= 1000 ? (v / 1000).toFixed(1) + " kHz" : v + " Hz");
  const found = el("div", { className: "cards" }), quick = (t, a, b) => el("button", { type: "button", className: "button", textContent: t, onclick: () => { S.low = a; S.high = Math.min(half, b); paintSound(); spanels.view(); } });
  spanel.replaceChildren(el("h2", { textContent: "Spectrogram" }), el("div", { className: "tiles" }, quick("Everything", 0, half), quick("Voices", 0, 4000), quick("Low", 0, 1000), half > 16500 ? quick("Too High to Hear", 16000, half) : ""),
    channelPick(), range("From", "low"), range("To", "high"), slide("Brightness", -30, 50, 1, S.gain, v => set("gain", v)), slide("Contrast", 20, 130, 5, 150 - S.range, v => set("range", 150 - v)),
    field("Detail", choices([[512, "Time"], [2048, "Both"], [8192, "Tones"]], S.detail, v => set("detail", v), "Detail")), field("Colours", choices([["heat", "Heat"], ["grey", "Grey"], ["paper", "Paper"]], S.look, v => set("look", v), "Colours")), tick("Even out, so that faint drawings show", S.even, v => set("even", v)), field("Tones Spaced", choices([[false, "Evenly"], [true, "Like Music"]], S.log, v => set("log", v), "Spacing")),
    field("Play At", pickOne([[4, "4 times the speed"], [2, "Twice the speed"], [1, "Usual speed"], [.5, "Half the speed"], [.25, "A quarter of the speed"], [.125, "An eighth of the speed"]], S.speed, v => { S.speed = +v; stopSound(); })), tick("Play backwards", S.back, v => { S.back = v; stopSound(); }),
    el("div", { className: "card-links" }, small("Save Picture", () => scanvas.toBlob(async b => saveFile(new Uint8Array(await b.arrayBuffer()), "spectrogram.png"))), small("Open in Image", () => scanvas.toBlob(async b => takeFileTo("image", new Uint8Array(await b.arrayBuffer()), "spectrogram.png", "image/png"))), small("Save Sound", () => saveFile(heard(), S.name.replace(/\.\w+$/, "") + "-changed.wav"))),
    el("div", { className: "join next" }, el("button", { type: "button", className: "button small", textContent: "Look for Codes", onclick: async () => { found.replaceChildren(el("p", { className: "hint", textContent: "Looking…" })); const r = await readCodes(S.seen.pix, S.seen.w, S.seen.h); found.replaceChildren(...r.length ? r.map(codeCard) : [el("p", { className: "hint", textContent: "No codes here." })]); } }), el("button", { type: "button", className: "button small", textContent: "Read Text", onclick: async () => { found.replaceChildren(el("p", { className: "hint", textContent: "Reading…" })); const t = await textIn(S.seen.pix, S.seen.w, S.seen.h, 30); found.replaceChildren(t ? card({ title: "Text", text: t }) : el("p", { className: "hint", textContent: "No text here." })); } })), found,
    el("p", { className: "note", textContent: "Scroll over the picture to zoom in, and drag to move." }));
};
const channelPick = () => S.data.length < 2 ? "" : field("Channel", pickOne([["all", "Both together"], ...S.data.map((_, i) => [String(i), ["Left", "Right"][i] || "Channel " + (i + 1)]), ["minus", "Left minus right"]], S.channel, v => { S.channel = v; stopSound(); paintSound(); }));

spanels.sides = () => {
  if (S.data.length < 2) { spanel.replaceChildren(el("h2", { textContent: "Left and Right" }), el("p", { className: "hint", textContent: "This recording has only one channel." })); return; }
  const [l, r] = S.data; let ll = 0, rr = 0, lr = 0, d = 0;
  for (let i = 0; i < S.n; i++) { ll += l[i] * l[i]; rr += r[i] * r[i]; lr += l[i] * r[i]; d += (l[i] - r[i]) ** 2; }
  const db = v => v ? (10 * Math.log10(v / S.n)).toFixed(1) + " dB" : "silent", alike = lr / Math.sqrt(ll * rr || 1);
  // Where in time they differ the most.
  const c = el("canvas", { width: 340, height: 70, className: "strip" }), g = c.getContext("2d"), bins = new Float32Array(340); let top = 1e-12;
  for (let i = 0; i < S.n; i++) { const k = Math.floor(i / S.n * 340); bins[k] += (l[i] - r[i]) ** 2; } for (const b of bins) top = Math.max(top, b);
  g.fillStyle = "#83c2ff"; bins.forEach((b, i) => { const h = Math.sqrt(b / top) * 66; g.fillRect(i, 70 - h, 1, h); });
  spanel.replaceChildren(el("h2", { textContent: "Left and Right" }), el("dl", { className: "facts" }, ...[["Left", db(ll)], ["Right", db(rr)], ["Difference", db(d / 2)], ["Alike", (alike * 100).toFixed(1) + "%" + (alike < -.95 ? ", but upside down" : "")]].flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", { textContent: v })])),
    d ? el("h3", { textContent: "Where They Differ" }) : "", d ? c : el("p", { className: "note", textContent: "They are exactly the same." }), channelPick(), el("p", { className: "note", textContent: "The picture and Play follow the channel chosen here." }),
    el("div", { className: "card-links" }, small("Save This Channel", () => saveFile(heard(), S.name.replace(/\.\w+$/, "") + "-channel.wav"))));
};

const SB = { from: "all", planes: 1, lowFirst: false, skip: 0 };
spanels.bits = () => {
  if (!S.info?.exact) { spanel.replaceChildren(el("h2", { textContent: "Hidden Data" }), el("p", { className: "hint", textContent: "Only WAV, AIFF and FLAC files keep the lowest bits. Other kinds throw them away." })); return; }
  const out = el("div"); let last = 0;
  const go = async () => {
    const mine = ++last, ch = { all: "rgba".slice(0, Math.min(4, S.data.length)), left: "r", right: "g", bytes: "bytes" }[SB.from], planes = Array.from({ length: SB.planes }, (_, i) => SB.planes - 1 - i), options = { bits: { channels: ch, planes, lowFirst: SB.lowFirst, skip: SB.skip } };
    const [info, d] = await sendForData("sound/bits", S.bytes, options).catch(e => { say(e.message); return [{}, new Uint8Array()]; });
    if (mine !== last) return;
    const all = async () => (await sendForData("sound/bits", S.bytes, { ...options, whole: true }))[1], end = d.findIndex(c => c < 9 || c > 126), clean = end > 5 ? new TextDecoder().decode(d.subarray(0, end)) : "";
    out.replaceChildren(info.kind ? el("p", { className: "good", textContent: `This starts like a ${info.kind}.` }) : "", el("pre", { className: "dump", textContent: new TextDecoder("latin1").decode(d.subarray(0, 1600)).replace(/[^\x20-\x7e\n]/g, "·") }),
      el("p", { className: "card-links" }, clean && small("Decode", () => decodeThis(clean)), clean && small("Copy", () => copy(clean, "Text")), small("Open", async () => openBytes(await all(), "low-bits." + (info.ext || "bin"))), small("Save", async () => saveFile(await all(), "low-bits." + (info.ext || "bin")))));
  };
  spanel.replaceChildren(el("h2", { textContent: "Hidden Data" }), field("Take From", pickOne([["all", S.data.length > 1 ? "All channels in turn" : "Each sample"], ...(S.data.length > 1 ? [["left", "Left"], ["right", "Right"]] : []), ["bytes", "Every byte of the file's samples"]], SB.from, v => { SB.from = v; go(); })),
    slide("Bits from Each", 1, 8, 1, SB.planes, v => { SB.planes = v; go(); }), field("First Bit Is", choices([[false, "Highest"], [true, "Lowest"]], SB.lowFirst, v => { SB.lowFirst = v; go(); }, "First bit")), field("Skip Bits", el("input", { type: "number", min: 0, value: SB.skip, oninput: e => { SB.skip = Math.max(0, +e.target.value || 0); go(); } })), out);
  go();
};

// ---- MIDI ----
const NOTES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"], noteName = k => NOTES[k % 12] + (Math.floor(k / 12) - 1);
function playable(song) { // a plain sound for each note, enough to hear the tune
  const rate = 22050, n = Math.ceil((Math.min(song.length, 1200) + 1) * rate), o = new Float32Array(n);
  for (const t of song.notes) { const f = 440 * 2 ** ((t.key - 69) / 12), a = Math.floor(t.at * rate), long = Math.min(n - a, Math.floor((Math.max(t.long, .05) + .15) * rate)), v = t.force / 127 * .16; for (let i = 0; i < long; i++) { const s = i / rate; o[a + i] += Math.sin(2 * Math.PI * f * s) * v * Math.exp(-2.2 * s) * Math.min(1, i / 90, (long - i) / 900); } }
  S.data = [o]; S.rate = rate;
}
function paintNotes(w, h) {
  const g = (scanvas.width = w, scanvas.height = h, scanvas.getContext("2d")), keys = S.song.notes.map(n => n.key), lo = Math.min(...keys) - 2, hi = Math.max(...keys) + 3, u = h / (hi - lo), end = S.n / S.rate, [a, b] = S.view.map(v => v * end);
  Object.assign(scanvas.style, { width: w + "px", height: h + "px", left: 0, top: 0 });
  g.fillStyle = "#0a0b0e"; g.fillRect(0, 0, w, h); g.font = "12px Zekton, Tektur, sans-serif";
  for (let k = lo; k < hi; k++) { const y = h - (k - lo + 1) * u; if (NOTES[k % 12]?.length > 1) { g.fillStyle = "#ffffff0a"; g.fillRect(0, y, w, u); } if (k % 12 === 0) { g.fillStyle = "#ffffff30"; g.fillRect(0, y + u, w, 1); g.fillStyle = "#fffa"; g.fillText(noteName(k), 5, y + u - 3); } }
  const tint = ["#83c2ff", "#7fe0a4", "#ffd27a", "#ff8a7a", "#c9a3ff", "#4dd6c8", "#ff5ca8", "#b8e05a"];
  for (const n of S.song.notes) { const x = (n.at - a) / (b - a) * w, l = Math.max(2, n.long / (b - a) * w - 1); if (x + l < 0 || x > w) continue; g.globalAlpha = .4 + n.force / 210; g.fillStyle = tint[(S.song.tracks.length > 1 ? n.track : n.ch) % 8]; g.fillRect(x, h - (n.key - lo + 1) * u + .5, l, Math.max(2, u - 1)); } g.globalAlpha = 1;
}
spanels.notes = () => {
  if (!S.song) { spanel.replaceChildren(el("h2", { textContent: "Notes" }), el("p", { className: "hint", textContent: "This is for MIDI files, which hold notes and not sound." })); return; }
  const all = S.song.notes, tracks = [...new Set(all.map(n => n.track))], out = el("div", { className: "cards" });
  const draw = t => {
    const list = t === "all" ? all : all.filter(n => n.track === +t), names = list.map(n => noteName(n.key)), lens = [...new Set(list.map(n => n.long.toFixed(2)))], forces = new Set(list.map(n => n.force));
    const letters = list.every(n => "CDEFGAB".includes(NOTES[n.key % 12])) ? list.map(n => NOTES[n.key % 12]).join("") : null;
    out.replaceChildren(card({ title: "Notes", text: names.join(" "), look: false }), letters ? card({ title: "Letters of the notes", text: letters }) : "", card({ title: "Note numbers", text: list.map(n => n.key).join(" ") }),
      forces.size > 1 ? card({ title: "How hard each is played", text: list.map(n => n.force).join(" ") }) : "", lens.length > 1 && lens.length < 7 ? card({ title: "How long each is", note: "Long and short notes can be Morse code.", text: (() => { const m = Math.min(...lens) * 1.8; return lens.length === 2 || Math.max(...lens) > m ? list.map((n, i) => (i && n.at - list[i - 1].at - list[i - 1].long > Math.min(...lens) * 1.5 ? " " : "") + (n.long > m ? "-" : ".")).join("") : list.map(n => n.long.toFixed(2)).join(" "); })() }) : "");
  };
  spanel.replaceChildren(el("h2", { textContent: "Notes" }), el("p", { className: "note", textContent: `${plural(all.length, "note", "notes")} in ${plural(tracks.length, "track", "tracks")}` }), ...S.song.words.filter(w => !["Track Name", "Instrument"].includes(w[0])).map(([k, v]) => card({ title: k, text: v, look: true })),
    tracks.length > 1 ? field("Track", pickOne([["all", "All of them"], ...tracks.map(t => [String(t), S.song.tracks[t] || "Track " + (t + 1)])], "all", draw)) : "", out);
  draw("all");
};
