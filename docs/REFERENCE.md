# DecryptOr Reference

The details behind the [README](../README.md): everything DecryptOr can read, how well it does it, and how to use it from a terminal.

- [Ciphers and Encodings](#ciphers-and-encodings)
- [Accuracy and Speed](#accuracy-and-speed)
- [Verdicts](#verdicts)
- [Image](#image)
- [Audio](#audio)
- [Word Tools](#word-tools)
- [Links](#links)
- [Command Line](#command-line)
- [How the Search Works](#how-the-search-works)
- [Hosting Your Own Copy](#hosting-your-own-copy)
- [Development](#development)

## Ciphers and Encodings

| Group | Included |
|---|---|
| Vigenère family | Vigenère, Beaufort, Variant Beaufort, Autokey, Gronsfeld, Porta |
| Substitution | Caesar, Atbash, Affine, any keyword or random alphabet, symbols or emoji standing for letters, Trithemius, Ragbaby, Phillips |
| Transposition | Columnar, Double Columnar, Myszkowski, AMSCO, Rail Fence, Redefence, Route (spiral, snake, diagonal, zigzag), Scytale, Skip, Turning Grille, Reverse |
| Squares and matrices | Playfair, Bifid, Trifid, Two-square, Four-square, Hill, ADFGX, ADFGVX, Nihilist, Polybius |
| Machines | Enigma (three rotors), Chaocipher |
| Morse and digits | Morse, Morse in other symbols, Fractionated Morse, Morbit, Pollux, Straddling Checkerboard |
| Number bases | Base 26, 32 (four kinds), 36, 45, 58, 62, 64, 85, 91, 92, 100, 2048 and 65536, hex, binary, octal, ASCII codes, big integers |
| Bytes and bits | XOR with one or many bytes, EBCDIC, Excess-3, Gray code, Manchester, reversed and flipped bits, hex dumps, UTF-16, UUencode, Bubble Babble, PGP words |
| Compression | gzip, zlib, deflate, bzip2, LZW, run lengths, Burrows-Wheeler |
| Web and text | URL, HTML, Unicode escapes, Quoted-Printable, JWT, invisible characters, zalgo, fancy text, upside-down, ROT8000 |
| Codes | A1Z26 and A0Z25, also without spaces, Bacon, Trilateral, Tap Code, Baudot, Braille, Braille and Quadoo as numbers, NATO, Navajo, Kenny, DNA, phone keys, DTMF, Roman numerals, number words, primes, periodic table, Chuck Norris |
| Alphabets | Standard Galactic, Wingdings, runes, Greek, Cyrillic |
| Languages | Brainfuck, Ook!, Blub, Pikalang, Alphuck, Spoon, Binaryfuck, ReverseFuck, Whitespace, Deadfish, Malbolge |

It recognises links, email addresses, CTF flags, and files such as images hidden in Base64.
It also names things that can't be decoded, such as hashes, PGP messages and JSFuck, and reads
book numbers (ISBN), also when the 978 at the front or the last digit is missing.

Text from [spammimic.com](https://www.spammimic.com/) is recognised, but how it hides a message is secret and the site only allows requests made by people. **Decode on spammimic.com** opens it there with the text filled in.

Braille and Quadoo can be written as numbers that say which dots or lines a letter has:

| Name | Numbers | U A N |
|---|---|---|
| `braille-numbers` | the usual ones, down the columns: 1 4, 2 5, 3 6 | `136 1 1345` |
| `braille-numbers-rows` | along the rows: 1 2, 3 4, 5 6 | `156 1 1245` |
| `quadoo` | the sides of a square (1 top, 2 right, 3 bottom, 4 left), 5 for / and 6 for \ | `234 25 246` |

Letters need something between them, and words a slash, a new line or a wider gap. The order of the
numbers in a letter doesn't matter.

**Not covered:** Quagmire, ciphers with several symbols per letter (homophonic), book
ciphers and VIC.

## Accuracy and Speed

Correct answers out of 4 messages each, pasted with no hint of the cipher or key, and the
average time on a two-core machine. "Word" keys are in the dictionary; "random" keys are
letters in no order.

| Cipher | Key | 40 letters | 80 | 160 | 320 |
|---|---|---|---|---|---|
| Caesar, Rail Fence | any | 4, 2 ms | 4, 3 ms | 4, 6 ms | 4, 11 ms |
| Substitution | word | 4, 12 ms | 4, 25 ms | 4, 41 ms | 4, 58 ms |
| Substitution | random | 3, 1.1 s | 3, 114 ms | 4, 109 ms | 4, 75 ms |
| Vigenère, Beaufort, Porta, Gronsfeld | word | 4, 75 ms | 4, 52 ms | 4, 102 ms | 4, 74 ms |
| Vigenère | 26 random letters | 0 | 2, 1.3 s | 4, 499 ms | 4, 77 ms |
| Autokey | word | 4, 99 ms | 4, 68 ms | 4, 170 ms | 4, 247 ms |
| Columnar | random | 4, 90 ms | 4, 97 ms | 4, 147 ms | 4, 238 ms |
| Route, AMSCO, Redefence, Skip, Grille | random | 4, 16 ms | 4, 29 ms | 4, 43 ms | 4, 88 ms |
| Double Columnar | one word twice | 4, 248 ms | 4, 161 ms | 4, 262 ms | 4, 432 ms |
| Hill 2x2 | random | 4, 48 ms | 4, 18 ms | 4, 31 ms | 4, 54 ms |
| Playfair | word | 4, 68 ms | 4, 25 ms | 4, 45 ms | 4, 71 ms |
| Playfair | random | 0 | 2, 2.6 s | 3, 2.3 s | 4, 1.8 s |
| Bifid | word | 4, 237 ms | 4, 557 ms | 4, 430 ms | 4, 383 ms |
| Trifid | word | 4, 1.3 s | 4, 796 ms | 4, 1.2 s | 4, 2.3 s |
| Four-square | word | 0 | 1, 379 ms | 3, 4.2 s | 4, 6.8 s |
| Two-square | random | 0 | 0 | 0 | 2, 5.0 s |
| Enigma | no plugboard | 4, 4.7 s | 3, 4.2 s | 4, 2.5 s | 4, 5.6 s |
| ADFGX | random | 0 | 2, 381 ms | 2, 1.2 s | 4, 235 ms |
| Nihilist | random | 0 | 2, 457 ms | 3, 3.5 s | 4, 374 ms |
| Pollux, Morbit | random | 4, 183 ms | 4, 330 ms | 4, 907 ms | 4, 474 ms |

Common encodings such as Base64, hex and Morse take 2 to 5 microseconds for a sentence. Very
short messages take longer, because more than one answer can fit. Short texts with random keys fail for
every solver: there isn't enough text to tell the right key from a wrong one.

Vigenère keys of up to 26 letters are tried first. If none fits and there are at least 54 letters of text, keys of up to 40
letters follow, for whole phrases used as the key.

With 15 letters or fewer, many keys give real words, so the answer comes as a list with the likeliest first.

A long random key can leave a few letters wrong. Those answers are normally labelled
"likely"; one 95% correct answer in these tests was labelled "solved".

## Verdicts

The score is a power of ten: 5 means the answer explains the text 100,000 times better than
random letters would. Unlikely routes and long keys count against it.

| Verdict | Score | Meaning |
|---|---|---|
| Solved | 3 or more | trust it. With a long random key it takes more than 3 |
| Likely | 1 to 3 | probably right, but check that it makes sense |
| Possible | -1 to 1, or a close rival | one of several readings that fit |
| Decoded | any | an encoding came off cleanly, but the result isn't clearly English |
| Not solved | below -1 | no better than chance |

English only.

## Image

![The Image page reading a message in Dancing Men](image.png)

Opening a picture looks for all of this at once:

| | |
|---|---|
| Codes | QR, Micro QR, rMQR, Aztec, Data Matrix, PDF417, MaxiCode and the common barcodes. They can be faint, blurred, turned, made of separate dots, or hidden in one colour, one bit, the difference between two colours, one frame or all frames together |
| Hidden pictures | something that only shows in one bit, between two colours, under transparent parts or with the contrast turned up |
| Text in the picture | printed letters, read by a computer. Not on phones, where it is under **Views** |
| Damaged QR codes | repaired from what is left, also when a corner is gone |
| Symbols | pigpen with fifteen kinds of key, Templar, Rosicrucian, Dancing Men, Zodiac (Z408), both from Gravity Falls (Bill Cipher and The Author), Standard Galactic, Aurebesh, runes, Quadoo, semaphore, signal flags, Braille, Morse, Wingdings |
| Low bits | text and files, over the usual orders of colours, bits, rows and columns |
| Metadata | EXIF, GPS, XMP, IPTC, PNG text, comments, thumbnails, GIF timing, unusual parts |
| Files inside | anything after the end of the file, or in the middle of it |
| gifshuffle | versions 1 and 2, compressed or not, with a password |
| OutGuess | 0.2 to 0.4, with or without error correction, with a password or the default key |
| Changed PNGs | a wrong size is worked out from the checksum, and rows below the edge are shown |

The other tools are for doing it by hand:

- **Views** shows the picture in every way that can bring something out: each bit of each colour, two
  colours laid over each other, the contrast turned up, random colours and more. Any of them can be searched for
  codes or text
- **Two Pictures** lays a second picture over the first, for two that look the same or two of noise
- **Hidden Data** reads the bits as data
- **Passwords** tries many at once, one on each line
- **Symbols**, **QR Repair** with a grid you can paint on, **Stereogram** and **Edit**

Very small or unusually drawn symbols and Wingdings are the hardest to read, and may come out with wrong
letters. Pick the alphabet yourself under **Symbols** when it isn't named.

Symbols from an alphabet it doesn't know get a letter each. **Decode** solves those as a
substitution when there is enough text. If it reads the picture wrongly, drag over the part you
want or change the settings under **Not Right?**

Files hidden with steghide, OpenStego or JPHide aren't supported.

Barcodes are only read in the window, not on the command line. OutGuess 0.13 isn't supported.

## Audio

![The Audio page with a slow-scan TV picture that was found in a recording](audio.png)

WAV, AIFF, FLAC, MP3, Ogg, M4A and MIDI. Opening one listens for:

- **Text, pictures and codes in the spectrogram**, also between music, backwards or in one channel only
- **Morse** in heavy noise, with an uneven hand or a wandering speed or pitch, above what people hear, as clicks or
  two kinds of beeps, or in the difference between left and right
- **Telephone keys** (DTMF), also in noise or from a tape that runs too fast or slow
- **Beeps** that stand for letters: by their number of Hz, in equal steps, or as notes. Five-tone radio calls too
- **Modems:** Bell 103 and 202, V.21, V.23, teleprinters (RTTY), and any two tones at the usual speeds
- **Radio:** packets (AX.25 and APRS), PSK31 and the header of American emergency alerts (SAME)
- **Slow-scan TV (SSTV):** Martin, Scottie, Robot, PD, Wraase SC2, Pasokon, MP and MR. A picture that leans is
  put straight. One without its beginning, tuned too high or low, played backwards or in heavy noise is
  mostly still found
- **Sounds too high to hear**, with a button that plays them lower
- **Left and right** that are almost the same, or cancel each other out
- **Low bits**, tags, cover pictures and files behind the end

Noise can be too loud for all of this. Morse is safe until the noise is about 10 dB louder than the signal, telephone
keys until 5 dB, and SSTV until they are about the same. Beyond that, letters go wrong or nothing is found.

The spectrogram goes up to the highest tone in the file, and can be searched for codes and text by hand. Scroll to zoom, drag to move and click to
play from there. It can also play backwards or at another speed, and save what you hear.

MIDI files show their notes, note numbers, lengths, loudness and hidden text.

## Word Tools

Nothing is sent anywhere: the words are downloaded once, saved by the browser, and searched on your device.
The 561,000 most common phrases come first, in 1.4 MB, and answer while the rest is still on its way. If more than
100 of them fit, that is the same answer as from the whole list. Otherwise the whole list adds to it when it is ready.

There are two whole lists. The usual one has the 6 million most common words and phrases and is 19 MB. **Word List** under Nutrimatic switches to all 22.8 million, which is 58 MB, takes about
650 MB of memory and is best left to a computer.

![The Nutrimatic page listing phrases that fit "t__ g____ g_____", with "the great gatsby" first](words.png)

### Nutrimatic

Finds words and phrases that fit a pattern, most common first. The language is the one
[Nutrimatic](https://nutrimatic.org/) uses, so its patterns work here unchanged.

| Write | For |
|---|---|
| `a`, `7`, space | itself |
| `A` `C` `V` `#` `_` `.` | any letter, consonant, vowel, digit, letter or digit, anything |
| `[abc]` `[^abc]` `(ab\|cd)` | one of these, none of these, either of these |
| `x?` `x*` `x+` `x{2,5}` | optional, any number, at least one, 2 to 5 |
| `<letters>` `<(the)(ret)(urn)>` | in any order, letters or whole chunks |
| `x&y` | must fit both |
| `"..."` | no spaces except where the pattern has them |
| `-` | an optional space |

Without quotes, a space may come anywhere. If no known phrase fits, several are joined
together, and those are listed apart.

### Regex

Finds the words and phrases that match a regular expression, or every match in your own
text. Backreferences and lookarounds work, so `^(.)(.)(.).?\3\2\1$` finds palindromes and
`(.)\1.*(.)\2.*(.)\3` finds words with three double letters. Capitals don't matter.

### Anagram

Rearranges letters into other words, fewest words first and the most common on top. The
options are the same as on Wordsmith's [advanced page](https://wordsmith.org/anagram/advanced.html):
language, how many to show, the most words, the shortest and longest word, words to include
or exclude, repeated words, candidate words only, line numbers and capitals. Accented letters
count as plain ones and are shown with their accents.

### Compared With Nutrimatic and Wordsmith

**Nutrimatic**, on 12 puzzle queries with a known answer, such as `"_ ___ ___ _*burger"` and
`<iamlordvoldemort>`, against the 2024 edition on the website:

| | DecryptOr | Nutrimatic |
|---|---|---|
| Answer found in the first 20 | 12 of 12 | 12 of 12 |
| Stopped early by a limit or an error | 0 | 4 |
| Phrases to search | 22.8 million | 24 million |
| Text they come from | Wikipedia in 2017, crosswords, WordNet | newer Wikipedia |

Those are with the full list. For speed, both searched the same phrases on the same computer (two cores at 2.3 GHz), with
[Nutrimatic's own program](https://github.com/egnor/nutrimatic) and 21 patterns. DecryptOr ran as a program and not in a browser, where
searches take about the same to a third longer. This is the time to
the first 100 results:

| Pattern | DecryptOr | Nutrimatic |
|---|---|---|
| `"t__ g____ g_____"` | 6 ms | 23 ms |
| `"h____ p_____ a__ t__ c______ o_ s______"` | 25 ms | 3.6 s |
| `"_ ___ ___ _*burger"` | 0.3 s | 25.8 s |
| `<elevenplustwo>` | 0.9 s | 3.8 s |
| `C*aC*aC*aC*aC*a` | 134 ms | 149 ms |
| `"_*berg _*stein"` | 1.0 s | 18.0 s |
| All 21 | 13.6 s | 121.9 s |

DecryptOr was faster on all 21, and 71 to 99 of each 100 results were the same. Neither got to 100
for `<iamlordvoldemort>`: DecryptOr found 68 in 9 seconds before it reached its limit, and Nutrimatic
35 in the 60 seconds it was given.

In a browser on that computer, with a 50 Mbps connection:

| | First visit | Later visits |
|---|---|---|
| The page can be used | 0.3 s | 0.2 s |
| First results, from the most common phrases | 1.6 s | 1.0 s |
| Results from all 6 million | 7 s | 5 s |

After that, a search takes only as long as in the table above. More cores make the last row shorter.

Use Nutrimatic for anything after 2017.

**Wordsmith**, English list:

| | DecryptOr | Wordsmith | In both |
|---|---|---|---|
| Words inside "astronomer" | 514 | 380 | 378 |
| Anagrams of "dormitory" | 190 | 94 | 94 |
| One or two words from "astronomer" | 278 | 153 | 151 |

DecryptOr finds more and puts the likely ones first, but its list has more names and
abbreviations in it. Wordsmith drops accented letters; DecryptOr reads them as plain ones.

## Links

Paste an ID and it is tried on the sites it could belong to, judging by its length and letters. Those that exist come first.

| Site | What is tried |
|---|---|
| YouTube | video, channel, playlist |
| Imgur | picture, album |
| Pastebin, Rentry, GitHub Gist | text |
| Google Drive, MediaFire | file, document, folder |
| Spotify | track, album, playlist |
| Discord, Vimeo, X, Steam | invite, video, post, profile |
| TinyURL, Bitly, is.gd, goo.gl | short link, and where it goes |

Only sites that say truthfully whether something exists are on the list. An Imgur album can't be tested, so it always says "Can't Tell".

Links and longer texts work too. Every link is taken apart: its ID, times hidden in Discord and X IDs, the date of a Wayback Machine copy, text hidden in the address, and what to look at next.

IDs and links are tested by zenscerne.xyz, except for Imgur pictures, which your browser asks for itself.

## Command Line

Everything but the solvers and CyberChef also works as a program for a terminal. Build it with
`go build -o decryptor-cli.exe`, or `go build` on Mac and Linux, where it is just `decryptor`.

### Decode Automatically

```
decryptor-cli "TEXT"
decryptor-cli -f message.txt
decryptor-cli -k moon,tide "TEXT"
```

`-k` gives it keys to try, for example words from the puzzle page. It tries them in every
cipher that takes one, at every layer.

Polybius and Tap Code also take a grid of your own: give a keyword, or all 25 letters in
order. Taps can be any symbol, and the groups in hex, binary, DNA, Bacon, Baudot and
Trilateral can have any mark between them.

| Option | What it does |
|---|---|
| `-w WORD` | only show answers containing this word |
| `-c caesar,atbash` | only try these, one layer |
| `--no-crack` | only decode; don't look for keys |
| `--depth 5` | most layers to remove (default 30) |
| `--timeout 30` | seconds to spend on decoding (default 3) |
| `--deep` | keep looking after the first good answer |
| `-o picture.png` | save the answer to a file |
| `--json` | machine-readable output |

`decryptor-cli identify "TEXT"` names the likely ciphers without solving anything.

Command Prompt treats `&`, `%`, `^`, `|`, `<`, `>` and `"` specially. If your text contains
them, use the window or `-f`.

### Run a Chain

Steps go in order, separated by `>`. Put `to` in front of a step to encode.

```
decryptor-cli chain "base64 > reverse > caesar 13" "TEXT"
decryptor-cli chain "to vigenere LANTERN > to base64" "TEXT"
decryptor-cli chain "bifid MONARCHY period 7" "TEXT"
decryptor-cli chain "vigenere PALIMPSEST alphabet KRYPTOS" "TEXT"
```

Every automatic answer prints its chain, so you can copy it, change it and run it again.
Run `decryptor-cli list` for every cipher and the key it takes. A step like `bacon #2` means the second way of reading that code.

### Word Tools

```
decryptor-cli pattern "<aaagmnr>"
decryptor-cli regex -W "^(.)(.)(.).?\3\2\1$"
decryptor-cli regex -f notes.txt "\d+"
decryptor-cli anagram -m 3 -i twelve "eleven plus two"
```

`decryptor-cli help` lists the options.

### Look Inside a File

```
decryptor-cli file photo.png
decryptor-cli file -k moon,tide -o found picture.gif
```

`-k` gives passwords for gifshuffle and OutGuess, `-o` a folder to save what is found, and
`--words` lists the readable text. MP3, Ogg and M4A only show their tags here; use the window to
listen to them. CyberChef's operations also need the window.

### Brute Force the Vigenère Family

This runs by itself when decoding finds nothing. To go straight to it, or to give it hints:

```
decryptor-cli crack "TEXT"
```

| Option | Use it when |
|---|---|
| `-w zen` | you know a word in the message |
| `-l 17` | you know the key length |
| `-p "RANDOM?????"` | you know part of the key, and its length |
| `-a KRYPTOS` | the cipher uses a keyed alphabet |
| `-m 50` | the key could be longer than 40 letters |
| `--deep` | it won't crack and you can wait several minutes |

Keep the original capitals and spaces if they look like real word breaks
(`YeyocUKvdscgbwk`). They reveal the word lengths, which helps a lot.

Correct answers in testing, out of 10 messages each, without saying which cipher it was:

| Key | 12 letters | 20 | 30 | 50 | 100 |
|---|---|---|---|---|---|
| Word | 7 | 10 | 10 | 10 | 10 |
| Phrase of 10 to 13 letters | 0 | 6 | 10 | 10 | 10 |
| 7 random letters | 0 | 3 | 10 | 10 | 10 |
| 6 digits (Gronsfeld) | 2 | 9 | 10 | 10 | 10 |

## How the Search Works

**A fast lane.** Common encodings and Caesar shifts are tried first with decoders built for
speed. An answer is only taken there if it is beyond doubt. Everything else gets the full
search below.

**Encodings first.** The search keeps a list of texts, most promising first. It takes the
best one, tries every encoding whose characters fit, and adds what comes out. A clean
decoding is strong evidence of being on the right track, since a wrong one nearly always
gives unreadable bytes. If no encoding fits, it tries the simple ciphers with every key they
can have.

**Then the ciphers with keys.** A small neural network looks at the letter statistics and
gives odds for each family. In testing the right one came first 70% of the time and in the
first three 91% of the time. The solvers run in that order, quick attempts before slow ones:

| Cipher | How the key is found |
|---|---|
| Vigenère family | each column depends only on nearby key letters, so the best key is a shortest path (the Viterbi algorithm) |
| Substitution | fitting whole words when word lengths show, and simulated annealing |
| Transposition | every key when there are few, annealing for more columns |
| Playfair, Bifid, Trifid, Two- and Four-square | every dictionary word as the keyword, then annealing |
| Hill | one row of the matrix at a time |
| ADFGX, Nihilist, Checkerboard, symbols | undone down to a simple substitution, then solved as one |
| Enigma | every rotor order and start, without plugboard |

Every answer is scored the same way, so different ciphers compete fairly.

**Word search** follows a pattern and the phrase list at the same time, one letter at a time,
always from the most promising place. The first match it completes is the most common one,
so it can stop as soon as there are enough. A backreference is tried with every letter it
could be, which keeps even palindromes quick.

## Hosting Your Own Copy

You only need to do this if you want your own copy of the site. You need a GitHub account, and on a free account the repository has to be public.

1. Create a repository on GitHub and push this folder to it.
2. In the repository, open **Settings** > **Pages** and set **Source** to **GitHub Actions**.
3. Open **Actions**, choose **site**, and click **Run workflow**. This takes a few minutes.

The site is then at `https://NAME.github.io/REPOSITORY/`. Every later push to `main` runs the tests and publishes the site again.

[zenscerne.xyz/decryptor](https://www.zenscerne.xyz/decryptor/) shows that same site. Its `vercel.json` passes everything under
`/decryptor/` on to GitHub Pages, so a new version arrives there by itself, within about 10 minutes. The two whole word
lists still come straight from GitHub.

To run it on your own computer, install [Go 1.22 or newer](https://go.dev/dl/) and run this in the project folder:

```
go run ./tools/build -serve site
```

The site is then at `http://localhost:8080`. DecryptOr has no other dependencies to install. The finished `site` folder holds only plain files, so any host for static websites can serve it.

zenscerne.xyz only answers sites on its list. If you host your own copy, add `https://NAME.github.io` to `ALLOWED_ORIGIN` in that website's settings on Vercel. Without it, the other tools still work.

## Development

```
go test ./...                                                          # a few minutes
DECRYPTOR_BENCH=1 go test ./internal/crack -run 'Whole|Accuracy' -v -timeout 1h    # tables above
```

| Folder | Contents |
|---|---|
| `internal/cipher` | every cipher and encoding, and chains |
| `internal/lang` | English letter and word model |
| `internal/crack` | the layered search, the brute force and the scoring |
| `internal/words` | patterns, regular expressions and anagrams |
| `internal/stego` | what is hidden in pictures and files |
| `internal/sound` | what is hidden in sound |
| `web` | the page |
| `cmd/engine`, `internal/engine` | connect the page to all of this, as a WebAssembly program in the background |
| `tools/build` | puts the site together |
| `tools/logo` | draws the logo and the icons |
| `packed` | CyberChef and libraries, packed |
| `internal/squash` | unpacks the larger data |
| `vendor` | the libraries for regular expressions and picture formats |

To add an encoding, write a decoder and add one line to `Encodings` in
`internal/cipher/encoding.go`. The search, chains and list pick it up from there.

**In the browser** the engine runs in workers: one for text, one for files and one for words, so that a long
search doesn't hold up the rest. `web/core.js` starts them and hands them their work. The parts of the word
list are unpacked by several workers side by side.

Each kind of worker has a program of its own (`engine-text.bin`, `engine-files.bin` and `engine-words.bin`), made from
`cmd/engine` with a build tag that leaves out the rest, so that a page only waits for what it uses.

The solvers are in `tools/site/src`. After changing one, run `npm install --no-save @babel/standalone@7.29.0` and
`node tools/site/solvers.mjs`.

### Larger Data

CyberChef and the libraries are kept packed with LZMA in `packed`, and `tools/build` unpacks them. To
change them:

```
python3 tools/pack.py packed/parts.lzma FOLDER
```

where `FOLDER` holds `lib` and `chef`. [DATA.md](../DATA.md) says what is in them. The phrases have a coding of
their own (`internal/words/squeeze.go`), and `tools/phrases` makes them.
