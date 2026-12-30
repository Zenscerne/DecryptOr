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
// Every tool has an address of its own, such as #sudoku-solver, so that it can be
// linked to and the back button works. Some share a page: tab says which button in
// the bar they belong to. shown says what a page does when it opens.
const PLACES = {
  decode: { page: "decode" }, image: { page: "image-page" }, sound: { page: "sound-page" }, solvers: { page: "solvers-page" }, links: { page: "links-page" },
  regex: { page: "words-page" }, pattern: { page: "words-page", tab: "regex", title: "Nutrimatic" }, anagram: { page: "words-page", tab: "regex", title: "Anagram" },
}, OLD = { chain: "decode", nutrimatic: "pattern", "link-identifier": "links", "profile-lookup": "links" }; // addresses that have moved
const links = [...document.querySelectorAll(".rail a[id^=tab-]")], shown = {}, HOME = "decode";
let currentPage = HOME;
function page(name) {
  if (location.hash.slice(1).split("?")[0] !== name) history.pushState(null, "", "#" + name);
  openPage(name);
}
function openPage(name, query = "") {
  name = OLD[name] || name;
  if (!PLACES[name]) name = HOME;
  const place = PLACES[name], tab = $("tab-" + (place.tab || name));
  currentPage = name;
  for (const t of document.querySelectorAll(".page")) t.hidden = t.id !== place.page;
  for (const t of links) if (t === tab) t.setAttribute("aria-current", "page"); else t.removeAttribute("aria-current");
  document.title = name === HOME ? TITLE : (place.title || tab.textContent) + " | DecryptOr";
  $("here").textContent = place.title || tab.textContent;
  menu(false);
  if (place.tool) openTool(name, query);
  shown[name]?.();
}
const TITLE = document.title;
const route = () => { const [name, query] = location.hash.slice(1).split("?"); openPage(name || HOME, query); };
addEventListener("popstate", route);
const goes = a => { a.onclick = e => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); page(a.hash.slice(1)); scrollTo(0, 0); }; return a; };
links.forEach(goes);

// On a phone the list of tools is behind a button.
function menu(open) { document.body.classList.toggle("open", open); $("menu").setAttribute("aria-expanded", open); }
$("menu").onclick = () => menu(!document.body.classList.contains("open"));
addEventListener("keydown", e => { if (e.key === "Escape" && document.body.classList.contains("open")) { menu(false); $("menu").focus(); } });

// ---- the ciphertext, which is never saved ----
// The steps are filled in by the answer. Once they are changed by hand, the page
// shows what they give instead, until Decode is pressed again.
const blank = () => ({ text: "", keys: "", word: "", result: null });
let current = blank(), hand = false;
const TITLES = { solved: "Solved", likely: "Likely", possible: "Possible", decoded: "Decoded", "not solved": "Not Solved", readable: "Already Readable", unknown: "Not Solved", recognised: "Recognised" };
const TONES = { solved: "good", likely: "good", readable: "good", possible: "warn", decoded: "warn", recognised: "warn" };
const tone = r => TONES[r.title] || "bad";

function reset() {
  stop(); current = blank(); steps = []; output = null; hand = stepsOpen = false;
  for (const f of ["keys", "word"]) $(f).value = "";
  options(false); setInput(""); drawSteps(); drawResult(); Lamps.dark(); if (!coarse) $("text").focus();
}

const note = text => text ? text[0].toUpperCase() + text.slice(1) : "";
const verdictLine = (className, title, text) => el("p", { className: "verdict" }, el("b", { className, textContent: title }), el("span", { textContent: text }));
const answerBox = (shows, ...buttons) => el("div", { className: "answer" + (typeof shows === "string" && shows.length > 160 ? " long" : "") }, typeof shows === "string" ? el("p", { textContent: shows }) : shows, el("div", { className: "join" }, ...buttons));
const press = (textContent, onclick) => el("button", { type: "button", className: "button", textContent, onclick });

// drawEmpty looks after what is there before an answer is: it says what to do next.
function drawEmpty() {
  const ready = !!current.text.trim() || !!inputFile, busy = steps.length > 0 || !!running;
  $("tell").textContent = running ? "Looking for the answer" : !ready ? steps.length ? "Paste a ciphertext for the steps to work on" : "The answer shows up here" : hand ? "See the steps below" : coarse ? "Now press Decode" : "Now press Decode, or Enter";
  $("samples").hidden = ready || busy;
  $("reset").hidden = !ready && !busy && !current.keys && !current.word;
}
// The answer and the lamps share a plate.
function showResult(on) { $("result").hidden = !on; $("empty").hidden = on; $("out").classList.toggle("answered", on); }
function options(open) { $("options").hidden = !open; $("hints").setAttribute("aria-expanded", open); }
$("hints").onclick = () => options($("options").hidden);

function drawResult() {
  const r = current.result, box = $("result"), more = $("more");
  drawEmpty();
  if (hand) { more.hidden = true; return drawOutput(); }
  showResult(!!r); more.hidden = !r;
  if (!r) return;
  const verdict = verdictLine(tone(r), TITLES[r.title], r.title === "solved" ? "" : note(r.note));
  if (r.known && r.known.Rows) {
    box.replaceChildren(verdict, el("dl", { className: "facts" }, ...r.known.Rows.flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", { textContent: v })])),
      r.known.Link ? press("Look Up the Book", () => openLink(r.known.Link)) : "");
    more.hidden = true; return;
  }
  if (r.known?.Name === "Spammimic") { box.replaceChildren(verdict, el("div", { className: "join" }, press("Decode on spammimic.com", () => spammimic("decode", current.text)))); more.hidden = true; return; }
  const best = r.answers[0], unsolved = !best || tone(r) === "bad", parts = [verdict], extra = [];
  if (!unsolved) {
    const main = best.words || best.text;
    parts.push(best.image ? answerBox(el("img", { src: `data:${best.image};base64,${best.data}`, alt: "Decoded image" }), press("Look Inside", () => lookInside(fromBase64(best.data), "decoded")), press("Save File", () => saveFile(best.data)))
      : best.data ? answerBox(main, press("Look Inside", () => lookInside(fromBase64(best.data), "decoded")), press("Save File", () => saveFile(best.data)))
      : answerBox(main, best.kind === "link" ? press("Open Link", () => openLink(main.trim())) : press("Copy", () => copy(main, "Answer"))));
    if (best.words) parts.push(el("p", { className: "as-words", textContent: best.text }));
    if (best.steps.length) {
      const stat = (k, v) => el("div", {}, el("dt", { textContent: k }), el("dd", { textContent: v }));
      parts.push(el("dl", { className: "stats" }, best.name && stat("Cipher", best.name), stat("Score", best.score.toFixed(1)), stat("Time", timing(r))));
    }
  } else {
    parts.push(el("div", { className: "join next" }, press("Add a Key or a Word", () => { options(true); $("keys").focus(); }), press("Brute Force Vigenère", () => $("brute").click())));
    extra.push(...guessList(r.guesses));
  }
  const others = unsolved || r.short ? r.answers.slice(unsolved ? 0 : 1) : r.answers.slice(1).filter(a => a.score > best.score - 12);
  if (others.length) extra.push(el("h2", { textContent: unsolved ? "Closest Guesses" : "Other Candidates" }),
    el("ul", { className: "others" }, ...others.map(a => el("li", {}, el("button", { type: "button", title: "Use these steps", onclick: () => { steps = parse(a.chain); edited(); scrollTo({ top: 0, behavior: "smooth" }); } },
      el("span", { textContent: a.words || a.text }), el("span", { textContent: a.chain }))))));
  box.replaceChildren(...parts); more.replaceChildren(...extra); more.hidden = !extra.length;
}

// drawOutput shows what steps made by hand give.
function drawOutput() {
  const box = $("result"), o = output;
  showResult(!!o);
  if (!o) return;
  const text = isText(o.bytes), type = !o.html && pictureType(o.bytes), back = current.result?.answers[0];
  let shows = text ?? snippet(o.bytes.subarray(0, 2000));
  if (type) { shows = el("img", { alt: "The output, a picture", src: URL.createObjectURL(new Blob([o.bytes], { type })) }); shows.onload = () => URL.revokeObjectURL(shows.src); }
  else if (o.html) { // drawn in a frame that can't reach anything here
    shows = el("iframe", { title: "Output", src: "viewer.html" });
    shows.setAttribute("sandbox", "allow-scripts"); shows.onload = () => shows.contentWindow.postMessage(o.html, "*");
  }
  box.replaceChildren(verdictLine("plain", "Output", text == null ? size(o.bytes.length) : ""), answerBox(shows, text == null ? press("Save File", () => saveFile(o.bytes)) : press("Copy", () => copy(text, "Output")), press("Use as Input", useOutput)),
    back && tone(current.result) !== "bad" ? el("button", { type: "button", className: "link", textContent: "Back to the answer", onclick: () => { adopt(); drawResult(); } }) : "");
}
// adopt fills in the steps of the answer.
function adopt() { const r = current.result, best = r?.answers[0]; hand = false; steps = best && tone(r) !== "bad" ? parse(best.chain) : []; drawSteps(); }

// spammimic hands a text to spammimic.com in a new tab. How it hides text is not
// public, and it only wants people to use it, so this waits for a button.
function spammimic(way, text) {
  const f = el("form", { method: "post", action: `https://www.spammimic.com/${way}.cgi`, target: "_blank", hidden: true }, el("input", { name: way === "decode" ? "cyphertext" : "plaintext", value: text.replace(/\s+/g, " ").trim() }));
  f.setAttribute("rel", "noopener noreferrer"); document.body.append(f); f.submit(); f.remove();
}

const timing = r => { const ms = r.ms ?? r.seconds * 1000; return ms < 0.1 ? Math.max(1, Math.round(ms * 1000)) + " µs" : ms < 10 ? ms.toFixed(1) + " ms" : ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(1) + " s"; };
function guessList(guesses) {
  if (!guesses || !guesses.length) return [];
  return [el("h2", { textContent: "Could Be" }), el("ul", { className: "guesses" }, ...guesses.map(g => {
    const bar = el("i"); bar.style.width = Math.max(1, g.share * 100) + "%";
    return el("li", {}, el("span", { textContent: g.name }), el("b", { textContent: Math.round(g.share * 100) + "%" }), bar);
  }))];
}

let running = null;
function stop() {
  if (!running) return;
  running.abort.abort(); clearInterval(running.clock); clearTimeout(running.search); running = null;
  $("go").textContent = "Decode"; $("go").classList.remove("busy"); say(""); drawEmpty();
}
async function run(extra = {}) {
  stop();
  const m = current;
  if (inputFile) { cast(inputBytes()); return; } // Magic knows more about files
  if (!m.text.trim()) { $("text").focus(); say("Paste a ciphertext first"); return; }
  const start = performance.now(), job = running = { abort: new AbortController(), stage: "" };
  const took = () => (performance.now() - start) / 1000;
  job.clock = setInterval(() => { if (took() > .4) say(`Trying ${job.stage}… ${Math.floor(took())} s`, true); }, 200);
  $("go").textContent = "Stop"; $("go").classList.add("busy"); hand = false; drawEmpty();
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
    if (current === m) { adopt(); drawResult(); const best = m.result.answers[0]; if (best && tone(m.result) !== "bad") Lamps.spell(best.words || best.text); else Lamps.dark(); if (coarse) $("out").scrollIntoView({ block: "start", behavior: "smooth" }); }
  } catch (e) {
    if (e.name === "AbortError") return;
    if (running === job) stop();
    Lamps.dark(); say(e.message || "Something went wrong");
  }
}

$("composer").onsubmit = e => { e.preventDefault(); if (running) { stop(); Lamps.dark(); say("Stopped"); } else run(); };
for (const f of ["text", "keys", "word"]) $(f).oninput = e => {
  current[f] = e.target.value;
  if (f !== "text") return drawEmpty();
  grow(); if (e.data) Lamps.type(e.data);
  if (hand) return bake();
  if (current.result) { current.result = null; steps = []; drawSteps(); Lamps.dark(); } // it was about another text
  drawResult();
};
// The box is as high as the text, up to a point.
function grow() { const t = $("text"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight + 2, innerHeight * .4) + "px"; }
for (const b of document.querySelectorAll("#samples [data-text]")) b.onclick = () => decodeThis(b.dataset.text);
$("text").onkeydown = e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("composer").requestSubmit(); } };
$("text").onpaste = () => setTimeout(() => { if (!hand && current.text.trim()) run(); }); // no need to press anything
$("reset").onclick = reset;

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
  if (PLACES[currentPage].page === "words-page" && text != null) return ownText(text);
  const to = pageFor(f, bytes, text);
  if (to === "decode") return hand && currentPage === "decode" ? (setInput(text), bake()) : decodeThis(text);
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
  if (coarse) { $("text").placeholder = "Paste a ciphertext here, or open a picture, a recording or any other file"; for (const h of document.querySelectorAll(".intro h2")) h.textContent = h.textContent.replace(/Drop (.*) here/, "Open $1"); }
  if (/\.github\.io$/.test(location.hostname)) { // the repository has the same name as the site
    const a = $("source"); a.href = `https://github.com/${location.hostname.split(".")[0]}/${location.pathname.split("/")[1] || location.hostname}`; a.hidden = false;
  }
  try { info = await (await api("info")).json(); }
  catch (e) { say(e.message || "The engine didn't load. Reload the page.", true); return; }
  $("family").replaceChildren(...info.family.map(n => el("label", {}, el("input", { type: "checkbox", value: n, checked: true }), el("span", { textContent: n === "vigenere" ? "Vigenère" : n.replace(/-/g, " ").replace(/\b./g, c => c.toUpperCase()) }))));
  startChain();
});
