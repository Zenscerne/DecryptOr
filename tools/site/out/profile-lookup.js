// Generated from profile-lookup.jsx by tools/build.js — do not edit.
// Profile Lookup: pick a site, type a username or an id, and get that account's
// profile picture, banner and public details.
//
// Two serverless functions do the work, because the page cannot. The site's
// Content-Security-Policy is connect-src 'self' and img-src 'self' data:, so the
// browser may neither call another site's API nor load another site's picture:
//   /api/profile    looks the account up and returns one normalised record
//   /api/pfp-image  relays one picture from a fixed list of known CDNs
// Public, unauthenticated pages and APIs only: one profile per request, no
// logins, no bulk collection.

const {
  useState,
  useCallback,
  useEffect,
  useRef,
  useMemo
} = React;
const Kit = window.createToolKit(React);
const {
  colors,
  fonts,
  smallLabel
} = Kit;
const {
  ink,
  inkDim
} = colors;
const sectionTitle = {
  margin: 0,
  textAlign: "center",
  font: "700 clamp(1.5rem,4vw,1.9rem)/1.1 " + fonts.display,
  letterSpacing: ".05em",
  color: "var(--iXffffff)",
  get textShadow() {
    return Kit.sectionTitleGlow();
  },
  overflowWrap: "anywhere"
};
const ICON = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round",
  strokeLinejoin: "round"
};

// A plain line glyph per site, drawn here rather than loaded, so the chooser
// costs no requests and follows the theme like everything else.
const GLYPHS = {
  github: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("circle", {
    cx: "12",
    cy: "12",
    r: "8.4"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M9.2 20.2v-2.9c0-.9.3-1.5.8-1.9-2.6-.3-4.1-1.4-4.1-4.2 0-.9.3-1.6.8-2.2-.2-.6-.2-1.4.1-2.2 0 0 .7-.2 2.3.9a7.6 7.6 0 0 1 4 0c1.6-1.1 2.3-.9 2.3-.9.3.8.3 1.6.1 2.2.5.6.8 1.3.8 2.2 0 2.8-1.5 3.9-4.1 4.2.5.4.8 1 .8 2v2.8"
  })),
  gitlab: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("path", {
    d: "M12 20.4 4.2 14.6l1.4-5.1 2.1 5.1h8.6l2.1-5.1 1.4 5.1Z"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M5.6 9.5 4.2 4.2l3.5 5.3M18.4 9.5l1.4-5.3-3.5 5.3"
  })),
  reddit: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("circle", {
    cx: "12",
    cy: "13.4",
    r: "7.2"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: "9.3",
    cy: "12.9",
    r: ".95",
    fill: "currentColor",
    stroke: "none"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: "14.7",
    cy: "12.9",
    r: ".95",
    fill: "currentColor",
    stroke: "none"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M9.4 16.3c1.5 1.1 3.7 1.1 5.2 0M12 6.2V3.9l3.6-.8"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: "16.4",
    cy: "2.9",
    r: "1.2"
  })),
  bluesky: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("path", {
    d: "M12 10.8C10.4 7.6 7 4.4 4.9 4.1 2.9 3.9 2.6 5.6 2.9 7.6c.3 2 1.8 6.6 3.9 7.3 1.2.4 2.9.1 5.2-2.2"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M12 10.8c1.6-3.2 5-6.4 7.1-6.7 2-.2 2.3 1.5 2 3.5-.3 2-1.8 6.6-3.9 7.3-1.2.4-2.9.1-5.2-2.2"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M12 12.7v6.9"
  })),
  steam: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("circle", {
    cx: "12",
    cy: "12",
    r: "8.6"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: "15.1",
    cy: "9.2",
    r: "2.5"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: "8.4",
    cy: "15.1",
    r: "1.9"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M3.6 13.4 6.6 14.6M13.3 10.8 9.9 14"
  })),
  minecraft: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("rect", {
    x: "4.2",
    y: "4.2",
    width: "15.6",
    height: "15.6",
    rx: "1.2"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M8.4 9.2h1.9M13.7 9.2h1.9M8.8 14.4h6.4v2.2H8.8Z"
  })),
  chesscom: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("circle", {
    cx: "12",
    cy: "6.6",
    r: "2.4"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M9.6 9.6h4.8l-.9 3.6 1.7 4.2H8.8l1.7-4.2Z"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M6.6 20.4h10.8"
  })),
  scratch: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("circle", {
    cx: "12",
    cy: "12",
    r: "8.4"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M7.4 10.6c1.4-1.1 2.8-1.1 4.2 0M12.4 10.6c1.4-1.1 2.8-1.1 4.2 0M9 15.3c1.9 1.4 4.1 1.4 6 0"
  })),
  telegram: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("path", {
    d: "M20.6 4.4 2.9 11.2l4.9 1.7 1.8 5.4 2.6-3.1 4.4 3.2Z"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M7.8 12.9 20.6 4.4l-8.4 10.8"
  })),
  youtube: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("rect", {
    x: "2.8",
    y: "5.6",
    width: "18.4",
    height: "12.8",
    rx: "3.4"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M10.4 9.6l4.8 2.4-4.8 2.4Z"
  })),
  discord: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("path", {
    d: "M8.2 6.2C6 6.6 4.4 7.6 4.4 7.6c-1.9 3-2.3 6.6-2 9.8 1.5 1.1 3 1.8 4.4 2.2l1-1.6M15.8 6.2c2.2.4 3.8 1.4 3.8 1.4 1.9 3 2.3 6.6 2 9.8-1.5 1.1-3 1.8-4.4 2.2l-1-1.6"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M8.2 6.2 8.8 5c2-.4 4.4-.4 6.4 0l.6 1.2c-2.4-.5-5-.5-7.6 0Z"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: "9.4",
    cy: "13.2",
    r: "1.3"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: "14.6",
    cy: "13.2",
    r: "1.3"
  })),
  twitch: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("path", {
    d: "M4.2 3.6h15.6v10.2l-4.2 4.2h-3.3l-2.7 2.4v-2.4H4.2Z"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M11 7.6v4.4M15 7.6v4.4"
  })),
  twitter: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("path", {
    d: "M4.4 4.2 19.6 19.8M19.6 4.2 4.4 19.8"
  })),
  instagram: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("rect", {
    x: "4.2",
    y: "4.2",
    width: "15.6",
    height: "15.6",
    rx: "4.4"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: "12",
    cy: "12",
    r: "3.8"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: "16.6",
    cy: "7.4",
    r: "1",
    fill: "currentColor",
    stroke: "none"
  })),
  tiktok: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("path", {
    d: "M14.2 3.6v10.6a3.8 3.8 0 1 1-3.1-3.7"
  }), /*#__PURE__*/React.createElement("path", {
    d: "M14.2 3.6c.4 2.3 2 3.9 4.4 4.1"
  }))
};

// The chooser is drawn from this, so it needs no network. /api/profile fills in
// which of the credential-gated sites are actually switched on.
const SITES = [{
  id: "github",
  label: "GitHub",
  placeholder: "username",
  takes: "a username"
}, {
  id: "gitlab",
  label: "GitLab",
  placeholder: "username",
  takes: "a username"
}, {
  id: "reddit",
  label: "Reddit",
  placeholder: "username (no u/)",
  takes: "a username, without the u/"
}, {
  id: "bluesky",
  label: "Bluesky",
  placeholder: "handle, e.g. bsky.app",
  takes: "a handle like name.bsky.social, or a did:plc: identifier"
}, {
  id: "steam",
  label: "Steam",
  placeholder: "vanity name or 17-digit id",
  takes: "a custom URL name or a 17-digit SteamID64"
}, {
  id: "minecraft",
  label: "Minecraft",
  placeholder: "username or uuid",
  takes: "a username or an account UUID"
}, {
  id: "chesscom",
  label: "Chess.com",
  placeholder: "username",
  takes: "a username"
}, {
  id: "scratch",
  label: "Scratch",
  placeholder: "username",
  takes: "a username"
}, {
  id: "telegram",
  label: "Telegram",
  placeholder: "@handle",
  takes: "a public @handle"
}, {
  id: "youtube",
  label: "YouTube",
  placeholder: "@handle, UC… id or c/name",
  takes: "an @handle, a UC… channel id, or c/name"
}, {
  id: "discord",
  label: "Discord",
  placeholder: "user id (17–20 digits)",
  takes: "a numeric user id",
  needsKey: true,
  envHelp: "Discord lookups need a bot token — set DISCORD_BOT_TOKEN in Vercel."
}, {
  id: "twitch",
  label: "Twitch",
  placeholder: "username",
  takes: "a username",
  needsKey: true,
  envHelp: "Twitch lookups need an app registration — set TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET in Vercel."
}, {
  id: "twitter",
  label: "X/Twitter",
  placeholder: "@handle",
  takes: "an @handle",
  needsKey: true,
  envHelp: "X lookups need an API bearer token — set TWITTER_BEARER_TOKEN in Vercel."
}, {
  id: "instagram",
  label: "Instagram",
  placeholder: "not supported",
  unsupported: "Instagram has no public profile API any more: every route that still returns a picture needs a logged-in session or an app review, so this tool does not pretend to have one."
}, {
  id: "tiktok",
  label: "TikTok",
  placeholder: "not supported",
  unsupported: "TikTok's only public endpoint is its oEmbed, which returns the display name but no profile picture; everything that does carry the picture needs a signed, logged-in request."
}];
const SITES_BY_ID = Object.fromEntries(SITES.map(s => [s.id, s]));
const DEFAULT_SITE = "github";
const proxyUrl = (url, download) => "/api/pfp-image?u=" + encodeURIComponent(url) + (download ? "&dl=" + encodeURIComponent(download) : "");

// Sites hand back dates in two shapes: an ISO timestamp, and the words a page
// showed ("Joined Feb 19, 2012", "September 12, 2003"). Anything that parses as
// a date is shown as one with how long ago it was; anything else is shown as the
// site wrote it, never reinterpreted.
const RELATIVE_TIME = typeof Intl !== "undefined" && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat("en", {
  numeric: "always"
}) : null;
const TIME_UNITS = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];
function timeAgo(date) {
  if (!RELATIVE_TIME) return null;
  const secs = (date.getTime() - Date.now()) / 1000;
  for (const [unit, size] of TIME_UNITS) {
    if (Math.abs(secs) >= size) return RELATIVE_TIME.format(Math.round(secs / size), unit);
  }
  return "just now";
}
function formatJoined(raw) {
  const d = new Date(raw);
  if (isNaN(d) || d.getUTCFullYear() < 1990) return {
    main: String(raw),
    sub: null
  };
  const iso = /\d{4}-\d{2}-\d{2}T/.test(String(raw));
  return {
    main: d.toLocaleString("en-US", iso ? {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit"
    } : {
      month: "short",
      day: "numeric",
      year: "numeric"
    }),
    sub: timeAgo(d)
  };
}
function downloadThrough(url, name) {
  const a = document.createElement("a");
  a.href = proxyUrl(url, name);
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

// A button whose label reads "Copied" for a moment after a click.
function useCopyNote() {
  const [note, setNote] = useState(null);
  const copy = (text, okLabel = "Copied") => Kit.copyText(text).then(ok => {
    setNote(ok ? okLabel : "Copy Failed");
    setTimeout(() => setNote(null), 1800);
  });
  return [note, copy];
}
const CHECKER = "repeating-conic-gradient(rgba(236,237,238,.07) 0% 25%, transparent 0% 50%) 50% / 18px 18px";

// One picture, shown through the relay, with the size it really is underneath.
function Picture({
  url,
  kind,
  alt
}) {
  const [size, setSize] = useState(null);
  const [failed, setFailed] = useState(false);
  const wide = kind === "banner";
  useEffect(() => {
    setSize(null);
    setFailed(false);
  }, [url]);
  return /*#__PURE__*/React.createElement("div", {
    "data-picture": kind,
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: 8,
      width: "100%",
      minWidth: 0
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      placeItems: "center",
      width: wide ? "100%" : "min(100%, 15rem)",
      minHeight: wide ? 90 : 180,
      maxWidth: "100%",
      padding: 6,
      border: "1px solid " + colors.faint,
      background: CHECKER,
      overflow: "hidden"
    }
  }, failed ? /*#__PURE__*/React.createElement("span", {
    style: {
      font: "500 12.5px/1.6 " + fonts.body,
      color: colors.amber,
      textAlign: "center",
      padding: 10
    }
  }, "That picture wouldn't come through the relay. It may have been replaced since.") : /*#__PURE__*/React.createElement("img", {
    src: proxyUrl(url),
    alt: alt,
    onLoad: e => setSize({
      w: e.currentTarget.naturalWidth,
      h: e.currentTarget.naturalHeight
    }),
    onError: () => setFailed(true)
    // Never scaled up: a banner is normally far wider than the panel
    // and shrinks to fit, but a small one is shown at its own size
    // rather than blown up into a blur.
    ,
    style: {
      display: "block",
      maxWidth: "100%",
      maxHeight: wide ? 220 : 340,
      width: "auto",
      height: "auto",
      objectFit: "contain"
    }
  })), /*#__PURE__*/React.createElement("span", {
    "data-picture-size": kind,
    style: {
      ...smallLabel,
      textAlign: "center"
    }
  }, kind === "banner" ? "Banner" : "Picture", size ? ` · ${size.w} × ${size.h} px` : failed ? "" : " · Loading"));
}
function FieldRow({
  label,
  children,
  full
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: full ? {
      gridColumn: "1 / -1",
      minWidth: 0
    } : {
      minWidth: 0
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      ...smallLabel,
      marginBottom: 3
    }
  }, label), /*#__PURE__*/React.createElement("div", {
    style: {
      font: "500 13.5px/1.5 " + fonts.body,
      color: ink,
      overflowWrap: "anywhere"
    }
  }, children));
}
function ResultPanel({
  data,
  onCopyImage,
  copyNote
}) {
  const r = data.result;
  const joined = r.createdAt ? formatJoined(r.createdAt) : null;
  const site = SITES_BY_ID[data.site] || {
    label: data.siteLabel || data.site
  };
  return /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true,
    "data-panel": "result",
    "data-site": data.site
  }, /*#__PURE__*/React.createElement("h2", {
    style: sectionTitle
  }, r.displayName || r.handle || r.id), /*#__PURE__*/React.createElement("span", {
    style: {
      ...smallLabel,
      textAlign: "center"
    }
  }, site.label, r.handle && r.handle !== r.displayName ? " · " + r.handle : "", data.cached ? /*#__PURE__*/React.createElement("span", {
    title: "Reused from a lookup in the last few minutes"
  }, " \xB7 Cached") : null), r.avatarUrl ? /*#__PURE__*/React.createElement(Picture, {
    url: r.avatarUrl,
    kind: "avatar",
    alt: (r.displayName || r.handle || "") + " profile picture"
  }) : null, r.bannerUrl ? /*#__PURE__*/React.createElement(Picture, {
    url: r.bannerUrl,
    kind: "banner",
    alt: (r.displayName || r.handle || "") + " banner"
  }) : null, !r.avatarUrl && !r.bannerUrl ? /*#__PURE__*/React.createElement(Kit.Status, {
    kind: "warn"
  }, site.label, " publishes no picture for this account.") : null, /*#__PURE__*/React.createElement(Kit.ActionBar, null, /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "copy-image",
    onClick: () => onCopyImage(r.avatarUrl),
    disabled: !r.avatarUrl,
    title: "Copy the picture's own address on the site's CDN"
  }, copyNote || "Copy Image Link"), /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "download-picture",
    onClick: () => downloadThrough(r.avatarUrl, `${data.site}-${data.query}-picture`),
    disabled: !r.avatarUrl,
    title: "Download the profile picture at full size"
  }, "Download Picture"), r.bannerUrl ? /*#__PURE__*/React.createElement(Kit.ActionButton, {
    "data-action": "download-banner",
    onClick: () => downloadThrough(r.bannerUrl, `${data.site}-${data.query}-banner`),
    title: "Download the banner at full size"
  }, "Download Banner") : null), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "grid",
      width: "100%",
      gap: 12,
      padding: "14px 0",
      gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 11rem),1fr))",
      borderTop: "1px solid var(--eN12)",
      borderBottom: "1px solid var(--eN12)"
    }
  }, r.displayName ? /*#__PURE__*/React.createElement(FieldRow, {
    label: "Display Name"
  }, r.displayName) : null, r.handle ? /*#__PURE__*/React.createElement(FieldRow, {
    label: "Handle"
  }, r.handle) : null, r.id ? /*#__PURE__*/React.createElement(FieldRow, {
    label: "ID"
  }, r.id) : null, joined ? /*#__PURE__*/React.createElement(FieldRow, {
    label: "Joined"
  }, joined.main, joined.sub ? /*#__PURE__*/React.createElement("div", {
    style: {
      font: "500 11.5px/1.4 " + fonts.body,
      color: inkDim
    }
  }, joined.sub) : null) : null, (r.stats || []).map(s => /*#__PURE__*/React.createElement(FieldRow, {
    key: s.label,
    label: s.label
  }, s.value)), r.bio ? /*#__PURE__*/React.createElement(FieldRow, {
    label: "Bio",
    full: true
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      whiteSpace: "pre-line"
    }
  }, r.bio)) : null), (r.links || []).length ? /*#__PURE__*/React.createElement("div", {
    "data-links": true,
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: 10,
      justifyContent: "center"
    }
  }, r.links.map(l => /*#__PURE__*/React.createElement("a", {
    key: l.url,
    href: l.url,
    target: "_blank",
    rel: "noopener noreferrer",
    style: {
      ...Kit.actionButtonStyle(false, false),
      minHeight: 34,
      padding: "0 14px",
      font: "600 11.5px/1 " + fonts.mono
    }
  }, l.label, " \u2197"))) : null, r.notes ? /*#__PURE__*/React.createElement(Kit.Status, null, r.notes) : null);
}
function ProfileLookupTool() {
  // Follows the page theme: the accent maths in the kit is read at render.
  Kit.useTheme();
  const [siteId, setSiteId] = useState(DEFAULT_SITE);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(null);
  const [statusKind, setStatusKind] = useState("neutral");
  const [data, setData] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [catalogue, setCatalogue] = useState(null);
  const [copyNote, copy] = useCopyNote();
  const inputRef = useRef(null);
  // Only the newest lookup may write its answer, so a slow earlier one can't
  // land on top of the one just asked for.
  const seqRef = useRef(0);
  const site = SITES_BY_ID[siteId] || SITES_BY_ID[DEFAULT_SITE];
  const catRow = catalogue ? catalogue[siteId] : null;
  // Known to be switched off: the catalogue said so. Unknown (no catalogue yet,
  // or the page is being served without its functions) is left alone.
  const offline = site.unsupported ? "unsupported" : catRow && catRow.needsKey && !catRow.ready ? "needs_key" : null;
  const missingHelp = catRow && catRow.envHelp || site.envHelp;
  useEffect(() => {
    let live = true;
    fetch("/api/profile").then(res => res.ok ? res.json() : null).then(body => {
      if (!live || !body || !Array.isArray(body.sites)) return;
      setCatalogue(Object.fromEntries(body.sites.map(s => [s.id, s])));
    }).catch(() => {/* the chooser is drawn from the built-in list either way */});
    return () => {
      live = false;
    };
  }, []);
  const runLookup = useCallback(async (id, rawQuery) => {
    const target = SITES_BY_ID[id] || SITES_BY_ID[DEFAULT_SITE];
    const q = String(rawQuery || "").trim();
    if (target.unsupported) {
      setData(null);
      setStatusKind("warn");
      setStatus(target.unsupported);
      return;
    }
    if (!q) {
      setStatusKind("warn");
      setStatus(`Enter ${target.takes} to look up on ${target.label}.`);
      return;
    }
    const seq = ++seqRef.current;
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch(`/api/profile?site=${encodeURIComponent(id)}&q=${encodeURIComponent(q)}`);
      let body = null;
      try {
        body = await res.json();
      } catch (e) {
        body = null;
      }
      if (seq !== seqRef.current) return;
      if (res.ok && body && body.result) {
        setData(body);
        setStatusKind("success");
        setStatus(`Found on ${body.siteLabel || target.label}.`);
        return;
      }
      const message = body && body.error || `The lookup failed (HTTP ${res.status}).`;
      setData(null);
      // A popup is for the failures that stop the lookup for good — a missing
      // key, a rejected token. "No such user" and "rate limited" belong in the
      // status line, where they don't have to be dismissed.
      if (body && body.hard) {
        setDialog({
          title: "This site isn't switched on",
          tone: "warn",
          body: message
        });
        setStatus(null);
      } else {
        setStatusKind(res.status === 404 ? "warn" : "error");
        setStatus(message);
      }
    } catch (e) {
      if (seq !== seqRef.current) return;
      setData(null);
      setStatus(null);
      setDialog({
        title: "The lookup service didn't answer",
        tone: "error",
        body: "The page couldn't reach /api/profile. That happens when the site is being served without its serverless functions, or when the network dropped. Try again in a moment."
      });
    } finally {
      if (seq === seqRef.current) setBusy(false);
    }
  }, []);
  const chooseSite = useCallback(id => {
    setSiteId(id);
    setData(null);
    const next = SITES_BY_ID[id];
    if (next && next.unsupported) {
      setStatusKind("warn");
      setStatus(next.unsupported);
    } else {
      setStatus(null);
    }
    try {
      if (inputRef.current) inputRef.current.focus();
    } catch (e) {/* focus is a nicety */}
  }, []);
  const clear = useCallback(() => {
    seqRef.current++;
    setQuery("");
    setData(null);
    setStatus(null);
    setBusy(false);
  }, []);

  // A share link opens the same lookup and runs it; the remembered site and
  // query from a previous visit are put back, but not run, so opening the page
  // never costs an upstream request on its own.
  const fromLink = useRef(null);
  if (fromLink.current === null) {
    try {
      fromLink.current = Boolean(Kit.readShared());
    } catch (e) {
      fromLink.current = false;
    }
  }
  Kit.useSharedLoad(state => {
    if (!state || typeof state !== "object") return false;
    const id = SITES_BY_ID[state.s] ? state.s : null;
    if (!id) return false;
    setSiteId(id);
    setQuery(typeof state.q === "string" ? state.q : "");
    if (fromLink.current && state.q) runLookup(id, state.q);
    return true;
  });
  const shareState = useMemo(() => ({
    s: siteId,
    q: query
  }), [siteId, query]);
  return /*#__PURE__*/React.createElement(Kit.ToolPage, null, /*#__PURE__*/React.createElement(Kit.ToolHeader, {
    title: "Profile Lookup",
    infoOpen: infoOpen,
    onToggleInfo: () => setInfoOpen(!infoOpen)
  }), /*#__PURE__*/React.createElement(Kit.InfoPanel, {
    open: infoOpen
  }, /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "What it does"
  }, "Pick a site, type someone's username or id, and it fetches that account's public profile: the picture at the biggest size the site publishes, the banner where there is one, and the details the site shows to anyone \u2014 display name, handle, id, join date, follower and post counts, and the bio. Everything is read server-side, because this page is allowed to talk to nothing but itself."), /*#__PURE__*/React.createElement(Kit.InfoSteps, {
    items: ["Pick the site. The button grid says which ones are ready; the three that need an API key say so, and the two that cannot be done honestly say why.", "Type what that site uses to name an account — the box's placeholder says which it is, from “username” to “user@instance” to “user id”.", "Press Look Up, or just press Enter.", "The picture comes back with its real pixel size underneath. Copy Image Link copies the picture's own address on the site's CDN; Download Picture and Download Banner save the files through this site.", "Copy Link copies a link that reopens this tool and runs the same lookup. Clear empties the box and the result."]
  }), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "What comes back"
  }, /*#__PURE__*/React.createElement(Kit.LegendList, {
    items: [{
      symbol: /*#__PURE__*/React.createElement("svg", {
        viewBox: "0 0 24 24",
        "aria-hidden": "true",
        style: {
          width: 18,
          height: 18,
          ...ICON
        }
      }, /*#__PURE__*/React.createElement("circle", {
        cx: "12",
        cy: "8.2",
        r: "3.2"
      }), /*#__PURE__*/React.createElement("path", {
        d: "M5.4 19.8c1-3.6 3.7-5.3 6.6-5.3s5.6 1.7 6.6 5.3"
      })),
      name: "Picture",
      text: "the profile picture, at the largest size the site publishes, with its real width and height shown"
    }, {
      symbol: /*#__PURE__*/React.createElement("svg", {
        viewBox: "0 0 24 24",
        "aria-hidden": "true",
        style: {
          width: 18,
          height: 18,
          ...ICON
        }
      }, /*#__PURE__*/React.createElement("rect", {
        x: "2.8",
        y: "7.6",
        width: "18.4",
        height: "8.8",
        rx: "1.4"
      }), /*#__PURE__*/React.createElement("path", {
        d: "M2.8 13.6l4.4-3 3.6 2.6 3.4-3.6 7 5"
      })),
      name: "Banner",
      text: "the wide header image, only on the sites that have one"
    }, {
      symbol: /*#__PURE__*/React.createElement("svg", {
        viewBox: "0 0 24 24",
        "aria-hidden": "true",
        style: {
          width: 18,
          height: 18,
          ...ICON
        }
      }, /*#__PURE__*/React.createElement("path", {
        d: "M5.6 7.4h12.8M5.6 12h12.8M5.6 16.6h8"
      })),
      name: "Display Name, Handle, ID",
      text: "what the site calls the account, what you type to find it, and the number or string that never changes"
    }, {
      symbol: /*#__PURE__*/React.createElement("svg", {
        viewBox: "0 0 24 24",
        "aria-hidden": "true",
        style: {
          width: 18,
          height: 18,
          ...ICON
        }
      }, /*#__PURE__*/React.createElement("rect", {
        x: "4.2",
        y: "5.6",
        width: "15.6",
        height: "14.2",
        rx: "1.6"
      }), /*#__PURE__*/React.createElement("path", {
        d: "M4.2 9.6h15.6M8.4 3.8v3.2M15.6 3.8v3.2"
      })),
      name: "Joined",
      text: "when the account was created, with how long ago that was, where the site publishes it"
    }, {
      symbol: /*#__PURE__*/React.createElement("svg", {
        viewBox: "0 0 24 24",
        "aria-hidden": "true",
        style: {
          width: 18,
          height: 18,
          ...ICON
        }
      }, /*#__PURE__*/React.createElement("path", {
        d: "M5.4 18.6V11M12 18.6V5.4M18.6 18.6v-4.8"
      })),
      name: "Counts",
      text: "followers, posts, repositories, ratings — whatever that particular site makes public"
    }, {
      symbol: /*#__PURE__*/React.createElement("svg", {
        viewBox: "0 0 24 24",
        "aria-hidden": "true",
        style: {
          width: 18,
          height: 18,
          ...ICON
        }
      }, /*#__PURE__*/React.createElement("path", {
        d: "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"
      }), /*#__PURE__*/React.createElement("path", {
        d: "M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"
      })),
      name: "Links",
      text: "the real profile page, and any website the account lists, each opening in a new tab"
    }]
  }), "A field the site does not publish is simply missing. Nothing on this page is ever filled in with a guess."), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Which sites work"
  }, /*#__PURE__*/React.createElement("b", null, "No key needed:"), " GitHub, GitLab, Reddit, Bluesky, Steam, Minecraft, Chess.com, Scratch, Telegram and YouTube.", " ", /*#__PURE__*/React.createElement("b", null, "Needs a key:"), " Discord (DISCORD_BOT_TOKEN), Twitch (TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET) and X (TWITTER_BEARER_TOKEN) \u2014 each stays switched off, and says exactly what to set, until its environment variable exists on the server.", " ", /*#__PURE__*/React.createElement("b", null, "Not supported:"), " Instagram and TikTok, because neither has a public route to a profile picture that does not involve pretending to be signed in.", " ", "A few sites publish less than you might expect: GitLab shows anonymous callers only the name and the avatar, and Reddit blocks its public JSON API from server networks."), /*#__PURE__*/React.createElement(Kit.InfoSection, {
    title: "Good to know"
  }, "This only ever reads public profiles \u2014 one account per lookup, no logins, no scraping behind a sign-in, and nothing that collects accounts in bulk. Pictures are relayed through this site because the page may only load images from its own domain, and the relay will only fetch the handful of image hosts these sites actually use. Successful lookups are reused for a few minutes and each visitor gets 20 a minute, because several of these sites rate-limit hard and a few will refuse a busy server outright.")), /*#__PURE__*/React.createElement(Kit.Panel, {
    center: true,
    "data-panel": "settings"
  }, /*#__PURE__*/React.createElement("div", {
    role: "group",
    "aria-label": "Site",
    "data-site-chooser": true,
    style: {
      display: "grid",
      width: "100%",
      gap: 8,
      gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 7.6rem), 1fr))"
    }
  }, SITES.map(s => {
    const active = s.id === siteId;
    const row = catalogue ? catalogue[s.id] : null;
    const dimmed = Boolean(s.unsupported) || Boolean(row && row.needsKey && !row.ready);
    return /*#__PURE__*/React.createElement("button", {
      key: s.id,
      type: "button",
      "data-site-button": s.id,
      "aria-pressed": active,
      onClick: () => chooseSite(s.id),
      title: s.unsupported ? s.label + " — not supported" : s.needsKey ? s.label + " — needs an API key" : s.label,
      style: {
        ...Kit.btn(active),
        minHeight: 40,
        gap: 7,
        padding: "0 8px",
        justifyContent: "flex-start",
        overflow: "hidden",
        opacity: dimmed && !active ? 0.55 : 1
      }
    }, /*#__PURE__*/React.createElement("svg", {
      viewBox: "0 0 24 24",
      "aria-hidden": "true",
      style: {
        width: 17,
        height: 17,
        flex: "none",
        ...ICON
      }
    }, GLYPHS[s.id]), /*#__PURE__*/React.createElement("span", {
      style: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap"
      }
    }, s.label));
  })), /*#__PURE__*/React.createElement("input", {
    ref: inputRef,
    style: {
      ...Kit.inputStyle,
      width: "100%"
    },
    type: "text",
    autoComplete: "off",
    spellCheck: false,
    disabled: Boolean(site.unsupported),
    "aria-label": site.label + " account",
    placeholder: site.placeholder,
    value: query,
    onChange: e => setQuery(e.target.value),
    onKeyDown: e => {
      if (e.key === "Enter" && !busy) runLookup(siteId, query);
    }
  }), /*#__PURE__*/React.createElement(Kit.ActionBar, null, /*#__PURE__*/React.createElement(Kit.SolveButton, {
    label: "Look Up",
    busyLabel: "Looking Up",
    busy: busy,
    disabled: Boolean(site.unsupported),
    onClick: () => runLookup(siteId, query)
  }), /*#__PURE__*/React.createElement(Kit.ClearButton, {
    onClick: clear,
    disabled: !query && !data && !status && !busy
  }), /*#__PURE__*/React.createElement(Kit.CopyLinkButton, {
    getState: () => shareState,
    disabled: !query
  })), offline === "needs_key" && !status ? /*#__PURE__*/React.createElement(Kit.Status, {
    kind: "warn"
  }, missingHelp) : null, status ? /*#__PURE__*/React.createElement(Kit.Status, {
    kind: statusKind
  }, status) : null), data ? /*#__PURE__*/React.createElement(ResultPanel, {
    data: data,
    onCopyImage: url => copy(url, "Link Copied"),
    copyNote: copyNote
  }) : null, /*#__PURE__*/React.createElement(Kit.Dialog, {
    open: Boolean(dialog),
    title: dialog ? dialog.title : "",
    tone: dialog ? dialog.tone : "warn",
    onClose: () => setDialog(null)
  }, dialog ? dialog.body : null));
}
module.exports = {
  ProfileLookupTool
};