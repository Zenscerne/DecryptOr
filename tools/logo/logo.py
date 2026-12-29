"""Draws the logo and the icons, in the same style as Multiclient's.

    python3 tools/logo/logo.py OUT       needs numpy, opencv-python-headless, Pillow, fonttools and brotli

logo.png is the tile with the name, icon.png the tile alone, and mark-N.png a
simpler tile for small sizes.
"""
import io, os, sys
import cv2, numpy as np
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
f32 = np.float32
font_file = io.BytesIO()
f = TTFont(os.path.join(HERE, "../../web/tektur-latin-600-normal.woff2")); f.flavor = None; f.save(font_file)


def font(size): font_file.seek(0); return ImageFont.truetype(font_file, size)
def step(a, b, x): t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)
def hexc(s): return np.array([int(s[i:i + 2], 16) for i in (1, 3, 5)], f32)
def ramp(t, stops):
    cs = np.array([hexc(s[1]) for s in stops])
    return np.stack([np.interp(t, [s[0] for s in stops], cs[:, k]) for k in range(3)], -1).astype(f32)
def over(dst, rgb, a):
    a = a[..., None]; da = dst[..., 3:]; out = a + da * (1 - a)
    dst[..., :3] = np.where(out > 1e-5, (rgb * a + dst[..., :3] * da * (1 - a)) / np.maximum(out, 1e-5), 0); dst[..., 3:] = out


def turned(size, cx, cy, ang):
    x, y = np.meshgrid(np.arange(size[0], dtype=f32) - cx, np.arange(size[1], dtype=f32) - cy); a = np.deg2rad(ang)
    return x * np.cos(a) + y * np.sin(a), -x * np.sin(a) + y * np.cos(a)
def square(size, cx, cy, side, r, ang):
    """A rounded square: how much of each pixel is in it, how far its edge is, and where in it one is."""
    x, y = turned(size, cx, cy, ang); qx, qy = np.abs(x) - side / 2 + r, np.abs(y) - side / 2 + r
    d = np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0) - r
    return np.clip(.5 - d, 0, 1), d, x / side, y / side
def text(size, fnt, s, xy, stroke=0):
    im = Image.new("L", size); ImageDraw.Draw(im).text(xy, s, 255, fnt, stroke_width=stroke); return np.asarray(im, f32) / 255


def keyhole(size, cx, cy, h, ang):
    """How far each pixel is from a keyhole of a given height."""
    x, y = turned(size, cx, cy, ang); r = h * .30
    head = np.hypot(x, y + h * .20) - r
    t = np.clip((y + h * .20) / (h * .70), 0, 1); half = h * (.10 + .15 * t)
    foot = np.maximum(np.abs(x) - half, np.maximum(-(y + h * .20), y - h * .5))
    return np.minimum(head, foot)


KEYHOLE = [(0, "#cfe6ff"), (.5, "#8fc4f5"), (1, "#5a9bd8")]
def tile(img, cx, cy, side, ang, small=False):
    h, w = img.shape[:2]; size = (w, h); a = np.deg2rad(ang)
    M, d, x, y = square(size, cx, cy, side, side * (.13 if small else .10), ang)
    face = ramp(np.clip(.5 + (x * .75 - y * .65), 0, 1), [(0, "#0b0e14"), (.35, "#14304d"), (.7, "#3f7db8"), (1, "#a9d5ff")])
    over(img, face, M); lw = side * (.022 if small else .008)
    over(img, np.zeros(3, f32) + [205, 230, 255], np.exp(-((d + lw) / lw) ** 2) * M * .8)
    at = lambda dx, dy: (cx + dx * side * np.cos(a) - dy * side * np.sin(a), cy + dx * side * np.sin(a) + dy * side * np.cos(a))
    # Three lamps behind each other, one for each layer that comes off.
    if small: big, lw2, places = .74, .066, ((0, 0, 1.),)
    else: big, lw2, places = .50, .017, ((-.125, .11, .45), (0, 0, .72), (.125, -.11, 1.))
    for dx, dy, ink in places:
        mx, my = at(dx, dy); X, Y = turned(size, mx, my, ang); bd = np.hypot(X, Y) - side * big / 2; B = np.clip(.5 - bd, 0, 1)
        over(img, np.zeros(3, f32), cv2.GaussianBlur(B, (0, 0), side * .022) * .55 * M)
        over(img, face * .28 + np.array([6, 8, 12], f32), B * .95)
        wd = side * lw2; line = np.clip(.5 - (np.abs(bd + wd / 2) - wd / 2), 0, 1)
        over(img, np.array([236, 245, 255], f32) * ink + np.array([60, 95, 130], f32) * (1 - ink), line)
    k = keyhole(size, mx, my, side * big * (.58 if small else .56), ang); inside = np.clip(.5 - k, 0, 1)
    glow = np.exp(-np.maximum(k, 0) / (side * .045)) * B
    over(img, hexc("#3f7db8"), glow * .35)
    over(img, ramp(np.clip(Y / (side * big * .56) + .5, 0, 1), KEYHOLE), inside)


def wordmark():
    W, H = 2560, 700; img = np.zeros((H, W, 4), f32); fnt = font(300); txt = "DecryptOr"
    b = fnt.getbbox(txt); tw = b[2] - b[0]; x0 = 640; xy = x0 - b[0], H / 2 - (fnt.getbbox("D")[1] + fnt.getbbox("D")[3]) / 2
    m = lambda s: text((W, H), fnt, txt, xy, s)
    t = np.clip((np.arange(W, dtype=f32) - x0) / tw, 0, 1); Y = np.linspace(0, 1, H, dtype=f32)[:, None]
    over(img, np.zeros(3, f32) + [16, 34, 54], m(11)); over(img, np.zeros(3, f32) + 255, m(7))
    fill = np.broadcast_to(ramp(t, [(0, "#2a5684"), (.5, "#5aa2e6"), (1, "#9ccfff")])[None], (H, W, 3)) * (1.08 - .26 * step(.34, .66, Y))[..., None]
    over(img, np.clip(fill, 0, 255), m(0)); tile(img, 340, H / 2, 390, 14); return img
def shrink(img, n):
    o = np.dstack([img[..., :3] * img[..., 3:], img[..., 3:] * 255]); o = cv2.resize(o, n, interpolation=cv2.INTER_AREA)
    al = np.maximum(o[..., 3:] / 255, 1e-4); o[..., :3] /= al; return Image.fromarray(np.clip(o, 0, 255).round().astype(np.uint8))
def icon(n, small, ang):
    img = np.zeros((1024, 1024, 4), f32); tile(img, 512, 512, 800 if ang else 960, ang, small); return shrink(img, (n, n))


if __name__ == "__main__":
    out = sys.argv[1]; os.makedirs(out, exist_ok=True)
    w = wordmark(); ys, xs = np.where(w[..., 3] > .012); w = w[max(0, ys.min() - 20):ys.max() + 20, max(0, xs.min() - 20):xs.max() + 20]
    shrink(w, (int(w.shape[1] * .7), int(w.shape[0] * .7))).save(os.path.join(out, "logo.png"), optimize=True)
    icon(512, False, 14).save(os.path.join(out, "icon.png"), optimize=True)
    for n in (16, 32, 48, 64, 128, 180, 512): icon(n, True, 0).save(os.path.join(out, f"mark-{n}.png"), optimize=True)
