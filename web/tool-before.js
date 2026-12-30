"use strict";
// Gets a page ready for one of the tools from zenscerne.xyz. They expect that
// site around them: its address and its storage.
var module = { exports: {} }, exports = module.exports;
(() => {
  const kept = new Map(); // nothing is written to disk
  Object.defineProperty(window, "localStorage", { value: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: k => void kept.delete(k), clear: () => kept.clear() } });

  // A link to a puzzle opens this site with the tool in it.
  const slug = /tools\/([\w-]+)\/?$/.exec(location.pathname)[1], root = new URL("../..", location.href).href;
  const write = navigator.clipboard?.writeText.bind(navigator.clipboard);
  if (write) navigator.clipboard.writeText = t => write(t.replace(/^https?:\S+$/, u => { const x = new URL(u); return x.pathname === location.pathname ? root + "#" + slug + x.search : u; }));

  document.addEventListener("click", e => {
    const a = e.target.closest?.("a[href]");
    if (!a) return;
    const url = new URL(a.getAttribute("href"), location.href);
    if (url.origin === location.origin) return;
    e.preventDefault(); parent.openLink(url.href);
  });
})();
