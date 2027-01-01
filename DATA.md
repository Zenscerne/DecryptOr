# Data sources

## Words and phrases

**`internal/words/data/phrases.bin`**: words and phrases and how often each turns up. Most come
from the text of the English Wikipedia as of October 2017, as parsed for
[gensim-data](https://github.com/piskvorky/gensim-data) (`wiki-english-20171001`). Phrases of
up to seven words were counted across all 4.9 million articles. Those seen 25 times or more are
nearly all here, and those seen 15 to 24 times if they mean something on their own. Added to
those:

- the [Collaborative Word List](https://github.com/Crossword-Nexus/collaborative-word-list) by
  Crossword Nexus (MIT), with spaces put back in by this project
- [WordNet](https://wordnet.princeton.edu/) phrases (WordNet licence)
- the much-read articles listed by
  [compromise-wikipedia](https://www.npmjs.com/package/compromise-wikipedia) (MIT)
- word frequencies from wordfreq, described below

Wikipedia's text is licensed CC BY-SA, so this file is
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) too.

**`internal/words/data/common.bin`**: the 6 million most common of them, made the same way from what `choose.py` picks.

**`internal/words/data/quick.bin`**: the 561,000 most common of those, for answering while the rest is on its way.

**`internal/words/data/lists.bin`**: the anagram word lists. Also CC BY-SA 4.0.

| List | Made from |
|---|---|
| English, obscure | [word-list](https://github.com/sindresorhus/word-list) (MIT), wordfreq, Wordset, the Collaborative Word List |
| French, Spanish, Dutch | the `an-array-of-*-words` packages (MIT), keeping words found in wordfreq or subtitles |
| German, Italian, Portuguese, Swedish | words that wordfreq, [Wikipedia](https://github.com/IlyaSemenov/wikipedia-word-frequency) and [subtitles](https://github.com/hermitdave/FrequencyWords) all have |
| Latin | words in four or more texts of the [Latin Library](https://github.com/cltk/lat_text_latin_library) (public domain) |
| Esperanto | subtitles, keeping words with Esperanto endings |
| Names | common names from [names-dataset](https://github.com/philipperemy/name-dataset) (Apache 2.0) |

`tools/phrases` and `tools/words` hold the programs that made both files.

## Ciphers

The two files in `internal/lang/data/` are built by `tools/build_data.py`.

**`words.bin`**: about 139,000 English words with their frequencies, taken from
[wordfreq](https://github.com/rspeer/wordfreq) by Robyn Speer. The data is licensed
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), so this file is too,
rather than MIT like the code. wordfreq draws on Google Books Ngrams
(http://books.google.com/ngrams), Wikipedia, the Leeds Internet Corpus, ParaCrawl,
OpenSubtitles (http://www.opensubtitles.org/) and others listed in its README.
Changes made here: filtered to plain A-Z words and stored in a form that loads quickly.

**`letters.bin`**: how likely each letter is after the three before it. Calculated
from the English quadgram counts published by practicalcryptography.com, as mirrored in
[pycryptotools](https://github.com/keithjjones/pycryptotools). Neither page states a
licence for the counts.

`internal/cipher/data/tables.txt` holds four tables:

- the PGP word list by Patrick Juola and Philip Zimmermann, as included in
  [magic-wormhole](https://github.com/magic-wormhole/magic-wormhole) (MIT)
- the two Base2048 alphabets in use, from [qntm](https://github.com/qntm/base2048) and
  [LLFourn](https://github.com/LLFourn/rust-base2048)
- where the blocks of [Base65536](https://github.com/qntm/base65536) start

`internal/crack/data/identify.bin` is the network that names ciphers. It was trained from
scratch by `DECRYPTOR_TRAIN=1 go test ./internal/crack -run Train`, on text made up from the
letter model and enciphered by this program.

## Books, symbols and tools

**`internal/cipher/data/isbn.txt`**: the groups and publisher ranges of book numbers, from
[isbnlib](https://github.com/xlcnd/isbnlib) (LGPL 3), which takes them from the International ISBN Agency.

**`internal/stego/symbols.txt`**: the middle lines of symbols, made by `tools/symbols/build.py`. Pigpen, semaphore and Quadoo are
drawn by that program, and so is Standard Galactic. Runes, Wingdings and the Unicode version of Standard Galactic are
measured from Google's Noto fonts, and Aurebesh from GNU Unifont (both SIL Open Font License). Dancing Men, Templar, Zodiac and the
two Gravity Falls alphabets are measured from the tables on [dCode.fr](https://www.dcode.fr/symbols-ciphers) (CC BY), kept in
`tools/symbols/dcode`. The key of the Zodiac's first cipher was checked by decoding all 408 symbols of it.

**`internal/stego/data_huff.txt`**: the letter codes of gifshuffle 2.0 (public domain).

**`packed/chef.lzma`** and **`ocr.lzma`**: CyberChef 11.7.0, built with the two files in `tools/chef`, gathered by
`tools/chef/pack.py` and packed by `tools/pack.py`. It includes the
English data of [Tesseract](https://github.com/tesseract-ocr/tessdata) (Apache 2.0).

One table was taken out of that by `tools/chef/ocr.py`: two thirds of the file, and only used by Tesseract's oldest
method to choose between similar words.

**`packed/parts.lzma`**:
a folder `lib` with React and zxing-wasm; and a folder `chef` with CyberChef's list of operations and its licences.

**`tools/site/out`**: the solvers, compiled from `tools/site/src` by `tools/site/solvers.mjs`, and the looks they share with zenscerne.xyz.
