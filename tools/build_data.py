#!/usr/bin/env python3
"""Rebuilds internal/lang/data/ (only needed if you want to change the language model).

    pip install wordfreq
    python tools/build_data.py english_quadgrams.txt

english_quadgrams.txt has one "ABCD count" pair per line. See DATA.md for sources.
"""
import math, os, struct, sys
import pack
from wordfreq import top_n_list, zipf_frequency

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "internal", "lang", "data")
A = 26
STEP = 40  # one byte per entry: value = -log10(p) * STEP

quad = [0] * A**4
for line in open(sys.argv[1]):
    g, c = line.split()
    i = 0
    for ch in g: i = i * A + ord(ch) - 65
    quad[i] = int(c)

# Marginals of the quadgram counts give the shorter contexts.
tri = [sum(quad[i * A:i * A + A]) for i in range(A**3)]
bi = [sum(tri[i * A:i * A + A]) for i in range(A**2)]
uni = [sum(bi[i * A:i * A + A]) for i in range(A)]
total = sum(uni)

# P(next letter | previous letters), interpolated so unseen combinations are unlikely, not impossible.
p1 = [0.98 * u / total + 0.02 / A for u in uni]
p2 = [0.0] * A**2
for i in range(A**2):
    a = i // A
    p2[i] = 0.95 * bi[i] / uni[a] + 0.05 * p1[i % A]
p3 = [0.0] * A**3
for i in range(A**3):
    ctx = i // A
    ml = tri[i] / bi[ctx] if bi[ctx] else 0
    w = 0.94 * bi[ctx] / (bi[ctx] + 200)
    p3[i] = w * ml + (1 - w) * p2[i % A**2]
p4 = [0.0] * A**4
for i in range(A**4):
    ctx = i // A
    ml = quad[i] / tri[ctx] if tri[ctx] else 0
    w = 0.93 * tri[ctx] / (tri[ctx] + 200)
    p4[i] = w * ml + (1 - w) * p3[i % A**3]

blob = bytes(min(255, round(-math.log10(p) * STEP)) for t in (p1, p2, p3, p4) for p in t)
os.makedirs(OUT, exist_ok=True)
def write(name, data):
    with open(os.path.join(OUT, name), "wb") as f: f.write(data)
write("letters.bin", blob)

rows, seen = [], set()
for w in top_n_list("en", 150000):
    if not (w.isascii() and w.isalpha()) or w in seen: continue
    if len(w) == 1 and w not in "aio": continue
    if len(w) > 24: continue
    seen.add(w)
    rows.append((bytes(ord(c) - 97 for c in w), round(zipf_frequency(w, "en") * 100)))

# words.lzma holds the word count, letter count, all the letters, each word's length and each
# word's log10 probability (float32).
letters = b"".join(w for w, _ in rows)
norm = math.log10(sum(10 ** (z / 100 - 9) for _, z in rows))
data = struct.pack("<II", len(rows), len(letters)) + letters + bytes(len(w) for w, _ in rows)
data += struct.pack(f"<{len(rows)}f", *(z / 100 - 9 - norm for _, z in rows))
write("words.lzma", pack.squeeze(data))
print(len(rows), "words;", {n: os.path.getsize(os.path.join(OUT, n)) for n in os.listdir(OUT)})
