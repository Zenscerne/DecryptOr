"use strict";
// ---- the steps: DecryptOr's own ciphers and CyberChef's operations together ----
// nameOf writes a name such as braille-numbers the way people do.
const PROPER = { rot47: "ROT47", rot18: "ROT18", rot8000: "ROT8000", xor: "XOR", vigenere: "Vigenère", variant: "Variant Beaufort", railfence: "Rail Fence", "adfgx": "ADFGX", adfgvx: "ADFGVX", amsco: "AMSCO", tapcode: "Tap Code", a1z26: "A1Z26", a0z25: "A0Z25", "a1z26-joined": "A1Z26 without Spaces", "a0z25-joined": "A0Z25 without Spaces", dna: "DNA", nato: "NATO", url: "URL", html: "HTML", jwt: "JWT", utf16: "UTF-16", ascii: "ASCII", "ascii-shift": "ASCII Shift", "pgp-words": "PGP Words", ebcdic: "EBCDIC", hexdump: "Hex Dump", lzw: "LZW", rle: "Run Lengths (RLE)", bwt: "Burrows-Wheeler (BWT)", dtmf: "DTMF", gzip: "gzip", zlib: "zlib", bzip2: "bzip2", "two-square-h": "Two-Square, Horizontal", "two-square": "Two-Square", "four-square": "Four-Square", "quoted-printable": "Quoted-Printable", "upside-down": "Upside-Down", "excess-3": "Excess-3", "z-base-32": "z-base-32", leet: "Leetspeak", ook: "Ook!", "braille-numbers": "Braille Numbers", "braille-numbers-rows": "Braille Numbers by Rows", base32hex: "Base32 Hex", crockford: "Crockford Base32" };
const nameOf = n => PROPER[n] || n.replace(/(^|-)(.)/g, (_, dash, c) => (dash && " ") + c.toUpperCase());
let ops = {}, steps = [], output = null, added = null, bakeTimer, bakes = 0, inputFile = null;
const line = s => s.chef ? chefLine(s) : [s.encode && "to", s.name, s.key.trim()].filter(Boolean).join(" ");

function parse(text) {
  text = text.trim();
  const url = /#(?:.*&)?recipe=([^&]*)/.exec(text);
  if (url) { // a link to a recipe
    const input = /[#&]input=([^&]*)/.exec(text);
    if (input) try { setInput(new TextDecoder().decode(Uint8Array.from(atob(decodeURIComponent(input[1])), c => c.charCodeAt(0)))); } catch {}
    text = decodeURIComponent(url[1]);
  }
  if (text.startsWith("[{")) try { return JSON.parse(text).filter(s => Chef.ops[s.op]).map(s => Object.assign(chefStep(s.op, s.args), s.disabled && { off: true })); } catch {}
  const out = [];
  while (text) {
    const call = readCall(text);
    if (call) { out.push(call[0]); text = text.slice(call[1]).replace(/^[\s>|]+/, ""); continue; }
    const end = text.search(/[>|\n]/), part = (end < 0 ? text : text.slice(0, end)).trim().split(/\s+/);
    text = end < 0 ? "" : text.slice(end + 1);
    if (!part[0]) continue;
    let encode = false;
    if (/^(to|from)$/i.test(part[0]) && part[1]) encode = part.shift().toLowerCase() === "to";
    const typed = part[0].toLowerCase(), name = ops[typed] ? typed : info.aliases[typed] || typed;
    out.push({ name, encode, key: part.slice(1).join(" ") || (typed === "rot13" ? "13" : "") });
  }
  return out;
}

// ---- the input: some text, or a file that isn't text ----
function setInput(data, name) {
  inputFile = typeof data === "string" ? null : { data, name };
  current.text = $("text").value = inputFile ? "" : data;
  $("text").hidden = !!inputFile; $("input-file").hidden = !inputFile;
  if (inputFile) $("input-file").replaceChildren(el("span", { textContent: `${name}, ${size(data.length)}` }), el("button", { type: "button", className: "link danger", textContent: "Remove", onclick: reset }));
  else grow();
}
const size = n => n < 1000 ? n + " bytes" : n < 1e6 ? (n / 1000).toFixed(n < 1e4 ? 1 : 0) + " KB" : (n / 1e6).toFixed(1) + " MB";
const inputBytes = () => inputFile ? inputFile.data : new TextEncoder().encode($("text").value);
function pickFile(accept, then) { el("input", { type: "file", accept, onchange: e => e.target.files[0] && then(e.target.files[0]) }).click(); }
$("pick-input").onclick = () => pickFile("", async f => { const bytes = new Uint8Array(await f.arrayBuffer()); fromFile(isText(bytes) ?? bytes, f.name); });
// fromFile starts a chain of steps on what is in a file.
function fromFile(data, name) { stop(); page("decode"); current.result = null; setInput(data, name); hand = true; drawSteps(); drawResult(); }

// edited is for every change that is made by hand.
function edited() {
  stop(); hand = steps.length > 0 || !!inputFile;
  if (!hand) { output = null; current.result = null; }
  drawSteps(); drawResult();
}

const ICONS = { up: "M3 10l5-5 5 5", down: "M3 6l5 5 5-5", x: "M4 4l8 8M12 4l-8 8", off: "M8 2v6M4.5 4.5a5 5 0 1 0 7 0" };
function icon(name, label, disabled, onclick) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.setAttribute("viewBox", "0 0 16 16"); path.setAttribute("d", ICONS[name]); svg.append(path);
  return el("button", { type: "button", title: label, "aria-label": label, disabled, onclick }, svg);
}

// typed is for changes inside a step, which stays as it is on the page.
let stepsOpen = false; // whether the steps are there although there are none
const typed = () => { if (!hand) { hand = true; $("more").hidden = true; } bake(); };

function drawSteps(fromLine) {
  if (fromLine) stepsOpen = true;
  $("chain").hidden = !steps.length && !stepsOpen; $("clear").hidden = !steps.length;
  $("steps").replaceChildren(...steps.map((s, i) => {
    const op = ops[s.name] || { key: "", encode: true };
    const way = (text, value) => el("button", { type: "button", textContent: text, "aria-pressed": s.encode === value, disabled: value && !op.encode, onclick: () => { s.encode = value; edited(); } });
    const move = d => () => { steps.splice(i + d, 0, steps.splice(i, 1)[0]); edited(); };
    const tools = el("div", { className: "tools" }, icon("off", s.off ? "Turn on" : "Turn off", false, () => { s.off = !s.off; edited(); }),
      icon("up", "Move up", i === 0, move(-1)), icon("down", "Move down", i === steps.length - 1, move(1)), icon("x", "Remove step", false, () => { steps.splice(i, 1); edited(); }));
    const title = el("b", { textContent: s.chef ? s.name : nameOf(s.name), title: s.chef ? Chef.ops[s.name].note : "" });
    s.out = el("p");
    s.card = s.chef ? el("li", { className: "step chef" }, title, Chef.ops[s.name].manual ? el("button", { type: "button", className: "button", textContent: "Run", onclick: () => { s.go = true; typed(); } }) : el("span"), tools, chefArgs(s), s.out)
      : el("li", { className: "step" }, title, el("div", { className: "swap", role: "group", "aria-label": "Direction" }, way("Decode", false), way("Encode", true)),
        tools, op.key || s.key ? el("input", { value: s.key, placeholder: op.key, "aria-label": "Key for " + s.name, spellcheck: false, oninput: e => { s.key = e.target.value; syncLine(); typed(); } }) : el("span"), s.out);
    s.card.classList.toggle("skipped", !!s.off);
    return s.card;
  }));
  if (!fromLine) syncLine();
  bake();
}

// chefArgs draws the settings of one of CyberChef's operations.
function chefArgs(s) {
  const spec = Chef.ops[s.name].args, boxes = [], fields = [];
  const set = (i, v) => { s.args[i] = v; syncLine(); typed(); };
  const fill = (i, v) => { s.args[i] = v; const f = fields[i]; if (!f) return; if (f.type === "checkbox") f.checked = v; else f.value = v; };
  const choose = (a, i, values, chosen, onpick) => {
    const sel = el("select", { onchange: e => onpick(a.value.findIndex((v, k) => k === +e.target.selectedOptions[0].dataset.i), e.target.value) });
    let into = sel;
    a.value.forEach((v, k) => {
      const name = v.name ?? v;
      if (/^\[\/.*\]$/.test(name)) { into = sel; return; }
      if (/^\[.+\]$/.test(name)) { into = el("optgroup", { label: name.slice(1, -1) }); sel.append(into); return; }
      const o = el("option", { textContent: name || "None", value: values(v) }); o.dataset.i = k; into.append(o);
    });
    sel.value = chosen; return sel;
  };
  spec.forEach((a, i) => {
    const label = a.name || "Text", text = (v, onset) => el("input", { value: v, spellcheck: false, autocomplete: "off", oninput: e => onset(e.target.value) });
    let f, extra;
    switch (a.type) {
      case "boolean": f = el("input", { type: "checkbox", checked: s.args[i] === true || s.args[i] === "true", onchange: e => set(i, e.target.checked) }); break;
      case "number": f = el("input", { type: "number", value: s.args[i], min: a.min ?? "", max: a.max ?? "", step: a.step ?? "any", oninput: e => set(i, e.target.value === "" ? null : +e.target.value) }); break;
      case "text": f = el("textarea", { rows: a.rows || 2, value: s.args[i], spellcheck: false, oninput: e => set(i, e.target.value) }); break;
      case "option": f = choose(a, i, v => v, s.args[i], (_, v) => set(i, v)); break;
      case "argSelector": f = choose(a, i, v => v.name, s.args[i], (_, v) => { set(i, v); hide(); }); break;
      case "populateOption": f = choose(a, i, v => v.name, s.args[i], (k, v) => { fill(a.target, a.value[k].value); set(i, v); }); break;
      case "populateMultiOption": f = choose(a, i, v => v.name, s.args[i], (k, v) => { a.target.forEach((t, n) => fill(t, a.value[k].value[n])); set(i, v); }); break;
      case "toggleString": {
        const v = s.args[i] = typeof s.args[i] === "object" ? { ...s.args[i] } : { option: a.toggleValues[0], string: String(s.args[i]) };
        f = text(v.string, t => set(i, { ...s.args[i], string: t }));
        extra = el("select", { "aria-label": label + " is written as", onchange: e => set(i, { ...s.args[i], option: e.target.value }) }, ...a.toggleValues.map(t => el("option", { textContent: t }))); extra.value = v.option; break;
      }
      case "editableOption": case "editableOptionShort":
        f = text(s.args[i], t => set(i, t));
        extra = el("select", { className: "pick", "aria-label": "Usual values for " + label, title: "Usual values", onchange: e => { f.value = e.target.value; set(i, f.value); e.target.selectedIndex = 0; } }, el("option", { textContent: "Usual", value: s.args[i] }), ...a.value.map(v => el("option", { textContent: v.name, value: v.value }))); break;
      case "label": boxes[i] = el("h4", { textContent: a.name }); return;
      default: f = text(s.args[i], t => set(i, t));
    }
    fields[i] = f; f.id = `arg-${s.id ||= ++stepIds}-${i}`;
    boxes[i] = a.type === "boolean" ? el("label", { className: "check" }, f, label) : el("div", { className: a.type === "text" || extra ? "roomy" : "" }, el("label", { htmlFor: f.id, textContent: label }), el("div", { className: "join" }, f, extra));
  });
  const hide = () => spec.forEach((a, i) => {
    if (a.type !== "argSelector") return;
    const o = a.value.find(v => v.name === s.args[i]) || {};
    for (const n of o.on || []) if (boxes[n]) boxes[n].hidden = false;
    for (const n of o.off || []) if (boxes[n]) boxes[n].hidden = true;
  });
  hide();
  return spec.length ? el("div", { className: "args" }, ...boxes) : el("span", { hidden: true });
}
let stepIds = 0;

const syncLine = () => $("line").value = steps.map(line).join(" > ");

// ---- running it ----
const base64 = bytes => { let s = ""; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s); };
const fromBase64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const snippet = bytes => new TextDecoder().decode(bytes.subarray(0, 300)).replace(/[^\P{C}\n]/gu, "·");
const htmlText = h => new DOMParser().parseFromString(h, "text/html").body.textContent;

function bake() {
  clearTimeout(bakeTimer);
  bakeTimer = setTimeout(() => bakeNow().catch(e => say(e.message)), 120);
}
async function bakeNow() {
  const mine = ++bakes, list = steps.filter(s => !s.off);
  Chef.stop();
  for (const s of steps) { s.out.hidden = true; s.out.textContent = ""; s.out.className = ""; s.card.className = "step" + (s.chef ? " chef" : "") + (s.off ? " skipped" : ""); }
  let data = inputBytes(), last = null;
  if (!list.length || !data.length && !list[0]?.chef) { show(list.length ? null : { bytes: data }); return; }
  const wrong = (s, text) => { s.card.classList.add("wrong"); s.out.className = "bad"; s.out.textContent = text ? text[0].toUpperCase() + text.slice(1) : "That didn't work"; s.out.hidden = false; for (const o of list.slice(list.indexOf(s) + 1)) o.card.classList.add("off"); show(null); };
  const note = (s, bytes) => { if (s === list.at(-1)) return; s.out.textContent = snippet(bytes); s.out.hidden = !s.out.textContent; };
  for (let i = 0; i < list.length;) {
    let end = i + 1;
    while (end < list.length && !!list[end].chef === !!list[i].chef) end++;
    const group = list.slice(i, end), text = isText(data);
    if (!list[i].chef) {
      const r = await (await api("chain", { ...(text == null ? { data: base64(data) } : { text }), steps: group.map(line) })).json();
      if (mine !== bakes) return;
      group.forEach((s, k) => { if (r.steps[k] && !r.steps[k].error && s !== list.at(-1)) { s.out.textContent = r.steps[k].text; s.out.hidden = false; } });
      const bad = r.steps.findIndex(s => s.error);
      if (bad >= 0) return wrong(group[bad], r.steps[bad].error);
      data = r.output.data ? fromBase64(r.output.data) : new TextEncoder().encode(r.output.text);
      last = { bytes: data };
    } else {
      const wait = group.find(s => Chef.ops[s.name].manual && !s.go);
      if (wait) return wrong(wait, "This goes on the internet, so it only runs when you press Run");
      const slow = setTimeout(() => say("Working…", true), 600);
      const r = await Chef.bake(data, group, {});
      clearTimeout(slow);
      if (mine !== bakes || !r) return;
      say("");
      for (const s of group) s.go = false;
      if (r.error) return wrong(group[Math.min(r.progress || 0, group.length - 1)], r.error.displayStr);
      const from = data;
      last = typeof r.result === "string" ? { html: r.result, bytes: new TextEncoder().encode(htmlText(r.result)) } : { bytes: new Uint8Array(r.result) };
      data = last.bytes;
      // What each step gives is worth seeing, as long as it is quick to find.
      if (group.length > 1 && group.length <= 12 && from.length < 2e5 && r.duration < 400 && !group.some(s => Chef.ops[s.name].flow || Chef.ops[s.name].manual)) {
        (async () => { for (let k = 1; k < group.length; k++) { const p = await Chef.bake(from, group.slice(0, k), {}); if (mine !== bakes || !p) return; if (!p.error) note(group[k - 1], typeof p.result === "string" ? new TextEncoder().encode(htmlText(p.result)) : new Uint8Array(p.result)); } })();
      }
      if (end < list.length) note(group.at(-1), data);
    }
    i = end;
  }
  show(last);
  if (added && added.isConnected) added.scrollIntoView({ block: "nearest" });
  added = null;
}

const pictureType = b => b[0] === 0x89 && b[1] === 0x50 ? "image/png" : b[0] === 0xff && b[1] === 0xd8 ? "image/jpeg" : b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 ? "image/gif" : b[0] === 0x42 && b[1] === 0x4d && b.length > 60 ? "image/bmp" : b[0] === 0x52 && b[8] === 0x57 && b[9] === 0x45 ? "image/webp" : null;
function show(o) { output = o; if (hand) drawOutput(); }

const opened = new Set();
function drawOps() {
  const q = $("find").value.trim().toLowerCase(), also = Object.keys(info.aliases).filter(a => q && a.includes(q)).map(a => info.aliases[a]);
  const own = info.groups.map(g => [g.title.replace(/ \(.*/, "").replace("Vigenere", "Vigenère").replace(/ [a-z]{4,}/g, w => " " + w[1].toUpperCase() + w.slice(2)), g.ops.filter(o => o.name.includes(q) || nameOf(o.name).toLowerCase().includes(q) || also.includes(o.name)).map(o => [nameOf(o.name), () => push({ name: o.name, encode: false, key: "" }, !!o.key), ""])]);
  const chef = Chef.groups.map(g => ["CyberChef: " + g.title, g.ops.filter(n => n.toLowerCase().includes(q)).map(n => [n, () => push(chefStep(n)), Chef.ops[n].note])]);
  if (!q || "spammimic".includes(q) || "spam mimic".includes(q)) own.push(["Spam", [["Spammimic", () => $("spam").showModal(), "Hides a short message in spam"]]]);
  const found = [...own, ...chef].filter(g => g[1].length);
  // The groups are closed until they are opened, or until a search finds something in them.
  $("ops").replaceChildren(...found.flatMap(([title, list], i) => [title.startsWith("CyberChef: ") && !found[i - 1]?.[0].startsWith("CyberChef: ") ? el("h3", { textContent: "From CyberChef" }) : "", el("details", { open: !!q || opened.has(title), ontoggle: e => { if (!$("find").value.trim()) opened[e.target.open ? "add" : "delete"](title); } },
    el("summary", {}, el("span", { textContent: title.replace("CyberChef: ", "") }), el("i", { textContent: list.length })), ...list.map(([name, onclick, note]) => el("button", { type: "button", textContent: name, onclick, title: note })))]).filter(Boolean),
    ...(found.length ? [] : [el("p", { className: "hint", textContent: "No cipher by that name." })]));
}
function push(step, key) {
  steps.push(step); edited();
  const card = added = steps.at(-1).card; card.scrollIntoView({ block: "nearest" });
  if (key) card.querySelector("input").focus();
}
$("find").oninput = drawOps;
$("find").onkeydown = e => { if (e.key !== "Enter") return;
  const all = [...$("ops").querySelectorAll("button")], q = $("find").value.trim().toLowerCase(), name = b => b.textContent.toLowerCase(); // the closest name wins
  (all.find(b => name(b) === q) || all.find(b => name(b).startsWith(q)) || all[0])?.click();
};
$("line").oninput = () => { steps = parse($("line").value); hand = steps.length > 0; if (!hand) output = current.result = null; drawSteps(true); drawResult(); };
$("line").onblur = syncLine;
$("spam").onclose = () => { const way = $("spam").returnValue; if (!/code$/.test(way)) return; if (!current.text.trim()) { say("Paste a text first"); $("text").focus(); return; } spammimic(way, current.text); };
$("recipe").onclick = () => { stepsOpen = true; drawSteps(); $("as-text").open = true; $("line").focus(); $("chain").scrollIntoView({ block: "nearest" }); };
$("copy-line").onclick = () => copy($("line").value, "Steps");
$("clear").onclick = () => { steps = []; edited(); };
function useOutput() { setInput(isText(output.bytes) ?? output.bytes, "Output"); steps = []; output = null; current.result = null; edited(); }
$("magic").onclick = () => { const o = hand && output; cast(o ? o.bytes : inputBytes(), !!o); };

function startChain() {
  for (const g of info.groups) for (const o of g.ops) ops[o.name] = o;
  drawOps(); drawSteps();
  Chef.load().then(() => { drawOps(); });
}
