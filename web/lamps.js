"use strict";
// ---- the lamps of an Enigma machine, in the order they have there ----
// They light up with what is typed, flicker while a key is being looked for, and
// spell the answer.
const Lamps = (() => {
  const ROWS = ["QWERTZUIO", "ASDFGHJK", "PYXCVBNML"], lamp = {}, still = matchMedia("(prefers-reduced-motion: reduce)");
  let timer;
  const dark = () => { clearInterval(timer); timer = 0; for (const l in lamp) lamp[l].className = ""; };
  const flash = l => { const x = lamp[l]; if (!x) return; x.className = "on"; clearTimeout(x.off); x.off = setTimeout(() => { if (x.className === "on") x.className = ""; }, 260); };
  const plain = t => t.normalize("NFD").toUpperCase().replace(/[^A-Z]/g, "");
  return {
    draw() { $("lamps").append(...ROWS.map(r => el("div", {}, ...[...r].map(l => lamp[l] = el("i", { textContent: l }))))); },
    dark, type: t => { const l = plain(t); if (l && !timer) flash(l.at(-1)); },
    search() { dark(); if (still.matches) return; const all = Object.keys(lamp); timer = setInterval(() => flash(all[Math.floor(Math.random() * 26)]), 90); },
    // spell lights the letters one after another, and leaves those that were used lit.
    spell(text) {
      dark();
      const l = plain(text).slice(0, 60), rest = () => { dark(); for (const c of new Set(l)) lamp[c].className = "used"; };
      if (still.matches || !l) return rest();
      let i = 0;
      timer = setInterval(() => { if (i === l.length) return rest(); const x = lamp[l[i++]]; x.className = "used"; void x.offsetWidth; x.className = "used now"; }, Math.max(24, Math.min(80, 1500 / l.length)));
    },
  };
})();
const lamps = () => Lamps.draw();
