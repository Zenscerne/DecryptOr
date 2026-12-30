"""Draws the logo, the icons and the picture that shared links show.

    python3 tools/logo/logo.py        needs playwright with Chromium, and fonttools with brotli

The icon is the Braille letter D: the two dots on top, and the right one in the
middle. Small sizes have thicker lines.
"""
import base64, io, os
from fontTools.ttLib import TTFont
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../..")
def plate(small):
    w,r,ro,rw=(22,62,50,16) if small else (12,52,42,10); m=14
    c=92; d=f'M{m} {m}H{512-m-c}L{512-m} {m+c}V{512-m}H{m+c}L{m} {512-m-c}Z'
    s=f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><title>DecryptOr</title><defs>
<linearGradient id="p" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#07090d"/><stop offset=".5" stop-color="#122740"/><stop offset="1" stop-color="#357ab8"/></linearGradient>
<linearGradient id="e" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#5a9bd8"/><stop offset="1" stop-color="#f3f9ff"/></linearGradient>
<radialGradient id="g"><stop offset=".45" stop-color="#8fd0ff" stop-opacity=".85"/><stop offset="1" stop-color="#8fd0ff" stop-opacity="0"/></radialGradient>
<linearGradient id="d" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#c4e4ff"/></linearGradient></defs>
<path d="{d}" fill="url(#p)" stroke="url(#e)" stroke-width="{w}" stroke-linejoin="miter"/>'''
    for x,y,on in [(178,130,1),(334,130,1),(178,256,0),(334,256,1),(178,382,0),(334,382,0)]:
        s+=f'\n<circle cx="{x}" cy="{y}" r="{r*1.75:.0f}" fill="url(#g)"/>' if on else ''
    for x,y,on in [(178,130,1),(334,130,1),(178,256,0),(334,256,1),(178,382,0),(334,382,0)]:
        s+=f'\n<circle cx="{x}" cy="{y}" r="{r}" fill="url(#d)"/>' if on else f'\n<circle cx="{x}" cy="{y}" r="{ro-rw/2:.0f}" fill="#080d15" stroke="#4d8cc4" stroke-width="{rw}"/>'
    return s+'\n</svg>\n'


def wordmark():
    """The name as outlines, so that it can have two borders."""
    from fontTools.pens.svgPathPen import SVGPathPen
    f = TTFont(os.path.join(ROOT, "web/tektur-latin-600-normal.woff2")); gs, cmap = f.getGlyphSet(), f.getBestCmap(); k = 300 / f["head"].unitsPerEm; x, out = 0, ""
    for c in "DecryptOr":
        pen = SVGPathPen(gs); gs[cmap[ord(c)]].draw(pen); out += f'<path transform="translate({x * k:.1f} 0) scale({k:.5f} {-k:.5f})" d="{pen.getCommands()}"/>'; x += gs[cmap[ord(c)]].width
    return out, x * k


def logo():
    name, w = wordmark(); W, H = int(500 + w + 30), 420
    inner = plate(False).split("<title>DecryptOr</title>")[1].rsplit("</svg>", 1)[0]
    return W, H, f'''<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}"><svg x="20" y="20" width="380" height="380" viewBox="0 0 512 512">{inner}</svg>
<defs><linearGradient id="n" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="{w:.0f}" y2="-120"><stop offset="0" stop-color="#2f6096"/><stop offset=".5" stop-color="#5aa2e6"/><stop offset="1" stop-color="#a5d5ff"/></linearGradient></defs>
<g transform="translate(470 306)"><g fill="none" stroke-linejoin="round"><g stroke="#102236">{name.replace("<path ", '<path vector-effect="non-scaling-stroke" stroke-width="24" ')}</g><g stroke="#fff">{name.replace("<path ", '<path vector-effect="non-scaling-stroke" stroke-width="15" ')}</g></g>
<g fill="url(#n)" id="fill">{""}</g></g></svg>'''


if __name__ == "__main__":
    put = lambda p, s: open(os.path.join(ROOT, p), "w").write(s)
    put("web/icon.svg", plate(True)); put("docs/icon.svg", plate(False))
    with sync_playwright() as p:
        b = p.chromium.launch()
        def shoot(svg, w, h, *to, back=None):
            g = b.new_page(viewport={"width": w, "height": h}); g.set_content(f'<body style="margin:0;overflow:hidden;background:{back or "transparent"}">{svg}</body>')
            g.wait_for_timeout(200)
            for t in to: g.screenshot(path=os.path.join(ROOT, t), omit_background=not back)
            g.close()
        sized = lambda s, n: s.replace("<svg ", f'<svg width="{n}" height="{n}" style="display:block" ', 1)
        shoot(sized(plate(False), 512), 512, 512, "docs/icon.png")
        shoot(sized(plate(True), 128), 128, 128, "web/icon.png")
        shoot(f'<div style="padding:18px">{sized(plate(False), 144)}</div>', 180, 180, "web/touch-icon.png", back="#08090c") # phones round the corners themselves
        W, H, s = logo(); name, w = wordmark()
        # A gradient across the whole name needs one shape, which clipping gives.
        s = s.replace('<g fill="url(#n)" id="fill"></g>', f'<clipPath id="c">{name}</clipPath><rect x="-10" y="-320" width="{w + 20:.0f}" height="420" fill="url(#n)" clip-path="url(#c)"/>')
        shoot(s, W, H, "docs/logo.png")
        dots = "background:radial-gradient(circle,#dfe6ff55 .8px,transparent 1.2px) 0 0/7px 7px;-webkit-mask:radial-gradient(90% 90% at 100% 0,#000,transparent 75%)"
        shoot(f'<div style="position:fixed;inset:0;{dots}"></div><div style="position:relative;height:630px;display:grid;place-content:center;justify-items:center;gap:26px;font:400 34px Plex,sans-serif;color:#c3c8d4"><div style="zoom:.5">{s}</div><style>@font-face{{font-family:Plex;src:url(data:font/woff2;base64,{base64.b64encode(open(os.path.join(ROOT, "web/ibm-plex-sans-latin-400-normal.woff2"), "rb").read()).decode()})}}</style>Paste a cipher, get the answer.</div>', 1200, 630, "web/preview.png", back="#08090c")
        b.close()
