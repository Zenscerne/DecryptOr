"use strict";
// Reads barcodes in the background, so that the window doesn't stand still.
importScripts("lib/zxing.js");
ZXingWASM.prepareZXingModule({ overrides: { locateFile: name => new URL("lib/" + name, location.href).href } });
const base = { tryHarder: true, tryRotate: true, tryInvert: true, tryDownscale: true, maxNumberOfSymbols: 100, textMode: "Plain" };
const linear = /^(EAN|UPC|Code|ITF|Codabar|DataBar|Telepen|DX|MSI|Pharma)/;

async function read(img, options) { try { return (await ZXingWASM.readBarcodes(img, { ...base, ...options })).filter(r => r.isValid !== false && !r.error); } catch { return []; } }
function change({ data, width, height }, f, k = 1) {
  const out = new ImageData(width * k, height * k);
  for (let y = 0; y < height * k; y++) for (let x = 0; x < width * k; x++) {
    const i = 4 * (Math.floor(y / k) * width + Math.floor(x / k)), v = f(data, i), o = 4 * (y * width * k + x);
    out.data[o] = out.data[o + 1] = out.data[o + 2] = v; out.data[o + 3] = 255;
  }
  return out;
}
const grey = (d, i) => { const a = d[i + 3] / 255; return (d[i] * .3 + d[i + 1] * .59 + d[i + 2] * .11) * a + 255 * (1 - a); };

onmessage = async ({ data: { id, pix, w, h, quick } }) => {
  const img = new ImageData(new Uint8ClampedArray(pix), w, h), out = [];
  const add = (list, where) => { for (const r of list) if (!out.some(o => o.text === r.text && o.format === r.format)) out.push({ format: r.format, text: r.text, bytes: r.bytes, level: r.ecLevel, where }); };
  add(await read(img), "");
  if (!out.length) add(await read(change(img, grey)), ""); // with see-through parts as white
  if (!out.length && !quick) {
    if (Math.max(w, h) < 700) add(await read(change(img, grey, Math.max(w, h) < 200 ? 4 : 2)), "");
    const edge = change(img, (d, i) => grey(d, i)); // a code cut off right at its edge
    const pad = new ImageData(w + 40, h + 40); pad.data.fill(255);
    for (let y = 0; y < h; y++) pad.data.set(edge.data.subarray(4 * y * w, 4 * (y + 1) * w), 4 * ((y + 20) * (w + 40) + 20));
    if (!out.length) add(await read(pad), "");
    if (w * h < 6e6) for (const [k, name] of ["red", "green", "blue", "transparency"].entries()) {
      add(await read(change(img, (d, i) => d[i + k])), "in the " + name + " alone");
      for (const bit of [0, 1]) add((await read(change(img, (d, i) => (d[i + k] >> bit & 1) * 255))).filter(r => !linear.test(r.format)), `in bit ${bit} of the ${name}`);
    }
  }
  postMessage({ id, out });
};
