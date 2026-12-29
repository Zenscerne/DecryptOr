"""Packs the program's larger data with LZMA, which internal/squash reads.

    python3 tools/pack.py out.lzma file      one file
    python3 tools/pack.py out.lzma folder    a folder, as one block

A folder is packed as one block because the files in it repeat each other. The
list of what is where comes first in it, as JSON after its length.
"""
import json, lzma, os, struct, sys


def squeeze(data):
    best = None
    for lc, lp, pb in ((3, 0, 2), (4, 0, 0), (3, 0, 0), (0, 2, 2), (2, 0, 0)):
        f = [{"id": lzma.FILTER_LZMA1, "preset": 9 | lzma.PRESET_EXTREME, "dict_size": 1 << 26, "nice_len": 273, "depth": 1000, "lc": lc, "lp": lp, "pb": pb}]
        z = lzma.compress(data, format=lzma.FORMAT_ALONE, filters=f)
        z = z[:5] + struct.pack("<Q", len(data)) + z[13:]  # say how much it holds
        if best is None or len(z) < len(best):
            best = z
    return best


def folder(path, first=()):
    names = [os.path.relpath(os.path.join(r, f), path).replace(os.sep, "/") for r, _, fs in os.walk(path) for f in fs]
    kind = lambda n: (n not in first, "/assets/" in "/" + n, os.path.splitext(n)[1], -os.path.getsize(os.path.join(path, n)), n)
    index, body, at = {}, [], 0
    for n in sorted(names, key=kind):
        b = open(os.path.join(path, n), "rb").read()
        index[n] = [at, len(b)]
        at += len(b)
        body.append(b)
    head = json.dumps(index, separators=(",", ":")).encode()
    return struct.pack("<I", len(head)) + head + b"".join(body)


if __name__ == "__main__":
    out, src = sys.argv[1:3]
    data = folder(src, sys.argv[3:]) if os.path.isdir(src) else open(src, "rb").read()
    z = squeeze(data)
    open(out, "wb").write(z)
    print(f"{out}: {len(data):,} bytes to {len(z):,}")
