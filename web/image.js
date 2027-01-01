"use strict";
// ---- pictures ----
const I = { bytes: null, name: "", pix: null, w: 0, h: 0, info: null, past: [], tool: "found", zoom: 0, x: 0, y: 0, job: 0 };
const TOOLS = [["found", "Found"], ["views", "Views"], ["bits", "Hidden Data"], ["keys", "Passwords"], ["symbols", "Symbols"], ["qr", "QR Repair"], ["stereo", "Stereogram"], ["two", "Two Pictures"], ["edit", "Edit"]];
$("i-tools").append(...TOOLS.map(([k, name]) => el("label", {}, el("input", { type: "radio", name: "i-tool", value: k, checked: k === "found", onchange: () => useTool(k) }), el("span", { textContent: name }))));
const panel = $("i-panel"), icanvas = $("i-canvas");
let shownPix = null; // what the canvas shows, when that isn't the picture itself

async function openPicture(f, bytes) {
  bytes ||= new Uint8Array(await f.arrayBuffer());
  const job = ++I.job; startOver();
  Object.assign(I, { bytes, name: f.name || "pasted picture", pix: null, past: [], info: null, found: null, codes: null, sym: null, qr: null, crop: null });
  shownPix = null; icanvas.hidden = true; $("i-intro").hidden = true; $("i-frames").hidden = true;
  $("i-name").textContent = `${I.name}, ${size(bytes.length)}`;
  let got;
  try { got = await sendForData("picture/open", bytes); }
  catch (e) { // the browser knows a few kinds that DecryptOr doesn't
    got = await throughBrowser(f, bytes).catch(() => null);
    if (job !== I.job) return;
    $("i-hint").hidden = !!got; $("i-hint").textContent = got ? "" : /\.(\w{1,5})$/.test(I.name) && !/^image/.test(f.type) ? "This isn't a picture. What is in the file is on the right." : e.message[0].toUpperCase() + e.message.slice(1) + ".";
  }
  if (job !== I.job) return;
  if (got) { setPix(got[1], got[0].w, got[0].h); I.info = got[0]; I.zoom = 0; }
  if (got?.[0].frames > 1) { $("i-frames").hidden = false; $("i-frame").max = got[0].frames - 1; $("i-frame").value = 0; $("i-frame-n").textContent = `1 of ${got[0].frames}`; }
  useTool("found");
  $("i-tools").querySelector("[value=found]").checked = true;
}
async function throughBrowser(f, bytes) {
  const url = URL.createObjectURL(new Blob([bytes], { type: f.type }));
  try {
    const img = await new Promise((yes, no) => { const i = new Image(); i.onload = () => yes(i); i.onerror = no; i.src = url; });
    const w = img.naturalWidth || 1000, h = img.naturalHeight || 1000, c = el("canvas", { width: w, height: h }), g = c.getContext("2d");
    g.drawImage(img, 0, 0, w, h);
    return [{ format: "picture", w, h, frames: 1 }, g.getImageData(0, 0, w, h).data];
  } finally { URL.revokeObjectURL(url); }
}
function setPix(pix, w, h) { I.pix = new Uint8ClampedArray(pix.buffer, pix.byteOffset, pix.byteLength); I.w = w; I.h = h; I.codes = I.sym = null; paint(); }
$("i-frame").oninput = async e => {
  const n = +e.target.value, job = I.job; $("i-frame-n").textContent = `${n + 1} of ${I.info.frames}`;
  const got = await sendForData("picture/open", I.bytes, { frame: n });
  if (job === I.job && +$("i-frame").value === n) { setPix(got[1], got[0].w, got[0].h); if (I.tool !== "found") useTool(I.tool); }
};
accepts.image = openPicture;
shown.image = place;
$("i-open").onclick = () => pickFile("", takeFile);
// The pixels as they are now, for tools that look at the picture and not the file.
const now = () => [I.pix, { w: I.w, h: I.h }];

// ---- the view ----
function paint(pix = shownPix || I.pix, w = I.w, h = I.h) {
  if (!pix) return;
  icanvas.width = w; icanvas.height = h; icanvas.hidden = false; $("i-hint").hidden = true;
  icanvas.getContext("2d").putImageData(new ImageData(pix, w, h), 0, 0);
  place();
}
const fitZoom = () => { const v = $("i-view"); return Math.min((v.clientWidth - 24) / icanvas.width, (v.clientHeight - 24) / icanvas.height, 40); };
const zoomNow = () => I.zoom || Math.min(fitZoom(), Math.max(1, Math.floor(fitZoom())));
function place() {
  if (icanvas.hidden) return;
  const v = $("i-view"), k = zoomNow(), w = icanvas.width * k, h = icanvas.height * k;
  if (!I.zoom) I.x = I.y = 0;
  icanvas.style.width = w + "px"; icanvas.style.height = h + "px";
  icanvas.style.left = (v.clientWidth - w) / 2 + I.x + "px"; icanvas.style.top = (v.clientHeight - h) / 2 + I.y + "px";
  icanvas.classList.toggle("sharp", k >= 1.5);
  const b = $("i-box"); b.hidden = !I.crop;
  if (I.crop) { const [x0, y0, x1, y1] = I.crop; Object.assign(b.style, { left: parseFloat(icanvas.style.left) + x0 * k + "px", top: parseFloat(icanvas.style.top) + y0 * k + "px", width: (x1 - x0) * k + "px", height: (y1 - y0) * k + "px" }); }
}
function zoomBy(f, cx = 0, cy = 0) {
  if (icanvas.hidden) return;
  const old = zoomNow(), k = Math.min(60, Math.max(.05, old * f));
  I.x = cx - (cx - I.x) * k / old; I.y = cy - (cy - I.y) * k / old; I.zoom = k; place();
}
$("i-in").onclick = () => zoomBy(1.5); $("i-out").onclick = () => zoomBy(1 / 1.5); $("i-fit").onclick = () => { I.zoom = 0; place(); };
$("i-view").addEventListener("wheel", e => { e.preventDefault(); const r = $("i-view").getBoundingClientRect(); zoomBy(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2); }, { passive: false });
const pixelAt = e => { const r = icanvas.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * icanvas.width, (e.clientY - r.top) / r.height * icanvas.height]; };
let drag = null;
$("i-view").onpointerdown = e => {
  if (icanvas.hidden || e.button) return;
  $("i-view").setPointerCapture(e.pointerId);
  drag = I.dragging ? { crop: pixelAt(e) } : { x: e.clientX - I.x, y: e.clientY - I.y };
};
$("i-view").onpointermove = e => {
  if (!drag) return;
  if (drag.crop) {
    const [x, y] = pixelAt(e), lim = (v, m) => Math.round(Math.min(m, Math.max(0, v)));
    I.crop = [lim(Math.min(x, drag.crop[0]), I.w), lim(Math.min(y, drag.crop[1]), I.h), lim(Math.max(x, drag.crop[0]), I.w), lim(Math.max(y, drag.crop[1]), I.h)];
    if (I.crop[2] - I.crop[0] < 2 || I.crop[3] - I.crop[1] < 2) I.crop = null;
  } else { I.zoom ||= zoomNow(); I.x = e.clientX - drag.x; I.y = e.clientY - drag.y; }
  place();
};
$("i-view").onpointerup = () => { drag = null; };
addEventListener("resize", () => { if (currentPage === "image") place(); });

// ---- the tools ----
const need = () => { panel.replaceChildren(el("p", { className: "hint", textContent: I.bytes ? "This needs a picture." : "Open a picture first." })); };
function useTool(name) {
  I.tool = name; I.dragging = name === "edit" || name === "symbols"; I.crop = null; $("i-view").classList.toggle("crosshair", I.dragging);
  if (shownPix || I.pix) { shownPix = null; paint(); }
  if (name === "found" || name === "keys" ? !I.bytes : !I.pix) return need();
  panels[name](); panel.scrollTop = 0;
}
const panels = {};

let codeWorkers = {}, codeJobs = new Map(), codeNext = 0;
const readCodes = (pix, w, h, quick) => toWorker({ pix, w, h, quick });
function toWorker({ pix, ...more }) {
  const which = more.clues ? "clues" : "codes"; // side by side, they take half as long
  if (!codeWorkers[which]) {
    const w = codeWorkers[which] = new Worker(at("codes-worker.js"));
    w.onmessage = ({ data }) => { codeJobs.get(data.id)?.(data.out); codeJobs.delete(data.id); };
    w.onerror = () => { for (const f of codeJobs.values()) f([]); codeJobs.clear(); };
  }
  return new Promise(yes => { const id = ++codeNext; codeJobs.set(id, yes); codeWorkers[which].postMessage({ id, pix: pix.slice().buffer, ...more }); });
}

// dull is text that says the same few letters again and again, as a flat part of a picture does.
const dull = t => t?.length > 20 && new Set(Array.from({ length: t.length - 2 }, (_, i) => t.slice(i, i + 3))).size < t.length * .4;

// Found: everything that can be found without being asked for.
panels.found = async () => {
  if (I.found) { panel.replaceChildren(...I.found); return; }
  const job = I.job, list = I.found = [], box = el("div", { className: "cards" }), wait = el("p", { className: "hint", textContent: "Looking…" });
  const add = (c, first = 0) => { if (job !== I.job) return; c.rank = +first; const at = list.findIndex(o => o.rank < c.rank); at < 0 ? list.push(c) : list.splice(at, 0, c); // codes, then hidden pictures, then the rest
    if (I.tool === "found") panel.replaceChildren(...list, ...(left ? [wait] : list.length ? [] : [el("p", { className: "hint", textContent: "Nothing found." })])); };
  let left = 1;
  panel.replaceChildren(wait);
  const work = [
    send("picture/report", I.bytes, { whole: false }).then(r => r.json()).then(found => { for (const f of found.sort((a, b) => !!b.look - !!a.look)) if (!(/low bits/.test(f.title) && dull(f.text))) add(card(f)); }),
    I.pix && (async () => {
      let codes = await readCodes(I.pix, I.w, I.h, true), symbols;
      if (!codes.length) { // a longer look, and symbols at the same time
        if (I.w * I.h < 4e6 && job === I.job) symbols = symbolsToo();
        codes = await readCodes(I.pix, I.w, I.h);
      }
      for (const c of codes) add(codeCard(c), 2);
      if (codes.length) { symbols?.drop(); return; }
      const r = await (await send("picture/qr", ...now())).json();
      if (job !== I.job || !r.found) return;
      const best = r.results[0], more = [small("Open in QR Repair", () => { I.qr = r; pickTool("qr"); })];
      if (best && !best.partial) add(card({ title: "A damaged QR code, repaired", text: best.text, look: true, more, rows: [["Wrong", best.fixed], ["Missing", best.missing]].filter(r => r[1]).map(r => [r[0], plural(r[1], "byte", "bytes")]) }), true);
      else add(card({ title: "This looks like a QR code that can't be read", text: best?.text, note: best ? "Some of it was recovered. The question marks are lost." : "It may be possible to repair it by hand.", look: true, more }), true);
    })(),
    I.pix && (async () => {
      const exact = !/JPEG|WebP/i.test(I.info?.format || "JPEG") && I.w * I.h < 2e7;
      for (const c of await toWorker({ pix: I.pix, w: I.w, h: I.h, clues: true, exact })) if (job === I.job) add(viewCard(c), 1);
    })(),
  ].filter(Boolean);
  const symbolsToo = () => { let off = false, mine; work.push(send("picture/symbols", ...now()).then(r => r.json()).then(s => {
      const best = s.readings?.[0];
      if (best?.sure && !off) add(mine = card({ title: (best.score > .5 ? "" : "Looks like ") + best.name.replace(/ \(.*/, ""), text: best.text, look: true, more: [small("Open in Symbols", () => { I.sym = s; pickTool("symbols"); })] }), true);
    })); return { drop() { off = true; if (list.includes(mine)) { list.splice(list.indexOf(mine), 1); mine.remove(); } } }; };
  work.push(...[
    I.info?.frames > 1 && (async () => {
      const seen = new Set(); let light, dark;
      for (let n = 1; n < Math.min(I.info.frames, 150) && job === I.job; n++) {
        const [info, pix] = await sendForData("picture/open", I.bytes, { frame: n });
        for (const c of await readCodes(pix, info.w, info.h, true)) if (!seen.has(c.text)) { seen.add(c.text); add(card({ title: `${codeName(c.format)} in frame ${n + 1}`, text: c.text, look: true }), true); }
        // A code can also be spread over the frames.
        if (info.w === I.w && info.h === I.h) { light ||= I.pix.slice(); dark ||= I.pix.slice(); for (let i = 0; i < pix.length; i++) { if (pix[i] > light[i]) light[i] = pix[i]; if (pix[i] < dark[i]) dark[i] = pix[i]; } }
      }
      for (const [pix, how] of [[dark, "darkest"], [light, "lightest"]]) if (pix && job === I.job) for (const c of await readCodes(pix, I.w, I.h, true)) if (!seen.has(c.text)) { seen.add(c.text); add(card({ title: `${codeName(c.format)} spread over the frames`, note: `It is in the ${how} parts of all of them.`, text: c.text, look: true }), true); }
    })(),
  ].filter(Boolean));
  if (I.pix && !coarse && I.w * I.h < 1.2e7) work.push(textIn(I.pix, I.w, I.h).then(t => t && add(card({ title: "Text in the picture", text: t }))));
  for (let i = 0; i < work.length; i++) await work[i].catch(e => job === I.job && e.name !== "AbortError" && say(e.message)); // more can be added on the way

  left = 0; if (job === I.job && I.tool === "found") panel.replaceChildren(...list, ...(list.length ? [] : [el("p", { className: "hint", textContent: "Nothing found." })]),
    small("Show Words in the File", async e => { e.target.remove(); const all = await (await send("picture/report", I.bytes, { whole: true })).json(), w = all.find(f => f.title === "Words in the file"); add(card(w || { title: "Words in the file", note: "There are none." })); }));
};
const codeCard = c => card({ title: codeName(c.format) + (c.where ? " " + c.where : ""), text: c.text, data: isText(c.bytes) == null ? c.bytes : null, name: "code.bin", look: true, rows: c.format === "EAN13" && /^97[89]/.test(c.text) ? [["Kind", "A book number"]] : [] });
// viewCard shows a view in which something can be seen.
function viewCard(c) {
  const k = Math.min(1, 340 / I.w, 260 / I.h), w = Math.max(1, Math.round(I.w * k)), h = Math.max(1, Math.round(I.h * k)), pix = Views.byId[c.id].make(I.pix, I.w, I.h), pic = el("canvas", { width: w, height: h, title: c.name });
  pic.getContext("2d").putImageData(new ImageData(k < 1 ? Views.small(pix, I.w, I.h, w, h) : pix, w, h), 0, 0);
  const e = card({ title: c.title, note: c.note, rows: c.rows, look: true, more: [small("Open in Views", () => { V.id = c.id; pickTool("views"); }), ...(/data/.test(c.note) ? [small("Open in Hidden Data", () => { const [, ch, bit] = c.id; for (const x of "rgba") B.on[x] = x === "rgba"[ch] ? [+bit] : []; pickTool("bits"); })] : [])] });
  e.insertBefore(pic, e.lastChild); return e;
}
// textIn reads printed letters. What it isn't sure of is mostly not text at all.
async function textIn(pix, w, h, least = 62, both) {
  const k = Math.max(1, Math.min(4, Math.round(1600 / Math.max(w, h)))), a = el("canvas", { width: w, height: h }), b = el("canvas", { width: w * k + 40, height: h * k + 40 }), g = b.getContext("2d");
  a.getContext("2d").putImageData(new ImageData(pix, w, h), 0, 0); g.fillStyle = `rgb(${pix[0]},${pix[1]},${pix[2]})`; if (pix[3] < 128) g.fillStyle = "#fff"; g.fillRect(0, 0, b.width, b.height); g.imageSmoothingQuality = "high"; g.drawImage(a, 20, 20, w * k, h * k);
  const png = new Uint8Array(await (await new Promise(yes => b.toBlob(yes))).arrayBuffer());
  await Chef.load();
  const r = await Reader.bake(png, [chefStep("Optical Character Recognition", [true])], {}).catch(() => null), m = /^Confidence: ([\d.]+)%\s*([^]*)/.exec(typeof r?.result === "string" ? r.result : r?.result ? new TextDecoder().decode(r.result) : "");
  if (!m || +m[1] < least) return both ? { text: "", sure: 0 } : "";
  const text = m[2].split("\n").map(l => l.trim()).filter(l => (l.match(/[A-Za-z0-9]/g) || []).length > l.length * .5).join("\n");
  const good = (text.match(/[A-Za-z0-9]/g) || []).length > (both ? 2 : 3) ? text : "";
  return both ? { text: good, sure: +m[1] } : good;
}
const codeName = f => ({ QRCode: "QR Code", MicroQRCode: "Micro QR Code", DataMatrix: "Data Matrix", EAN13: "EAN-13 Barcode", EAN8: "EAN-8 Barcode", PDF417: "PDF417", RMQRCode: "Rectangular QR Code" }[f] || f.replace(/([a-z])([A-Z0-9])/g, "$1 $2") + (/Code \d|Codabar|UPC|ITF/.test(f.replace(/([a-z])([A-Z0-9])/g, "$1 $2")) ? " Barcode" : ""));
function pickTool(name) { $("i-tools").querySelector(`[value=${name}]`).checked = true; useTool(name); }

// Views: every other way to look at the picture, side by side.
const V = { id: "" };
panels.views = () => {
  const job = I.job, W = 108, k = Math.min(1, W / Math.max(I.w, I.h)), w = Math.max(1, Math.round(I.w * k)), h = Math.max(1, Math.round(I.h * k)), at = new Map(), out = el("div", { className: "cards" }), opaque = !I.info?.alpha && !I.pix.some((v, i) => (i & 3) === 3 && v < 255), grey = I.pix.every((v, i) => (i & 3) === 3 || (i & 3) === 0 || v === I.pix[i - 1]);
  const list = [{ id: "", group: "", name: "The picture itself" }, ...Views.all.filter(v => !(opaque && (/^(c3|b3)/.test(v.id) || v.id === "opaque")) && !(grey && (/^(Green|Blue|Colour|All Colours at Once|Where Two Differ)$/.test(v.group) && v.id !== "z0")))].map(v => grey && v.group === "Red" ? { ...v, group: "Grey" } : v);
  const show = id => {
    if (!list.some(v => v.id === id)) id = ""; V.id = id; const v = list.find(v => v.id === id); out.replaceChildren();
    shownPix = id ? Views.byId[id].make(I.pix, I.w, I.h) : null; paint();
    for (const [k, b] of at) b.setAttribute("aria-pressed", k === id); name.textContent = v.group ? `${v.group}: ${v.name}` : v.name; at.get(id)?.scrollIntoView({ block: "nearest" });
  };
  const go = d => { const i = list.findIndex(v => v.id === V.id); show(list[(i + d + list.length) % list.length].id); }, seen = () => shownPix || I.pix;
  const name = el("p", { className: "view-name" }), b = (textContent, onclick, title = "") => el("button", { type: "button", className: "button small", textContent, title, onclick });
  const grid = el("div", { className: "gallery" });
  let group = "";
  for (const v of list) {
    if (v.group !== group) grid.append(el("h3", { textContent: group = v.group }));
    const c = el("canvas", { width: w, height: h }), t = el("button", { type: "button", "aria-pressed": false, onclick: () => show(v.id) }, c, el("span", { textContent: v.name })); t.pic = c; at.set(v.id, t); grid.append(t);
  }
  grid.onkeydown = e => { const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 3, ArrowUp: -3 }[e.key]; if (d) { e.preventDefault(); go(d); at.get(V.id).focus({ preventScroll: true }); } };
  panel.replaceChildren(el("h2", { textContent: "Views" }), name, el("div", { className: "join next" }, b("Previous", () => go(-1)), b("Next", () => go(1)), b("Keep", () => { if (shownPix) { remember(); const p = shownPix; shownPix = null; V.id = ""; setPix(p, I.w, I.h); panels.views(); } }, "Go on with this view as the picture"), b("Save", async () => saveFile(new Uint8Array(await (await send("picture/save", seen(), { w: I.w, h: I.h })).arrayBuffer()), I.name.replace(/\.\w+$/, "") + "-" + (V.id || "picture") + ".png"))),
    el("div", { className: "join next" }, b("Look for Codes", async () => { out.replaceChildren(el("p", { className: "hint", textContent: "Looking…" })); const id = V.id, r = await readCodes(seen(), I.w, I.h); if (V.id === id && I.tool === "views") out.replaceChildren(...r.length ? r.map(codeCard) : [el("p", { className: "hint", textContent: "No codes in this view." })]); }), b("Read Text", async () => { out.replaceChildren(el("p", { className: "hint", textContent: "Reading…" })); const id = V.id, t = await textIn(seen(), I.w, I.h, 30); if (V.id === id && I.tool === "views") out.replaceChildren(t ? card({ title: "Text", text: t }) : el("p", { className: "hint", textContent: "No text in this view." })); })), out, grid);
  show(V.id);
  (async () => { // the small ones are made a few at a time
    let t = performance.now();
    for (const v of list) {
      if (job !== I.job || !grid.isConnected) return;
      const p = v.id ? Views.byId[v.id].make(I.pix, I.w, I.h) : I.pix; at.get(v.id).pic.getContext("2d").putImageData(new ImageData(Views.small(p, I.w, I.h, w, h), w, h), 0, 0);
      if (performance.now() - t > 40) { await new Promise(r => setTimeout(r)); t = performance.now(); }
    }
  })();
};

// Two pictures: what is left when one is taken from another.
const T = { how: "xor", x: 0, y: 0, pix: null };
const HOWS = [["xor", "Where they differ (XOR)", (a, b) => a ^ b], ["minus", "The difference", (a, b) => Math.abs(a - b)], ["more", "The difference, much stronger", (a, b) => Math.min(255, Math.abs(a - b) * 32)], ["add", "Added", (a, b) => (a + b) & 255], ["take", "First minus second", (a, b) => (a - b) & 255], ["take2", "Second minus first", (a, b) => (b - a) & 255], ["mean", "Half of each", (a, b) => (a + b) >> 1], ["dark", "The darker of the two", Math.min], ["light", "The lighter of the two", Math.max], ["and", "AND", (a, b) => a & b], ["or", "OR", (a, b) => a | b], ["times", "Multiplied", (a, b) => a * b / 255]];
panels.two = () => {
  const out = el("div", { className: "cards" }), pick = el("button", { type: "button", className: "button main wide", textContent: T.pix ? "Open Another" : "Open the Second Picture", onclick: () => pickFile("image/*", async f => {
    const bytes = new Uint8Array(await f.arrayBuffer()), got = await sendForData("picture/open", bytes).catch(() => throughBrowser(f, bytes)).catch(() => null); if (!got) { say("That isn't a picture"); return; }
    Object.assign(T, { pix: got[1], w: got[0].w, h: got[0].h, name: f.name, x: 0, y: 0 }); panels.two(); }) });
  const draw = () => {
    if (!T.pix) return;
    const f = HOWS.find(h => h[0] === T.how)[2], o = new Uint8ClampedArray(I.pix.length); out.replaceChildren();
    for (let y = 0; y < I.h; y++) for (let x = 0; x < I.w; x++) { const i = 4 * (y * I.w + x), X = x - T.x, Y = y - T.y, j = X >= 0 && Y >= 0 && X < T.w && Y < T.h ? 4 * (Y * T.w + X) : -1; for (let k = 0; k < 3; k++) o[i + k] = f(I.pix[i + k], j < 0 ? 0 : T.pix[j + k]); o[i + 3] = 255; }
    shownPix = o; paint();
  };
  const move = k => field(k === "x" ? "Move Across" : "Move Down", el("input", { type: "number", value: T[k], oninput: e => { T[k] = Math.round(+e.target.value || 0); draw(); } }));
  panel.replaceChildren(el("h2", { textContent: "Two Pictures" }), el("p", { className: "note", textContent: T.pix ? `${T.name}, ${T.w} by ${T.h}` + (T.w === I.w && T.h === I.h ? "" : `. The first is ${I.w} by ${I.h}.`) : "Lay a second picture over this one. Two that look the same, or two of noise, can hide a third." }), pick,
    ...(T.pix ? [field("Show", pickOne(HOWS, T.how, v => { T.how = v; draw(); })), el("div", { className: "pair" }, move("x"), move("y")), el("div", { className: "join next" }, el("button", { type: "button", className: "button", textContent: "Look for Codes", onclick: async () => { out.replaceChildren(el("p", { className: "hint", textContent: "Looking…" })); const r = await readCodes(shownPix, I.w, I.h); out.replaceChildren(...r.length ? r.map(codeCard) : [el("p", { className: "hint", textContent: "No codes here." })]); } }), el("button", { type: "button", className: "button", textContent: "Keep", onclick: () => { remember(); const p = shownPix; shownPix = null; setPix(p, I.w, I.h); pickTool("views"); } }))] : []), out);
  draw();
};

// Low bits: read as data.
const B = { on: { r: [0], g: [0], b: [0], a: [] }, order: "rgb", down: false, lowFirst: false, planeFirst: false, skip: 0 };
panels.bits = () => {
  const out = el("div");
  let last = 0;
  const go = async () => {
    const mine = ++last, used = [...B.order, "a"].filter(c => B.on[c].length);
    if (I.info?.palette && B.index) used.splice(0, 9, "i");
    const each = used.map(c => (B.on[c] || [0]).slice().sort((x, y) => y - x)), planes = each[0];
    if (!used.length) { out.replaceChildren(el("p", { className: "hint", textContent: "Choose some bits." })); return; }
    const options = { bits: { channels: used.join(""), planes, each, down: B.down, lowFirst: B.lowFirst, planeFirst: B.planeFirst, skip: B.skip } };
    const [info, d] = await sendForData("picture/bits", I.bytes, options).catch(e => { say(e.message); return [{}, new Uint8Array()]; });
    if (mine !== last) return;
    const text = new TextDecoder("latin1").decode(d.subarray(0, 1600)).replace(/[^\x20-\x7e\n]/g, "·"), all = async () => (await sendForData("picture/bits", I.bytes, { ...options, whole: true }))[1];
    const end = d.findIndex(c => c < 9 || c > 126), clean = end > 5 ? new TextDecoder().decode(d.subarray(0, end)) : "";
    out.replaceChildren(info.kind ? el("p", { className: "good", textContent: `This starts like a ${info.kind}.` }) : "", el("pre", { className: "dump", textContent: text }),
      el("p", { className: "card-links" }, clean && small("Decode", () => decodeThis(clean)), clean && small("Copy", () => copy(clean, "Text")), small("Open", async () => openBytes(await all(), "low-bits." + (info.ext || "bin"))), small("Save", async () => saveFile(await all(), "low-bits." + (info.ext || "bin")))));
  };
  const grid = el("table", { className: "bitgrid" }, el("tr", {}, el("th"), ...[7, 6, 5, 4, 3, 2, 1, 0].map(b => el("th", { textContent: b }))), ...[["r", "Red"], ["g", "Green"], ["b", "Blue"], ["a", "Alpha"]].map(([c, name]) =>
    el("tr", {}, el("th", { textContent: name }), ...[7, 6, 5, 4, 3, 2, 1, 0].map(b => el("td", {}, el("input", { type: "checkbox", "aria-label": `${name} bit ${b}`, checked: B.on[c].includes(b), onchange: e => { B.on[c] = e.target.checked ? [...B.on[c], b] : B.on[c].filter(x => x !== b); go(); } }))))));
  panel.replaceChildren(el("h2", { textContent: "Hidden Data" }), grid,
    field("Order of Colours", pickOne(["rgb", "rbg", "grb", "gbr", "brg", "bgr"].map(o => [o, o.toUpperCase()]), B.order, v => { B.order = v; go(); })),
    field("Read", choices([[false, "Rows"], [true, "Columns"]], B.down, v => { B.down = v; go(); }, "Read")),
    field("First Bit Is", choices([[false, "Highest"], [true, "Lowest"]], B.lowFirst, v => { B.lowFirst = v; go(); }, "First bit")),
    field("Skip Bits", el("input", { type: "number", min: 0, value: B.skip, oninput: e => { B.skip = Math.max(0, +e.target.value || 0); go(); } })),
    I.info?.palette ? tick("Use the numbers of the palette", !!B.index, v => { B.index = v; go(); }) : "", out);
  go();
};

// Passwords: gifshuffle and OutGuess.
panels.keys = () => {
  const list = el("textarea", { id: "i-keys", rows: 4, spellcheck: false, placeholder: "One on each line" }), out = el("div"), gif = I.bytes[0] === 0x47, jpg = I.bytes[0] === 0xff;
  const go = async () => {
    const keys = list.value.split("\n").map(k => k.trim()).filter(Boolean);
    out.replaceChildren(el("p", { className: "hint", textContent: "Trying…" }));
    const r = await (await send("picture/keys", I.bytes, { keys: keys.length ? keys : [""] })).json();
    const good = r.filter(f => f.look), rest = r.filter(f => !f.look);
    out.replaceChildren(...good.map(card), good.length ? "" : el("p", { className: "hint", textContent: rest.length ? "Nothing readable came out. This is what there was:" : "Nothing is hidden with " + (keys.length > 1 ? "any of these passwords." : keys.length ? "that password." : "no password.") }), ...(good.length ? [] : rest.map(card)));
  };
  panel.replaceChildren(el("h2", { textContent: "Passwords" }), el("p", { className: "note", textContent: gif ? "gifshuffle hides messages in the order of a GIF's colours." : jpg ? "OutGuess hides messages in JPEGs. Without a password it uses “Default key”." : "gifshuffle works on GIFs and OutGuess on JPEGs. This file is neither." }));
  if (gif || jpg) { panel.append(field("Passwords", list), el("button", { type: "button", className: "button main wide", textContent: "Try", onclick: go }), out); list.focus(); go(); }
};

// Symbols.
panels.symbols = async (options = {}) => {
  const job = I.job;
  if (!I.sym) {
    panel.replaceChildren(el("p", { className: "hint", textContent: "Reading…" }));
    const cut = I.crop && cropped(I.crop);
    I.sym = await (await send("picture/symbols", ...(cut ? [cut.pix, { w: cut.w, h: cut.h, ...options }] : [I.pix, { w: I.w, h: I.h, ...options }]))).json();
    I.sym.cut = cut && I.crop;
    if (job !== I.job || I.tool !== "symbols") return;
  }
  const s = I.sym, off = s.cut || [0, 0], redo = o => { const crop = I.crop || s.cut; I.sym = null; I.crop = crop; panels.symbols({ ...s.asked, ...o }); };
  s.asked = options;
  const again = el("details", {}, el("summary", { textContent: "Not Right?" }), el("p", { className: "note", textContent: "Drag over the picture to read only a part of it." }),
    slide("Gap Inside a Symbol", .02, .8, .02, s.join || .1, v => { clearTimeout(I.slow); I.slow = setTimeout(() => redo({ join: v }), 350); }), slide("Difference Allowed", .01, .15, .005, s.alike || .04, v => { clearTimeout(I.slow); I.slow = setTimeout(() => redo({ alike: v }), 350); }),
    el("button", { type: "button", className: "button", textContent: "Read Again", onclick: () => redo({}) }));
  if (!s.glyphs?.length) { panel.replaceChildren(el("h2", { textContent: "Symbols" }), el("p", { className: "hint", textContent: "No symbols found." }), again); return; }
  // Boxes around what was found.
  const g = icanvas.getContext("2d"); paint(); g.lineWidth = Math.max(1, 1.4 / zoomNow()); g.strokeStyle = "#4aa3ff";
  for (const b of s.glyphs) g.strokeRect(b.x + off[0] - 1.5, b.y + off[1] - 1.5, b.w + 3, b.h + 3);
  const out = el("pre", { className: "big" }), solve = el("p", { className: "card-links" }), letters = s.letters ||= (s.groups || []).map((_, k) => (s.readings?.[0]?.score > .28 ? s.readings[0].letters[k] : null) ?? groupName(k));
  const spell = () => {
    let t = "", row = 0;
    s.glyphs.forEach((b, i) => { if (b.row !== row) { t += "\n"; row = b.row; } else if (b.space) t += " "; t += letters[b.group] || "?"; }); return t;
  };
  const dots = !s.groups?.length;
  const draw = text => { out.textContent = text; solve.replaceChildren(small("Decode", () => decodeThis(text)), small("Copy", () => copy(text, "Text"))); };
  draw(dots ? s.readings[0].text : s.readings?.[0]?.score > .28 ? s.readings[0].text : spell());
  const keys = (s.groups || []).map((i, k) => {
    const b = s.glyphs[i], c = el("canvas", { width: 44, height: 44 }), m = Math.max(b.w, b.h) + 4, t = el("canvas", { width: I.w, height: I.h });
    thumb(c, b.x + off[0], b.y + off[1], b.w, b.h);
    return el("label", { title: `${s.counts[k]} times` }, c, el("input", { value: letters[k] || "", maxLength: 3, spellcheck: false, "aria-label": `Letter for symbol ${k + 1}`, oninput: e => { letters[k] = e.target.value; draw(spell()); } }));
  });
  panel.replaceChildren(el("h2", { textContent: "Symbols" }),
    s.readings?.length > 1 || s.readings?.length && !dots ? field("Alphabet", pickOne([["own", "A letter for each symbol"], ...s.readings.map((r, i) => [String(i), r.name + (r.order ? ", " + r.order : "")])], s.readings[0].score > .28 ? "0" : "own", v => {
      const r = s.readings[+v]; s.letters = r ? [...r.letters] : s.groups.map((_, k) => groupName(k)); letters.splice(0, letters.length, ...s.letters); s.letters = letters;
      keys.forEach((k, i) => k.lastChild.value = letters[i]); draw(r ? r.text : spell());
    })) : dots ? el("p", { className: "note", textContent: s.readings[0].name }) : "", out, solve,
    !dots && !(s.readings?.[0]?.score > .28) ? el("p", { className: "note", textContent: "These aren't from an alphabet I know, so every symbol got a letter of its own. Decode solves that as a substitution when there is enough text." }) : "",
    keys.length ? el("h3", { textContent: "Key" }) : "", el("div", { className: "keys" }, ...keys), again);
};
const groupName = k => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"[k] || String.fromCharCode(0x391 + k - 62);
function thumb(c, x, y, w, h) {
  const m = Math.max(w, h) + 4, t = el("canvas", { width: w, height: h }), g = c.getContext("2d"), cut = cropped([x, y, x + w, y + h]);
  t.getContext("2d").putImageData(new ImageData(cut.pix, w, h), 0, 0);
  g.fillStyle = `rgb(${I.pix[0]},${I.pix[1]},${I.pix[2]})`; if (I.pix[3] < 128) g.fillStyle = "#fff"; g.fillRect(0, 0, 44, 44);
  g.drawImage(t, 22 - w / m * 22, 22 - h / m * 22, w / m * 44, h / m * 44);
}

// QR repair: the squares can be painted by hand.
panels.qr = async () => {
  const job = I.job;
  if (!I.qr) {
    panel.replaceChildren(el("p", { className: "hint", textContent: "Reading…" }));
    I.qr = await (await send("picture/qr", ...now())).json();
    if (job !== I.job || I.tool !== "qr") return;
  }
  const q = I.qr; if (!q.size) Object.assign(q, { size: 25, cells: "" });
  let cells = q.grid || (q.cells ? fromBase64(q.cells) : new Uint8Array(q.size * q.size).fill(2)), brush = 1, timer;
  q.grid = cells;
  const c = el("canvas", { className: "qrgrid", tabIndex: 0, "aria-label": "The squares of the code" }), out = el("div");
  const draw = (over = null) => {
    const n = q.size, u = Math.max(4, Math.floor(336 / n)); c.width = c.height = n * u; const g = c.getContext("2d");
    for (let i = 0; i < n * n; i++) { const v = (over || cells)[i], x = i % n * u, y = Math.floor(i / n) * u; g.fillStyle = v === 1 ? "#08080a" : v === 0 ? "#f4f6fa" : "#c8574a"; g.fillRect(x, y, u, u); if (u > 6) { g.strokeStyle = "#8884"; g.strokeRect(x + .5, y + .5, u, u); } }
  };
  const solve = () => { clearTimeout(timer); timer = setTimeout(async () => {
    const r = await (await api("qr", { size: q.size, cells: base64(cells) })).json(); results(r.results);
  }, 150); };
  const results = list => out.replaceChildren(...list.length ? list.slice(0, 3).map(r => card({ title: r.partial ? "Partly read" : "Read", text: r.text, look: !r.partial, note: r.partial ? "The question marks are lost." : "", rows: [["Repair Level", r.level], ["Mask", String(r.mask)], ["Wrong", plural(r.fixed, "byte", "bytes")], ["Missing", plural(r.missing, "byte", "bytes")], ...(r.mirrored ? [["Mirrored", "Yes"]] : [])],
    more: r.cells ? [small("Show Repaired", e => { const on = e.target.textContent === "Show Repaired"; e.target.textContent = on ? "Show Damaged" : "Show Repaired"; draw(on ? fromBase64(r.cells) : null); }), small("Save Repaired", () => saveQR(fromBase64(r.cells), q.size))] : [] })) : [el("p", { className: "hint", textContent: "It can't be read yet. Paint the squares you know, and mark the ones you don't as unknown. Unknown squares are much easier to repair than wrong ones." })]);
  const put = e => { const r = c.getBoundingClientRect(), x = Math.floor((e.clientX - r.left) / r.width * q.size), y = Math.floor((e.clientY - r.top) / r.height * q.size); if (x < 0 || y < 0 || x >= q.size || y >= q.size) return; cells[y * q.size + x] = brush; draw(); solve(); };
  c.onpointerdown = e => { c.setPointerCapture(e.pointerId); c.onpointermove = put; put(e); }; c.onpointerup = () => c.onpointermove = null;
  const sizes = Array.from({ length: 40 }, (_, i) => [String(21 + 4 * i), `${21 + 4 * i} squares (version ${i + 1})`]);
  panel.replaceChildren(el("h2", { textContent: "QR Repair" }), c, field("Paint", choices([[1, "Dark"], [0, "Light"], [2, "Unknown"]], 1, v => brush = v, "Paint")),
    field("Size", pickOne(sizes, String(q.size), async v => { const r = await (await send("picture/qr", I.pix, { ...now()[1], size: +v })).json(); I.qr = { ...r, size: +v, grid: r.cells ? fromBase64(r.cells) : new Uint8Array(v * v).fill(2) }; panels.qr(); })),
    el("div", { className: "join" }, el("button", { type: "button", className: "button", textContent: "Read Again", onclick: () => { I.qr = null; panels.qr(); } }), el("button", { type: "button", className: "button", textContent: "All Unknown", onclick: () => { cells.fill(2); draw(); solve(); } })), out);
  draw(); if (q.results?.length) results(q.results); else solve();
};
async function saveQR(cells, n) {
  const u = 10, w = (n + 8) * u, p = new Uint8ClampedArray(4 * w * w).fill(255);
  for (let y = 0; y < n * u; y++) for (let x = 0; x < n * u; x++) if (cells[Math.floor(y / u) * n + Math.floor(x / u)] === 1) { const i = 4 * ((y + 4 * u) * w + x + 4 * u); p[i] = p[i + 1] = p[i + 2] = 0; }
  saveFile(new Uint8Array(await (await send("picture/save", p, { w, h: w })).arrayBuffer()), "repaired-qr.png");
}

// Stereogram: the pattern repeats, and what is hidden is where it repeats a
// little sooner.
panels.stereo = () => {
  const { w, h, pix } = I, top = Math.min(400, w >> 1), lum = new Int16Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = (pix[4 * i] * 3 + pix[4 * i + 1] * 6 + pix[4 * i + 2]) / 10;
  // How different the picture is from itself, moved by each distance.
  const cost = []; for (let s = 0; s <= top; s++) { let d = 0, n = 0; if (s > 7) for (let y = 0; y < h; y += Math.max(1, h >> 6)) for (let x = 0; x + s < w; x += 2) { d += Math.abs(lum[y * w + x] - lum[y * w + x + s]); n++; } cost.push(n ? d / n : 1e9); }
  const low = Math.min(...cost.slice(8)), usual = cost.slice(8).sort((a, b) => a - b)[cost.length - 8 >> 1];
  let repeat = cost.findIndex((c, s) => s > 7 && c <= low + (usual - low) * .25); while (repeat > 0 && cost[repeat + 1] < cost[repeat]) repeat++;
  const st = { mode: "depth", shift: Math.max(8, repeat) };
  const difference = () => { const o = new Uint8ClampedArray(4 * w * h), s = st.shift; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = 4 * (y * w + x), j = 4 * (y * w + (x + s) % w); for (let k = 0; k < 3; k++) o[i + k] = Math.min(255, Math.abs(pix[i + k] - pix[j + k]) * 2); o[i + 3] = 255; } return o; };
  const depth = () => {
    const from = Math.max(4, Math.round(st.shift * .55)), to = Math.min(w - 1, Math.round(st.shift * 1.15)), best = new Float32Array(w * h).fill(1e9), at = new Uint16Array(w * h), R = 4, sum = new Float32Array((w + 1) * (h + 1));
    for (let s = from; s <= to; s++) {
      for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += x + s < w ? Math.abs(lum[y * w + x] - lum[y * w + x + s]) : 90; sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row; } }
      for (let y = 0; y < h; y++) { const a = Math.max(0, y - R), b = Math.min(h, y + R + 1); for (let x = 0; x < w; x++) { const l = Math.max(0, x - R), r = Math.min(w, x + R + 1), v = (sum[b * (w + 1) + r] - sum[a * (w + 1) + r] - sum[b * (w + 1) + l] + sum[a * (w + 1) + l]) / ((b - a) * (r - l)); if (v < best[y * w + x]) { best[y * w + x] = v; at[y * w + x] = s; } } }
    }
    const seen = [...at].filter((_, i) => i % 7 === 0 && i % w < w - to).sort((a, b) => a - b), lo = seen[Math.floor(seen.length * .02)] ?? from, hi = seen[Math.floor(seen.length * .98)] ?? to, o = new Uint8ClampedArray(4 * w * h);
    for (let i = 0; i < w * h; i++) { const v = 255 - (at[i] - lo) / Math.max(1, hi - lo) * 255; o[4 * i] = o[4 * i + 1] = o[4 * i + 2] = v; o[4 * i + 3] = 255; }
    return o;
  };
  let timer; const show = () => { clearTimeout(timer); timer = setTimeout(() => { shownPix = st.mode === "depth" ? depth() : difference(); paint(); }, 60); };
  panel.replaceChildren(el("h2", { textContent: "Stereogram" }), el("p", { className: "note", textContent: low < usual * .7 ? `The pattern repeats every ${repeat} pixels.` : "Nothing here clearly repeats, so this may not be a stereogram." }),
    field("Show", choices([["depth", "Hidden Shape"], ["difference", "Difference"]], "depth", v => { st.mode = v; show(); }, "Show")), slide("Repeats Every", 8, top, 1, st.shift, v => { st.shift = v; show(); }, v => v + " px"));
  show();
};

// Editing.
function remember() { I.past.push([I.pix, I.w, I.h]); if (I.past.length > 12) I.past.shift(); }
function cropped([x0, y0, x1, y1]) { const w = x1 - x0, h = y1 - y0, pix = new Uint8ClampedArray(4 * w * h); for (let y = 0; y < h; y++) pix.set(I.pix.subarray(4 * ((y + y0) * I.w + x0), 4 * ((y + y0) * I.w + x1)), 4 * y * w); return { pix, w, h }; }
panels.edit = () => {
  const levels = { bright: 0, contrast: 0, colour: 0, cut: -1, sharp: 0 }, start = () => { Object.assign(levels, { bright: 0, contrast: 0, colour: 0, cut: -1, sharp: 0 }); };
  const tuned = () => {
    const { bright, contrast, colour, cut, sharp } = levels;
    if (!bright && !contrast && !colour && cut < 0 && !sharp) return null;
    const p = I.pix, o = new Uint8ClampedArray(p.length), k = contrast < 0 ? 1 + contrast / 100 : 1 / Math.max(.01, 1 - contrast / 101), s = 1 + colour / 100 * (colour > 0 ? 4 : 1), w4 = 4 * I.w;
    for (let i = 0; i < p.length; i += 4) {
      const c = [0, 1, 2].map(j => { let v = p[i + j]; if (sharp) v += (4 * v - (p[i + j - 4] ?? v) - (p[i + j + 4] ?? v) - (p[i + j - w4] ?? v) - (p[i + j + w4] ?? v)) * sharp / 60; return (v + bright * 2.55 - 128) * k + 128; }), l = c[0] * .3 + c[1] * .59 + c[2] * .11;
      for (let j = 0; j < 3; j++) o[i + j] = cut >= 0 ? l > cut ? 255 : 0 : l + (c[j] - l) * s;
      o[i + 3] = cut >= 0 ? 255 : p[i + 3];
    }
    return o;
  };
  const preview = () => { shownPix = tuned(); paint(); }, settle = () => { const o = tuned(); if (o) { remember(); shownPix = null; setPix(o, I.w, I.h); } };
  const each = f => () => { settle(); remember(); const o = new Uint8ClampedArray(I.pix); for (let i = 0; i < o.length; i += 4) f(o, i); setPix(o, I.w, I.h); panels.edit(); };
  const move = (w, h, from) => () => { settle(); remember(); const W = w(), H = h(), o = new Uint32Array(W * H), p = new Uint32Array(I.pix.slice().buffer); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) o[y * W + x] = p[from(x, y)]; setPix(new Uint8ClampedArray(o.buffer), W, H); I.crop = null; panels.edit(); };
  const W = () => I.w, H = () => I.h, b = (t, f) => el("button", { type: "button", className: "button", textContent: t, onclick: f });
  const greyOf = (o, i) => o[i] * .3 + o[i + 1] * .59 + o[i + 2] * .11;
  const keep = async then => { settle(); then(new Uint8Array(await (await send("picture/save", ...now())).arrayBuffer())); };
  panel.replaceChildren(el("h2", { textContent: "Edit" }), el("div", { className: "tiles" },
    b("Turn Left", move(H, W, (x, y) => x * I.w + I.w - 1 - y)), b("Turn Right", move(H, W, (x, y) => (I.h - 1 - x) * I.w + y)), b("Flip Across", move(W, H, (x, y) => y * I.w + I.w - 1 - x)), b("Flip Down", move(W, H, (x, y) => (I.h - 1 - y) * I.w + x)),
    b("Invert", each((o, i) => { for (let j = 0; j < 3; j++) o[i + j] = 255 - o[i + j]; })), b("Grey", each((o, i) => { o[i] = o[i + 1] = o[i + 2] = greyOf(o, i); })), b("Swap Red and Blue", each((o, i) => { [o[i], o[i + 2]] = [o[i + 2], o[i]]; })), b("Full Range", () => {
      const lo = [255, 255, 255], hi = [0, 0, 0]; for (let i = 0; i < I.pix.length; i += 4) for (let j = 0; j < 3; j++) { lo[j] = Math.min(lo[j], I.pix[i + j]); hi[j] = Math.max(hi[j], I.pix[i + j]); } each((o, i) => { for (let j = 0; j < 3; j++) o[i + j] = (o[i + j] - lo[j]) * 255 / Math.max(1, hi[j] - lo[j]); })();
    }), b("Crop", () => { if (!I.crop) { say("Drag over the part to keep first"); return; } settle(); remember(); const c = cropped(I.crop); I.crop = null; setPix(c.pix, c.w, c.h); I.zoom = 0; place(); }), b("Double Size", move(() => I.w * 2, () => I.h * 2, (x, y) => (y >> 1) * I.w + (x >> 1)))),
    slide("Brightness", -100, 100, 1, 0, v => { levels.bright = v; preview(); }), slide("Contrast", -100, 100, 1, 0, v => { levels.contrast = v; preview(); }), slide("Colour", -100, 100, 1, 0, v => { levels.colour = v; preview(); }), slide("Sharpness", 0, 100, 1, 0, v => { levels.sharp = v; preview(); }),
    slide("Black and White At", -1, 254, 1, -1, v => { levels.cut = v; preview(); }, v => v < 0 ? "off" : v),
    el("div", { className: "join" }, b("Undo", () => { if (tuned()) { start(); shownPix = null; paint(); panels.edit(); return; } const o = I.past.pop(); if (o) { setPix(...o); panels.edit(); } else say("Nothing to undo"); }), b("Look Again", async () => { settle(); I.sym = I.qr = null; keep(d => openPicture(new File([d], I.name.replace(/\.\w+$/, "") + "-edited.png", { type: "image/png" }), d)); }), el("button", { type: "button", className: "button main", textContent: "Save", onclick: () => keep(d => saveFile(d, I.name.replace(/\.\w+$/, "") + "-edited.png")) })));
};
