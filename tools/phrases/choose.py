"""Choose the phrases for DecryptOr's index and put every source on one scale.

  python3 choose.py WIKI_DIR SOURCES_DIR > phrases.tsv      (prints the total to stderr)

WIKI_DIR holds vocab.txt, titles.txt and phrases.txt from the two Go programs here.
SOURCES_DIR holds the Crossword Nexus word list, WordNet and compromise-wikipedia
(unpacked with efrt into much-read.txt).
"""
import collections, glob, math, re, sys
import wordfreq

wiki, src = sys.argv[1], sys.argv[2]
say = lambda *a: print(*a, file=sys.stderr, flush=True)
FOLD = str.maketrans(dict(zip("àáâãäåāăąçćĉċčðďđèéêëēĕėęěĝğġģĥħìíîïĩīĭįıĵķĺļľłñńņňòóôõöøōŏőŕŗřśŝşšșţťŧțùúûüũūŭůűųŵýŷÿźżž",
    "aaaaaaaaacccccdddeeeeeeeeegggghhiiiiiiiiijklllinnnnooooooooorrrsssssttttuuuuuuuuuuwyyyzzz".replace("llli", "llll"))) | {"ß": "ss", "æ": "ae", "œ": "oe", "þ": "th", "'": "", "’": "", "ʻ": ""})
def plain(s):
    s = re.sub(r"[^a-z0-9]+", " ", s.lower().translate(FOLD)).strip()
    return s

# ---- single words: Wikipedia's counts, evened out with everyday language ----
vocab, total = {}, 0
for l in open(wiki + "/vocab.txt", encoding="utf8"):
    w, _, c = l.rstrip("\n").partition("\t"); c = int(c); total += c
    if c >= 15 and re.fullmatch("[a-z0-9]+", w): vocab[w] = c
say("words of text", total, "different words", len(vocab))
daily = wordfreq.get_frequency_dict("en", "large")
real = {w.strip().lower() for w in open(src + "/x/word-list/package/words.txt")}
named = {plain(re.sub(r"\s*\([^)]*\)$", "", l.strip())) for l in open(wiki + "/titles.txt", encoding="utf8") if " " not in l.split(" (")[0].strip()}
count = {}
# Wikipedia's tables are full of colours such as ffcc00, which aren't words.
colour = lambda w: re.fullmatch("[0-9a-f]{6}", w) and w not in real and not re.fullmatch(r"[0-9]+(ad|bc|cc)|[0-9]{6}", w)
for w, c in vocab.items():
    if len(w) > 24 or colour(w): continue
    # odd strings need to be seen more often than things known to be words
    need = 15 if w in real or w in named and not re.search("[0-9]", w) else 30 if w in daily else 400 if w.isdigit() and len(w) <= 4 else 100
    if c >= need: count[w] = c if w.isdigit() else 0.6 * c + 0.4 * daily.get(w, 0) * total
for w, f in daily.items():
    w2 = plain(w)
    if w2 and " " not in w2 and w2 not in count and not re.search("[0-9]", w2): count[w2] = 0.4 * f * total
for w in real:
    if re.fullmatch("[a-z]+", w): count.setdefault(w, 3)
say("single words", len(count))
top = sorted(count.values(), reverse=True)

# ---- phrases ----
weak = set("a an and are as at be been but by for from had has have he her his i in into is it its nor not of on or our she so than that the their them then there these they this those to was we were which who whom whose will with would you your also when where while after before during between about over under".split())
front = weak - set("the a an in on at to by i you we he she it my your his her our for from not of with no who how what when where why this that".split())
def keep(ws, c, titled):
    if titled: return c >= 15
    n = len(ws)
    first, last = ws[0], ws[-1]
    need = NEED[min(n, 7)]
    if first in weak: need *= 3 if first in ("the", "a", "an") else 8
    if last in weak: need *= 12
    if any(re.fullmatch("1[6-9]..|20..|[0-9]{1,2}", w) for w in ws): need *= 3  # dates and scores
    if min(len(w) for w in ws) == 1 and not {"a", "i"} >= {w for w in ws if len(w) == 1}: need *= 3
    if c < need: return False
    if n == 2 and c < 3000:  # no more often together than chance would have it
        a, b = vocab.get(first, 1), vocab.get(last, 1)
        if c * total < 4 * a * b: return False
    return True
scale = total / 2.6e9
NEED = {2: 40, 3: 34, 4: 34, 5: 34, 6: 36, 7: 40}
if len(sys.argv) > 3: NEED = {k: v * float(sys.argv[3]) for k, v in NEED.items()}
titles = collections.Counter()
for l in open(wiki + "/titles.txt", encoding="utf8"):
    t = plain(re.sub(r"\s*\([^)]*\)$", "", l.strip()))
    if " " in t and len(t) <= 60 and not re.match("(list|lists|index|outline|history) of |.* season$|.* in \\d{4}$|\\d{4} ", t): titles[t] += 1
say("titles", len(titles))
got = collections.Counter()
for l in open(wiki + "/phrases.txt", encoding="utf8"):
    p, _, c = l.rstrip("\n").partition("\t"); c = int(c)
    if len(p) > 60: continue
    ws = p.split(" ")
    t = titles.get(p, 0)
    if keep(ws, c, t): count[p] = c + 10 * t; got[len(ws)] += 1
say("phrases from Wikipedia", dict(got))

def add(p, c):
    if p and len(p) <= 60 and c > count.get(p, 0):
        got["new" if p not in count else "raised"] += 1; count[p] = c
got.clear()
for t in open(src + "/much-read.txt", encoding="utf8"): add(plain(re.sub(r"\([^)]*\)", "", t)), 40)
say("much-read articles", dict(got)); got.clear()
for f in glob.glob(src + "/x/wordnet-db/package/dict/index.[anv]*"):
    for l in open(f, encoding="latin1"):
        if l[0] != " ":
            w = plain(l.split(" ", 1)[0].replace("_", " "))
            if " " in w: add(w, 25)
say("WordNet", dict(got)); got.clear()

# ---- crossword answers, which come without their spaces ----
by_first = collections.defaultdict(list)
logs = {w: math.log10(c / total) for w, c in count.items() if " " not in w and (w in daily and daily[w] > 3e-8 or w in real)}
pairs = {}
for p, c in count.items():
    if p.count(" ") == 1: pairs[p] = math.log10(c / total)
def split(s):
    best = [(0.0, None, "")] + [(-1e9, None, "")] * len(s)
    for i in range(1, len(s) + 1):
        for j in range(max(0, i - 18), i):
            w = s[j:i]; l = logs.get(w)
            if l is None or best[j][0] < -1e8 or len(w) == 1 and w not in "ai": continue
            v = best[j][0] + l
            pr = pairs.get(best[j][2] + " " + w)
            if pr is not None: v = max(v, best[j][0] + pr - logs[best[j][2]] - 0.3)
            if v > best[i][0]: best[i] = (v, j, w)
    out, i = [], len(s)
    if best[i][1] is None: return None
    while i: out.append(best[i][2]); i = best[i][1]
    return " ".join(reversed(out)), best[-1][0]
joined = {p.replace(" ", "") for p in count if " " in p}
n = 0
for l in open(src + "/collaborative-word-list/xwordlist.dict", encoding="latin1"):
    w, _, s = l.strip().rpartition(";"); w = w.lower(); s = int(s or 0)
    if s < 45 or not re.fullmatch("[a-z0-9]{3,40}", w) or w in count or w in joined: continue
    r = split(w)
    if not r: continue
    p, v = r
    if v < -7 * (p.count(" ") + 1): continue
    add(p, {True: 30, False: 12}[s >= 70]); n += 1
say("crossword answers", n, dict(got))
say("TOTAL", len(count), "of", total)
for p, c in count.items():
    if re.fullmatch("[a-z0-9]+( [a-z0-9]+)*", p): print(f"{p}\t{c:.0f}")
print(total, file=open(wiki + "/total.txt", "w"))
