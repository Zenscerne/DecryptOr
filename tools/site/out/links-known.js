// Taken from zenscerne.xyz by tools/site/pack.mjs.
const KnownLinks = (() => {
const MAX_INPUT = 60000;
const MAX_LINKS = 250;
const DISCORD_EPOCH = 1420070400000;
const TWITTER_EPOCH = 1288834974657;
const STEAM_BASE = "76561197960265728";

// ---------------------------------------------------------------------
// byte / base64 helpers (self-contained, this file has no imports)
// ---------------------------------------------------------------------

const B64_ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function bytesToText(bytes) {
  if (!bytes || !bytes.length) return null;
  try {
    if (typeof TextDecoder !== "undefined") return new TextDecoder("utf-8").decode(new Uint8Array(bytes));
  } catch (e) {/* fall back to latin-1 */}
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i] & 0xff);
  return s;
}
function base64ToBytes(str) {
  let s = String(str).replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (s.length < 4 || !/^[A-Za-z0-9+/]+$/.test(s) || s.length % 4 === 1) return null;
  const out = [];
  let buf = 0,
    bits = 0;
  for (let i = 0; i < s.length; i++) {
    const v = B64_ALPHA.indexOf(s.charAt(i));
    if (v < 0) return null;
    buf = buf << 6 | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push(buf >> bits & 0xff);
    }
  }
  return out;
}
function printableFraction(text) {
  if (!text || !text.length) return 0;
  let ok = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 9 || c === 10 || c === 13 || c >= 32 && c <= 126) ok++;
  }
  return ok / text.length;
}

// A base64 segment is only worth surfacing if it decodes to something a human
// can read; random ids happen to be valid base64 far more often than not.
function base64Peek(seg) {
  try {
    const s = String(seg);
    if (s.length < 8 || s.length > 8192) return null;
    if (!/^[A-Za-z0-9+/=_-]+$/.test(s)) return null;
    if (!/[A-Za-z]/.test(s)) return null;
    if (/^[0-9a-fA-F]+$/.test(s) && s.length % 2 === 0) return null;
    const bytes = base64ToBytes(s);
    if (!bytes || bytes.length < 4) return null;
    const text = bytesToText(bytes);
    if (!text) return null;
    if (printableFraction(text) < 0.92) return null;
    if (!/[A-Za-z]{3}|https?:|[{}\[\]]/.test(text)) return null;
    return text;
  } catch (e) {
    return null;
  }
}
function hexPeek(seg) {
  try {
    const s = String(seg);
    if (s.length < 10 || s.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(s)) return null;
    const bytes = [];
    for (let i = 0; i < s.length; i += 2) bytes.push(parseInt(s.substr(i, 2), 16));
    const text = bytesToText(bytes);
    if (!text || printableFraction(text) < 0.98) return null;
    if (!/[A-Za-z]{3}/.test(text)) return null;
    return text;
  } catch (e) {
    return null;
  }
}
function safeDecodeURI(s) {
  try {
    return decodeURIComponent(String(s).replace(/\+/g, " "));
  } catch (e) {
    try {
      return String(s).replace(/%([0-9a-fA-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
    } catch (e2) {
      return String(s);
    }
  }
}

// ---------------------------------------------------------------------
// snowflakes and timestamps
// ---------------------------------------------------------------------

function snowflakeDate(id, epoch) {
  try {
    const str = String(id).trim();
    if (!/^\d{6,25}$/.test(str)) return null;
    if (typeof BigInt === "undefined") return null;
    const n = BigInt(str);
    const shifted = n / BigInt(4194304);
    const ms = Number(shifted) + epoch;
    if (!isFinite(ms) || ms < epoch || ms > 4102444800000) return null;
    const d = new Date(ms);
    if (isNaN(d.getTime())) return null;
    return d.toISOString();
  } catch (e) {
    return null;
  }
}
function waybackStamp(raw) {
  const m = String(raw).match(/^(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/);
  if (!m) return null;
  const y = Number(m[1]);
  if (y < 1990 || y > 2100) return null;
  const iso = y + "-" + (m[2] || "01") + "-" + (m[3] || "01") + "T" + (m[4] || "00") + ":" + (m[5] || "00") + ":" + (m[6] || "00") + "Z";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  return d.toISOString();
}
function hexEpochDate(hex) {
  try {
    const n = parseInt(String(hex), 16);
    if (!isFinite(n) || n < 1000000000 || n > 4102444800) return null;
    return new Date(n * 1000).toISOString();
  } catch (e) {
    return null;
  }
}
function parseMediaTime(t) {
  if (!t) return null;
  const s = String(t).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i);
  if (!m || !m[1] && !m[2] && !m[3]) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}
function formatSeconds(total) {
  if (total == null) return null;
  const h = Math.floor(total / 3600);
  const mm = Math.floor(total % 3600 / 60);
  const ss = total % 60;
  const pad = n => n < 10 ? "0" + n : String(n);
  return (h ? h + ":" + pad(mm) : String(mm)) + ":" + pad(ss);
}
function steamIdParts(id64) {
  try {
    if (typeof BigInt === "undefined" || !/^\d{17}$/.test(String(id64))) return null;
    const acct = BigInt(String(id64)) - BigInt(STEAM_BASE);
    if (acct <= BigInt(0)) return null;
    const y = acct % BigInt(2);
    const z = acct / BigInt(2);
    return {
      account: acct.toString(),
      legacy: "STEAM_0:" + y.toString() + ":" + z.toString()
    };
  } catch (e) {
    return null;
  }
}

// ---------------------------------------------------------------------
// extracting link-shaped things from arbitrary text
// ---------------------------------------------------------------------

// Hosts worth recognising even when pasted without a scheme ("imgur.com/a/x").
const BARE_HOSTS = ("pastebin.com imgur.com mediafire.com drive.google.com docs.google.com " + "maps.google.com photos.google.com youtube.com youtu.be discord.com discord.gg discordapp.com " + "prnt.sc prntscr.com open.spotify.com desmos.com dropbox.com wetransfer.com gofile.io " + "catbox.moe pixeldrain.com mega.nz steamcommunity.com github.com gist.github.com " + "raw.githubusercontent.com reddit.com redd.it twitter.com x.com twitch.tv vimeo.com " + "soundcloud.com web.archive.org archive.today archive.is archive.ph archive.md t.me " + "hastebin.com ghostbin.com rentry.co rentry.org paste.ee justpaste.it privatebin.net " + "cryptii.com dcode.fr gchq.github.io ipfs.io cloudflare-ipfs.com dweb.link instagram.com " + "tiktok.com facebook.com pinterest.com wikipedia.org en.wikipedia.org onedrive.live.com " + "bit.ly tinyurl.com is.gd t.co goo.gl ow.ly rebrand.ly cutt.ly buff.ly shorturl.at rb.gy " + "tiny.cc lnkd.in v.gd adf.ly t.ly u.to trib.al dlvr.it 1drv.ms vm.tiktok.com pin.it we.tl").split(" ");
const BARE_HOST_RE = "(?:^|[^A-Za-z0-9.\\-/@])((?:[a-z0-9-]+\\.)*(?:" + BARE_HOSTS.map(h => h.replace(/\./g, "\\.")).join("|") + ")(?:/[^\\s<>\"`\\\\]*)?)";
const EXTRACT_PATTERNS = [{
  kind: "data",
  re: /data:[a-z0-9!#$&^_.+-]*\/?[a-z0-9!#$&^_.+-]*(?:;[a-z0-9-]+=[^,;\s]+)*(?:;base64)?,[^\s<>"`\\]*/gi
}, {
  kind: "magnet",
  re: /magnet:\?[^\s<>"`\\]+/gi
},
// Single quotes are allowed: CyberChef and dCode recipes put them in the fragment.
{
  kind: "url",
  re: /\b(?:https?|ftps?|ipfs|ipns|tg|irc6?s?|ssh|gopher):\/\/[^\s<>"`\\]+/gi
}, {
  kind: "uri",
  re: /\bspotify:(?:track|album|artist|playlist|episode|show|user):[A-Za-z0-9:]+/gi
}, {
  kind: "www",
  re: /\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s<>"`\\]*)?/gi
}, {
  kind: "bare",
  re: new RegExp(BARE_HOST_RE, "gi")
}, {
  kind: "onion",
  re: /\b[a-z2-7]{16}\.onion\b|\b[a-z2-7]{56}\.onion\b/gi
}, {
  kind: "ip",
  re: /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?(?:\/[^\s<>"`\\]*)?/g
}, {
  kind: "snowflake",
  re: /(?:^|[^\d.\/])(\d{17,20})(?![\d.\/])/g
}];
function trimTrailing(s) {
  let out = String(s);
  for (;;) {
    const last = out.charAt(out.length - 1);
    if (".,;:!?’'\"”".indexOf(last) >= 0 && last !== "") {
      out = out.slice(0, -1);
      continue;
    }
    if (last === ")" && out.split("(").length - 1 < out.split(")").length - 1) {
      out = out.slice(0, -1);
      continue;
    }
    if (last === "]" && out.split("[").length - 1 < out.split("]").length - 1) {
      out = out.slice(0, -1);
      continue;
    }
    if (last === ">" && out.indexOf("<") < 0) {
      out = out.slice(0, -1);
      continue;
    }
    break;
  }
  return out;
}
function extractLinks(text) {
  const src = String(text == null ? "" : text).slice(0, MAX_INPUT);
  const taken = [];
  const found = [];
  const overlaps = (a, b) => taken.some(t => a < t[1] && b > t[0]);
  for (const pat of EXTRACT_PATTERNS) {
    const re = new RegExp(pat.re.source, pat.re.flags);
    let m;
    let guard = 0;
    while ((m = re.exec(src)) !== null && guard++ < 5000) {
      if (m[0] === "") {
        re.lastIndex++;
        continue;
      }
      let value = m[1] !== undefined ? m[1] : m[0];
      let start = m.index + (m[1] !== undefined ? m[0].indexOf(m[1]) : 0);
      value = trimTrailing(value);
      if (!value) continue;
      const end = start + value.length;
      if (overlaps(start, end)) continue;
      if (pat.kind === "ip") {
        const octets = value.split("/")[0].split(":")[0].split(".");
        if (octets.length !== 4 || octets.some(o => o === "" || Number(o) > 255 || o.length > 3)) continue;
      }
      taken.push([start, end]);
      found.push({
        raw: value,
        source: pat.kind,
        at: start
      });
    }
  }
  found.sort((a, b) => a.at - b.at);
  const seen = new Set();
  const out = [];
  for (const f of found) {
    const key = f.source + "\u0000" + f.raw;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
    if (out.length >= MAX_LINKS) break;
  }
  return out;
}

// ---------------------------------------------------------------------
// URL parsing
// ---------------------------------------------------------------------

function parseLink(raw, source) {
  let normalized = raw;
  if (source === "www" || source === "bare") normalized = "https://" + raw;else if (source === "onion" || source === "ip") normalized = "http://" + raw;
  let parsed = null;
  try {
    parsed = new URL(normalized);
  } catch (e) {
    parsed = null;
  }
  if (!parsed) {
    const m = String(normalized).match(/^([a-z0-9+.-]+):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i);
    if (m) {
      parsed = {
        protocol: m[1].toLowerCase() + ":",
        host: m[2],
        hostname: m[2].split(":")[0],
        pathname: m[3] || "",
        search: m[4] || "",
        hash: m[5] || ""
      };
    } else {
      return {
        raw,
        source,
        ok: false,
        host: "",
        segs: [],
        params: {},
        hash: "",
        path: "",
        protocol: ""
      };
    }
  }
  const params = {};
  try {
    if (parsed.searchParams) parsed.searchParams.forEach((v, k) => {
      if (params[k] === undefined) params[k] = v;
    });else String(parsed.search || "").replace(/^\?/, "").split("&").forEach(kv => {
      if (!kv) return;
      const i = kv.indexOf("=");
      const k = i < 0 ? kv : kv.slice(0, i);
      if (params[k] === undefined) params[k] = i < 0 ? "" : safeDecodeURI(kv.slice(i + 1));
    });
  } catch (e) {/* leave params empty */}
  const hostname = String(parsed.hostname || "").toLowerCase();
  let hostNoWww = hostname.replace(/^(?:www|m|mobile|www\d)\./, "");
  const path = String(parsed.pathname || "");
  const segs = path.split("/").filter(Boolean).map(s => s);
  return {
    raw,
    source,
    ok: true,
    protocol: String(parsed.protocol || "").replace(":", ""),
    host: hostname,
    hostNoWww,
    port: parsed.port || "",
    path,
    segs,
    params,
    search: String(parsed.search || "").replace(/^\?/, ""),
    hash: String(parsed.hash || "").replace(/^#/, "")
  };
}

// ---------------------------------------------------------------------
// service table
// ---------------------------------------------------------------------

const SHORTENERS = {
  "bit.ly": "Bitly",
  "tinyurl.com": "TinyURL",
  "is.gd": "is.gd",
  "t.co": "Twitter t.co",
  "goo.gl": "Google (retired)",
  "ow.ly": "Ow.ly",
  "rebrand.ly": "Rebrandly",
  "cutt.ly": "Cutt.ly",
  "buff.ly": "Buffer",
  "shorturl.at": "ShortURL",
  "rb.gy": "Rebrandly rb.gy",
  "tiny.cc": "Tiny.cc",
  "s.id": "s.id",
  "lnkd.in": "LinkedIn",
  "v.gd": "v.gd",
  "x.co": "GoDaddy x.co",
  "adf.ly": "AdFly",
  "bl.ink": "BL.INK",
  "snip.ly": "Sniply",
  "trib.al": "Trib.al",
  "dlvr.it": "dlvr.it",
  "shrtco.de": "shrtco.de",
  "urlz.fr": "urlz.fr",
  "t.ly": "T.LY",
  "clck.ru": "Yandex clck",
  "u.to": "u.to",
  "db.tt": "Dropbox db.tt",
  "tr.im": "tr.im",
  "chilp.it": "chilp.it",
  "zpr.io": "zpr.io",
  "qr.ae": "Quora qr.ae",
  "ity.im": "ity.im",
  "soo.gd": "soo.gd",
  "0rz.tw": "0rz.tw"
};
const PASTE_HOSTS = {
  "hastebin.com": "Hastebin",
  "hasteb.in": "Hastebin",
  "ghostbin.com": "Ghostbin",
  "ghostbin.co": "Ghostbin",
  "rentry.co": "Rentry",
  "rentry.org": "Rentry",
  "paste.ee": "Paste.ee",
  "controlc.com": "ControlC",
  "justpaste.it": "JustPaste.it",
  "dpaste.com": "dpaste",
  "dpaste.org": "dpaste",
  "0bin.net": "0bin",
  "privatebin.net": "PrivateBin",
  "termbin.com": "termbin",
  "paste.gg": "paste.gg",
  "pastes.io": "Pastes.io",
  "textbin.net": "TextBin",
  "pastecode.io": "PasteCode",
  "bpa.st": "bpaste",
  "paste.centos.org": "CentOS paste",
  "sprunge.us": "sprunge",
  "ix.io": "ix.io",
  "pst.moe": "pst.moe",
  "zerobin.net": "ZeroBin"
};
const IPFS_GATEWAYS = ["ipfs.io", "gateway.ipfs.io", "cloudflare-ipfs.com", "dweb.link", "gateway.pinata.cloud", "ipfs.fleek.co", "cf-ipfs.com", "nftstorage.link", "w3s.link", "4everland.io"];
const ARCHIVE_TODAY = ["archive.today", "archive.is", "archive.ph", "archive.li", "archive.vn", "archive.md", "archive.fo", "archive.st"];
function ex(label, value) {
  return {
    label,
    value: String(value)
  };
}
function identify(u) {
  const h = u.hostNoWww;
  const host = u.host;
  const s = u.segs;
  const p = u.params;
  const seg = i => s[i] === undefined ? "" : s[i];
  if (u.source === "snowflake") {
    const d = snowflakeDate(u.raw, DISCORD_EPOCH);
    const t = snowflakeDate(u.raw, TWITTER_EPOCH);
    const extras = [];
    if (d) extras.push(ex("As a Discord snowflake", d));
    if (t) extras.push(ex("As a Twitter/X snowflake", t));
    return {
      service: "Bare 18-digit ID",
      kind: "id",
      id: u.raw,
      extras,
      note: "Naked snowflakes are usually Discord user, channel, message or guild IDs. The embedded creation time above narrows down which account or message it is. Try it in a Discord message link or a lookup bot."
    };
  }
  if (u.source === "magnet") {
    const qs = {};
    String(u.raw).replace(/^magnet:\?/, "").split("&").forEach(kv => {
      const i = kv.indexOf("=");
      if (i < 0) return;
      const k = kv.slice(0, i);
      const v = safeDecodeURI(kv.slice(i + 1));
      if (k === "tr") {
        qs.tr = qs.tr || [];
        qs.tr.push(v);
      } else if (qs[k] === undefined) qs[k] = v;
    });
    const btih = (qs.xt || "").replace(/^urn:btih:/i, "");
    const extras = [];
    if (qs.dn) extras.push(ex("Display name", qs.dn));
    if (qs.xl) extras.push(ex("Size (bytes)", qs.xl));
    if (qs.tr) extras.push(ex("Trackers", qs.tr.slice(0, 4).join("  ")));
    if (qs.ws) extras.push(ex("Web seed", qs.ws));
    return {
      service: "Magnet link",
      kind: "file",
      id: btih || "(no btih)",
      extras,
      note: "The infohash identifies the torrent. Search the hash on a DHT indexer to see what it is before downloading anything; the display name is attacker-controlled and often lies."
    };
  }
  if (u.source === "data" || u.protocol === "data") {
    const m = String(u.raw).match(/^data:([^,]*),([\s\S]*)$/i);
    const meta = m ? m[1] : "";
    const payload = m ? m[2] : "";
    const isB64 = /;base64/i.test(meta);
    const mime = meta.split(";")[0] || "text/plain";
    const extras = [ex("MIME type", mime || "text/plain"), ex("Encoding", isB64 ? "base64" : "percent-encoded"), ex("Payload length", payload.length + " chars")];
    let decoded = null;
    if (isB64) {
      const b = base64ToBytes(payload);
      decoded = b ? bytesToText(b) : null;
    } else decoded = safeDecodeURI(payload);
    if (decoded && printableFraction(decoded) > 0.85) extras.push(ex("Decoded", decoded.slice(0, 1200)));else if (decoded) extras.push(ex("Decoded", "binary data, " + decoded.length + " bytes (likely a real " + mime + ")"));
    return {
      service: "data: URI",
      kind: mime.indexOf("image") === 0 ? "image" : "other",
      id: mime,
      extras,
      note: "The whole file is inside the URL. If it is an image, paste it into an address bar to view it, then check the bytes for appended data (stegano payloads love data URIs)."
    };
  }
  if (u.source === "uri" && /^spotify:/i.test(u.raw)) {
    const parts = String(u.raw).split(":");
    const type = parts[1] || "";
    const id = parts[parts.length - 1] || "";
    return {
      service: "Spotify URI",
      kind: "audio",
      id,
      extras: [ex("Type", type), ex("Web URL", "https://open.spotify.com/" + type + "/" + id)],
      note: "Open the web URL. Puzzle answers hide in playlist names, track order (first letters), and playlist descriptions."
    };
  }
  if (SHORTENERS[h]) {
    const code = seg(0);
    const extras = [];
    if (h === "bit.ly") extras.push(ex("Preview trick", "Add a + to the end (bit.ly/" + code + "+) for Bitly's public stats page"));
    if (h === "tinyurl.com") extras.push(ex("Preview trick", "https://preview.tinyurl.com/" + code));
    if (h === "goo.gl") extras.push(ex("Warning", "goo.gl was shut down; only the Wayback Machine will still resolve it"));
    return {
      service: SHORTENERS[h] + " (shortener)",
      kind: "shortener",
      id: code,
      extras,
      note: "Shortened, destination unknown from the URL alone. Resolve it with an unshortener or a HEAD request, or look the short URL up on web.archive.org. Never assume where it points."
    };
  }
  if (h === "pastebin.com") {
    const isRaw = seg(0) === "raw" || seg(0) === "dl";
    const id = isRaw ? seg(1) : seg(0);
    return {
      service: "Pastebin",
      kind: "text paste",
      id,
      extras: [],
      note: "Always fetch /raw/ID: the HTML view collapses whitespace and hides trailing spaces, which are frequently the payload (whitespace stego). Check the paste title and the author's other pastes too."
    };
  }
  if (h === "imgur.com" || h === "i.imgur.com" || host === "i.imgur.com" || h === "imgur.io") {
    if (host === "i.imgur.com") {
      const file = seg(0);
      const id = file.replace(/\.[a-z0-9]+$/i, "");
      return {
        service: "Imgur (direct image)",
        kind: "image",
        id,
        extras: [ex("Page", "https://imgur.com/" + id), ex("Other formats", id + ".png / .jpg / .gif / .mp4")],
        note: "Download the original and check EXIF and trailing bytes. Imgur strips most metadata on re-encode, so also try the .png and the original extension; they can differ."
      };
    }
    if (seg(0) === "a") return {
      service: "Imgur album",
      kind: "image",
      id: seg(1),
      extras: [ex("Zip download", "https://imgur.com/a/" + seg(1) + "/zip")],
      note: "Albums have per-image titles and descriptions which are often the actual message. Grab the zip to get every original at once."
    };
    if (seg(0) === "gallery") return {
      service: "Imgur gallery post",
      kind: "image",
      id: seg(1),
      extras: [],
      note: "Gallery posts carry comments; the puzzle answer is often in the OP's own comment. Check the album behind it too."
    };
    const id = seg(0).replace(/\.[a-z0-9]+$/i, "");
    return {
      service: "Imgur image page",
      kind: "image",
      id,
      extras: [ex("Direct file", "https://i.imgur.com/" + id + ".png")],
      note: "Use the i.imgur.com direct form to get the file itself, then check EXIF and trailing bytes."
    };
  }
  if (h === "mediafire.com") {
    const id = seg(0) === "file" || seg(0) === "file_premium" ? seg(1) : seg(0);
    return {
      service: "MediaFire",
      kind: "file",
      id,
      extras: [ex("Filename in URL", seg(2) ? safeDecodeURI(seg(2)) : "(none)")],
      note: "The quickkey is the ID. The filename in the URL is the uploader's original name, which sometimes leaks the answer on its own. Expect an archive; check for a password hint in the puzzle text."
    };
  }
  if (h === "drive.google.com") {
    if (seg(0) === "file" && seg(1) === "d") {
      const id = seg(2);
      return {
        service: "Google Drive file",
        kind: "file",
        id,
        extras: [ex("Direct download", "https://drive.google.com/uc?export=download&id=" + id), ex("Thumbnail", "https://drive.google.com/thumbnail?id=" + id)],
        note: "Use the direct-download form to get the real bytes rather than the preview. If it is 403, the file is not public and the ID alone is the clue."
      };
    }
    if (seg(0) === "drive" && (seg(1) === "folders" || seg(2) === "folders")) {
      const id = s[s.length - 1];
      return {
        service: "Google Drive folder",
        kind: "file",
        id,
        extras: [],
        note: "Folder listings show upload dates and owner names. Sort by date; hunt organisers often leave an extra file in there."
      };
    }
    if (p.id) return {
      service: "Google Drive (open?id=)",
      kind: "file",
      id: p.id,
      extras: [ex("Direct download", "https://drive.google.com/uc?export=download&id=" + p.id)],
      note: "Same file-ID form, just the legacy URL shape."
    };
  }
  if (h === "docs.google.com") {
    const type = seg(0);
    const id = seg(1) === "d" ? seg(2) === "e" ? seg(3) : seg(2) : "";
    const names = {
      document: "Google Docs",
      spreadsheets: "Google Sheets",
      presentation: "Google Slides",
      forms: "Google Forms",
      drawings: "Google Drawings"
    };
    const exports = {
      document: "/export?format=txt",
      spreadsheets: "/export?format=csv",
      presentation: "/export/pptx",
      drawings: "/export/png"
    };
    const extras = [];
    if (exports[type]) extras.push(ex("Plain export", "https://docs.google.com/" + type + "/d/" + id + exports[type]));
    if (u.hash) extras.push(ex("Fragment", u.hash));
    if (p.gid) extras.push(ex("Sheet tab (gid)", p.gid));
    return {
      service: names[type] || "Google Docs",
      kind: type === "forms" ? "other" : "document",
      id,
      extras,
      note: type === "forms" ? "Form questions and their answer-validation regexes are in the page source. View source and search for a validation pattern, it often spells out the expected answer format." : "Open the plain export for the raw text. Then check File > Version history and any comments: deleted revisions are a classic hiding place. White-on-white text is another."
    };
  }
  const isGoogleTld = /^google(\.[a-z]{2,3}){1,2}$/.test(h);
  if (h === "maps.google.com" || isGoogleTld && (s[0] === "maps" || u.path.indexOf("/maps") === 0)) {
    const extras = [];
    const at = u.raw.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,([\d.]+)z)?/);
    const d3 = u.raw.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
    const q = p.q || p.ll || p.center || "";
    const qc = String(q).match(/^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/);
    let coords = null;
    if (d3) coords = [d3[1], d3[2]];else if (qc) coords = [qc[1], qc[2]];else if (at) coords = [at[1], at[2]];
    if (coords) {
      extras.push(ex("Latitude, longitude", coords[0] + ", " + coords[1]));
      extras.push(ex("Geohack / other maps", "https://www.openstreetmap.org/?mlat=" + coords[0] + "&mlon=" + coords[1]));
    }
    if (at && at[3]) extras.push(ex("Zoom", at[3] + "z"));
    if (d3 && at && (d3[1] !== at[1] || d3[2] !== at[2])) extras.push(ex("Camera position (@)", at[1] + ", " + at[2] + " — differs from the pin"));
    const place = s.indexOf("place") >= 0 ? safeDecodeURI(s[s.indexOf("place") + 1] || "") : "";
    if (place) extras.push(ex("Place name", place.replace(/\+/g, " ")));
    return {
      service: "Google Maps",
      kind: "map",
      id: coords ? coords.join(",") : place || "(no coordinates in URL)",
      extras,
      note: coords ? "Convert the coordinates to the format the puzzle wants (DMS, MGRS, what3words). The @ camera position and the !3d!4d pin can differ — the pin is the real target." : "No coordinates in this URL shape. Open it and re-copy the link after the map settles, or look for a !3d/!4d pair in the full URL."
    };
  }
  if (h === "maps.app.goo.gl" || h === "goo.gl" && seg(0) === "maps") {
    return {
      service: "Google Maps short link",
      kind: "shortener",
      id: s[s.length - 1] || "",
      extras: [],
      note: "Shortened map link; the coordinates are only revealed after resolving it. Nothing here is fetched, so resolve it in a browser."
    };
  }
  if (h === "photos.google.com" || h === "photos.app.goo.gl") {
    return {
      service: "Google Photos",
      kind: "image",
      id: s[s.length - 1] || "",
      extras: [],
      note: "Shared albums keep original EXIF including GPS. Download the originals rather than screenshotting; the location data is usually the point."
    };
  }
  if (h === "youtube.com" || h === "youtu.be" || h === "youtube-nocookie.com" || h === "music.youtube.com") {
    const extras = [];
    let id = "",
      label = "YouTube video";
    if (h === "youtu.be") id = seg(0);else if (seg(0) === "watch") id = p.v || "";else if (seg(0) === "shorts") {
      id = seg(1);
      label = "YouTube Short";
    } else if (seg(0) === "embed") {
      id = seg(1);
      label = "YouTube embed";
    } else if (seg(0) === "live") {
      id = seg(1);
      label = "YouTube live";
    } else if (seg(0) === "playlist" || p.list) {
      id = p.list || "";
      label = "YouTube playlist";
    } else if (seg(0) === "channel") {
      id = seg(1);
      label = "YouTube channel";
    } else if (seg(0) === "c" || seg(0) === "user") {
      id = seg(1);
      label = "YouTube channel (legacy name)";
    } else if (seg(0).charAt(0) === "@") {
      id = seg(0);
      label = "YouTube handle";
    }
    const t = parseMediaTime(p.t || p.start || u.hash.replace(/^t=/, ""));
    if (t != null) extras.push(ex("Timestamp", formatSeconds(t) + "  (" + t + "s)"));
    if (p.list && label === "YouTube video") extras.push(ex("Also in playlist", p.list));
    if (p.index) extras.push(ex("Playlist index", p.index));
    if (id && label === "YouTube video") extras.push(ex("Thumbnail", "https://img.youtube.com/vi/" + id + "/maxresdefault.jpg"));
    return {
      service: label,
      kind: "video",
      id,
      extras,
      note: (t != null ? "There is a timestamp, so something specific happens at that moment. " : "") + "Check the description, pinned comment, auto-generated subtitles (often edited to carry the message) and the thumbnail file itself. Video IDs are 11 base64url chars."
    };
  }
  if (h === "discord.gg" || (h === "discord.com" || h === "discordapp.com") && (seg(0) === "invite" || seg(0) === "friend-invite")) {
    const code = h === "discord.gg" ? seg(0) : seg(1);
    return {
      service: "Discord invite",
      kind: "invite",
      id: code,
      extras: [ex("Vanity?", /^[a-zA-Z0-9-]{2,10}$/.test(code) && !/^[a-zA-Z0-9]{7,10}$/.test(code) ? "looks like a custom vanity code" : "looks like a generated code")],
      note: "An invite code alone reveals nothing about the server. Codes expire. If it is dead, the code string itself may be the answer (read it as text)."
    };
  }
  if ((h === "discord.com" || h === "discordapp.com" || h === "ptb.discord.com" || h === "canary.discord.com") && seg(0) === "channels") {
    const guild = seg(1),
      channel = seg(2),
      message = seg(3);
    const extras = [];
    if (guild && guild !== "@me") {
      const d = snowflakeDate(guild, DISCORD_EPOCH);
      if (d) extras.push(ex("Server created", d));
    }
    if (channel) {
      const d = snowflakeDate(channel, DISCORD_EPOCH);
      if (d) extras.push(ex("Channel created", d));
    }
    if (message) {
      const d = snowflakeDate(message, DISCORD_EPOCH);
      if (d) extras.push(ex("Message posted", d));
    }
    if (guild === "@me") extras.push(ex("Scope", "a DM, not a server"));
    return {
      service: "Discord message link",
      kind: "message",
      id: message || channel || guild,
      extras: [ex("Guild ID", guild), ex("Channel ID", channel)].concat(message ? [ex("Message ID", message)] : []).concat(extras),
      note: "Snowflake timestamps are decoded above; they tell you when the server, channel and message were created without joining anything. A message far older than the channel means it was linked from elsewhere."
    };
  }
  if (host === "cdn.discordapp.com" || host === "media.discordapp.net" || host === "images-ext-1.discordapp.net") {
    const isAttachment = seg(0) === "attachments";
    const channel = isAttachment ? seg(1) : "";
    const message = isAttachment ? seg(2) : "";
    const file = isAttachment ? safeDecodeURI(seg(3) || "") : safeDecodeURI(s[s.length - 1] || "");
    const extras = [];
    if (file) extras.push(ex("Filename", file));
    if (channel) {
      const d = snowflakeDate(channel, DISCORD_EPOCH);
      if (d) extras.push(ex("Channel created", d));
    }
    if (message) {
      const d = snowflakeDate(message, DISCORD_EPOCH);
      if (d) extras.push(ex("Uploaded (message time)", d));
    }
    if (p.ex) {
      const d = hexEpochDate(p.ex);
      if (d) extras.push(ex("Signed link expires", d));
    }
    if (p.is) {
      const d = hexEpochDate(p.is);
      if (d) extras.push(ex("Signature issued", d));
    }
    return {
      service: "Discord CDN attachment",
      kind: "file",
      id: message || file,
      extras,
      note: "Modern Discord CDN links are signed and expire (see above); a dead link needs a fresh one from the message. The original filename survives in the URL and is often the clue. Download and check trailing bytes."
    };
  }
  if (h === "prnt.sc" || h === "prntscr.com" || h === "lightshot.cc" || host === "image.prntscr.com") {
    const id = seg(0).replace(/\.[a-z]+$/i, "");
    return {
      service: "Lightshot screenshot",
      kind: "image",
      id,
      extras: [ex("ID length", id.length + " chars"), ex("Adjacent IDs", "IDs are sequential base36; try neighbours of " + id)],
      note: "Lightshot IDs are short and sequential, so the screenshots taken around the same time sit at adjacent IDs. Puzzle setters use that deliberately. Walk the ID up and down a few steps."
    };
  }
  if (h === "open.spotify.com" || h === "spotify.com" || h === "play.spotify.com") {
    const type = seg(0) === "intl-en" ? seg(1) : seg(0);
    const id = seg(0) === "intl-en" ? seg(2) : seg(1);
    const extras = [ex("Type", type), ex("URI form", "spotify:" + type + ":" + id)];
    if (p.si) extras.push(ex("Share token (si)", p.si + " — identifies who shared it, strip it"));
    if (p.t) extras.push(ex("Start time", p.t + "s"));
    return {
      service: "Spotify",
      kind: "audio",
      id,
      extras,
      note: "Track/album/playlist IDs are 22 base62 chars. Look at playlist track order first letters, track titles, and the playlist description; that is where the message usually is."
    };
  }
  if (h === "desmos.com") {
    if (seg(0) === "calculator") {
      return {
        service: "Desmos graph",
        kind: "other",
        id: seg(1),
        extras: [ex("Saved state API", "https://www.desmos.com/calculator/" + seg(1) + " loads a JSON state blob")],
        note: "Open it and look at the expression list, including expressions that are hidden (eye toggled off) or folded into a collapsed folder. Also check the graph title and any note-type expressions."
      };
    }
    return {
      service: "Desmos",
      kind: "other",
      id: s.join("/"),
      extras: [],
      note: "Check hidden and folded expressions in the expression list."
    };
  }
  if (h === "dropbox.com" || h === "dropboxusercontent.com") {
    const id = seg(0) === "s" ? seg(1) : seg(0) === "scl" ? seg(2) : s[s.length - 1];
    const extras = [ex("Force raw download", u.raw.split("?")[0] + "?dl=1"), ex("Inline preview", u.raw.split("?")[0] + "?raw=1")];
    if (p.rlkey) extras.push(ex("rlkey", p.rlkey + " — required, do not strip it"));
    return {
      service: "Dropbox",
      kind: "file",
      id,
      extras,
      note: "Swap dl=0 for dl=1 to get the file instead of the preview page. Keep the rlkey parameter or the link 404s."
    };
  }
  if (h === "wetransfer.com" || h === "we.tl") {
    return {
      service: "WeTransfer",
      kind: "file",
      id: s.join("/") || u.raw,
      extras: [],
      note: "WeTransfer links expire after about a week. If it is dead the transfer is gone; the ID is not recoverable. Check whether the puzzle mirrors the file elsewhere."
    };
  }
  if (h === "gofile.io" || h === "anonfiles.com" || h === "bayfiles.com" || h === "catbox.moe" || host === "files.catbox.moe" || h === "litterbox.catbox.moe" || h === "pixeldrain.com" || h === "krakenfiles.com" || h === "send.now" || h === "file.io") {
    const id = seg(0) === "d" || seg(0) === "u" || seg(0) === "f" ? seg(1) : seg(0);
    const names = {
      "gofile.io": "Gofile",
      "anonfiles.com": "Anonfiles (dead)",
      "bayfiles.com": "Bayfiles",
      "catbox.moe": "Catbox",
      "pixeldrain.com": "Pixeldrain",
      "krakenfiles.com": "KrakenFiles",
      "file.io": "file.io (one-shot)"
    };
    return {
      service: (names[h] || h) + " file host",
      kind: "file",
      id: id || s.join("/"),
      extras: host === "files.catbox.moe" ? [ex("Direct file", u.raw)] : [],
      note: "Anonymous file host. Download and inspect the bytes: check the real magic number against the extension, look for appended archives, and run strings over it."
    };
  }
  if (h === "mega.nz" || h === "mega.co.nz") {
    const id = seg(0) === "file" || seg(0) === "folder" ? seg(1) : u.hash.split("!")[1] || "";
    const key = u.hash.indexOf("!") >= 0 ? u.hash.split("!").pop() : u.hash;
    return {
      service: "MEGA",
      kind: "file",
      id,
      extras: key ? [ex("Decryption key (fragment)", key), ex("Important", "the part after # never reaches MEGA's server, so a link without it is useless")] : [ex("Missing key", "no fragment — this link cannot decrypt anything")],
      note: "MEGA links are useless without the key after the #. If the puzzle gave you a link with the key stripped, finding the key IS the puzzle."
    };
  }
  if (h === "steamcommunity.com" || h === "store.steampowered.com") {
    if (seg(0) === "profiles") {
      const id64 = seg(1);
      const parts = steamIdParts(id64);
      const extras = [];
      if (parts) {
        extras.push(ex("Account ID", parts.account));
        extras.push(ex("Legacy SteamID", parts.legacy));
      }
      return {
        service: "Steam profile",
        kind: "social",
        id: id64,
        extras,
        note: "SteamID64 minus 76561197960265728 gives the account ID (shown above). Profile comments, the custom URL history and the showcase text are the usual hiding places."
      };
    }
    if (seg(0) === "id") return {
      service: "Steam profile (vanity)",
      kind: "social",
      id: seg(1),
      extras: [],
      note: "Vanity URL, not the numeric ID. The vanity string itself is sometimes the message."
    };
    if (seg(0) === "app") return {
      service: "Steam store page",
      kind: "other",
      id: seg(1),
      extras: [],
      note: "App ID. Check the store page's news posts and the community hub for the puzzle content."
    };
    if (seg(0) === "sharedfiles") return {
      service: "Steam Workshop item",
      kind: "file",
      id: p.id || seg(1),
      extras: [],
      note: "Workshop items carry descriptions and change notes; check the revision history."
    };
  }
  if (h === "github.com") {
    if (s.length >= 4 && (seg(2) === "blob" || seg(2) === "raw")) {
      const raw = "https://raw.githubusercontent.com/" + seg(0) + "/" + seg(1) + "/" + s.slice(3).join("/");
      return {
        service: "GitHub file",
        kind: "code",
        id: seg(0) + "/" + seg(1),
        extras: [ex("Raw file", raw), ex("Path", s.slice(3).join("/")), ex("Line anchor", u.hash || "(none)")],
        note: "Fetch the raw form for exact bytes. Then check git history: deleted commits, branch names and commit messages are the classic place a payload sits."
      };
    }
    if (seg(2) === "commit") return {
      service: "GitHub commit",
      kind: "code",
      id: seg(3),
      extras: [ex("Repo", seg(0) + "/" + seg(1)), ex("Patch", u.raw + ".patch")],
      note: "Append .patch or .diff to see the full change including whitespace. Commit messages and author dates are often the payload."
    };
    if (seg(2) === "issues" || seg(2) === "pull") return {
      service: "GitHub " + seg(2),
      kind: "code",
      id: seg(3),
      extras: [ex("Repo", seg(0) + "/" + seg(1))],
      note: "Edited comments keep an edit history behind the pencil icon. Check it."
    };
    if (s.length >= 2) return {
      service: "GitHub repository",
      kind: "code",
      id: seg(0) + "/" + seg(1),
      extras: [ex("All branches", u.raw + "/branches"), ex("Commit history", u.raw + "/commits")],
      note: "Check every branch, all tags, and the full commit log. Orphaned branches and force-pushed commits are still reachable via the events API."
    };
    if (s.length === 1) return {
      service: "GitHub user/org",
      kind: "social",
      id: seg(0),
      extras: [ex("Gists", "https://gist.github.com/" + seg(0))],
      note: "Check their gists and starred repos as well as the profile README."
    };
  }
  if (h === "gist.github.com" || h === "gist.githubusercontent.com") {
    const id = s.length >= 2 ? seg(1) : seg(0);
    return {
      service: "GitHub Gist",
      kind: "text paste",
      id,
      extras: [ex("Raw", "https://gist.githubusercontent.com/" + seg(0) + "/" + id + "/raw"), ex("Revisions", u.raw + "/revisions")],
      note: "Gists are git repos: the revision list shows every earlier version, and earlier versions are frequently where the real content is."
    };
  }
  if (h === "raw.githubusercontent.com") {
    return {
      service: "GitHub raw file",
      kind: "code",
      id: seg(0) + "/" + seg(1),
      extras: [ex("Ref", seg(2)), ex("Path", s.slice(3).join("/"))],
      note: "Already the raw bytes. Swap the ref for another branch or a commit SHA to see other versions."
    };
  }
  if (h === "reddit.com" || h === "redd.it" || h === "old.reddit.com" || host === "old.reddit.com" || h === "i.redd.it" || h === "v.redd.it") {
    if (h === "i.redd.it" || host === "i.redd.it") return {
      service: "Reddit image",
      kind: "image",
      id: seg(0),
      extras: [],
      note: "Direct image host. Download the original and check the bytes."
    };
    if (h === "v.redd.it" || host === "v.redd.it") return {
      service: "Reddit video",
      kind: "video",
      id: seg(0),
      extras: [ex("Note", "audio is a separate DASH_audio.mp4 track")],
      note: "Reddit splits video and audio; the audio track is a separate file and is sometimes where the message is."
    };
    const ci = s.indexOf("comments");
    const id = ci >= 0 ? seg(ci + 1) : h === "redd.it" ? seg(0) : s[s.length - 1];
    const extras = [ex("JSON view", "https://old.reddit.com/comments/" + id + ".json")];
    if (ci >= 0 && s[ci + 3]) extras.push(ex("Specific comment", s[ci + 3]));
    if (ci > 0) extras.push(ex("Subreddit", seg(ci - 1)));
    return {
      service: "Reddit post",
      kind: "social",
      id,
      extras,
      note: "Append .json to any Reddit URL for the raw post including edited-out text and removed comments' metadata. Also check the post on a Reddit mirror for deleted content."
    };
  }
  if (h === "twitter.com" || h === "x.com" || h === "fxtwitter.com" || h === "vxtwitter.com" || h === "nitter.net") {
    const si = s.indexOf("status");
    if (si >= 0) {
      const id = seg(si + 1).replace(/[^0-9]/g, "");
      const d = snowflakeDate(id, TWITTER_EPOCH);
      const extras = [ex("Author handle", seg(0))];
      if (d) extras.push(ex("Tweet posted (from ID)", d));
      if (p.t) extras.push(ex("Tracking param t", p.t + " — strip it"));
      return {
        service: "Twitter/X post",
        kind: "social",
        id,
        extras,
        note: "Tweet IDs are snowflakes, so the post time is decoded above without loading anything. Use a nitter instance or the Wayback Machine to read deleted tweets, and check the image URLs for :orig sized originals."
      };
    }
    return {
      service: "Twitter/X profile",
      kind: "social",
      id: seg(0),
      extras: [],
      note: "Check pinned tweets, the banner and avatar images at full size, and the bio link."
    };
  }
  if (h === "twitch.tv" || h === "clips.twitch.tv") {
    if (seg(0) === "videos") return {
      service: "Twitch VOD",
      kind: "video",
      id: seg(1),
      extras: p.t ? [ex("Timestamp", p.t)] : [],
      note: "VODs expire. If the timestamp param is set, something specific happens there. Check whether a clip or a mirror survives."
    };
    if (h === "clips.twitch.tv" || seg(1) === "clip") return {
      service: "Twitch clip",
      kind: "video",
      id: h === "clips.twitch.tv" ? seg(0) : seg(2),
      extras: [],
      note: "Clip slugs are auto-generated adjective-noun strings; the slug is rarely the clue, the content is."
    };
    return {
      service: "Twitch channel",
      kind: "video",
      id: seg(0),
      extras: [],
      note: "Check the channel's About panels and past broadcasts."
    };
  }
  if (h === "vimeo.com" || h === "player.vimeo.com") {
    const id = s.filter(x => /^\d+$/.test(x))[0] || seg(0);
    const extras = [];
    if (u.hash && /^t=/.test(u.hash)) extras.push(ex("Timestamp", u.hash.replace(/^t=/, "")));
    if (s.length > 1 && /^[0-9a-f]{8,}$/.test(s[1])) extras.push(ex("Unlisted hash", s[1] + " — required for private videos"));
    return {
      service: "Vimeo",
      kind: "video",
      id,
      extras,
      note: "Unlisted videos need the hash after the numeric ID. Check the video description and any password hint."
    };
  }
  if (h === "soundcloud.com" || h === "on.soundcloud.com" || h === "snd.sc") {
    return {
      service: "SoundCloud",
      kind: "audio",
      id: s.join("/"),
      extras: s.length > 1 ? [ex("Artist", seg(0)), ex("Track", seg(1))] : [],
      note: "Open the waveform comments; messages are pinned at specific seconds. Also run a spectrogram over the audio, that is the classic audio-stego move."
    };
  }
  if (h === "web.archive.org" || h === "web.archive.org.wstub.archive.org") {
    const m = u.path.match(/^\/web\/(\d{4,17})([a-z_]*)\/(.+)$/i);
    if (m) {
      const iso = waybackStamp(m[1]);
      const inner = m[3];
      const extras = [ex("Archived URL", inner)];
      if (iso) extras.push(ex("Capture time", iso));
      if (m[2]) extras.push(ex("Modifier", m[2] + (m[2] === "id_" ? " (original unrewritten bytes)" : m[2] === "im_" ? " (image, unrewritten)" : "")));
      extras.push(ex("Raw original bytes", "https://web.archive.org/web/" + m[1] + "id_/" + inner));
      extras.push(ex("All captures", "https://web.archive.org/web/*/" + inner));
      return {
        service: "Wayback Machine",
        kind: "archive",
        id: m[1],
        extras,
        note: "Use the id_ suffix to get the untouched original bytes instead of Wayback's rewritten HTML. Then diff captures either side of this timestamp; the change between them is usually the point."
      };
    }
    return {
      service: "Wayback Machine",
      kind: "archive",
      id: u.path,
      extras: [],
      note: "Wayback URL without a standard /web/TIMESTAMP/ shape."
    };
  }
  if (ARCHIVE_TODAY.indexOf(h) >= 0) {
    const id = seg(0) === "newest" || seg(0) === "oldest" ? seg(1) : seg(0);
    const inner = u.path.match(/\/(https?:\/\/.+)$/);
    const extras = [];
    if (inner) extras.push(ex("Archived URL", safeDecodeURI(inner[1])));
    if (/^\d{4}/.test(seg(0))) {
      const iso = waybackStamp(seg(0));
      if (iso) extras.push(ex("Requested capture time", iso));
    }
    return {
      service: "archive.today",
      kind: "archive",
      id,
      extras,
      note: "Short codes are 5 chars. Add /newest/ or /oldest/ before a full URL to jump between captures of the same page."
    };
  }
  if (h === "webcache.googleusercontent.com") {
    const q = String(p.q || "");
    const inner = q.replace(/^cache:/, "").replace(/^[0-9A-Za-z_-]{10,}:/, "");
    return {
      service: "Google Cache (retired)",
      kind: "archive",
      id: inner,
      extras: [ex("Cached URL", inner), ex("Warning", "Google removed the cache: operator, use Wayback instead")],
      note: "Google Cache is gone. Take the inner URL and look it up on web.archive.org or archive.today instead."
    };
  }
  if (h === "t.me" || h === "telegram.me" || h === "telegram.dog") {
    if (seg(0) === "s") return {
      service: "Telegram channel preview",
      kind: "social",
      id: seg(1),
      extras: [],
      note: "The /s/ preview renders without the app and is readable without joining. Scroll back through the whole history."
    };
    if (seg(0) === "joinchat" || seg(0).charAt(0) === "+") return {
      service: "Telegram private invite",
      kind: "invite",
      id: seg(0) === "joinchat" ? seg(1) : seg(0),
      extras: [],
      note: "Private invite hash. It reveals nothing about the group until used, and it can be revoked."
    };
    const msg = seg(1);
    return {
      service: "Telegram channel",
      kind: "social",
      id: seg(0),
      extras: msg && /^\d+$/.test(msg) ? [ex("Message number", msg), ex("Web preview", "https://t.me/s/" + seg(0) + "/" + msg)] : [ex("Web preview", "https://t.me/s/" + seg(0))],
      note: "Message numbers are sequential per channel, so neighbouring numbers are the surrounding messages. Use the /s/ preview to read without joining."
    };
  }
  if (PASTE_HOSTS[h]) {
    const id = seg(0) === "raw" || seg(0) === "p" ? seg(1) : seg(0);
    const extras = [];
    if (h === "rentry.co" || h === "rentry.org") extras.push(ex("Raw markdown", "https://rentry.co/" + id + "/raw"));
    if (h === "justpaste.it") extras.push(ex("Note", "JustPaste.it keeps edit history on some pastes"));
    if (/privatebin|0bin|zerobin/.test(h) && u.hash) extras.push(ex("Decryption key (fragment)", u.hash + " — the server never sees this"));
    return {
      service: PASTE_HOSTS[h],
      kind: "text paste",
      id: id || u.path,
      extras,
      note: (/privatebin|0bin|zerobin/.test(h) ? "Zero-knowledge paste: the key after the # decrypts it client-side, so a link without a fragment is unopenable. " : "") + "Get the raw form so whitespace survives; trailing spaces and tabs are a common payload."
    };
  }
  if (h === "gchq.github.io" && /CyberChef/i.test(u.path)) {
    const frag = u.hash;
    const extras = [];
    const recipe = frag.match(/recipe=([^&]*)/);
    const input = frag.match(/input=([^&]*)/);
    if (recipe) extras.push(ex("Recipe", safeDecodeURI(recipe[1]).slice(0, 800)));
    if (input) {
      const enc = safeDecodeURI(input[1]);
      extras.push(ex("Input (raw)", enc.slice(0, 400)));
      const b = base64ToBytes(enc);
      const dec = b ? bytesToText(b) : null;
      if (dec && printableFraction(dec) > 0.85) extras.push(ex("Input (base64-decoded)", dec.slice(0, 800)));
    }
    return {
      service: "CyberChef",
      kind: "tool",
      id: "recipe",
      extras,
      note: "The whole payload travels in the fragment: the recipe tells you which operations the setter used and the input is the ciphertext, usually base64. Both are decoded above without opening CyberChef."
    };
  }
  if (h === "cryptii.com" || h === "dcode.fr" || h === "rot13.com" || h === "quipqiup.com" || h === "boxentriq.com") {
    const extras = [];
    if (u.hash) {
      extras.push(ex("Fragment", safeDecodeURI(u.hash).slice(0, 600)));
      const b = base64ToBytes(u.hash.replace(/^[^A-Za-z0-9+/_-]*/, ""));
      const dec = b ? bytesToText(b) : null;
      if (dec && printableFraction(dec) > 0.85) extras.push(ex("Fragment base64-decoded", dec.slice(0, 600)));
    }
    if (u.search) extras.push(ex("Query", safeDecodeURI(u.search).slice(0, 600)));
    if (s.length) extras.push(ex("Path", "/" + s.join("/")));
    return {
      service: (h === "cryptii.com" ? "Cryptii" : h === "dcode.fr" ? "dCode" : h) + " (cipher tool)",
      kind: "tool",
      id: s.join("/") || "(root)",
      extras,
      note: "These tools carry state in the URL. The path names the cipher the setter was using, and the fragment or query holds the actual text. That combination usually tells you the whole answer."
    };
  }
  if (IPFS_GATEWAYS.indexOf(h) >= 0 || u.protocol === "ipfs" || u.protocol === "ipns") {
    const idx = s.indexOf("ipfs");
    const cid = u.protocol === "ipfs" || u.protocol === "ipns" ? u.host || seg(0) : idx >= 0 ? seg(idx + 1) : seg(0);
    return {
      service: "IPFS",
      kind: "file",
      id: cid,
      extras: [ex("Try another gateway", "https://ipfs.io/ipfs/" + cid), ex("CID version", /^Qm/.test(cid) ? "v0 (base58, starts Qm)" : /^baf/.test(cid) ? "v1 (base32, starts baf)" : "unknown")],
      note: "The CID is content-addressed, so the same CID is the same bytes on every gateway. If one gateway 504s, try another. CIDs never expire but content can stop being pinned."
    };
  }
  if (h === "onion" || /\.onion$/.test(host)) {
    return {
      service: "Tor hidden service",
      kind: "other",
      id: host,
      extras: [ex("Address version", host.split(".")[0].length === 56 ? "v3 (56 chars, current)" : "v2 (16 chars, dead since 2021)")],
      note: host.split(".")[0].length === 16 ? "v2 onion addresses were shut off in 2021, so this will not resolve. The 16-char string may still be meaningful as text." : "Needs Tor Browser to open. The address is a public key hash, so nothing about the content can be derived from it."
    };
  }
  if (u.source === "ip" || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split(".").map(Number);
    let scope = "public";
    if (parts[0] === 10) scope = "private (10.0.0.0/8)";else if (parts[0] === 192 && parts[1] === 168) scope = "private (192.168.0.0/16)";else if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) scope = "private (172.16.0.0/12)";else if (parts[0] === 127) scope = "loopback";else if (parts[0] === 169 && parts[1] === 254) scope = "link-local";
    const asInt = ((parts[0] * 256 + parts[1]) * 256 + parts[2]) * 256 + parts[3];
    const extras = [ex("Scope", scope), ex("As a 32-bit integer", String(asInt)), ex("As hex", "0x" + asInt.toString(16))];
    if (u.port) extras.push(ex("Port", u.port));
    if (u.path && u.path !== "/") extras.push(ex("Path", u.path));
    return {
      service: "Raw IP address",
      kind: "other",
      id: host,
      extras,
      note: scope.indexOf("private") === 0 || scope === "loopback" ? "This address is not routable on the internet, so it is either a clue about someone's local network or the number itself is the message (try the integer and hex forms)." : "A bare IP in a puzzle usually means a self-hosted service. The integer and hex forms are shown in case the number itself is the answer."
    };
  }
  if (h === "instagram.com" || h === "ddinstagram.com") {
    if (seg(0) === "p" || seg(0) === "reel" || seg(0) === "tv") {
      const code = seg(1);
      return {
        service: "Instagram " + seg(0),
        kind: "image",
        id: code,
        extras: [ex("Shortcode", code + " — base64-ish encoding of the numeric media ID")],
        note: "The shortcode decodes to the numeric media ID, which is ordered by time. Captions and alt text carry the payload more often than the image."
      };
    }
    return {
      service: "Instagram profile",
      kind: "social",
      id: seg(0),
      extras: [],
      note: "Check the bio link, highlights and the tagged tab."
    };
  }
  if (h === "tiktok.com" || h === "vm.tiktok.com") {
    if (h === "vm.tiktok.com") return {
      service: "TikTok short link",
      kind: "shortener",
      id: seg(0),
      extras: [],
      note: "Shortened, destination unknown from the URL alone."
    };
    const vi = s.indexOf("video");
    return {
      service: "TikTok video",
      kind: "video",
      id: vi >= 0 ? seg(vi + 1) : s.join("/"),
      extras: [ex("Author", seg(0))],
      note: "Video IDs embed a creation timestamp in their high bits. Check the caption, the sound name, and pinned comments."
    };
  }
  if (h === "facebook.com" || h === "fb.com" || h === "fb.watch") {
    return {
      service: "Facebook",
      kind: "social",
      id: p.story_fbid || p.fbid || s.join("/"),
      extras: p.id ? [ex("Profile id", p.id)] : [],
      note: "Facebook links are noisy; strip everything except the fbid. Most content needs a login, so look for a mirror."
    };
  }
  if (h === "pinterest.com" || h === "pin.it") {
    return {
      service: "Pinterest",
      kind: "image",
      id: seg(1) || seg(0),
      extras: [],
      note: "The pin links back to a source URL, which is usually the real target."
    };
  }
  if (h === "wikipedia.org" || /\.wikipedia\.org$/.test(host) || h === "wikimedia.org" || /\.wikimedia\.org$/.test(host)) {
    const title = s[s.length - 1] ? safeDecodeURI(s[s.length - 1]) : p.title || "";
    const extras = [ex("Article", title.replace(/_/g, " "))];
    if (p.oldid) extras.push(ex("Specific revision (oldid)", p.oldid + " — this is a pinned old version, diff it against current"));
    if (p.diff) extras.push(ex("Diff", p.diff));
    if (u.hash) extras.push(ex("Section anchor", safeDecodeURI(u.hash)));
    return {
      service: "Wikipedia",
      kind: "document",
      id: title,
      extras,
      note: (p.oldid ? "An oldid means the setter pinned one specific revision. Diff it against the current article, the difference is the message. " : "") + "Check the talk page and the article's edit history."
    };
  }
  if (h === "pastebin.pl" || h === "paste2.org" || h === "codepen.io" || h === "jsfiddle.net" || h === "replit.com" || h === "glitch.com") {
    return {
      service: h,
      kind: "code",
      id: s.join("/"),
      extras: [],
      note: "Code sandbox. Look at every file in the project, including ones not imported by the entry point, and at the HTML comments."
    };
  }
  if (h === "onedrive.live.com" || h === "1drv.ms" || h === "sharepoint.com" || /\.sharepoint\.com$/.test(host)) {
    return {
      service: "Microsoft OneDrive/SharePoint",
      kind: "file",
      id: p.resid || p.id || s.join("/"),
      extras: p.authkey ? [ex("authkey", p.authkey + " — required for anonymous access")] : [],
      note: "Needs the authkey for anonymous access. Try appending &download=1 to get the raw file."
    };
  }
  return null;
}

// ---------------------------------------------------------------------
// generic structure breakdown for anything unrecognised
// ---------------------------------------------------------------------

function structureOf(u) {
  const rows = [];
  if (u.host) rows.push(ex("Host", u.host + (u.port ? ":" + u.port : "")));
  if (u.protocol && u.protocol !== "https") rows.push(ex("Scheme", u.protocol));
  if (u.segs.length) {
    u.segs.forEach((seg, i) => {
      const dec = safeDecodeURI(seg);
      rows.push(ex("Path segment " + (i + 1), dec === seg ? seg : seg + "   →   " + dec));
    });
  } else if (u.path && u.path !== "/") rows.push(ex("Path", u.path));
  const keys = Object.keys(u.params);
  for (const k of keys.slice(0, 12)) rows.push(ex("Query  " + k, u.params[k] === "" ? "(empty)" : u.params[k]));
  if (u.hash) {
    const dec = safeDecodeURI(u.hash);
    rows.push(ex("Fragment (#)", dec === u.hash ? u.hash : u.hash + "   →   " + dec));
  }
  return rows;
}
function payloadScan(u) {
  const hits = [];
  const seen = new Set();
  const consider = (where, value) => {
    if (!value || seen.has(value)) return;
    seen.add(value);
    const decodedOnce = safeDecodeURI(value);
    const b = base64Peek(decodedOnce) || base64Peek(value);
    if (b) {
      hits.push({
        where,
        value: value.slice(0, 90),
        how: "base64",
        text: b.slice(0, 600)
      });
      return;
    }
    const x = hexPeek(decodedOnce) || hexPeek(value);
    if (x) {
      hits.push({
        where,
        value: value.slice(0, 90),
        how: "hex",
        text: x.slice(0, 600)
      });
      return;
    }
    if (decodedOnce !== value && /[A-Za-z]{3}/.test(decodedOnce)) {
      hits.push({
        where,
        value: value.slice(0, 90),
        how: "percent-encoding",
        text: decodedOnce.slice(0, 600)
      });
    }
  };
  u.segs.forEach((seg, i) => consider("path segment " + (i + 1), seg));
  Object.keys(u.params).forEach(k => consider("query " + k, u.params[k]));
  if (u.hash) {
    consider("fragment", u.hash);
    u.hash.split(/[&=?/]/).forEach(part => {
      if (part.length >= 12) consider("fragment part", part);
    });
  }
  return hits;
}
function analyzeOne(item) {
  const u = parseLink(item.raw, item.source);
  let card;
  try {
    card = identify(u);
  } catch (e) {
    card = null;
  }
  if (!card) {
    card = {
      service: u.host ? u.host : "Unrecognised",
      kind: "other",
      id: "",
      extras: [],
      note: "Not a service this tool has a specific reader for, but the shape of the URL is often the clue: odd path segments, a long query value, or anything after the # .",
      unrecognised: true
    };
  }
  card.raw = item.raw;
  card.url = u;
  card.structure = structureOf(u);
  let payloads = [];
  try {
    payloads = payloadScan(u);
  } catch (e) {
    payloads = [];
  }
  if (!card.unrecognised) {
    // A recognised card has already explained its own ids and fragments; only
    // keep scan hits that say something the card did not.
    const known = (card.extras || []).map(e => String(e.value));
    payloads = payloads.filter(pl => pl.how !== "percent-encoding" && !known.some(v => v.indexOf(pl.text) >= 0 || pl.text.indexOf(v) >= 0));
  }
  const seenText = new Set();
  card.payloads = payloads.filter(pl => {
    if (seenText.has(pl.text)) return false;
    seenText.add(pl.text);
    return true;
  });
  return card;
}
function analyzeAll(text) {
  const out = {
    cards: [],
    total: 0,
    recognised: 0,
    shorteners: 0,
    truncated: false
  };
  let items = [];
  try {
    items = extractLinks(text);
  } catch (e) {
    items = [];
  }
  out.truncated = items.length >= MAX_LINKS;
  for (const item of items) {
    let card;
    try {
      card = analyzeOne(item);
    } catch (e) {
      card = {
        service: "Unparseable",
        kind: "other",
        id: "",
        extras: [],
        note: "This string could not be parsed as a URL.",
        raw: item.raw,
        url: {
          segs: [],
          params: {},
          hash: ""
        },
        structure: [],
        payloads: [],
        unrecognised: true
      };
    }
    out.cards.push(card);
  }
  out.total = out.cards.length;
  out.recognised = out.cards.filter(c => !c.unrecognised).length;
  out.shorteners = out.cards.filter(c => c.kind === "shortener").length;
  return out;
}

return analyzeAll;
})();
