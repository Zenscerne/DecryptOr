"""Takes a table out of Tesseract's English data that only its oldest method
looks at, and that is two thirds of the file.

    python3 tools/chef/ocr.py eng.traineddata.gz out/eng.traineddata
"""
import gzip, struct, sys

BIGRAM = 14
b = gzip.open(sys.argv[1]).read()
n = struct.unpack("<i", b[:4])[0]
at = list(struct.unpack(f"<{n}q", b[4 : 4 + 8 * n]))
ends = sorted([o for o in at if o >= 0] + [len(b)])
a, z = at[BIGRAM], ends[ends.index(at[BIGRAM]) + 1]
at = [-1 if i == BIGRAM else o - (z - a) if o > a else o for i, o in enumerate(at)]
open(sys.argv[2], "wb").write(struct.pack(f"<i{n}q", n, *at) + b[4 + 8 * n : a] + b[z:])
