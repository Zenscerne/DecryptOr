"use strict";
// ---- links: what an ID could belong to, and what is in a link ----
// Only sites that puzzles use and that say truthfully whether something exists.
// Each line: site, what it is, which IDs fit, its address, and what to ask to see
// whether it exists when the page itself says yes to everything.
const embed = (service, url) => service + encodeURIComponent(url);
const PLACES_FOR_IDS = [
  ["YouTube", "Video", /^[\w-]{10}[AEIMQUYcgkosw048]$/, t => `https://www.youtube.com/watch?v=${t}`, u => embed("https://www.youtube.com/oembed?format=json&url=", u)],
  ["YouTube", "Channel", /^UC[\w-]{21}[AQgw]$/, t => `https://www.youtube.com/channel/${t}`, (u, t) => `https://www.youtube.com/feeds/videos.xml?channel_id=${t}`],
  ["YouTube", "Playlist", /^(PL|OL|UU|FL)[\w-]{16,40}$/, t => `https://www.youtube.com/playlist?list=${t}`, u => embed("https://www.youtube.com/oembed?format=json&url=", u)],
  ["Pastebin", "Text", /^[A-Za-z0-9]{8}$/, t => `https://pastebin.com/${t}`],
  ["Imgur", "Picture", /^([A-Za-z0-9]{5}|[A-Za-z0-9]{7})$/, t => `https://i.imgur.com/${t}.png`, "picture"],
  ["Imgur", "Album", /^([A-Za-z0-9]{5}|[A-Za-z0-9]{7})$/, t => `https://imgur.com/a/${t}`, null], // it can't be asked
  ["Discord", "Invite", /^(?!\d{9})[A-Za-z0-9-]{5,16}$/, t => `https://discord.gg/${t}`, (u, t) => `https://discord.com/api/v10/invites/${t}`],
  ["TinyURL", "Short link", /^(?!\d{9})[A-Za-z0-9-]{5,30}$/, t => `https://tinyurl.com/${t}`],
  ["Bitly", "Short link", /^(?!\d{9})[\w-]{4,30}$/, t => `https://bit.ly/${t}`],
  ["is.gd", "Short link", /^(?!\d{9})\w{5,30}$/, t => `https://is.gd/${t}`],
  ["Google", "Short link", /^[A-Za-z0-9]{5,6}$/, t => `https://goo.gl/${t}`],
  ["Rentry", "Text", /^(?!\d{9})[\w-]{5,30}$/, t => `https://rentry.co/${t}`],
  ["Spotify", "Track", /^[A-Za-z0-9]{22}$/, t => `https://open.spotify.com/track/${t}`, u => embed("https://open.spotify.com/oembed?url=", u)],
  ["Spotify", "Playlist", /^[A-Za-z0-9]{22}$/, t => `https://open.spotify.com/playlist/${t}`, u => embed("https://open.spotify.com/oembed?url=", u)],
  ["Spotify", "Album", /^[A-Za-z0-9]{22}$/, t => `https://open.spotify.com/album/${t}`, u => embed("https://open.spotify.com/oembed?url=", u)],
  ["Google Drive", "File or document", /^[\w-]{25,60}$/, t => `https://drive.google.com/open?id=${t}`],
  ["Google Drive", "Folder", /^(0B|1)[\w-]{24,40}$/, t => `https://drive.google.com/drive/folders/${t}`],
  ["MediaFire", "File", /^[a-z0-9]{11,15}$/, t => `https://www.mediafire.com/file/${t}`],
  ["GitHub", "Gist", /^([0-9a-f]{20}|[0-9a-f]{32})$/, t => `https://gist.github.com/${t}`],
  ["Vimeo", "Video", /^\d{6,10}$/, t => `https://vimeo.com/${t}`, u => embed("https://vimeo.com/api/oembed.json?url=", u)],
  ["Steam", "Profile", /^7656119\d{10}$/, t => `https://steamcommunity.com/profiles/${t}`],
  ["X", "Post", /^\d{15,19}$/, t => `https://x.com/i/status/${t}`, (u, t) => embed("https://publish.twitter.com/oembed?url=", `https://twitter.com/i/status/${t}`)],
];
const placed = ([site, kind, , url, ask], id) => ({ site, kind, url: url(id), ask: ask === undefined ? url(id) : typeof ask === "function" ? ask(url(id), id) : ask });
const linksFor = id => PLACES_FOR_IDS.filter(p => p[2].test(id)).map(p => placed(p, id));

// ---- testing them ----
const CHECKER = "https://www.zenscerne.xyz/api/link-check";
async function testLinks(urls, signal) {
  const r = await fetch(CHECKER, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ urls }), signal });
  if (!r.ok) throw new Error("The link checker didn't answer");
  return new Map((await r.json()).results.map(x => [x.url, x]));
}
// Imgur shows a small picture of its own instead of one that is gone.
const testPicture = url => new Promise(yes => { const i = new Image(); i.referrerPolicy = "no-referrer"; i.onload = () => yes({ ok: !(i.naturalWidth === 161 && i.naturalHeight === 81) }); i.onerror = () => yes({ ok: null }); i.src = url; });
const gone = r => !r.ok && (r.status >= 400 || r.status === undefined && !r.reason) || /^Steam Community :: Error/.test(r.title || "");
const STATES = { wait: ["Testing", ""], yes: ["Exists", "good"], no: ["Doesn't Exist", "quiet"], unknown: ["Can't Tell", "warn"] };
const stateOf = r => !r || r.ok === null || r.challenged ? "unknown" : gone(r) ? "no" : r.ok ? "yes" : "unknown";

function linkRow({ site, kind, url }) {
  const badge = el("span", { className: "state" }), title = el("span", { className: "quiet" });
  const row = el("li", {}, badge, el("b", { textContent: site }), el("span", { textContent: kind }), el("a", { href: url, target: "_blank", rel: "noopener noreferrer", textContent: url }), title);
  row.set = (state, r) => {
    badge.textContent = STATES[state][0]; badge.className = "state " + STATES[state][1]; row.className = state;
    title.textContent = /^https:\/\/accounts\.google/.test(r?.finalUrl || "") ? "private, it asks to sign in" : r?.finalUrl && kind === "Short link" ? (new URL(r.finalUrl).host === new URL(url).host ? "asks before it goes on" : "goes to " + r.finalUrl) : state === "yes" && r?.title ? r.title : "";
  };
  row.set("wait"); return row;
}

const emptyLinks = () => $("links-found").replaceChildren(el("p", { className: "hint", textContent: "Tries " + [...new Set(PLACES_FOR_IDS.map(p => p[0]))].join(", ").replace(/, (?=[^,]*$)/, " and ") + "." }));
emptyLinks();

let looking = null;
async function identify() {
  const text = $("links-text").value.trim(), box = $("links-found");
  looking?.abort();
  if (!text) { emptyLinks(); $("links-text").focus(); return; }
  const job = looking = new AbortController(), ids = [...new Set(text.split(/[\s,;]+/))].filter(t => /^[\w-]{4,60}$/.test(t)).slice(0, 5), parts = [], tests = [];
  const cards = KnownLinks(text).cards;
  // A message has words in it that aren't IDs.
  const prose = text.split(/\s+/).length > 5;
  for (const id of prose ? ids.filter(t => /\d/.test(t) && t.length > 4) : ids) {
    const list = linksFor(id);
    if (!list.length) continue;
    const rows = list.map(l => ({ ...l, row: linkRow(l) })), ol = el("ul", { className: "link-rows" }, ...rows.map(r => r.row));
    const count = el("span", { className: "quiet", textContent: "Testing…" });
    parts.push(el("section", { className: "panel link-id" }, el("p", { className: "over" }, el("b", { className: "id", textContent: id }), count), ol));
    tests.push({ rows, ol, count });
  }
  for (const c of cards) {
    const web = /^https?:/.test(c.raw) ? c.raw : /^(www|bare)$/.test(c.url?.source) ? "https://" + c.raw : "";
    const row = web && linkRow({ site: c.service, kind: "", url: web });
    parts.push(el("section", { className: "panel link-card" }, el("h2", { textContent: /^Bare/.test(c.service) ? "Discord or X ID" : c.service }),
      row ? el("ul", { className: "link-rows" }, row) : el("p", { className: "id", textContent: c.raw }),
      el("dl", { className: "facts" }, ...[c.id && c.id !== c.raw && ["ID", c.id], ...(c.extras || []).map(e => [e.label, e.value]), ...(c.payloads || []).map(p => [`Hidden in the ${p.where}`, p.text])].filter(Boolean).flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", { textContent: v })])),
      c.note && el("p", { className: "note", textContent: c.note })));
    // Some pages say yes to everything, so the site is asked the way it is for an ID.
    const same = c.id && PLACES_FOR_IDS.find(([site, kind]) => c.service.startsWith(site) && kind.toLowerCase().split(" ").some(w => c.service.toLowerCase().includes(w))), strict = same && placed(same, c.id);
    if (row) tests.push({ rows: [{ url: strict?.ask === "picture" ? strict.url : web, ask: strict ? strict.ask : web, row }] });
  }
  box.replaceChildren(...parts.length ? parts : [el("p", { className: "hint", textContent: "Nothing here looks like a link or an ID. IDs are usually 5 to 44 letters and numbers without spaces." })]);
  const all = tests.flatMap(t => t.rows), ask = [...new Set(all.map(r => r.ask).filter(a => /^http/.test(a || "")))];
  const settle = (r, answer) => { if (looking === job) r.row.set(stateOf(answer), answer); r.state = stateOf(answer); };
  await Promise.all([
    ...all.filter(r => r.ask === "picture").map(async r => settle(r, await testPicture(r.url))),
    ...all.filter(r => r.ask === null).map(r => settle(r, null)),
    ...Array.from({ length: Math.ceil(ask.length / 12) }, async (_, i) => { // a few at a time, so that the first ones come soon
      const some = ask.slice(i * 12, i * 12 + 12);
      let got = new Map();
      try { got = await testLinks(some, job.signal); } catch (e) { if (e.name === "AbortError") return; if (looking === job) say("The link checker can't be reached, so nothing was tested"); }
      for (const r of all) if (some.includes(r.ask)) settle(r, got.get(r.ask));
    }),
  ]);
  if (looking !== job) return;
  for (const t of tests) if (t.ol) { // the ones that exist go on top
    const order = { yes: 0, unknown: 1, no: 2 };
    t.ol.append(...t.rows.sort((a, b) => order[a.state] - order[b.state]).map(r => r.row));
    const n = t.rows.filter(r => r.state === "yes").length;
    t.count.textContent = n ? `${plural(n, "match", "matches")} in ${plural(t.rows.length, "place", "places")}` : `No match in ${plural(t.rows.length, "place", "places")}`;
  }
}
$("links-form").onsubmit = e => { e.preventDefault(); identify(); };
$("links-text").onkeydown = e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); identify(); } };
$("links-text").oninput = e => { const t = e.target; t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight + 2, 220) + "px"; };
$("links-text").onpaste = () => setTimeout(identify);
shown.links = () => { if (!coarse) $("links-text").focus(); };
