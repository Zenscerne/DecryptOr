"""Add the rarer phrases to what choose.py chose, to search nearly as many as Nutrimatic does.

  python3 more.py WIKI_DIR phrases.tsv > all.tsv

Everything seen 25 times or more is kept, apart from the debris of tables. What was seen
15 to 24 times is only kept when it stands on its own as a phrase.
"""
import re, sys

wiki, chosen = sys.argv[1], sys.argv[2]
number = re.compile(r"(?:^| )\d+(?= |$)")
weak = set("a an and are as at be been but by for from had has have he her his i in into is it its nor not of on or our she so than that the their them then there these they this those to was we were which who whom whose will with would you your also when where while after before during between about over under".split())

def keep(p, c):
    if c < 15 or len(p) > 60 or not re.search("[a-z]", p): return False
    ws = p.split(" ")
    numbers = len(number.findall(p))
    if numbers >= 2: return numbers == 2 and c >= 150
    if numbers and c < 30: return False
    stray = sum(len(w) == 1 and w not in "ai" for w in ws)
    if stray > 1 or stray and c < 45: return False
    if c >= 25: return True
    return len(ws) <= 5 and not numbers and ws[-1] not in weak and (ws[0] not in weak or ws[0] in ("the", "a")) and sum(w in weak for w in ws[1:-1]) <= 1

have = set()
for l in open(chosen):
    have.add(l.partition("\t")[0]); sys.stdout.write(l)
for f in ("vocab.txt", "phrases.txt"):
    for l in open(wiki + "/" + f, encoding="utf8"):
        p, _, c = l.rstrip("\n").partition("\t"); c = int(c)
        if p in have: continue
        if f == "vocab.txt" and c >= 15 and re.fullmatch("[a-z]{1,30}", p) or f == "phrases.txt" and keep(p, c): sys.stdout.write(l)
