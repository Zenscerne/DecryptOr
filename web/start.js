"use strict";
// This runs before the page is there, so that the downloads it needs are already on their way.
const BUILD = document.documentElement.dataset.build || "", MARKS = JSON.parse(document.documentElement.dataset.marks || "{}");
// at is the address of a file. The mark changes with the file, so that whatever stayed the same is kept.
const at = path => { const mark = MARKS[path] || BUILD; return new URL(path + (mark ? "?v=" + mark : ""), document.baseURI).href; };
const early = new Map();
// fetched gives the download of a file, which may have begun already.
const fetched = path => { const p = early.get(path) || fetch(at(path)); early.delete(path); return p; };
for (const path of /^#(regex|pattern|anagram)\b/.test(location.hash) ? ["engine-words.bin", "words/quick.bin"] : ["engine-text.bin"]) { const p = fetch(at(path)); p.catch(() => {}); early.set(path, p); }
