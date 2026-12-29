"""Makes internal/stego/symbols.txt, the shapes that symbols are compared with.

    python3 tools/symbols/build.py path/to/node_modules/@fontsource out.txt

A shape is kept as points along the middle of its strokes, so that how thick it
is drawn doesn't matter. Alphabets made of simple lines are written out below.
The others are measured from Google's Noto fonts (SIL Open Font License),
Aurebesh from GNU Unifont and some from the tables on dCode.fr.
"""
import io, os, sys
import numpy as np
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont
from skimage.morphology import skeletonize

from cells import cells

FONTS, OUT = sys.argv[1:]
SIZE = 48
sets = {}


def keep(name, letter, pts):
    pts = np.array(pts, float)
    lo, hi = pts.min(0), pts.max(0)
    side = max((hi - lo).max(), 1e-6)
    pts = (pts - (lo + hi) / 2) / side + .5
    q = sorted({(int(round(x * SIZE)), int(round(y * SIZE))) for x, y in pts})
    sets.setdefault(name, []).append((letter, q))


def strokes(text):
    pts = []
    for s in text.split(";"):
        p = [tuple(map(float, q.split(","))) for q in s.split()]
        if len(p) == 1:
            pts.append(p[0])
        for a, b in zip(p, p[1:]):
            n = max(2, int(np.hypot(b[0] - a[0], b[1] - a[1]) * 40))
            pts += [(a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n) for t in range(n + 1)]
    return pts


# ---- pigpen, in the orders people write the key in ----
def cell(r, c):
    s = []
    if c < 2: s.append("1,0 1,1")
    if c > 0: s.append("0,0 0,1")
    if r < 2: s.append("0,1 1,1")
    if r > 0: s.append("0,0 1,0")
    return ";".join(s)


ROWS = [cell(r, c) for r in range(3) for c in range(3)]
COLS = [cell(r, c) for c in range(3) for r in range(3)]
V, G, L, A = "0,0 .5,.6 1,0", "0,0 .6,.5 0,1", ".6,0 0,.5 .6,1", "0,.6 .5,0 1,.6"  # top, left, right and bottom of the X
DOT = {V: "0.5,0.14", G: "0.14,.5", L: ".46,.5", A: ".5,.46"}
dot = lambda s: s + ";" + DOT.get(s, ".5,.5")
ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
CROSS = {"": [V, G, L, A], ", X clockwise": [V, L, A, G], ", X from the left": [G, V, L, A], ", X from the left and right": [G, L, V, A]}
for how, x in CROSS.items():
    for way, grid in (("", ROWS), (", down the columns", COLS)):
        if way and how:
            continue
        keys = {"Pigpen (grid, dotted grid, X, dotted X)": grid + [dot(s) for s in grid] + x + [dot(s) for s in x],
                "Pigpen (grid, X, dotted grid, dotted X)": grid + x + [dot(s) for s in grid] + [dot(s) for s in x],
                "Pigpen (two letters in each space)": [f(s) for s in grid + x for f in (lambda s: s, dot)]}
        for name, shapes in keys.items():
            for letter, s in zip(ABC, shapes):
                keep(name + how + way, letter, strokes(s))
for i, letter in enumerate(ABC):
    keep("Rosicrucian", letter, strokes(ROWS[i // 3] + ";" + (".25,.5", ".5,.5", ".75,.5")[i % 3]))

# ---- semaphore: where the two arms point, clockwise from straight down ----
ARM = {"D": (0, 1), "DL": (-.7, .7), "L": (-1, 0), "UL": (-.7, -.7), "U": (0, -1), "UR": (.7, -.7), "R": (1, 0), "DR": (.7, .7)}
for letter, a, b in [l.split() for l in """A D DL|B D L|C D UL|D D U|E D UR|F D R|G D DR|H DL L|I DL UL|K DL U|L DL UR|M DL R|N DL DR|O L UL|P L U|Q L UR|R L R|S L DR|T UL U|U UL UR|Y UL R|J U R|V U DR|W UR R|X UR DR|Z R DR""".split("|")]:
    keep("Semaphore", letter, strokes("%f,%f 0,0 %f,%f" % (*ARM[a], *ARM[b])))

# ---- Quadoo: the top, right, bottom and left of a square, and its two diagonals ----
LINE = {"1": "0,0 1,0", "2": "1,0 1,1", "3": "0,1 1,1", "4": "0,0 0,1", "5": "0,1 1,0", "6": "0,0 1,1"}
QUADOO = """25 1235 35 235 134 14 16 24 5 23 345 34 1245 246 1234 145 12346 146 36 12 234 45 2345 56 236 135
    12345 2 123 125 156 136 1346 15 1356 1236""".split()
for letter, lines in zip(ABC + "0123456789", QUADOO):
    keep("Quadoo", letter, strokes(";".join(LINE[n] for n in lines)))
keep("Quadoo", "?", strokes(";".join(LINE[n] for n in "126") + ";0,1"))

# ---- from fonts ----
def glyphs(packages):
    out = []
    for p in packages:
        d = os.path.join(FONTS, p, "files")
        for f in sorted(os.listdir(d)):
            if f.endswith("400-normal.woff2"):
                t = TTFont(os.path.join(d, f)); t.flavor = None
                b = io.BytesIO(); t.save(b)
                out.append((set(t.getBestCmap()), b.getvalue()))
    return out


have = glyphs(["noto-sans-runic", "noto-sans-canadian-aboriginal", "noto-sans-vai", "noto-sans-symbols", "noto-sans-symbols-2", "noto-sans-math", "noto-sans-jp"])
missing = []


def draw(name, letter, text):
    im = Image.new("L", (420, 420), 0)
    d = ImageDraw.Draw(im)
    for ch in text:
        for cmap, data in have:
            if ord(ch) in cmap:
                d.text((110, 90), ch, 255, ImageFont.truetype(io.BytesIO(data), 170)); break
        else:
            missing.append(name + " " + letter + " " + ch); return
    y, x = np.nonzero(skeletonize(np.array(im) > 128))
    if len(x) == 0:
        missing.append(name + " " + letter); return
    keep(name, letter, np.stack([x, y], 1)[:: max(1, len(x) // 400)])


for name, pairs in {
    "Runes (Elder Futhark)": "F ᚠ|U ᚢ|TH ᚦ|A ᚨ|R ᚱ|K ᚲ|G ᚷ|W ᚹ|H ᚺ|N ᚾ|I ᛁ|J ᛃ|Y ᛇ|P ᛈ|Z ᛉ|S ᛊ|T ᛏ|B ᛒ|E ᛖ|M ᛗ|L ᛚ|NG ᛜ|O ᛟ|D ᛞ",
    "Runes (Anglo-Saxon)": "F ᚠ|U ᚢ|TH ᚦ|O ᚩ|R ᚱ|C ᚳ|G ᚷ|W ᚹ|H ᚻ|N ᚾ|I ᛁ|J ᛄ|EO ᛇ|P ᛈ|X ᛉ|S ᛋ|T ᛏ|B ᛒ|E ᛖ|M ᛗ|L ᛚ|NG ᛝ|OE ᛟ|D ᛞ|A ᚪ|AE ᚫ|Y ᚣ|IA ᛡ|EA ᛠ",
    "Standard Galactic Alphabet (Unicode)": "A ᔑ|B ʖ|C ᓵ|D ↸|E ᒷ|F ⎓|G ⊣|H ⍑|I ╎|J ⋮|K ꖌ|L ꖎ|M ᒲ|N リ|O 𝙹|Q ᑑ|R ∷|S ᓭ|T ℸ|U ⚍|V ⍊|W ∴|Z ⨅",
    "Wingdings": "A ✌|B 👌|C 👍|D 👎|E ☜|F ☞|G ☝|H ☟|I ✋|J ☺|K 😐|L ☹|M 💣|N ☠|O ⚐|P 🏱|Q ✈|R ☼|S 💧|T ❄|U 🕆|V ✞|W 🕈|X ✠|Y ✡|Z ☪|A ♋|B ♌|C ♍|D ♎|E ♏|F ♐|G ♑|H ♒|I ♓|J 🙰|K 🙵|L ●|M ❍|N ■|O □|P 🞐|Q ❑|R ❒|S ⬧|T ⧫|U ◆|V ❖|W ⬥|X ⌧|Y ⮹|Z ⌘",
}.items():
    for p in pairs.split("|"):
        draw(name, *p.split(" "))
for letter, s in {"B": "0,0 .5,0 .5,.45 0,.45;.5,.45 .5,1", "J": "0,0;0,.5;0,1", "F": "0,0 1,0;.12,.5;.5,.5;.88,.5;0,1 1,1", "I": "0,0 0,.4;0,.6 0,1", "O": ".6,.0 .6,.8 .3,1 0,.8;.6,0 .0,.0", "P": "0,.0;0,.35 0,1;.4,0 .4,.65;.4,1", "X": "0,.6 .4,1;0,.0", "Y": "0,0 0,1;.35,0 .35,1", "U": "0,0;0,1;.4,0 1,0;.4,1 1,1"}.items():
    sg = sets["Standard Galactic Alphabet (Unicode)"]
    if letter not in [l for l, _ in sg]:
        keep("Standard Galactic Alphabet (Unicode)", letter, strokes(s))

# The real letters, as the games draw them. Those in Unicode only look a little like them.
for letter, s in {"A": "0,5 1,5 1,2 1.4,.8 2.5,.3 3.5,.8 4,1.6", "B": "2,0 2,3.4 4,4.4 4,5 0,5", "C": "0,0;0,2 0,3 2,4 2,5", "D": "0,0 4,0;0,1.5 4,4", "E": "0,0 0,5 3,5;3,0",
                  "F": "0,0 4,0;0,3;2,3;4,3", "G": "2,0 2,5;0,2.5 2,2.5", "H": "0,0 4,0;0,2 4,2;2,2 2,5", "I": "0,0 0,2;0,3 0,5", "J": "0,0;0,2.5;0,5", "K": "2,0 2,5;0,2.5;4,2.5",
                  "L": "0,0 0,5;2,1.6;2,3.4", "M": "3,0 3,5 0,5;0,0", "N": "0,0 0,2;3,0 3,3 2,4.6 .4,5", "O": "0,0 3,0 3,3 2,4.6 .5,5", "P": "0,0;0,2 0,5;2,0 2,3;2,5",
                  "Q": "1.3,0 2.7,0;0,2 4,2 4,5 0,5", "R": "0,0;2,0;0,5;2,5", "S": "0,0 0,2.4 2,3.4 2,5", "T": "0,0 3,0 3,3;3,5", "U": "1,0;3,0;0,3 4,3", "V": "2,0 2,3;0,3 4,3;0,5 4,5",
                  "W": "1,0;0,3;2,3", "X": "0,0;3.3,0 .3,5", "Y": "0,0 0,5;2,0 2,5", "Z": "0,5 0,1.5 .5,.5 1.5,0 2.5,.5 3,1.5 3,5"}.items():
    keep("Standard Galactic Alphabet", letter, strokes(s))


# ---- measured from the tables on dCode.fr (CC BY) ----
def traced(name, letters, picture, pick=lambda i: i):
    shapes = cells(os.path.join(os.path.dirname(os.path.abspath(__file__)), "dcode", picture + ".png"))
    for i, letter in enumerate(letters):
        if letter:
            y, x = np.nonzero(skeletonize(np.pad(shapes[pick(i)], 3)))
            keep(name, letter, np.stack([x, y], 1)[:: max(1, len(x) // 400)])


traced("Dancing Men", [c + "_" for c in ABC] + list(ABC), "dancing")  # with a flag, the man ends a word
traced("Templar", "ABCDEFGHIKLMNOPQRSTUVWXYZ", "templar")
traced("Gravity Falls (Bill Cipher)", ABC, "bill")
traced("Gravity Falls (The Author)", ABC, "author")
# The Zodiac's first cipher, Z408, in the usual way of writing it down, and which letter each stands for.
order = "!#%&()*+-./" + "".join(map(chr, range(48, 93))) + "^_bcdefjklpqrtyz|"
stands = {c: k for k, v in {"A": "7GSl8", "B": "V", "C": "e", "D": "fz", "E": "ZpW+6NE", "F": "JQ", "G": "R", "H": "M)", "I": "9PUk", "K": "/", "L": "%B#", "M": "q", "N": "O^D(", "O": "X!Td",
                            "P": "=", "R": "tr\\", "S": "FK@", "T": "HI5L", "U": "Y", "V": "c", "W": "A", "X": "j", "Y": "_"}.items() for c in v}
traced("Zodiac (Z408)", [stands.get(c) for c in order], "zodiac")

# ---- Aurebesh, from GNU Unifont ----
unifont = ImageFont.truetype("/usr/share/fonts/opentype/unifont/unifont_csur.otf", 160)
for i, letter in enumerate(ABC):
    im = Image.new("L", (260, 260), 0)
    ImageDraw.Draw(im).text((50, 40), chr(0xE890 + i), 255, unifont)
    y, x = np.nonzero(skeletonize(np.array(im) > 128))
    keep("Aurebesh", letter, np.stack([x, y], 1)[:: max(1, len(x) // 400)])

print("not in the fonts:", missing)
with open(OUT, "w") as f:
    for name, shapes in sets.items():
        f.write("= " + name + "\n")
        for letter, pts in shapes:
            f.write(letter + " " + "".join(chr(33 + x) + chr(33 + y) for x, y in pts) + "\n")
print(len(sets), "alphabets,", sum(map(len, sets.values())), "shapes")
