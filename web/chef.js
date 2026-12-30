"use strict";
// ---- CyberChef's operations, run by its own engine in the background ----
function newChef(quiet) {
  const tell = quiet ? () => {} : say;
  let worker, ready, list, next = 0, last = Promise.resolve();
  const waiting = new Map();
  function start() {
    worker = new Worker(at("chef/ChefWorker.js"));
    ready = new Promise((yes, no) => {
      worker.onerror = e => { e.preventDefault(); no(new Error("CyberChef's engine could not start")); };
      worker.onmessage = ({ data: { action, data } }) => {
        if (action === "workerLoaded") { worker.postMessage({ action: "docURL", data: new URL("chef", document.baseURI).href }); yes(); }
        else if (action === "bakeComplete" || action === "bakeError") { const w = waiting.get(data.id); waiting.delete(data.id); if (/^(Loading|Spinning|Status)/.test($("status").textContent)) tell(""); w?.(action === "bakeError" ? { error: { displayStr: data.error }, progress: 0 } : data); }
        else if (action === "statusMessage" && /^(Loading|Spinning|Status)/.test(data.message)) tell(data.message, true);
      };
    });
  }
  async function send(bytes, recipe, options) {
    if (!worker) start();
    const slow = setTimeout(() => tell("Loading CyberChef…", true), 500);
    try { await ready; } finally { if (slow) { clearTimeout(slow); tell(""); } }
    return new Promise(yes => {
      const id = ++next, input = bytes.slice().buffer;
      waiting.set(id, yes);
      worker.postMessage({ action: "bake", data: { id, input, recipeConfig: recipe.map(s => ({ op: s.name, args: s.args })), options: { ...options } } }, [input]);
    });
  }
  return {
    ops: {}, groups: [],
    load: () => list ||= fetch(at("chef/ops.json")).then(r => r.json()).then(r => { Chef.ops = r.ops; Chef.groups = r.groups; for (const n in r.ops) Chef.lower[n.toLowerCase()] = n; }),
    lower: {},
    warm: () => { if (!worker) start(); },
    // stop gives up on whatever is running, which only a fresh worker can do.
    stop() { if (waiting.size) { worker.terminate(); worker = null; for (const w of waiting.values()) w(null); waiting.clear(); } },
    // bake resolves to null when it was stopped.
    bake: (bytes, recipe, options) => last = last.catch(() => {}).then(() => send(bytes, recipe, options)),
  };
}
const Chef = newChef(), Reader = newChef(true); // the second reads letters in pictures, so that nothing else has to wait for it

// What an argument starts out as, and an operation with its usual settings.
function usual(a) {
  const first = () => { const i = a.defaultIndex ?? a.value.findIndex(v => !/^\[/.test(v.name ?? v)); return a.value[Math.max(0, i)]; };
  switch (a.type) {
    case "option": return first();
    case "populateOption": case "populateMultiOption": case "argSelector": return first().name;
    case "editableOption": case "editableOptionShort": return first().value;
    case "toggleString": return { option: a.toggleValues[0], string: a.value ?? "" };
    case "label": return "";
  }
  return a.value ?? "";
}
const chefStep = (name, args = []) => ({ chef: true, name, args: Chef.ops[name].args.map((a, i) => args[i] === undefined ? usual(a) : args[i]) });

// A step is written the way CyberChef writes it, so recipes work in both.
const chefLine = s => s.name.replace(/ /g, "_") + "(" + JSON.stringify(s.args).slice(1, -1).replace(/'/g, "\\'").replace(/"((?:[^"\\]|\\.)*)"/g, "'$1'").replace(/\\"/g, '"') + (s.off ? "/disabled" : "") + ")";

// readCall reads an operation such as From_Hex('Auto') at the start of a text,
// giving the step and how much was read, or null when it isn't one.
function readCall(text) {
  const m = /^\s*([^('>|\n]+)\(/.exec(text);
  const name = m && Chef.lower[m[1].trim().replace(/_/g, " ").toLowerCase()];
  if (!name) return null;
  let json = "", i = m[0].length, off = false;
  for (; i < text.length && text[i] !== ")"; i++) {
    if (text[i] === "/" && /^\/(disabled|breakpoint)/.test(text.slice(i))) { off ||= text.startsWith("/disabled", i); while (i + 1 < text.length && !"/)".includes(text[i + 1])) i++; continue; }
    if (text[i] !== "'" && text[i] !== '"') { json += text[i]; continue; }
    const q = text[i]; json += '"';
    for (i++; i < text.length && text[i] !== q; i++) {
      if (text[i] === "\\" && i + 1 < text.length) { i++; json += text[i] === "'" ? "'" : "\\" + text[i]; } else json += text[i] === '"' ? '\\"' : text[i] === "\n" ? "\\n" : text[i];
    }
    json += '"';
  }
  try { const s = chefStep(name, JSON.parse("[" + json + "]")); if (off) s.off = true; return [s, i + 1]; } catch { return null; }
}

// ---- Magic ----
const languages = new Intl.DisplayNames("en", { type: "language" });
let spellData = null, spellAfter = false; // whether it looks at what the steps give, or at the input
async function cast(bytes, after) {
  if (bytes) { spellData = bytes; spellAfter = after; }
  if (!spellData?.length) { say("There is nothing to look at yet"); return; }
  const box = $("spells"), crib = $("magic-crib").value.trim();
  if (!$("spell").open) $("spell").showModal();
  box.replaceChildren(el("p", { className: "hint", textContent: "Looking…" }));
  Chef.stop();
  await Chef.load();
  const r = await Chef.bake(spellData, [chefStep("Magic", [3, $("magic-deep").checked, false, crib.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")])], {});
  if (!r) return;
  const found = r.error ? [] : r.dish.value;
  const text = o => { const t = o.data ?? ""; return typeof t === "string" ? t : new TextDecoder("latin1").decode(t); };
  box.replaceChildren(...found.length ? found.slice(0, 40).map(o => el("button", { type: "button", onclick: () => { $("spell").close(); useSpell(o.recipe); } },
    el("b", { textContent: o.recipe.length ? o.recipe.map(s => s.op).join(" > ") : "As it is" }), el("code", { textContent: text(o).slice(0, 200).replace(/\s+/g, " ") }),
    el("span", { textContent: [o.fileType && o.fileType.name, o.languageScores?.[0]?.probability > 0 && "maybe " + (languages.of(o.languageScores[0].lang) || o.languageScores[0].lang), o.isUTF8 && "text", `entropy ${o.entropy.toFixed(1)}`].filter(Boolean).join(", ") })))
    : [el("p", { className: "hint", textContent: "Magic found nothing." })]);
}
function useSpell(recipe) {
  const more = recipe.map(s => chefStep(s.op, s.args));
  if (spellAfter) steps.push(...more); else steps = more;
  edited();
}
$("magic-go").onclick = () => cast();
