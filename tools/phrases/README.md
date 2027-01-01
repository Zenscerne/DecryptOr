These make `internal/words/data/phrases.bin`. It takes about an hour, 30 GB of disk and 6 GB
of memory.

1. Download the four parts of `wiki-english-20171001` from the
   [gensim-data releases](https://github.com/piskvorky/gensim-data/releases).
2. `cat wiki-english-20171001.gz_0? | gzip -dc | go run ./tools/phrases/tokens DIR`
3. `go run ./tools/phrases/count DIR 15 7 30` counts phrases seen 15 times or more, up to 7 words.
   It needs Linux.
4. `python3 tools/phrases/choose.py DIR SOURCES > phrases.tsv` picks the best 6 million.
5. `python3 tools/phrases/more.py DIR phrases.tsv | LC_ALL=C sort > all.tsv` adds the rarer ones.
6. `go run ./tools/words phrases $(cat DIR/total.txt) internal/words/data/phrases.bin 2848674 < all.tsv`

The last number is how many phrases go into one part of the index. The parts are unpacked side
by side, one on each processor core. `common.bin` is made the same
way from `phrases.tsv` after sorting it, with 1496000 as the last number.
`quick.bin` is made from it: `go run ./tools/words quick internal/words/data/common.bin internal/words/data/quick.bin 600000`.
