"use strict";
// ---- the tools from zenscerne.xyz, each in a frame that stays as it was left ----
const toolFrames = {};
function openTool(slug, query) {
  for (const f of Object.values(toolFrames)) f.hidden = true;
  const src = `tools/${slug}/${query ? "?" + query : ""}`;
  const f = toolFrames[slug] ||= el("iframe", { title: $("tab-" + slug).textContent, src, allow: "clipboard-write" });
  if (query && f.isConnected) f.src = src; // a link to another puzzle
  f.hidden = false;
  if (!f.isConnected) $("site-page").append(f);
}
Object.assign(window, { openLink, saveFile }); // for the frames
const takeFileTo = (where, bytes, name, type) => { page(where); accepts[where](new File([bytes], name, { type }), bytes); };
