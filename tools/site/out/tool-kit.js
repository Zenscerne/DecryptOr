// Generated from tool-kit.jsx by tools/build.js — do not edit.
function _extends() { return _extends = Object.assign ? Object.assign.bind() : function (n) { for (var e = 1; e < arguments.length; e++) { var t = arguments[e]; for (var r in t) ({}).hasOwnProperty.call(t, r) && (n[r] = t[r]); } return n; }, _extends.apply(null, arguments); }
// Shared building blocks for every tool page: colours and styles, the header and
// info panel, steppers, the Solve / Clear action bar, playback controls, a move
// list, share links, and a hook that sizes boards to fit the screen.
//
// The tool loader in support.js runs each tool with a stub require(), so tools
// can't import each other. Instead index.html loads this file as a plain script
// before any tool, and each tool starts with:
//
//   const Kit = window.createToolKit(React);
//
// Naming every tool follows:
//   Solve   – runs the solver (primary button, first in the action bar)
//   Clear   – empties the input, or returns a permutation puzzle to solved order
//   Scramble – a random solvable position (Loopover, Slider)
//   Copy Link – copies a link that reopens the tool with the same puzzle (?p=)

(function () {
  let cached = null;

  // Each tool has its own accent colour (the Tools index cards use the same
  // list). It tints the title, the panels' top edge, the Solve button and the
  // section headings. It is looked up from the URL every time it is used, not
  // once, because the kit is created once per page and the site can switch
  // tools without reloading.
  const TOOL_ACCENTS = {
    "lights-out-solver": "#ffc857",
    "nonogram-solver": "#7fd6ff",
    "minesweeper-solver": "#ff6b6b",
    "loopover-solver": "#9d8bff",
    "slider-puzzle-solver": "#5ee0a0",
    "sudoku-solver": "#b8e05a",
    "sokoban-solver": "#d9a066",
    "laser-mirror-solver": "#ff5ca8",
    "quick-decoder": "#c9a3ff",
    "link-identifier": "#4dd6c8",
    "profile-lookup": "#5b9dff"
  };
  const DEFAULT_ACCENT = "#d9a8ff";

  // The same hues, deepened for a pale page. Each one is dark enough that
  // the Solve button's near-black label clears 4.5:1 on it, and light enough to
  // still read as its own colour rather than a muddy version of the neutrals.
  // Blue is the one hue where those two pull hardest against each other: a
  // deeper #2563c9 only reaches 3.5:1 behind the near-black label, so Profile
  // Lookup's pale-page accent stops at #3080e6, which is 5.0:1.
  const TOOL_ACCENTS_LIGHT = {
    "lights-out-solver": "#e0940c",
    "nonogram-solver": "#1f8fd0",
    "minesweeper-solver": "#e84c4c",
    "loopover-solver": "#8878f0",
    "slider-puzzle-solver": "#1fae72",
    "sudoku-solver": "#78b01c",
    "sokoban-solver": "#a8702c",
    "laser-mirror-solver": "#e8508f",
    "quick-decoder": "#a575ef",
    "link-identifier": "#17b3a4",
    "profile-lookup": "#3080e6"
  };
  const DEFAULT_ACCENT_LIGHT = "#a86ce8";

  // "light" or "dark", read from <html data-theme> every time so a switch needs
  // no reload. The bootstrap in index.html owns the attribute.
  function theme() {
    try {
      return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    } catch (e) {
      return "dark";
    }
  }
  function accentForPath(pathname) {
    const m = /\/tools\/([a-z0-9-]+)\/?$/i.exec(pathname || "");
    const slug = m ? m[1].toLowerCase() : null;
    if (theme() === "light") return slug && TOOL_ACCENTS_LIGHT[slug] || DEFAULT_ACCENT_LIGHT;
    return slug && TOOL_ACCENTS[slug] || DEFAULT_ACCENT;
  }
  function currentAccent() {
    try {
      return accentForPath(window.location.pathname);
    } catch (e) {
      return DEFAULT_ACCENT;
    }
  }
  function hexToRgb(hex) {
    const h = String(hex).replace("#", "");
    const n = parseInt(h.length === 3 ? h.replace(/./g, "$&$&") : h, 16);
    return [n >> 16 & 255, n >> 8 & 255, n & 255];
  }

  // rgba() of a colour (the current accent by default) at the given alpha.
  function accentRgba(alpha, hex) {
    return "rgba(" + hexToRgb(hex || currentAccent()).join(",") + "," + alpha + ")";
  }

  // Blends a colour toward another: t = 0 gives `from`, t = 1 gives `to`.
  function mixHex(from, to, t) {
    const a = hexToRgb(from),
      b = hexToRgb(to);
    return "#" + a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, "0")).join("");
  }

  // An accent is bright enough to carry dark text, which is the wrong way round
  // for text and borders on a pale page. This is the same hue taken down far
  // enough to read as ink on paper; in dark mode the accent is already ink.
  function accentInk(hex) {
    const a = hex || currentAccent();
    return theme() === "light" ? mixHex(a, "#0b0f1a", 0.42) : a;
  }

  // The Tools index in index.html tints its cards with the same accents.
  window.toolAccentFor = accentForPath;
  window.toolAccentInk = accentInk;
  function createToolKit(React) {
    if (cached && cached.React === React) return cached.kit;
    const {
      useState,
      useEffect,
      useRef,
      useCallback,
      useLayoutEffect
    } = React;

    // ---------------------------------------------------------------
    // colours and styles
    // ---------------------------------------------------------------

    const colors = {
      ink: "var(--iN86)",
      inkDim: "var(--iN6)",
      border: "var(--eN22)",
      faint: "var(--eN16)",
      violet: "var(--iXd9a8ff)",
      blue: "var(--iX9fd6ff)",
      green: "var(--iX9fe6b8)",
      amber: "var(--iXffd27a)",
      red: "var(--iXff9b86)",
      white: "var(--iXffffff)"
    };
    const {
      ink,
      inkDim,
      border
    } = colors;
    const statusColors = {
      success: colors.green,
      warn: colors.amber,
      error: colors.red,
      neutral: inkDim
    };
    const fonts = {
      display: "'Zekton','Zekton',system-ui,sans-serif",
      body: "'Zekton',system-ui,sans-serif",
      mono: "'Zekton',ui-monospace,monospace"
    };

    // Styles that carry the accent are built fresh on each use (see currentAccent).
    const panelStyleFor = accent => ({
      position: "relative",
      display: "flex",
      flexDirection: "column",
      gap: 16,
      minWidth: 0,
      padding: "clamp(14px,2.6vw,26px)",
      border: "1px solid " + border,
      // A 40% accent edge disappears on paper, so the light theme uses the
      // deepened accent nearly solid instead.
      borderTop: "1px solid " + (theme() === "light" ? accentRgba(0.85, accentInk(accent)) : accentRgba(0.4, accent)),
      backgroundImage: "radial-gradient(130% 100% at 0% 0%, rgba(255,255,255,.09), rgba(255,255,255,.02) 42%, rgba(255,255,255,0) 72%), linear-gradient(180deg, var(--bN05), var(--bN01))",
      backdropFilter: "blur(16px) saturate(135%) brightness(108%)",
      boxShadow: "inset 0 1px 0 var(--sW1), inset 1px 0 0 var(--sW05), inset 0 -1px 0 var(--sK26), 0 10px 30px var(--sK34)"
    });

    // In dark the gradient starts white and deepens into the accent toward the
    // bottom, lit by a glow. On paper it runs the other way, from near-black
    // into the deepened accent, and the glow becomes a short drop shadow.
    const headingStyleFor = accent => {
      const light = theme() === "light";
      const ink = accentInk(accent);
      return {
        margin: 0,
        paddingBottom: "0.12em",
        overflow: "visible",
        textAlign: "center",
        font: "700 clamp(2.2rem,7vw,4rem)/1.3 " + fonts.display,
        letterSpacing: ".02em",
        backgroundImage: light ? "linear-gradient(172deg, #10141d 0%, " + mixHex("#10141d", ink, 0.3) + " 34%, " + mixHex("#10141d", ink, 0.75) + " 66%, " + ink + " 100%)" : "linear-gradient(172deg, #ffffff 0%, " + mixHex("#ffffff", accent, 0.1) + " 34%, " + mixHex("#ffffff", accent, 0.45) + " 66%, " + mixHex(accent, "#3a3050", 0.22) + " 100%)",
        backgroundSize: "260% 100%",
        WebkitBackgroundClip: "text",
        backgroundClip: "text",
        WebkitTextFillColor: "transparent",
        color: "transparent",
        filter: light ? "drop-shadow(0 1px 0 rgba(255,255,255,.9)) drop-shadow(0 3px 9px " + accentRgba(0.26, accent) + ")" : "drop-shadow(0 0 7px var(--sW5)) drop-shadow(0 0 22px " + accentRgba(0.4, accent) + ")"
      };
    };

    // The big h2 headings inside a tool (Board, Results, ...): a faint accent
    // glow in the dark, and nothing on paper, where a halo behind near-black
    // type only softens it.
    const sectionTitleGlow = accent => theme() === "light" ? "none" : "0 0 16px " + accentRgba(0.32, accent || currentAccent());
    const sectionTitleStyleFor = accent => ({
      margin: 0,
      textAlign: "center",
      font: "700 clamp(1.5rem,4vw,1.9rem)/1.1 " + fonts.display,
      letterSpacing: ".05em",
      color: "var(--iXffffff)",
      textShadow: sectionTitleGlow(accent)
    });
    const smallLabel = {
      font: "700 11px/1.2 " + fonts.mono,
      letterSpacing: ".1em",
      color: inkDim
    };
    const sectionLabel = {
      ...smallLabel,
      textAlign: "center"
    };
    const inputStyle = {
      minWidth: 0,
      height: 42,
      padding: "0 14px",
      boxSizing: "border-box",
      border: "1px solid " + colors.faint,
      backgroundColor: "var(--bDB6)",
      backgroundImage: "linear-gradient(180deg, rgba(255,255,255,.055), rgba(255,255,255,.02))",
      boxShadow: "inset 0 1px 0 var(--sW09), inset 0 -1px 0 var(--sK2)",
      color: "var(--iXecedee)",
      font: "400 14.5px/1.5 " + fonts.display,
      outline: "none"
    };

    // A small toggle / choice button (steppers, paint pickers, segmented choices).
    function btn(active) {
      return {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        minWidth: 34,
        minHeight: 34,
        padding: "0 10px",
        boxSizing: "border-box",
        border: "1px solid " + (active ? "var(--eXffffff)" : border),
        backgroundColor: active ? "var(--bXeef2fb)" : "var(--bN04)",
        backgroundImage: active ? "linear-gradient(180deg, var(--cOn1), var(--cOn2))" : "none",
        color: active ? "var(--iX0a0a0b)" : ink,
        font: "600 13px/1 " + fonts.mono,
        cursor: "pointer",
        touchAction: "manipulation",
        transition: "border-color .18s ease, background .18s ease, color .18s ease"
      };
    }

    // The action bar's buttons. primary = Solve.
    function actionButtonStyle(primary, disabled) {
      return {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        minHeight: 42,
        padding: "0 18px",
        boxSizing: "border-box",
        border: "1px solid " + (primary ? "var(--eXffffff)" : border),
        backgroundColor: primary ? "var(--bXeef2fb)" : "var(--bN04)",
        backgroundImage: primary ? "linear-gradient(180deg, var(--cOn1), var(--cOn2))" : "none",
        color: primary ? "var(--iX0a0a0b)" : "var(--iXffffff)",
        font: "700 12.5px/1 " + fonts.mono,
        letterSpacing: ".04em",
        opacity: disabled ? 0.5 : 1,
        cursor: disabled ? "default" : "pointer",
        touchAction: "manipulation",
        textDecoration: "none",
        transition: "border-color .2s ease, background .2s ease, opacity .2s ease"
      };
    }
    function infoBtnStyle(open) {
      return {
        display: "inline-grid",
        placeItems: "center",
        width: 36,
        height: 36,
        flex: "none",
        border: "1px solid " + (open ? colors.blue : "var(--eC17)"),
        backgroundColor: open ? colors.blue : "var(--bC11)",
        backgroundImage: open ? "linear-gradient(180deg, var(--bXd4ecff), " + colors.blue + ")" : "none",
        color: open ? "var(--iX0a0a0b)" : colors.blue,
        font: "700 18px/1 " + fonts.display,
        boxShadow: open ? "0 0 16px var(--sC145)" : "0 2px 10px var(--sK6), 0 0 12px var(--sC118)",
        cursor: "pointer"
      };
    }

    // ---------------------------------------------------------------
    // layout pieces
    // ---------------------------------------------------------------

    // Re-renders the caller whenever the page switches theme, and returns
    // "light" or "dark". Most colours are CSS variables and change on their
    // own, but the accent maths (the title gradient, the Solve button, the
    // panels' top edge) runs in JS, so each tool's root calls this once.
    function useTheme() {
      const [t, setT] = useState(theme);
      useEffect(() => {
        const onChange = () => setT(theme());
        window.addEventListener("themechange", onChange);
        onChange();
        return () => window.removeEventListener("themechange", onChange);
      }, []);
      return t;
    }
    function ToolPage({
      children
    }) {
      useTheme();
      return /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          flexDirection: "column",
          gap: 24,
          minWidth: 0
        }
      }, children);
    }

    // Flex centring lines the button up with the middle of the capital letters,
    // but tool titles are mostly lowercase, whose weight sits lower, so the
    // button looked high. 7% of the title size (picked by comparing close-ups)
    // centres it on the letters as a whole. On phones the button wraps below
    // the title and the small nudge is harmless.
    const TITLE_SIZE = "clamp(2.2rem,7vw,4rem)";
    const INFO_NUDGE = "calc(" + TITLE_SIZE + " * 0.07)";
    function ToolHeader({
      title,
      infoOpen,
      onToggleInfo
    }) {
      return /*#__PURE__*/React.createElement("header", {
        style: {
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 14,
          flexWrap: "wrap"
        }
      }, /*#__PURE__*/React.createElement("h1", {
        style: headingStyleFor(currentAccent())
      }, title), /*#__PURE__*/React.createElement("button", {
        type: "button",
        style: {
          ...infoBtnStyle(infoOpen),
          position: "relative",
          top: INFO_NUDGE
        },
        onClick: onToggleInfo,
        "aria-expanded": infoOpen,
        "aria-label": "About this tool",
        title: "About this tool"
      }, "i"));
    }
    function InfoPanel({
      open,
      children
    }) {
      if (!open) return null;
      return /*#__PURE__*/React.createElement("div", {
        style: {
          ...panelStyleFor(currentAccent()),
          gap: 14,
          borderColor: "var(--eV135)"
        }
      }, children);
    }
    function InfoSection({
      title,
      children
    }) {
      return /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          flexDirection: "column",
          gap: 7
        }
      }, /*#__PURE__*/React.createElement("span", {
        style: {
          font: "700 13px/1.2 " + fonts.display,
          letterSpacing: ".04em",
          color: "var(--iXffffff)"
        }
      }, title), /*#__PURE__*/React.createElement("div", {
        style: {
          font: "500 13.5px/1.75 " + fonts.body,
          color: inkDim,
          textWrap: "pretty"
        }
      }, children));
    }
    function InfoSteps({
      items
    }) {
      return /*#__PURE__*/React.createElement("ol", {
        style: {
          margin: 0,
          padding: 0,
          listStyle: "none",
          display: "flex",
          flexDirection: "column",
          gap: 8
        }
      }, items.map((t, i) => /*#__PURE__*/React.createElement("li", {
        key: i,
        style: {
          display: "grid",
          gridTemplateColumns: "1.55rem 1fr",
          alignItems: "baseline",
          gap: 4
        }
      }, /*#__PURE__*/React.createElement("span", {
        style: {
          font: "700 11px/1.75 " + fonts.mono,
          color: "var(--iV19)"
        }
      }, String(i + 1).padStart(2, "0")), /*#__PURE__*/React.createElement("span", {
        style: {
          font: "500 13.5px/1.75 " + fonts.body,
          color: inkDim,
          textWrap: "pretty"
        }
      }, t))));
    }

    // A legend row: a drawn symbol beside what it means. Tools build their
    // legends from these inside an InfoSection so every tool explains its
    // board the same way.
    function LegendList({
      items
    }) {
      return /*#__PURE__*/React.createElement("ul", {
        "data-legend": true,
        style: {
          margin: 0,
          padding: 0,
          listStyle: "none",
          display: "grid",
          gridTemplateColumns: "auto 1fr",
          alignItems: "center",
          gap: "7px 10px"
        }
      }, items.map((it, i) => /*#__PURE__*/React.createElement(React.Fragment, {
        key: it.name || i
      }, /*#__PURE__*/React.createElement("li", {
        style: {
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          minWidth: 30,
          minHeight: 26
        },
        "aria-hidden": "true"
      }, it.symbol), /*#__PURE__*/React.createElement("li", {
        style: {
          font: "500 13.5px/1.6 " + fonts.body,
          color: inkDim,
          textWrap: "pretty"
        }
      }, /*#__PURE__*/React.createElement("b", {
        style: {
          color: "var(--iXffffff)",
          fontWeight: 700
        }
      }, it.name), it.text ? " — " + it.text : null))));
    }

    // A small centred popup over the page. Tools use it to say a puzzle can't
    // be solved, instead of leaving the reason in the status line: Esc, the
    // backdrop and Close all dismiss it, focus moves to Close while it is open
    // and returns to whatever opened it.
    function Dialog({
      open,
      title,
      tone,
      onClose,
      children,
      closeLabel
    }) {
      const closeRef = useRef(null);
      const returnRef = useRef(null);
      useEffect(() => {
        if (!open) return undefined;
        try {
          returnRef.current = document.activeElement;
        } catch (e) {
          returnRef.current = null;
        }
        const onKey = e => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose && onClose();
            return;
          }
          // Keep the keyboard inside the popup: only Close can take focus.
          if (e.key === "Tab") {
            e.preventDefault();
            closeRef.current && closeRef.current.focus();
          }
        };
        window.addEventListener("keydown", onKey, true);
        const t = setTimeout(() => {
          try {
            closeRef.current && closeRef.current.focus();
          } catch (e) {}
        }, 0);
        return () => {
          window.removeEventListener("keydown", onKey, true);
          clearTimeout(t);
          try {
            returnRef.current && returnRef.current.focus && returnRef.current.focus();
          } catch (e) {}
        };
      }, [open, onClose]);
      if (!open) return null;
      const accent = currentAccent();
      const edge = tone === "error" ? colors.red : tone === "warn" ? colors.amber : accentInk(accent);
      return /*#__PURE__*/React.createElement("div", {
        "data-dialog-backdrop": true,
        style: {
          position: "fixed",
          inset: 0,
          zIndex: 60,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 18,
          background: "var(--sK6)",
          backdropFilter: "blur(3px)"
        },
        onClick: e => {
          if (e.target === e.currentTarget && onClose) onClose();
        }
      }, /*#__PURE__*/React.createElement("div", {
        "data-dialog": true,
        role: "dialog",
        "aria-modal": "true",
        "aria-label": title,
        style: {
          ...panelStyleFor(accent),
          gap: 12,
          maxWidth: 440,
          width: "100%",
          maxHeight: "80vh",
          overflowY: "auto",
          borderTop: "2px solid " + edge,
          textAlign: "center",
          animation: "dcPop .16s ease-out"
        }
      }, /*#__PURE__*/React.createElement("h2", {
        "data-dialog-title": true,
        style: {
          margin: 0,
          font: "700 clamp(1.15rem,3.4vw,1.5rem)/1.3 " + fonts.display,
          color: edge
        }
      }, title), /*#__PURE__*/React.createElement("div", {
        "data-dialog-body": true,
        style: {
          font: "500 13.5px/1.75 " + fonts.body,
          color: ink,
          textWrap: "pretty"
        }
      }, children), /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          justifyContent: "center"
        }
      }, /*#__PURE__*/React.createElement("button", {
        ref: closeRef,
        type: "button",
        "data-dialog-close": true,
        style: {
          ...btn(false),
          minWidth: 110
        },
        onClick: onClose
      }, closeLabel || "Close"))));
    }

    // label: optional section label shown centred at the top. center: centre the contents.
    function Panel({
      label,
      center,
      style,
      children,
      ...rest
    }) {
      return /*#__PURE__*/React.createElement("div", _extends({}, rest, {
        style: {
          ...panelStyleFor(currentAccent()),
          ...(center ? {
            alignItems: "center"
          } : null),
          ...style
        }
      }), label ? /*#__PURE__*/React.createElement("div", {
        style: sectionLabel
      }, label) : null, children);
    }

    // A number card: + on the left, − on the right, and the number itself can be
    // clicked and typed over. Typing only takes effect on Enter or leaving the
    // box, clamped to [min, max], so a half-typed "2" on the way to "25" never
    // resizes anything. Escape cancels. allowBlank lets an emptied box mean
    // "not set" (onChange(null)); error shows a message under the card.
    let stepperIds = 0;
    function Stepper({
      label,
      value,
      min,
      max,
      onChange,
      accent = colors.violet,
      disabled,
      allowBlank,
      error,
      id
    }) {
      const [draft, setDraft] = useState(null);
      const autoId = useRef(null);
      if (autoId.current === null) autoId.current = "kit-stepper-" + ++stepperIds;
      const inputId = id || autoId.current;
      // Escape blurs the box, and blurring commits; this makes that blur skip it.
      const skipCommit = useRef(false);
      const blank = value === null || value === undefined;
      const shownText = draft !== null ? draft : blank ? "" : String(value);
      const commit = () => {
        if (skipCommit.current) {
          skipCommit.current = false;
          return;
        }
        if (draft === null) return;
        const text = draft.trim();
        setDraft(null);
        if (text === "") {
          if (allowBlank) onChange(null);
          return;
        }
        const n = parseInt(text, 10);
        if (!Number.isNaN(n)) onChange(Math.max(min, Math.min(max, n)));
      };
      const step = d => {
        setDraft(null);
        if (blank) {
          if (d > 0) onChange(Math.max(min, 1));
          return;
        }
        onChange(Math.max(min, Math.min(max, value + d)));
      };
      const canUp = !disabled && (blank || value < max);
      const canDown = !disabled && !blank && value > min;
      const name = String(label).toLowerCase().replace(/ \(.*\)$/, "");
      const chars = Math.max(2, String(max).length);
      const focused = draft !== null;
      return /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          flexDirection: "column",
          gap: 6,
          alignItems: "center",
          padding: "8px 12px",
          borderTop: "2px solid " + accent,
          borderLeft: "1px solid " + colors.faint,
          borderRight: "1px solid " + colors.faint,
          borderBottom: "1px solid " + colors.faint,
          background: "var(--bN03)"
        }
      }, /*#__PURE__*/React.createElement("label", {
        htmlFor: inputId,
        style: {
          ...smallLabel,
          color: accent
        }
      }, label), /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          alignItems: "center",
          gap: 10
        }
      }, /*#__PURE__*/React.createElement("button", {
        type: "button",
        "aria-label": "More " + name,
        disabled: !canUp,
        style: {
          ...btn(false),
          opacity: canUp ? 1 : 0.45
        },
        onClick: () => step(1)
      }, "+"), /*#__PURE__*/React.createElement("input", {
        id: inputId,
        type: "text",
        inputMode: "numeric",
        autoComplete: "off",
        disabled: disabled,
        value: shownText,
        title: "Type a number from " + min + " to " + max,
        "aria-invalid": error ? true : undefined,
        "aria-describedby": error ? inputId + "-error" : undefined,
        onFocus: e => {
          setDraft(shownText);
          e.target.select();
        },
        onChange: e => setDraft(e.target.value.replace(/\D/g, "").slice(0, 6)),
        onBlur: commit,
        onKeyDown: e => {
          if (e.key === "Enter") {
            commit();
            e.target.blur();
          } else if (e.key === "Escape") {
            skipCommit.current = true;
            setDraft(null);
            e.target.blur();
          } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            step(e.key === "ArrowUp" ? 1 : -1);
          }
        },
        style: {
          width: chars + 1.2 + "ch",
          height: 30,
          padding: 0,
          boxSizing: "content-box",
          border: "none",
          borderBottom: "1px dashed " + (focused ? accent : "var(--eN28)"),
          background: focused ? "var(--bN08)" : "transparent",
          outline: "none",
          textAlign: "center",
          color: "var(--iXfff)",
          font: "700 16px/1 " + fonts.mono,
          cursor: disabled ? "default" : "text",
          opacity: disabled ? 0.6 : 1
        }
      }), /*#__PURE__*/React.createElement("button", {
        type: "button",
        "aria-label": "Fewer " + name,
        disabled: !canDown,
        style: {
          ...btn(false),
          opacity: canDown ? 1 : 0.45
        },
        onClick: () => step(-1)
      }, "\u2212")), error ? /*#__PURE__*/React.createElement("span", {
        id: inputId + "-error",
        role: "alert",
        style: {
          maxWidth: 170,
          textAlign: "center",
          font: "600 12px/1.35 " + fonts.body,
          color: colors.red
        }
      }, error) : null);
    }

    // The row of main actions, always directly under the board or input:
    // Solve first, then Clear, then tool-specific buttons, then Copy Link.
    function ActionBar({
      children
    }) {
      return /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          flexWrap: "wrap",
          gap: 10,
          alignItems: "center",
          justifyContent: "center"
        }
      }, children);
    }

    // The primary button in the tool's accent: a light-to-accent fill with dark
    // text (every accent keeps well above 4.5:1 against #0a0a0b), and a soft
    // accent glow while hovered or focused.
    function solveButtonStyle(off, lit, accent) {
      return {
        ...actionButtonStyle(true, off),
        border: "1px solid " + mixHex(accent, "#ffffff", 0.35),
        backgroundColor: accent,
        backgroundImage: "linear-gradient(180deg, " + mixHex(accent, "#ffffff", 0.45) + ", " + accent + ")",
        color: "#0a0a0b",
        boxShadow: lit && !off ? "inset 0 1px 0 var(--sW45), 0 0 0 1px " + accentRgba(0.35, accent) + ", 0 0 18px " + accentRgba(0.45, accent) : "inset 0 1px 0 rgba(255,255,255,.35), 0 0 12px " + accentRgba(0.14, accent),
        transition: "border-color .2s ease, background .2s ease, opacity .2s ease, box-shadow .2s ease"
      };
    }
    function SolveButton({
      onClick,
      busy,
      disabled,
      label = "Solve",
      busyLabel = "Solving"
    }) {
      const [hover, setHover] = useState(false);
      const [focus, setFocus] = useState(false);
      return /*#__PURE__*/React.createElement("button", {
        type: "button",
        "data-action": "solve",
        onClick: onClick,
        disabled: busy || disabled,
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        onFocus: e => {
          let kb = true;
          try {
            kb = e.target.matches(":focus-visible");
          } catch (err) {/* older browsers */}
          setFocus(kb);
        },
        onBlur: () => setFocus(false),
        style: solveButtonStyle(busy || disabled, hover || focus, currentAccent())
      }, busy ? /*#__PURE__*/React.createElement("span", {
        "aria-hidden": "true",
        style: {
          width: 7,
          height: 7,
          borderRadius: "50%",
          background: "#0a0a0b",
          animation: "pulse 1.1s ease infinite"
        }
      }) : null, busy ? busyLabel : label);
    }

    // tone: "danger" for actions that throw work away (Clear).
    function ActionButton({
      onClick,
      disabled,
      title,
      children,
      pressed,
      tone,
      ...rest
    }) {
      return /*#__PURE__*/React.createElement("button", _extends({
        type: "button",
        onClick: onClick,
        disabled: disabled,
        title: title,
        "aria-pressed": pressed
      }, rest, {
        style: {
          ...actionButtonStyle(false, disabled),
          ...(tone === "danger" ? {
            borderColor: "var(--eR365)",
            backgroundColor: "var(--bR412)",
            color: "var(--iXff8a7e)"
          } : null),
          ...(pressed ? {
            borderColor: "var(--eXffffff)"
          } : null)
        }
      }), children);
    }
    function ClearButton({
      onClick,
      disabled,
      title
    }) {
      return /*#__PURE__*/React.createElement(ActionButton, {
        "data-action": "clear",
        tone: "danger",
        onClick: onClick,
        disabled: disabled,
        title: title
      }, "Clear");
    }
    function Status({
      kind = "neutral",
      children,
      style
    }) {
      if (children == null || children === "") return null;
      return /*#__PURE__*/React.createElement("p", {
        role: "status",
        style: {
          margin: 0,
          maxWidth: "48rem",
          alignSelf: "center",
          textAlign: "center",
          color: statusColors[kind] || inkDim,
          font: "600 13.5px/1.6 " + fonts.body,
          textWrap: "pretty",
          ...style
        }
      }, children);
    }

    // ---------------------------------------------------------------
    // playback (Loopover, Slider, Lights Out)
    // ---------------------------------------------------------------

    // step counts moves already applied: 0 = the starting position, total = the end.
    function usePlayback(total, interval = 260) {
      const [step, setStepRaw] = useState(0);
      const [playing, setPlaying] = useState(false);
      const setStep = useCallback(next => {
        setPlaying(false);
        setStepRaw(s => Math.max(0, Math.min(total, typeof next === "function" ? next(s) : next)));
      }, [total]);
      useEffect(() => {
        setStepRaw(s => Math.min(s, total));
      }, [total]);
      useEffect(() => {
        if (!playing) return undefined;
        if (step >= total) {
          setPlaying(false);
          return undefined;
        }
        const id = setTimeout(() => setStepRaw(s => Math.min(s + 1, total)), interval);
        return () => clearTimeout(id);
      }, [playing, step, total, interval]);
      const togglePlay = useCallback(() => {
        setPlaying(p => {
          if (!p) setStepRaw(s => s >= total ? 0 : s);
          return !p;
        });
      }, [total]);
      const reset = useCallback(() => {
        setPlaying(false);
        setStepRaw(0);
      }, []);
      return {
        step,
        setStep,
        playing,
        togglePlay,
        reset
      };
    }
    function Playback({
      step,
      total,
      playing,
      setStep,
      togglePlay
    }) {
      if (!total) return null;
      const b = (label, text, onClick, disabled, active) => /*#__PURE__*/React.createElement("button", {
        type: "button",
        "aria-label": label,
        title: label,
        disabled: disabled,
        onClick: onClick,
        style: {
          ...btn(active),
          minHeight: 36,
          opacity: disabled ? 0.45 : 1
        }
      }, text);
      return /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 8
        }
      }, /*#__PURE__*/React.createElement("div", {
        role: "group",
        "aria-label": "Playback",
        style: {
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          justifyContent: "center"
        }
      }, b("First move", "⏮ First", () => setStep(0), step === 0), b("Previous move", "◀ Back", () => setStep(s => s - 1), step === 0), b(playing ? "Pause" : "Play", playing ? "❚❚ Pause" : "▶ Play", togglePlay, false, playing), b("Next move", "Next ▶", () => setStep(s => s + 1), step >= total), b("Last move", "Last ⏭", () => setStep(total), step >= total)), /*#__PURE__*/React.createElement("span", {
        "data-playback-step": step,
        style: {
          ...smallLabel
        }
      }, "Step ", step, " of ", total));
    }

    // moves: array of short labels. Clicking a move jumps to the position before it.
    function MoveList({
      moves,
      step,
      onJump,
      label
    }) {
      if (!moves || !moves.length) return null;
      return /*#__PURE__*/React.createElement(Panel, {
        label: label || moves.length + " " + (moves.length === 1 ? "Move" : "Moves")
      }, /*#__PURE__*/React.createElement("ol", {
        style: {
          margin: 0,
          padding: 0,
          listStyle: "none",
          display: "flex",
          flexWrap: "wrap",
          gap: 5,
          justifyContent: "center",
          maxHeight: 240,
          overflowY: "auto"
        }
      }, moves.map((m, i) => {
        const done = i < step;
        const current = i === step;
        return /*#__PURE__*/React.createElement("li", {
          key: i
        }, /*#__PURE__*/React.createElement("button", {
          type: "button",
          onClick: () => onJump(i),
          "aria-current": current ? "step" : undefined,
          title: "Move " + (i + 1) + ": " + m,
          style: {
            padding: "5px 8px",
            cursor: "pointer",
            border: "1px solid " + (current ? colors.violet : done ? "var(--eG14)" : border),
            background: current ? "var(--bV118)" : done ? "var(--bG108)" : "var(--bN03)",
            color: current ? colors.violet : done ? colors.green : ink,
            font: "600 12px/1 " + fonts.mono
          }
        }, m));
      })));
    }

    // ---------------------------------------------------------------
    // fitting boards to the screen
    // ---------------------------------------------------------------

    // Watches an element's width and returns the largest cell size that fits
    // `count` cells (plus `gap` between them and `extra` fixed pixels, such as
    // arrow strips or clue columns) inside it, clamped to [min, max].
    function useFitCellSize(ref, {
      count,
      gap = 2,
      min = 12,
      max = 44,
      extra = 0
    }) {
      const compute = width => Math.max(min, Math.min(max, Math.floor((width - extra - gap * Math.max(0, count - 1)) / Math.max(1, count))));
      const [size, setSize] = useState(() => compute(typeof window !== "undefined" ? Math.min(window.innerWidth - 64, 900) : 600));
      const layoutEffect = useLayoutEffect || useEffect;
      layoutEffect(() => {
        const el = ref.current;
        if (!el) return undefined;
        const update = () => setSize(compute(el.clientWidth));
        update();
        if (typeof ResizeObserver !== "undefined") {
          const ro = new ResizeObserver(update);
          ro.observe(el);
          return () => ro.disconnect();
        }
        window.addEventListener("resize", update);
        return () => window.removeEventListener("resize", update);
      }, [ref, count, gap, min, max, extra]);
      return size;
    }

    // ---------------------------------------------------------------
    // share links (?p=)
    // ---------------------------------------------------------------

    function toBase64Url(text) {
      const bytes = new TextEncoder().encode(text);
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }
    function fromBase64Url(text) {
      const b64 = String(text).replace(/-/g, "+").replace(/_/g, "/");
      const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    }
    function encodeShare(state) {
      return toBase64Url(JSON.stringify(state));
    }
    function decodeShare(param) {
      try {
        return JSON.parse(fromBase64Url(param));
      } catch (e) {
        return null;
      }
    }
    function shareUrl(state) {
      const url = new URL(window.location.href);
      url.search = "";
      url.hash = "";
      url.searchParams.set("p", encodeShare(state));
      return url.toString();
    }
    function readShared() {
      try {
        const p = new URLSearchParams(window.location.search).get("p");
        return p ? decodeShare(p) : null;
      } catch (e) {
        return null;
      }
    }

    // ---- remembering the last puzzle per tool ----
    // CopyLinkButton already knows how to describe the puzzle (getState), and
    // useSharedLoad already knows how to load one, so together they save the
    // puzzle to this browser as it changes and bring it back next visit, keyed
    // by the page path. It is only a convenience: storage can be blocked or
    // cleared, and every read and write is allowed to fail quietly.
    const STORE_PREFIX = "zen-tool:";
    const storeKey = () => STORE_PREFIX + window.location.pathname.replace(/\/+$/, "");
    // False from a tool's first render until its saved puzzle has been loaded,
    // so the empty starting puzzle is never saved over the remembered one.
    const restoreDone = {};
    function readSaved() {
      try {
        const text = window.localStorage.getItem(storeKey());
        return text ? JSON.parse(text) : null;
      } catch (e) {
        return null;
      }
    }

    // Calls onLoad(state) once, after the first render: the share link's puzzle
    // when the page was opened from one, otherwise the puzzle last used here.
    // onLoad must check what it is given and return false if it can't use it
    // (true, or nothing, when it loaded). A link that can't be used (mistyped,
    // cut off, or from an older version of a tool) falls back to the remembered
    // puzzle, so opening a bad link never replaces your own work with a blank one.
    function useSharedLoad(onLoad) {
      const done = useRef(false);
      const first = useRef(true);
      if (first.current) {
        first.current = false;
        restoreDone[storeKey()] = false;
      }
      useEffect(() => {
        if (done.current) return;
        done.current = true;
        const tryLoad = state => {
          if (state == null) return false;
          try {
            return onLoad(state) !== false;
          } catch (e) {
            return false;
          }
        };
        if (!tryLoad(readShared())) tryLoad(readSaved());
        restoreDone[storeKey()] = true;
      }, []);
    }

    // Saves the puzzle a quarter second after it last changed.
    function useRememberPuzzle(getState) {
      let json = null;
      try {
        json = JSON.stringify(getState());
      } catch (e) {
        json = null;
      }
      useEffect(() => {
        const key = storeKey();
        if (json === null || !restoreDone[key]) return undefined;
        const id = setTimeout(() => {
          try {
            window.localStorage.setItem(key, json);
          } catch (e) {/* storage blocked or full */}
        }, 250);
        return () => clearTimeout(id);
      }, [json]);
    }
    function copyText(text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(() => true, () => false);
      } catch (e) {/* fall through */}
      return Promise.resolve(false);
    }

    // getState() returns a small JSON-able object describing the puzzle.
    function CopyLinkButton({
      getState,
      disabled,
      label = "Copy Link"
    }) {
      useRememberPuzzle(getState);
      const [note, setNote] = useState(null);
      const onClick = () => {
        const url = shareUrl(getState());
        copyText(url).then(ok => {
          setNote(ok ? "Link Copied" : "Copy Failed");
          setTimeout(() => setNote(null), 1800);
        });
      };
      return /*#__PURE__*/React.createElement(ActionButton, {
        "data-action": "copy-link",
        onClick: onClick,
        disabled: disabled,
        title: "Copy a link that opens this tool with the same puzzle"
      }, note || label);
    }
    const kit = {
      colors,
      statusColors,
      fonts,
      // Read as properties, these follow the current URL each time.
      get accent() {
        return currentAccent();
      },
      get accentInk() {
        return accentInk();
      },
      get theme() {
        return theme();
      },
      useTheme,
      accentInkFor: accentInk,
      TOOL_ACCENTS_LIGHT,
      get panelStyle() {
        return panelStyleFor(currentAccent());
      },
      get headingStyle() {
        return headingStyleFor(currentAccent());
      },
      get sectionTitleStyle() {
        return sectionTitleStyleFor(currentAccent());
      },
      TOOL_ACCENTS,
      accentForPath,
      accentRgba,
      mixHex,
      sectionTitleGlow,
      smallLabel,
      sectionLabel,
      inputStyle,
      btn,
      actionButtonStyle,
      infoBtnStyle,
      ToolPage,
      ToolHeader,
      InfoPanel,
      InfoSection,
      InfoSteps,
      LegendList,
      Dialog,
      Panel,
      Stepper,
      ActionBar,
      SolveButton,
      ActionButton,
      ClearButton,
      Status,
      usePlayback,
      Playback,
      MoveList,
      useFitCellSize,
      encodeShare,
      decodeShare,
      shareUrl,
      readShared,
      useSharedLoad,
      useRememberPuzzle,
      copyText,
      CopyLinkButton
    };
    cached = {
      React,
      kit
    };
    return kit;
  }
  window.createToolKit = createToolKit;
})();