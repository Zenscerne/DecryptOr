"""Finds the symbols in a table that has thin grey lines around each of them."""
import numpy as np
from PIL import Image


def runs(mask):
    e = np.flatnonzero(np.diff(np.r_[0, mask.astype(int), 0]))
    return list(zip(e[::2], e[1::2]))


def cells(path):
    a = np.array(Image.open(path)).astype(int)
    grey = (a > 165) & (a < 222)
    lines = [(p, q) for p, q in runs(grey.mean(1) > .25) if q - p < 14]
    edges = [0] + [(p + q) // 2 for p, q in lines] + [a.shape[0]]
    out = []
    for top, bottom in zip(edges, edges[1:]):
        if bottom - top < 60:
            continue
        row = a[top + 5 : bottom - 5]
        side = [(p + q) // 2 for p, q in runs(((row > 165) & (row < 222)).mean(0) > .8) if q - p < 14]
        for left, right in zip([0] + side, side):
            c = row[:, left + 4 : right - 3]
            ink = c < 110
            if right - left > 40 and ink.sum() > 30:
                y, x = np.nonzero(ink)
                out.append(ink[y.min() : y.max() + 1, x.min() : x.max() + 1])
    return out
