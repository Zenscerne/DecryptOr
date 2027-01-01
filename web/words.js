"use strict";
// ---- word tools: patterns, regular expressions and anagrams ----
// The words are downloaded the first time that one of these pages is opened.
let wordsReady, wordsLoaded = false, wordList = "common";
try { if (localStorage.getItem("words") === "full") wordList = "full"; } catch {}
const LANGUAGES = [["english", "English"], ["obscure", "English + obscure words"], ["german", "Deutsch (German)"], ["spanish", "Español (Spanish)"], ["esperanto", "Esperanto"], ["french", "Français (French)"],
  ["italian", "Italiano (Italian)"], ["latin", "Latin"], ["dutch", "Nederlands (Dutch)"], ["portuguese", "Português (Portuguese)"], ["swedish", "Svenska (Swedish)"], ["names", "Names only"]];
$("a-language").replaceChildren(...LANGUAGES.map(([value, textContent]) => el("option", { value, textContent })));
// The commonest phrases come first, and the whole list follows when they are ready.
let waiting = 0;
const bars = document.querySelectorAll(".loading"), showBars = () => { for (const b of bars) b.hidden = wordsLoaded || !waiting; };
function getWords() {
  return wordsReady ||= (async () => {
    const show = (got, done) => { for (const b of bars) { b.firstChild.textContent = got < 1 ? "Downloading the whole word list" : "Unpacking the whole word list"; b.lastChild.value = got * .5 + done * .5; } };
    show(0, 0);
    await Engine.loadQuick().catch(() => {});
    await Engine.loadWords(wordList, show);
    wordsLoaded = true; showBars();
  })().catch(e => { wordsReady = null; throw e; });
}
const warmWords = () => getWords().catch(() => {});
// Whoever stays on another page for a moment finds the first words ready here.
const spare = () => { if (!coarse && !navigator.connection?.saveData) setTimeout(() => Engine.loadQuick().catch(() => {}), 2500); };
// The three kinds of search share a page.
const modes = document.querySelectorAll(".modes button");
for (const name of ["pattern", "regex", "anagram"]) shown[name] = () => {
  for (const e of document.querySelectorAll("#words-page > [data-mode]")) e.hidden = e.dataset.mode !== name;
  for (const b of modes) b.setAttribute("aria-pressed", b.dataset.mode === name);
  warmWords(); if (!coarse) $(name + "-text").focus();
};
for (const b of modes) b.onclick = () => page(b.dataset.mode);
$("tab-regex").addEventListener("pointerenter", warmWords);
for (const box of document.querySelectorAll("[name=list]")) {
  box.checked = box.value === wordList;
  box.onchange = () => {
    if (!box.checked) return;
    wordList = box.value; wordsReady = null; wordsLoaded = false;
    try { localStorage.setItem("words", wordList); } catch {}
    patterns.stop(); patterns.hint(); warmWords().then(() => { if (wordsLoaded && patterns.asked) patterns.run(); });
  };
}

const CHUNK = 600; // long lists are drawn as they are scrolled to

// A finder is one page: a form, a list of results and the line under it.
function finder(name, { ask, draw, summary, hint, text = x => x }) {
  const box = $(name + "-found"), form = $(name + "-form"), button = form.querySelector(".main"), label = button.textContent;
  const f = { asked: false, items: [], job: null, max: 100 };
  const say2 = t => $(name + "-count").textContent = t;
  f.hint = () => { if (!f.asked) box.replaceChildren(el("p", { className: "hint", textContent: hint() })); };
  let list, drawn = 0;
  const more = () => {
    const next = f.items.slice(drawn, drawn + CHUNK);
    list.append(...next.map((x, i) => draw(x, drawn + i, f.items[drawn + i - 1])).flat());
    drawn += next.length;
  };
  box.onscroll = () => { if (drawn < f.items.length && box.scrollTop + box.clientHeight > box.scrollHeight - 400) more(); };
  f.stop = () => { if (!f.job) return; f.job.abort(); f.job = null; button.textContent = label; button.classList.remove("busy"); };
  f.run = async (max = 100) => {
    f.stop();
    const q = ask(); f.last = JSON.stringify(q); if (!q) { form.querySelector("input").focus(); return; }
    const job = f.job = new AbortController(), keep = max > f.max && f.items.length;
    f.max = max; f.asked = true;
    const slow = setTimeout(() => { if (f.job === job) { button.textContent = "Stop"; button.classList.add("busy"); if (!drew) say2("Searching…"); } }, 250);
    let drew = false;
    const draws = (r, note) => {
      const at = keep || drew ? box.scrollTop : 0;
      drew = true;
      f.items = r.matches || r.spans || r.lines; drawn = 0;
      list = el("ol", { className: "matches " + name });
      box.replaceChildren(f.items.length ? list : el("p", { className: "hint", textContent: r.cut ? "Nothing found before the time ran out. Try a tighter pattern." : "Nothing fits." }));
      if (f.items.length) do more(); while (at && drawn < f.items.length && box.scrollHeight < at + box.clientHeight + 400);
      box.scrollTop = at;
      say2(note || summary(r, f.items.length, max));
      if ($(name + "-more")) $(name + "-more").hidden = !r.more || !!note;
      $(name + "-copy").hidden = !f.items.length;
    };
    const search = async (extra, lane) => (await api(name, { max, ...q, ...extra }, job.signal, lane)).json();
    try {
      if (q.where === "text") { const r = await search({}, "quick"); if (f.job === job) draws(r); return; }
      if (!wordsLoaded) {
        await Engine.loadQuick(name === "anagram");
        if (f.job !== job) return;
        const r = await search({ quick: true }, "quick"), n = (r.matches || r.lines).length;
        if (f.job !== job) return;
        // The commonest phrases are all there, so a full list of them is what the whole list would give.
        if (r.more && !r.cut && name !== "anagram") { draws(r); return; }
        if (n) draws(r, `${n.toLocaleString()} so far, looking through the rest…`); else say2("Nothing common fits, looking through the rest…");
        waiting++; showBars();
        try { await getWords(); } finally { waiting--; showBars(); }
        if (f.job !== job) return;
      }
      const r = await search();
      if (f.job === job) draws(r);
    } catch (e) {
      if (e.name === "AbortError") { if (f.job === job || !f.job) say2("Stopped"); return; }
      f.items = []; say2("");
      box.replaceChildren(el("p", { className: "hint bad", textContent: e.message ? e.message[0].toUpperCase() + e.message.slice(1) : "Something went wrong" }));
      for (const b of ["-more", "-copy"]) if ($(name + b)) $(name + b).hidden = true;
    } finally { clearTimeout(slow); if (f.job === job) f.stop(); }
  };
  form.onsubmit = e => { e.preventDefault(); if (f.job && f.last === JSON.stringify(ask())) f.stop(); else f.run(); };
  if ($(name + "-more")) $(name + "-more").onclick = () => f.run(f.max * 5);
  $(name + "-copy").onclick = () => copy(f.items.map(text).join("\n"), f.items.length === 1 ? "Result" : f.items.length.toLocaleString() + " results");
  return f;
}

const ms = r => timing({ ms: r.ms });
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const pick = (text, className) => el("button", { type: "button", className, title: "Copy", textContent: text, onclick: () => copy(text, "Result") });
// Known phrases come first; phrases joined from several are set apart.
const drawMatch = (m, i, before) => [
  m.parts > 1 && (!before || before.parts === 1) && el("li", { className: "divide", textContent: "Joined From Separate Phrases" }),
  el("li", {}, pick(m.text, m.parts > 1 ? "quiet" : ""))].filter(Boolean);
const matchSummary = (r, n) => `${r.more ? "First " : ""}${plural(n, "result", "results")} in ${ms(r)}${r.cut ? ", stopped early" : ""}`;

const patterns = finder("pattern", {
  ask: () => { const pattern = $("pattern-text").value; if (!pattern.trim()) { say("Type a pattern first"); return null; } return { pattern }; },
  draw: drawMatch, text: m => m.text, summary: matchSummary,
  hint: () => `Searches ${wordList === "full" ? "22.8" : "6"} million words and phrases from Wikipedia and other lists. The most common come first.`,
});

const where = () => document.querySelector("[name=where]:checked").value;
const regexes = finder("regex", {
  ask: () => {
    const pattern = $("regex-text").value;
    if (!pattern) { say("Type an expression first"); return null; }
    if (where() === "text" && !$("own-text").value) { say("Paste your text first"); return null; }
    return { pattern, where: where(), text: where() === "text" ? $("own-text").value : "", ignoreSpaces: $("spaces").checked };
  },
  draw: (m, i, before) => m.start === undefined ? drawMatch(m, i, before) : el("li", {}, el("button", { type: "button", title: "Copy", onclick: () => copy(m.text, "Match") },
    el("i", { textContent: m.start + 1 }), el("b", { textContent: m.text || "(empty)" }), m.groups && el("span", { textContent: m.groups.join("  ·  ") }))),
  text: m => m.text,
  summary: (r, n) => r.spans ? `${r.more ? "First " : ""}${plural(n, "match", "matches")} in ${ms(r)}` : matchSummary(r, n),
  hint: () => "Finds every word and phrase that matches, or every match in your own text. Backreferences and lookaheads work.",
});
for (const i of document.querySelectorAll("[name=where]")) i.onchange = () => {
  const own = where() === "text";
  $("own").hidden = !own; $("spaces-row").hidden = own;
  $("regex-found").classList.toggle("inside", own);
  if (own && !$("own-text").value) $("own-text").focus(); else if ($("regex-text").value) regexes.run();
};
$("spaces").onchange = () => { if ($("regex-text").value) regexes.run(); };
function ownText(t) {
  page("regex");
  document.querySelector("[name=where][value=text]").checked = true;
  $("own-text").value = t; $("own").hidden = false; $("spaces-row").hidden = true;
  if ($("regex-text").value) regexes.run();
}

for (const s of document.querySelectorAll("select.count")) s.append(el("option", { value: 0, textContent: "Any" }), ...Array.from({ length: 20 }, (_, i) => el("option", { value: i + 1, textContent: i + 1 })));
const anagrams = finder("anagram", {
  ask: () => {
    const text = $("anagram-text").value;
    if (!text.trim()) { say("Type a word or phrase first"); return null; }
    return {
      text, max: +$("a-max").value, language: $("a-language").value, maxWords: +$("a-words").value, include: $("a-include").value, exclude: $("a-exclude").value,
      min: +$("a-min").value, longest: +$("a-longest").value, repeat: $("a-repeat").checked, candidates: $("a-candidates").checked, alphabet: $("a-order").value === "az", case: $("a-case").value,
    };
  },
  draw: (t, i) => el("li", {}, $("a-numbers").checked && el("i", { textContent: i + 1 + "." }), pick(t)),
  summary: (r, n) => {
    if ($("a-candidates").checked) return `${plural(n, "candidate word", "candidate words")} in ${ms(r)}`;
    return (r.count ? `${plural(r.count, "anagram", "anagrams")} in ${ms(r)}` : `First ${plural(n, "anagram", "anagrams")} in ${ms(r)}`) + (r.cut ? ", stopped early" : "");
  },
  hint: () => "Rearranges the letters of a word or phrase into other words. Anagrams with the fewest words come first.",
});
$("anagram-options").onchange = () => { if ($("anagram-text").value.trim() && anagrams.asked) anagrams.run(); };
$("a-include").onkeydown = $("a-exclude").onkeydown = e => { if (e.key === "Enter") e.target.blur(); };
const finders = [patterns, regexes, anagrams];
for (const f of finders) f.hint();

// ---- side lists ----
const SYMBOLS = [["a", "The letter a"], ["A", "Any letter"], ["C", "Any consonant"], ["V", "Any vowel"], ["_", "Letter or digit"], ["#", "Any digit"], [".", "Anything"], ["-", "Optional space"],
  ["[abc]", "One of these"], ["(ab|cd)", "Either of these"], ["<abc>", "In any order"], ["a&b", "Both must fit"], ["\"…\"", "No extra spaces"], ["a? a* a+", "Optional, any number, at least one"], ["a{2,5}", "2 to 5 times"]];
$("symbols").append(...SYMBOLS.flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", { textContent: v })]));
const examples = (id, input, f, list) => $(id).append(...list.map(([p, what]) => el("button", { type: "button", onclick: () => { $(input).value = p; f.run(); } }, el("code", { textContent: p }), el("span", { textContent: what }))));
examples("pattern-examples", "pattern-text", patterns, [["<dormitory>", "Anagram"], ["m_nk_y", "Missing letters"], ["\"C*aC*eC*iC*oC*uC*yC*\"", "Vowels in order"], ["867-####", "Phone number"], ["\"_{5} _{3} _{5}\"&b_*", "Phrase lengths 5 3 5"], ["<(the)(ret)(urn)(oft)>", "Rearranged chunks"]]);
examples("regex-examples", "regex-text", regexes, [["^(.)(.)(.).?\\3\\2\\1$", "Palindromes of 6 or 7"], ["(.)\\1.*(.)\\2.*(.)\\3", "Three double letters"], ["^[qwertyuiop]{9,}$", "Top row of the keyboard"], ["^(?!.*(.).*\\1)[a-z]{13,}$", "No repeated letters"], ["^b.{3}k .{4}$", "Fixed lengths"]]);
