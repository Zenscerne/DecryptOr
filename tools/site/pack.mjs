// Copies the tools from zenscerne.xyz into DecryptOr.
//
//   node tools/site/pack.mjs path/to/Personal-Website tools/site/out
//
// The tools are taken as they are, except that they look for their workers beside
// them and that what is about Roblox is left out. Their page styles come out of
// index.html.
import fs from "node:fs";
import path from "node:path";

const [site, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
// without takes parts out of a file, and complains when the website has changed.
const without = (text, ...parts) => parts.reduce((t, p) => { const next = t.replace(p, ""); if (next === t) throw Error(`not found: ${p}`); return next; }, text);
const less = {
  "tool-kit.js": [/^ *"roblox-scanner": .*\n/m, /^ *"roblox-scanner": .*\n/m],
  "profile-lookup.js": [/^  roblox: [\s\S]*?\n  \}\)\),\n/m, /\{\n  id: "roblox",[\s\S]*?\n\}, (?=\{)/, /(?<=" )Roblox, (?=GitHub)/],
};
for (const f of fs.readdirSync(path.join(site, "tools"))) {
  if (f.endsWith(".js") && !/^(build|quick-decoder|backdrop|roblox)/.test(f)) fs.writeFileSync(path.join(out, f), without(fs.readFileSync(path.join(site, "tools", f), "utf8"), ...less[f] || []).replaceAll('"/tools/', '"'));
}

// Links has a page of its own here, so only what is known about links is taken.
const link = fs.readFileSync(path.join(out, "link-identifier.js"), "utf8"), from1 = link.indexOf("const MAX_INPUT"), to1 = link.indexOf("// ---------------------------------------------------------------------\n// UI");
if (from1 < 0 || to1 < 0) throw Error("link-identifier.js has changed");
fs.writeFileSync(path.join(out, "links-known.js"), "// Taken from zenscerne.xyz by tools/site/pack.mjs.\nconst KnownLinks = (() => {\n" + link.slice(from1, to1) + "return analyzeAll;\n})();\n");
fs.rmSync(path.join(out, "link-identifier.js"));

// The dark colours, and the rules for hovering and focus that inline styles can't hold.
const css = /<style>([\s\S]*?)<\/style>/.exec(fs.readFileSync(path.join(site, "index.html"), "utf8"))[1];
const rules = [];
let depth = 0, from = 0;
const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
for (let i = 0; i < bare.length; i++) {
  if (bare[i] === "{") depth++;
  if (bare[i] === "}" && --depth === 0) { rules.push(bare.slice(from, i + 1).trim()); from = i + 1; }
}
const keep = rules.filter(r => { const s = r.slice(0, r.indexOf("{")).trim(); return !/light|[Rr]oblox|data-perf|data-width|data-text|data-img/.test(s) && (/^:root$/.test(s) || /^\.toolpage|^input\[type="range"\]|^input::placeholder|^@keyframes|^::selection|^:focus-visible|^a(:hover)?$|^\*$/.test(s)); });
fs.writeFileSync(path.join(out, "site.css"), "/* Taken from zenscerne.xyz by tools/site/pack.mjs. */\n" + keep.join("\n") + "\n");
