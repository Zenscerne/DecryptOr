"use strict";
// ---- shared by the Image and Sound pages ----

// send posts a file as it is, with the options beside it.
const send = (path, bytes, options = {}, signal) => Engine.ask(path, { body: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes), options: JSON.stringify(options), signal });
async function sendForData(path, bytes, options, signal) {
  const b = await (await send(path, bytes, options, signal)).arrayBuffer(), n = new DataView(b).getUint32(0, true);
  return [JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, n))), new Uint8Array(b, 4 + n)];
}

const soundType = b => /^(RIFF....WAVE|OggS|fLaC|ID3|MThd|FORM....AIF|....ftypM4A)/s.test(String.fromCharCode(...b.subarray(0, 12))) || b[0] === 0xff && (b[1] & 0xe6) === 0xe2;
function decodeThis(text) { page("decode"); reset(); current.text = $("text").value = text.trim(); grow(); run(); }
const small = (text, onclick) => el("button", { type: "button", className: "link", textContent: text, onclick });

// lookInside opens what was decoded as if it had been dropped.
function lookInside(bytes, name) {
  const text = isText(bytes), to = pageFor(new File([bytes], name), bytes, text);
  if (to === "decode") decodeThis(text); else takeFileTo(to, bytes, name, "");
}

// openBytes shows a file that was found inside another where it belongs.
function openBytes(bytes, name) {
  const type = pictureType(bytes);
  if (type) return takeFileTo("image", bytes, name, type);
  if (accepts.sound && (soundType(bytes) || /\.(mp3|wav|ogg|flac|mid)$/.test(name))) return takeFileTo("sound", bytes, name, "audio/x");
  setInput(isText(bytes) ?? bytes, name); steps = []; page("chain"); drawSteps();
}

// card draws one finding.
function card({ title, note, rows, text, data, name, look, place, more = [] }) {
  const bytes = data && (typeof data === "string" ? fromBase64(data) : data), type = bytes && pictureType(bytes), kids = [el("h3", { textContent: title })];
  if (note) kids.push(el("p", { className: "note", textContent: note }));
  if (rows?.length) kids.push(el("dl", { className: "facts" }, ...rows.flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", { textContent: v })])));
  if (text) kids.push(el("pre", { textContent: text.length > 4000 ? text.slice(0, 4000) + "…" : text }));
  if (type) { const src = URL.createObjectURL(new Blob([bytes], { type })); kids.push(el("img", { src, alt: title, onload: () => URL.revokeObjectURL(src) })); }
  const links = [...more];
  if (text) links.push(small("Decode", () => decodeThis(text)), small("Copy", () => copy(text, "Text")));
  if (bytes) links.push(small(type ? "Open Picture" : "Open", () => openBytes(bytes, name)), small("Save", () => saveFile(bytes, name)));
  if (place && (place[0] || place[1])) links.push(small("Show on Map", () => openLink(`https://www.openstreetmap.org/?mlat=${place[0]}&mlon=${place[1]}#map=16/${place[0]}/${place[1]}`)));
  if (text && /^https?:\/\/\S+$/.test(text.trim())) links.push(small("Open Link", () => openLink(text.trim())));
  if (links.length) kids.push(el("p", { className: "card-links" }, ...links));
  const e = el("article", { className: "finding" + (look ? " look" : "") }, ...kids);
  if (look && text) follow(e, text);
  return e;
}

// What is found is often a cipher itself, so it is decoded in place, one after
// another. Only answers worth reading are shown.
let following = Promise.resolve(), followed = 0;
const startOver = () => { followed++; };
function follow(card, text) {
  const turn = followed;
  if (text.length > 20000 || text.trim().length < 3) return;
  following = following.then(async () => {
    if (turn !== followed) return;
    const stop = new AbortController(), clock = setTimeout(() => stop.abort(), 5000);
    try {
      const lines = (await (await api("decode", { text: text.trim(), keys: [], word: "", max: 26 }, stop.signal)).text()).trim().split("\n"), r = JSON.parse(lines.at(-1));
      const best = r.answers?.[0];
      if (turn !== followed) return;
      if (r.known?.Rows) { card.append(el("dl", { className: "facts" }, ...r.known.Rows.flatMap(([k, v]) => [el("dt", { textContent: k }), el("dd", { textContent: v })]))); return; }
      if (!best?.steps?.length || !["solved", "likely", "decoded"].includes(r.title)) return;
      const bytes = best.data && fromBase64(best.data);
      card.append(el("div", { className: "followed" }, el("p", { className: "note", textContent: "Decoded with " + best.name }), best.data ? "" : el("pre", { textContent: best.words || best.text }),
        el("p", { className: "card-links" }, bytes ? small("Look Inside", () => lookInside(bytes, "decoded")) : small("Copy", () => copy(best.words || best.text, "Answer")), small("Show Steps", () => decodeThis(text)),
          best.kind === "link" ? small("Open Link", () => openLink(best.text.trim())) : "")));
    } catch { /* it took too long, and Decode is still there to press */ } finally { clearTimeout(clock); }
  });
}
const field = (label, control, value) => el("div", { className: "field-row" }, el("label", { htmlFor: control.id ||= "f" + ++fieldIds }, label, value ? " " : "", value || ""), control);
let fieldIds = 0;
const pickOne = (options, value, onchange) => { const s = el("select", { onchange: e => onchange(e.target.value) }, ...options.map(o => el("option", { value: o[0], textContent: o[1] }))); s.value = value; return s; };
const tick = (label, checked, onchange) => el("label", { className: "check" }, el("input", { type: "checkbox", checked, onchange: e => onchange(e.target.checked) }), label);
function slide(label, min, max, step, value, onchange, show = v => v) {
  const out = el("output", { textContent: show(value) });
  return field(label, el("input", { type: "range", min, max, step, value, oninput: e => { out.textContent = show(+e.target.value); onchange(+e.target.value); } }), out);
}
// buttons in a row, of which one is chosen
function choices(options, value, onpick, label) {
  const row = el("div", { className: "segments", role: "group", "aria-label": label });
  const draw = v => row.replaceChildren(...options.map(([k, name]) => el("button", { type: "button", textContent: name, "aria-pressed": k === v, onclick: () => { draw(k); onpick(k); } })));
  draw(value); return row;
}
