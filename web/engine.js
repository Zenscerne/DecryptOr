"use strict";
// The worker that runs the engine. It gets the compiled program and then does as
// it is told, one message at a time.
importScripts("wasm_exec.js");

self.engineReply = (id, bytes, error) => postMessage(bytes ? { id, bytes } : { id, end: true, error }, bytes ? [bytes.buffer] : []);
const ready = new Promise(yes => { self.engineReady = yes; });
const attempt = f => { try { return f(); } catch (e) { return String(e.message || e); } };

onmessage = async ({ data: m }) => {
  if (m.program) {
    const go = new Go();
    try { go.run(await WebAssembly.instantiate(m.program, go.importObject)); } catch (e) { postMessage({ dead: String(e.message || e) }); return; }
    if (m.warm) { await ready; engineWarm(); }
    return;
  }
  await ready;
  if (m.ask) engineAsk(m.id, m.ask, m.options, m.body);
  else if (m.stop) engineStop(m.id);
  else if (m.unpack) {
    const part = attempt(() => engineUnpack(m.unpack));
    if (typeof part === "string") postMessage({ id: m.id, end: true, error: part }); else postMessage({ id: m.id, part }, [part.edges.buffer, part.ahead.buffer]);
  } else if (m.quick || m.lists && !m.gather) {
    const error = attempt(() => m.quick ? engineQuick(m.quick) : engineLists(m.lists));
    postMessage({ id: m.id, end: true, error: error || "" });
  } else if (m.gather) {
    const error = attempt(() => { if (m.lists) engineLists(m.lists); return engineGather(m.gather); });
    postMessage({ id: m.id, end: true, error: error || "" });
  }
};
