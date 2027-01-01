"use strict";
// ---- the engine, which runs in the background on this device ----
const $ = id => document.getElementById(id);

// The big word lists come straight from GitHub, also when the site is shown at another address.
const BIG = /(^|\.)zenscerne\.xyz$/.test(location.hostname) ? "https://zenscerne.github.io/DecryptOr/" : document.baseURI;
const big = path => new URL(path + "?v=" + (MARKS[path] || BUILD), BIG).href;

// kept gives a word list that was saved on an earlier visit, or downloads and saves it.
async function kept(path) {
  const url = big(path);
  let store;
  try { store = await caches.open("words"); const r = await store.match(url); if (r) return r; } catch {}
  const r = await fetch(url);
  if (r.ok && store) {
    const copy = r.clone();
    (async () => {
      for (const old of await store.keys()) if (old.url.split("?")[0] === url.split("?")[0]) await store.delete(old);
      await store.put(url, copy);
    })().catch(() => {}); // there may be no room for it
  }
  return r;
}

// download reads a file and says how much of it has arrived.
async function download(from, progress = () => {}, piece) {
  const r = await from;
  if (!r.ok) throw new Error("A file didn't load. Check your connection and try again.");
  const all = [], reader = r.body.getReader();
  let n = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    n += value.length; progress(n);
    if (piece) piece(value); else all.push(value);
  }
  if (piece) return;
  const out = new Uint8Array(n);
  let i = 0;
  for (const b of all) { out.set(b, i); i += b.length; }
  return out;
}

const Engine = (() => {
  // Each kind of work has a worker of its own, so that a long search doesn't
  // hold up anything else.
  const lanes = {}, laneOf = name => /^(words|pattern|regex|anagram)$/.test(name) ? "words" : /^(picture|sound|qr)/.test(name) ? "files" : "text";
  const engineFor = { text: "text", files: "files", words: "words", quick: "words" }, programs = {};
  let next = 0;
  // Programs are compiled while they arrive.
  const compiled = kind => programs[kind] ||= (async () => {
    const file = `engine-${kind}.bin`, open = r => { if (!r.ok) throw new Error("The engine didn't load. Check your connection and try again."); return r.body.pipeThrough(new DecompressionStream("gzip")); };
    try { return await WebAssembly.compileStreaming(new Response(open(await fetched(file)), { headers: { "Content-Type": "application/wasm" } })); }
    catch { return WebAssembly.compile(await new Response(open(await fetch(at(file)))).arrayBuffer()); }
  })().catch(e => { delete programs[kind]; throw e; });

  function worker(kind, warm) {
    const w = new Worker(at("engine.js")), waiting = new Map();
    const gone = () => { for (const f of waiting.values()) f({ end: true, error: "That was too much for this browser. Try something smaller." }); w.terminate(); for (const k in lanes) if (lanes[k].w === w) delete lanes[k]; }; // the next one gets a new engine
    w.onmessage = ({ data }) => { if (data.dead) { gone(); return; } waiting.get(data.id)?.(data); };
    w.onerror = e => { e.preventDefault(); gone(); };
    return { w, waiting, ready: compiled(kind).then(program => w.postMessage({ program, warm })) };
  }
  const lane = name => lanes[name] ||= worker(engineFor[name], name === "text");
  function drop(name) { const l = lanes[name]; if (!l) return; delete lanes[name]; l.w.terminate(); for (const f of l.waiting.values()) f({ stopped: true }); }

  // ask gives a Response as soon as there is something in it.
  function ask(name, { options = "", body = new Uint8Array(), signal, lane: where = laneOf(name) } = {}) {
    const l = lane(where), id = ++next;
    return new Promise((yes, no) => {
      let out, over = false;
      const answer = new Response(new ReadableStream({ start: c => { out = c; } }));
      const gone = () => new DOMException("Stopped", "AbortError");
      const finish = error => {
        if (over) return;
        over = true; l.waiting.delete(id); signal?.removeEventListener("abort", stop);
        if (error) { no(error); try { out.error(error); } catch {} } else { yes(answer); out.close(); }
      };
      const stop = () => {
        finish(gone());
        l.w.postMessage({ stop: true, id });
        // Something that doesn't listen is cut off, unless it holds the word list.
        const late = setTimeout(() => { if (lanes[where] === l && where !== "words" && where !== "quick") drop(where); }, 3000);
        l.waiting.set(id, m => { if (m.end || m.stopped) { clearTimeout(late); l.waiting.delete(id); } });
      };
      if (signal?.aborted) return no(gone());
      l.waiting.set(id, m => {
        if (m.stopped) return finish(gone());
        if (m.end) return finish(m.error ? new Error(m.error) : null);
        out.enqueue(m.bytes); yes(answer);
      });
      signal?.addEventListener("abort", stop, { once: true });
      l.ready.then(() => { if (!over) l.w.postMessage({ ask: name, id, options, body }); }, finish);
    });
  }

  // ---- the word list ----
  // give hands something to a lane and waits until it has been taken in.
  async function give(l, what) {
    await l.ready;
    const id = ++next;
    await new Promise((yes, no) => {
      l.waiting.set(id, m => { l.waiting.delete(id); if (m.error || m.stopped) no(new Error(m.error || "Stopped")); else yes(); });
      l.w.postMessage({ ...what, id }, what.move || []);
    });
  }
  // The commonest words and phrases are ready long before the rest, in a lane of their own.
  const quick = {};
  const loadQuick = anagrams => {
    quick.phrases ||= (async () => { const l = lane("quick"); await give(l, { quick: await download(fetched("words/quick.bin")) }); })().catch(e => { quick.phrases = null; throw e; });
    if (!anagrams) return quick.phrases;
    return quick.lists ||= (async () => { const [lists] = await Promise.all([download(kept("words/lists.bin")), quick.phrases]); await give(lane("quick"), { lists }); })().catch(e => { quick.lists = null; throw e; });
  };
  // It comes in parts, which several workers unpack side by side.
  async function loadWords(which, progress) {
    drop("words");
    const lists = download(kept("words/lists.bin")), sizes = { common: 18631220, full: 57790087 };
    const parts = [], helpers = [], idle = [], queue = [];
    let head = [], count = 0, ends = null, cur = 0, buf = null, filled = 0, got = 0, done = 0, failed;
    const finished = new Promise((yes, no) => {
      const share = () => {
        while (queue.length && (idle.length || helpers.length < Math.min(8, Math.max(2, (navigator.hardwareConcurrency || 4) - 1), ends.length))) {
          const h = idle.pop() || (() => { const h = worker("words"); helpers.push(h); return h; })(), { i, bytes } = queue.shift(), id = ++next;
          h.waiting.set(id, m => {
            h.waiting.delete(id);
            if (!m.part) return no(new Error(m.error || "The word list couldn't be read"));
            parts[i] = m.part; done++; idle.push(h); progress(got / sizes[which], done / ends.length);
            if (done === ends.length) yes(); else share();
          });
          h.ready.then(() => h.w.postMessage({ unpack: bytes, id }, [bytes.buffer]), no);
        }
      };
      failed = no;
      const piece = b => {
        for (let i = 0; i < b.length;) {
          if (!ends) { // how many parts there are, and how long each is
            head.push(b[i++]);
            if (head.length === 8) count = head[0];
            if (head.length === 8 + 8 * count && count) { const v = new DataView(new Uint8Array(head).buffer); ends = Array.from({ length: count }, (_, k) => Number(v.getBigUint64(8 + 8 * k, true))); }
            continue;
          }
          buf ||= new Uint8Array(ends[cur]);
          const n = Math.min(b.length - i, buf.length - filled);
          buf.set(b.subarray(i, i + n), filled); filled += n; i += n;
          if (filled === buf.length) { queue.push({ i: cur++, bytes: buf }); buf = null; filled = 0; share(); }
        }
      };
      download(kept(`words/${which}.bin`), n => { got = n; progress(n / sizes[which], ends ? done / ends.length : 0); }, piece).catch(no);
    });
    try {
      await finished;
      await give(lane("words"), { gather: parts, lists: await lists, move: parts.flatMap(p => [p.edges.buffer, p.ahead.buffer]) });
    } finally { for (const h of helpers) h.w.terminate(); }
  }
  return { ask, loadWords, loadQuick, start: () => lane("text").ready };
})();

const api = (name, body, signal, lane) => Engine.ask(name, { body: new TextEncoder().encode(JSON.stringify(body ?? {})), signal, lane });
