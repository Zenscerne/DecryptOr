"use strict";
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("aria-") || k === "role") e.setAttribute(k, v); else e[k] = v;
  }
  e.append(...kids.filter(k => k != null && k !== false));
  return e;
}

const coarse = matchMedia("(pointer: coarse)").matches; // a phone, where the keyboard would cover the page

// ---- status line ----
let sayTimer;
function say(text, keep) {
  clearTimeout(sayTimer);
  $("status").textContent = text;
  if (text && !keep) sayTimer = setTimeout(() => $("status").textContent = "", 5000);
}
async function copy(text, what) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = el("textarea", { value: text }); document.body.append(t); t.select(); document.execCommand("copy"); t.remove();
  }
  say(`${what} copied`);
}
function saveFile(data, name) {
  const bytes = typeof data === "string" ? Uint8Array.from(atob(data), c => c.charCodeAt(0)) : data;
  const starts = (...b) => b.every((x, i) => bytes[i] === x);
  const ext = starts(0x89, 0x50) ? "png" : starts(0xff, 0xd8) ? "jpg" : starts(0x47, 0x49, 0x46) ? "gif" : starts(0x25, 0x50) ? "pdf" : starts(0x50, 0x4b) ? "zip" : "bin";
  const url = URL.createObjectURL(new Blob([bytes]));
  el("a", { href: url, download: name || "decoded." + ext }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const openLink = url => { if (/^https?:\/\/[^/]/i.test(url)) window.open(url, "_blank", "noopener"); else say("That isn't a web address"); };

// ---- pages ----
// Every tool has an address of its own, such as #regex, so that it can be linked
// to and the back button works. shown says what a page does when it opens.
const links = [...document.querySelectorAll(".rail a[id]")], shown = {}, HOME = "decode";
let currentPage = HOME;
function page(name) {
  if (location.hash.slice(1).split("?")[0] !== name) history.pushState(null, "", "#" + name);
  openPage(name);
}
function openPage(name, query = "") {
  const mine = $("tab-" + name) || $("tab-" + HOME);
  currentPage = mine.id.slice(4);
  for (const t of document.querySelectorAll(".page")) t.hidden = t.id !== mine.dataset.page;
  for (const t of links) if (t === mine) t.setAttribute("aria-current", "page"); else t.removeAttribute("aria-current");
  document.title = currentPage === HOME ? TITLE : mine.textContent + " | DecryptOr";
  $("here").textContent = mine.textContent;
  menu(false);
  if (mine.dataset.tool) openTool(mine.dataset.tool, query);
  shown[currentPage]?.();
}
const TITLE = document.title;
const route = () => { const [name, query] = location.hash.slice(1).split("?"); openPage(name || HOME, query); };
addEventListener("popstate", route);
for (const a of links) a.onclick = e => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); page(a.id.slice(4)); scrollTo(0, 0); };

// On a phone the list of tools is behind a button.
function menu(open) { document.body.classList.toggle("open", open); $("menu").setAttribute("aria-expanded", open); }
$("menu").onclick = () => menu(!document.body.classList.contains("open"));
addEventListener("keydown", e => { if (e.key === "Escape" && document.body.classList.contains("open")) { menu(false); $("menu").focus(); } });

// ---- the ciphertext, which is never saved ----
const blank = () => ({ text: "", keys: "", word: "", result: null });
let current = blank();
const TITLES = { solved: "Solved", likely: "Likely", possible: "Possible", decoded: "Decoded", "not solved": "Not Solved", readable: "Already Readable", unknown: "Not Solved", recognised: "Recognised" };
const TONES = { solved: "good", likely: "good", readable: "good", possible: "warn", decoded: "warn", recognised: "warn" };
const tone = r => TONES[r.title] || "bad";

function reset() {
  stop(); current = blank();
  for (const f of ["text", "keys", "word"]) $(f).value = "";
  grow();
  drawResult(); Lamps.dark(); if (!coarse) $("text").focus();
}

function drawResult() {
  const r = current.result, box = $("result");
  $("to-chain").hidden = !(r && r.answers.length && r.answers[0].chain);
  box.scrollTop = 0;
  $("samples").hidden = !!r || !!running || !!current.text;
  box.hidden = !r;
  if (!r) return;
  const verdict = el("p", { className: "verdict" }, el("b", { className: tone(r), textContent: TITLES[r.title] }), el("span", { textContent: r.note && r.title !== "solved" ? r.note[0].toUpperCase() + r.note.slice(1) : "" }));
  if (r.known && r.known.Rows) {
    box.replaceChildren(verdict, el("dl", { className: "facts" }, ...r.known.Rows.flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", { textContent: v })])),
      r.known.Link ? el("button", { type: "button", className: "button", textContent: "Look Up the Book", onclick: () => openLink(r.known.Link) }) : "");
    return;
  }
  if (!r.answers.length) { box.replaceChildren(verdict, ...guessList(r.guesses), magicButton(() => new TextEncoder().encode(current.decoded || current.text))); return; }
  const best = r.answers[0], unsolved = tone(r) === "bad";
  const parts = [verdict];
  if (!unsolved) {
    const main = best.words || best.text, long = main.length > 160;
    parts.push(el("div", { className: "answer" + (long ? " long" : "") },
      best.image ? el("p", {}, el("img", { src: `data:${best.image};base64,${best.data}`, alt: "Decoded image" })) : el("p", { textContent: main }),
      best.data ? el("div", { className: "join" }, el("button", { className: "button", textContent: "Look Inside", onclick: () => lookInside(fromBase64(best.data), "decoded") }), el("button", { className: "button", textContent: "Save File", onclick: () => saveFile(best.data) }))
        : best.kind === "link" ? el("button", { className: "button", textContent: "Open Link", onclick: () => openLink(main.trim()) })
        : el("button", { className: "button", textContent: "Copy", onclick: () => copy(main, "Answer") })));
    if (best.words) parts.push(el("p", { className: "as-words", textContent: best.text }));
    if (best.name) parts.push(el("p", { className: "named" }, el("span", { textContent: "Cipher" }), el("b", { textContent: best.name })));
    if (best.steps.length) {
      const stat = (k, v) => el("div", {}, el("dt", { textContent: k }), el("dd", { textContent: v }));
      parts.push(el("dl", { className: "stats" }, stat("Layers", best.steps.length), stat("Score", best.score.toFixed(1)),
        stat("Characters", [...current.decoded || current.text].length.toLocaleString()), stat("Time", timing(r))));
      parts.push(el("h3", { textContent: "Steps" }), el("ol", { className: "trail" }, ...best.steps.map((s, i) => {
        const b = el("button", { type: "button", "aria-expanded": false }, el("i", { textContent: i + 1 }), el("b", { textContent: s.op }), el("code", { textContent: s.text }));
        b.onclick = () => b.setAttribute("aria-expanded", b.getAttribute("aria-expanded") !== "true");
        const li = el("li", {}, b);
        li.style.setProperty("--deep", i); li.style.setProperty("--all", best.steps.length);
        return li;
      })));
    }
  }
  if (unsolved) parts.push(...guessList(r.guesses));
  if (tone(r) !== "good") parts.push(magicButton(() => new TextEncoder().encode(current.decoded || current.text)));
  const others = unsolved || r.short ? r.answers.slice(unsolved ? 0 : 1) : r.answers.slice(1).filter(a => a.score > best.score - 12);
  if (others.length) parts.push(el("h3", { textContent: unsolved ? "Closest Guesses" : "Other Candidates" }),
    el("ul", { className: "others" }, ...others.map(a => el("li", {}, el("button", { type: "button", title: "Open as chain", onclick: () => toChain(a.chain) },
      el("span", { textContent: a.words || a.text }), el("span", { textContent: a.chain }))))));
  box.replaceChildren(...parts);
}

const timing = r => { const ms = r.ms ?? r.seconds * 1000; return ms < 0.1 ? Math.max(1, Math.round(ms * 1000)) + " µs" : ms < 10 ? ms.toFixed(1) + " ms" : ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(1) + " s"; };
function guessList(guesses) {
  if (!guesses || !guesses.length) return [];
  return [el("h3", { textContent: "Could Be" }), el("ul", { className: "guesses" }, ...guesses.map(g => {
    const bar = el("i"); bar.style.width = Math.max(1, g.share * 100) + "%";
    return el("li", {}, el("span", { textContent: g.name }), el("b", { textContent: Math.round(g.share * 100) + "%" }), bar);
  }))];
}

let running = null;
function stop() {
  if (!running) return;
  running.abort.abort(); clearInterval(running.clock); clearTimeout(running.search); running = null;
  $("go").textContent = "Decode"; $("go").classList.remove("busy"); say("");
}
async function run(extra = {}) {
  stop();
  const m = current;
  if (!m.text.trim()) { $("text").focus(); say("Paste a ciphertext first"); return; }
  const start = performance.now(), job = running = { abort: new AbortController(), stage: "" };
  const took = () => (performance.now() - start) / 1000;
  job.clock = setInterval(() => { if (took() > .4) say(`Trying ${job.stage}… ${Math.floor(took())} s`, true); }, 200);
  $("go").textContent = "Stop"; $("go").classList.add("busy"); $("samples").hidden = true;
  job.search = setTimeout(Lamps.search, 350);
  try {
    const res = await api("decode", { text: m.text, keys: m.keys.split(",").map(k => k.trim()).filter(Boolean), word: m.word.trim(), max: 26, ...extra }, job.abort.signal);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    for (let buffer = ""; ;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      for (let i; (i = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(i + 1)) {
        const x = JSON.parse(buffer.slice(0, i));
        if (x.stage) job.stage = x.stage;
        else if (x.error) throw new Error(x.error);
        else { m.result = { ...x, seconds: took() }; m.decoded = m.text; }
      }
    }
    if (running === job) stop();
    if (current === m) { drawResult(); const best = m.result.answers[0]; if (best && tone(m.result) !== "bad") Lamps.spell(best.words || best.text); else Lamps.dark(); if (coarse) $("result").scrollIntoView({ block: "start", behavior: "smooth" }); }
  } catch (e) {
    if (e.name === "AbortError") return;
    if (running === job) stop();
    Lamps.dark(); say(e.message || "Something went wrong");
  }
}

$("composer").onsubmit = e => { e.preventDefault(); if (running) { stop(); Lamps.dark(); say("Stopped"); } else run(); };
for (const f of ["text", "keys", "word"]) $(f).oninput = e => {
  current[f] = e.target.value;
  if (f === "text") { grow(); $("samples").hidden = !!current.text || !!current.result; if (e.data) Lamps.type(e.data); }
};
// The box is as high as the text, up to a point.
function grow() { const t = $("text"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight + 2, innerHeight * .4) + "px"; }
for (const b of document.querySelectorAll("#samples [data-text]")) b.onclick = () => decodeThis(b.dataset.text);
$("text").onkeydown = e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("composer").requestSubmit(); } };
$("text").onpaste = () => setTimeout(() => { if (current.text.trim()) run(); }); // no need to press anything
$("reset").onclick = reset;
$("to-chain").onclick = () => toChain(current.result.answers[0].chain);

// ---- brute force ----
$("brute").onclick = () => { if (!current.text.trim()) { $("text").focus(); say("Paste a ciphertext first"); return; } $("crack").showModal(); };
$("crack").onclose = () => {
  if ($("crack").returnValue !== "go") return;
  const ciphers = [...document.querySelectorAll("#family input:checked")].map(i => i.value);
  run({ crack: true, ciphers, length: +$("length").value || 0, max: +$("max").value || 40, pattern: $("pattern").value.trim(), alphabet: $("alphabet").value.trim(), deep: $("deep").checked });
};

// ---- keys and files ----
const isText = bytes => { try { const t = new TextDecoder("utf-8", { fatal: true }).decode(bytes); return t.includes("\0") ? null : t; } catch { return null; } };
const accepts = {}; // what a page does with a file: accepts[page](file, bytes, text or null)

// pageFor says where a file belongs, by what is in it and not by its name.
function pageFor(f, bytes, text) {
  if (pictureType(bytes) || /^image\//.test(f.type)) return "image";
  if (soundType(bytes) || /^audio\//.test(f.type) || /\.midi?$/i.test(f.name)) return "sound";
  return text == null ? "image" : "decode"; // Image also says what is in files that aren't pictures
}
async function takeFile(f) {
  if (f.size > 64e6) { say("That file is too big"); return; }
  const bytes = new Uint8Array(await f.arrayBuffer()), text = isText(bytes);
  if (currentPage === "chain") return accepts.chain(f, bytes, text);
  if (currentPage === "regex" && text != null) return ownText(text);
  const to = pageFor(f, bytes, text);
  if (to === "decode") return decodeThis(text);
  page(to); return accepts[to](f, bytes, text);
}

// Anything can be dropped anywhere, unless it is text for the box it is over.
const carries = (e, type) => [...e.dataTransfer?.types || []].includes(type), typing = e => e.target.closest?.("textarea, input");
const taken = e => carries(e, "Files") || carries(e, "text/plain") && !typing(e);
const lightUp = on => { $("drop").hidden = !on; };
let leaving;
addEventListener("dragover", e => {
  if (!taken(e)) return;
  e.preventDefault(); clearTimeout(leaving);
  if (carries(e, "Files")) lightUp(true);
});
addEventListener("dragleave", () => { clearTimeout(leaving); leaving = setTimeout(lightUp, 80, false); });
addEventListener("drop", e => {
  lightUp(false);
  if (!taken(e)) return;
  e.preventDefault();
  const files = [...e.dataTransfer.files];
  if (files.length) { takeFile(files[0]); if (files.length > 1) say("Opened the first of them. Drop files one at a time"); return; }
  const text = e.dataTransfer.getData("text/plain");
  if (text.trim()) decodeThis(text);
});
addEventListener("paste", e => { // pictures and files can be pasted anywhere, and text where nothing else wants it
  const f = [...e.clipboardData.items].find(i => i.kind === "file")?.getAsFile(), text = e.clipboardData.getData("text/plain");
  if (f) { e.preventDefault(); takeFile(f); } else if (!typing(e) && text.trim()) { e.preventDefault(); decodeThis(text); }
});
$("open-any").onclick = () => pickFile("", takeFile);

// ---- start ----
let info = { groups: [], aliases: {} };
addEventListener("DOMContentLoaded", async () => {
  lamps(); drawResult(); route();
  if (coarse) $("text").placeholder = "Or open a picture, a recording or any other file";
  if (/\.github\.io$/.test(location.hostname)) { // the repository has the same name as the site
    const a = $("source"); a.href = `https://github.com/${location.hostname.split(".")[0]}/${location.pathname.split("/")[1] || location.hostname}`; a.hidden = false;
  }
  try { info = await (await api("info")).json(); }
  catch (e) { say(e.message || "The engine didn't load. Reload the page.", true); return; }
  $("family").replaceChildren(...info.family.map(n => el("label", {}, el("input", { type: "checkbox", value: n, checked: true }), el("span", { textContent: n === "vigenere" ? "Vigenère" : n.replace(/-/g, " ").replace(/\b./g, c => c.toUpperCase()) }))));
  startChain();
});
