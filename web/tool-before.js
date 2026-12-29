"use strict";
// Gets a page ready for one of the tools from zenscerne.xyz. They expect that
// site around them: its services, its address and its storage.
var module = { exports: {} }, exports = module.exports;
(() => {
  const kept = new Map(); // nothing is written to disk
  Object.defineProperty(window, "localStorage", { value: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: k => void kept.delete(k), clear: () => kept.clear() } });

  // A link to a puzzle opens this site with the tool in it.
  const slug = /tools\/([\w-]+)\/?$/.exec(location.pathname)[1], root = new URL("../..", location.href).href;
  const write = navigator.clipboard?.writeText.bind(navigator.clipboard);
  if (write) navigator.clipboard.writeText = t => write(t.replace(/^https?:\S+$/, u => { const x = new URL(u); return x.pathname === location.pathname ? root + "#" + slug + x.search : u; }));

  // Looking at other sites takes a server, because a page may not read them. That
  // part is asked of zenscerne.xyz, which has to have this site on its list.
  const SERVICE = "https://www.zenscerne.xyz", real = window.fetch.bind(window);
  window.fetch = (to, init) => { const u = new URL(to instanceof Request ? to.url : to, location.href); return real(u.origin === location.origin && u.pathname.startsWith("/api/") ? SERVICE + u.pathname + u.search : to, init); };

  // Pictures the site relayed are loaded from where they are.
  const make = React.createElement;
  React.createElement = (type, props, ...kids) => {
    if (type === "img" && props?.src?.startsWith?.("/api/pfp-image")) props = { ...props, src: new URL(props.src, SERVICE).searchParams.get("u"), referrerPolicy: "no-referrer" };
    return make(type, props, ...kids);
  };
  document.addEventListener("click", e => {
    const a = e.target.closest?.("a[href]");
    if (!a) return;
    const url = new URL(a.getAttribute("href"), location.href);
    if (url.origin === location.origin && !url.pathname.startsWith("/api/")) return;
    e.preventDefault(); parent.openLink(url.origin === location.origin ? SERVICE + url.pathname + url.search : url.href);
  });
})();
