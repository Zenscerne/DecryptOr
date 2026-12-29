"""Packs the built CyberChef worker for DecryptOr.

    python3 pack.py path/to/CyberChef path/to/built out

The licences of the libraries inside go into one file, and what each operation is
called and takes goes into ops.json, which the Chain page is drawn from. Those two
belong in parts.lzma, eng.traineddata in ocr.lzma (see ocr.py) and the rest in
chef.lzma: python3 tools/pack.py packed/chef.lzma out ChefWorker.js
"""
import html, json, os, re, sys

src, built, out = sys.argv[1:]
total = 0


def put(name, data):
    global total
    path = os.path.join(out, name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    total += len(data)
    open(path, "wb").write(data)


licences = {}
for folder, _, files in os.walk(built):
    for f in sorted(files):
        path = os.path.join(folder, f)
        name = os.path.relpath(path, built)
        data = open(path, "rb").read()
        if f.endswith(".LICENSE.txt"):
            for block in re.split(r"\n\n(?=/\*)", data.decode()):
                licences[block.strip()] = 1
        else:
            put(name, data)

text = open(os.path.join(src, "LICENSE"), encoding="utf8").read()
put("LICENSES.txt", ("CyberChef, Crown Copyright 2016-2026\n\n" + text + "\n\nLibraries inside it\n\n" + "\n\n".join(licences)).encode())

config = json.load(open(os.path.join(src, "src/core/config/OperationConfig.json"), encoding="utf8"))
groups = json.load(open(os.path.join(src, "src/core/config/Categories.json"), encoding="utf8"))
plain = lambda s: re.sub(r"\n{3,}", "\n\n", html.unescape(re.sub(r"<[^>]+>", "", re.sub(r"<br\s*/?>|</p>|</li>", "\n", s)))).strip()
ops = {}
for name, o in config.items():
    args = [{k: v for k, v in a.items() if k in ("name", "type", "value", "toggleValues", "defaultIndex", "target", "rows", "min", "max", "step", "hint")} for a in o["args"]]
    ops[name] = {"note": plain(o["description"]), "args": args, "manual": o["manualBake"], "flow": o["flowControl"], "out": o["outputType"]}
seen = set()
listed = []
for g in groups:
    names = [n if isinstance(n, str) else n["op"] for n in g["ops"]]
    names = [re.sub(r"<[^>]+>", "", n) for n in names]
    if g["name"] == "Favourites":
        continue
    fresh = [n for n in names if n in ops and n not in seen]
    seen.update(fresh)
    if fresh:
        listed.append({"title": g["name"], "ops": fresh})
rest = sorted(set(ops) - seen)
if rest:
    listed.append({"title": "Other", "ops": rest})
put("ops.json", json.dumps({"ops": ops, "groups": listed}, separators=(",", ":")).encode())
print(len(ops), "operations,", total >> 20, "MB")
