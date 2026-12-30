"use strict";
// ---- the tools from zenscerne.xyz, each in a frame that stays as it was left ----
const toolFrames = {};
// ---- the solvers: address, name, what it does, and a picture of it ----
const cells = (rows, x, y, n, colours) => rows.map((r, j) => [...r].map((c, i) => colours[c] ? `<rect x="${x + i * n}" y="${y + j * n}" width="${n - 3}" height="${n - 3}" ${colours[c]}/>` : "").join("")).join("");
const words = (list, more = "") => list.map(([t, x, y, c = "#f3f5ff"]) => `<text x="${x}" y="${y}" fill="${c}" ${more}>${t}</text>`).join("");
const LIT = 'fill="#ffd479"', DIM = 'fill="#1a1d23" stroke="#3a3f49"', SKY = 'fill="#8cc8ff"', PALE = 'fill="#f3f5ff"', DEEP = 'fill="#2b4d70"';
const SOLVERS = [
  ["lights-out-solver", "Lights Out", "Any size, any rule, with walls", cells(["aabba", "abcba", "bcccb", "abcba", "abbaa"], 76, 14, 20, { a: LIT, b: DIM, c: 'fill="#8a6d33"' }) + '<circle cx="124.500" cy="62.500" r="5" fill="#fff"/>'],
  ["nonogram-solver", "Nonogram", "From the clues to the picture", cells(["ababa", "bbbbb", "bbbbb", "abbba", "aabaa"], 86, 24, 18, { a: DIM, b: SKY }) + words([["1 1", 60, 37], ["5", 71, 55], ["5", 71, 73], ["3", 71, 91], ["1", 71, 109]], 'font-size="11"') + words([["2", 91, 18], ["4", 109, 18], ["4", 127, 18], ["4", 145, 18], ["2", 163, 18]], 'font-size="11"')],
  ["minesweeper-solver", "Minesweeper", "Safe squares, and the odds for the rest", cells(["aabc", "aabc", "bbcc", "cccc"], 80, 18, 24, { a: DIM, b: DEEP, c: 'fill="#3d4654"' }) + words([["1", 135, 34, "#8cc8ff"], ["2", 135, 58, "#ffd479"], ["1", 87, 82, "#8cc8ff"], ["3", 111, 82, "#ff9c8c"]], 'font-size="14"') + '<path d="M159 26v13M159 26l8 4-8 4" stroke="#ff9c8c" stroke-width="2" fill="#ff9c8c"/>'],
  ["loopover-solver", "Loopover", "Rows and columns that wrap around", cells(["aaaa", "bbbb", "aaaa", "aaaa"], 78, 18, 24, { a: DEEP, b: SKY }) + '<path d="M60 52H70M66 47l5 5-5 5M180 52h12M188 47l5 5-5 5" stroke="#f3f5ff" stroke-width="2" fill="none"/>' + words([["A", 85, 34], ["B", 109, 34], ["C", 133, 34], ["D", 157, 34]], 'font-size="13"')],
  ["slider-puzzle-solver", "Slider", "Any goal layout, up to 10×10", cells(["aaaa", "aaaa", "aaab"], 74, 22, 28, { a: DEEP, b: DIM }) + words([["1", 82, 40], ["2", 110, 40], ["3", 138, 40], ["4", 166, 40], ["5", 82, 68], ["6", 110, 68], ["7", 138, 68], ["8", 166, 68], ["9", 82, 96], ["10", 107, 96], ["11", 136, 96]], 'font-size="13"') + '<path d="M170 82v-9M166 77l4-5 4 5" stroke="#ffd479" stroke-width="2" fill="none"/>'],
  ["sudoku-solver", "Sudoku", "4×4 to 16×16, with or without diagonals", '<path d="M80 18h90v90H80zM110 18v90M140 18v90M80 48h90M80 78h90" stroke="#c3c8d4" stroke-width="2" fill="none"/><path d="M90 18v90M100 18v90M120 18v90M130 18v90M150 18v90M160 18v90M80 28h90M80 38h90M80 58h90M80 68h90M80 88h90M80 98h90" stroke="#3a3f49"/>' + words([["5", 82, 27], ["3", 92, 27], ["7", 122, 27], ["6", 82, 37], ["9", 92, 47], ["8", 112, 57, "#ffd479"], ["4", 142, 67], ["2", 152, 87, "#ffd479"], ["1", 162, 97]], 'font-size="9"')],
  ["sokoban-solver", "Sokoban", "Draw the warehouse, watch it solved", cells(["wwwwww", "w..b.w", "w.p.tw", "wwwwww"], 66, 18, 22, { w: DEEP, ".": DIM, p: DIM, b: 'fill="#b98a3f"', t: DIM }) + '<circle cx="119.500" cy="71.500" r="6" fill="#8cc8ff"/><path d="M159 67l9 9M168 67l-9 9" stroke="#ffd479" stroke-width="2"/>'],
  ["laser-mirror-solver", "Laser Mirrors", "Where the mirrors go", cells(["aaaaa", "aaaaa", "aaaaa", "aaaaa"], 72, 16, 22, { a: DIM }) + '<path d="M60 69H126V25H182" stroke="#ff9c8c" stroke-width="2.500" fill="none"/><path d="M119 76l14-14M119 32l14-14" stroke="#f3f5ff" stroke-width="3"/><circle cx="182" cy="25" r="4" fill="#ffd479"/>'],
];
for (const [slug, name, what, art] of SOLVERS) {
  PLACES[slug] = { page: "site-page", tab: "solvers", title: name, tool: true };
  $("strip").append(goes(el("a", { href: "#" + slug, textContent: name })));
  const a = goes(el("a", { href: "#" + slug, className: "solver" }));
  a.innerHTML = `<svg viewBox="0 0 250 122" aria-hidden="true">${art}</svg>`;
  a.append(el("b", { textContent: name }), el("span", { textContent: what })); $("solver-cards").append(a);
}
function openTool(slug, query) {
  for (const f of Object.values(toolFrames)) f.hidden = true;
  const src = `tools/${slug}/${query ? "?" + query : ""}`, solver = SOLVERS.find(s => s[0] === slug);
  $("strip").hidden = !solver;
  for (const a of $("strip").children) if (a.hash === "#" + slug) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  const f = toolFrames[slug] ||= el("iframe", { title: solver?.[1] || "Profiles", src, allow: "clipboard-write" });
  if (query && f.isConnected) f.src = src; // a link to another puzzle
  f.hidden = false;
  if (!f.isConnected) $("site-page").append(f);
}
Object.assign(window, { openLink, saveFile }); // for the frames
const takeFileTo = (where, bytes, name, type) => { page(where); accepts[where](new File([bytes], name, { type }), bytes); };
