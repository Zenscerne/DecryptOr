"use strict";
// Reads codes in the background, so that the page doesn't stand still.
importScripts("lib/zxing.js", "codes.js", "views.js", "spectro.js");
ZXingWASM.prepareZXingModule({ overrides: { locateFile: name => new URL("lib/" + name, location.href).href } });
const base = { tryHarder: true, tryRotate: true, tryInvert: true, tryDownscale: true, maxNumberOfSymbols: 100, textMode: "Plain" };
async function read(img, options) { try { return (await ZXingWASM.readBarcodes(img, { ...base, ...options })).filter(r => r.isValid !== false && !r.error); } catch { return []; } }
onmessage = async ({ data: { id, pix, w, h, quick, clues, exact, sound, rate } }) => {
  if (sound) { // pictures in the spectrogram, and the codes in them
    const list = Spectro.pictures(sound, rate);
    for (const p of list) {
      const v = Codes.view(p.g, p.w, p.h); p.codes = [];
      for (const [w, h] of [[p.w, p.h], [440, 440], [300, 300]]) for (const r of [1, 2]) { if (p.codes.length) continue; const s = Codes.stretch(Codes.smooth(Codes.scale(Codes.scale(v, Math.max(1, Math.ceil(w / p.w)), Math.max(1, Math.ceil(h / p.h))), w / (p.w * Math.max(1, Math.ceil(w / p.w))), h / (p.h * Math.max(1, Math.ceil(h / p.h)))), r)); if (s) for (const c of await read(Codes.image(s, 24))) if (!/^(Codabar|ITF|DataBar|MicroQR|EAN8|UPCE|Code39)/.test(c.format)) p.codes.push({ format: c.format, text: c.text, bytes: c.bytes, where: "" }); }
    }
    postMessage({ id, out: list }); return;
  }
  if (clues) { postMessage({ id, out: Views.clues(new Uint8ClampedArray(pix), w, h, exact) }); return; }
  const out = await Codes.scan(read, new Uint8ClampedArray(pix), w, h, quick).catch(() => []);
  postMessage({ id, out });
};
