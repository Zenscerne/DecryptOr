<p align="center">
  <img src="docs/logo.png" alt="DecryptOr" width="720">
</p>

# DecryptOr

This repository holds the source code for DecryptOr, a website for solving puzzles. It works out which cipher a message uses and decodes it without being told the key, finds what is hidden in pictures and recordings, and searches for words and phrases.

You can use it at **[zenscerne.github.io/DecryptOr](https://zenscerne.github.io/DecryptOr/)**. Everything runs in your browser. There is no server behind the site, and there is nothing to install.

![DecryptOr with a solved ciphertext. Two layers were removed to get to "The next clue is hidden behind the clock tower", which the lamps above it have spelled.](docs/screenshot.png)

## Features

**Decoding.** DecryptOr knows 145 ciphers and encodings and can remove up to 30 layers of them. It finds the keys for Vigenère, substitution, transposition, Playfair, Hill, Enigma and others by itself. When it can't solve a message, it tells you which ciphers are the most likely.

**Chains.** You can apply ciphers one after another and see the result of every step. All 506 CyberChef operations are included, and recipes from CyberChef can be pasted in.

**Pictures.** The Image page reads barcodes, damaged QR codes, symbol ciphers, hidden bits, metadata and files stored inside other files. It also reads messages hidden with gifshuffle and OutGuess.

**Sound.** The Sound page shows a spectrogram and listens for Morse code, telephone keys, modems and slow-scan TV. It also compares the left and right channels and reads MIDI files.

**Words.** You can search 22.8 million words and phrases with Nutrimatic's pattern language or a regular expression. The anagram page works in eleven languages and has the same options as Wordsmith's.

**Solvers.** There are solvers for Lights Out, Nonogram, Minesweeper, Loopover, Slider, Sudoku, Sokoban and Laser Mirrors. Each one can give you a link to the puzzle you entered.

## Installation

You only need to do this if you want your own copy of the site. You need a GitHub account, and on a free account the repository has to be public.

1. Create a repository on GitHub and push this folder to it.
2. In the repository, open **Settings** > **Pages** and set **Source** to **GitHub Actions**.
3. Open **Actions**, choose **site**, and click **Run workflow**. This takes a few minutes.

The site is then at `https://NAME.github.io/REPOSITORY/`. Every later push to `main` runs the tests and publishes the site again.

To run it on your own computer, install [Go 1.22 or newer](https://go.dev/dl/) and run this in the project folder:

```
go run ./tools/build -serve site
```

The site is then at `http://localhost:8080`. DecryptOr has no other dependencies to install. The finished `site` folder holds only plain files, so any host for static websites can serve it.

## Decoding a Message

Paste the message on the **Decode** page. The answer appears below it, with every layer that was removed. Click a layer to see its full text, or click **Open as Chain** to change the steps yourself.

The label next to an answer says how far you can trust it:

- **Solved** means the answer fits far too well to be chance.
- **Likely** means it is probably right, but you should check that it makes sense.
- **Possible** means it is one of several readings that fit.
- **Not solved** means nothing did better than chance.

### Giving It Hints

If you have words that might be the key, enter them in **Keys to try** with commas between them. DecryptOr tries them in every cipher that takes a key.

**Brute Force Vigenère** goes straight to the Vigenère family. You can tell it the key length, part of the key, or the keyed alphabet.

### Short Messages

A message of 20 letters or more is usually enough for a Vigenère key that is a single word. With fewer than about 15 letters, many different keys give real words, and nothing in the message says which one is right. DecryptOr then lists the likeliest readings instead of claiming that one is solved. A word you expect in the answer, or a guess at the key, usually settles it.

## Opening Files

Drop a picture, a recording, an archive or a text file on any page, or paste it. DecryptOr checks what the file is, opens the right page, and decodes what it finds there. If a QR code holds Base64, you see the decoded message right away.

Tiny or unusually drawn symbols are the hardest to read. If a symbol cipher comes out wrong, choose the alphabet yourself under **Symbols**.

## Searching for Words

The word list downloads the first time you open **Nutrimatic**, **Regex** or **Anagram**. The usual list has the 6 million most common words and phrases and is 19 MB. You can switch to the full list under **Word List** on the Nutrimatic page. It is 58 MB and needs about 650 MB of memory, so it is best left to a computer.

![The Nutrimatic page listing phrases that fit "t__ g____ g_____", with "the great gatsby" first.](docs/words.png)

## How It Works

The decoder is written in Go and compiled to WebAssembly, and it runs in the background so that the page stays responsive.

It starts with the encodings whose characters fit the message. A clean result is strong evidence, because a wrong decoding nearly always gives unreadable bytes. When no encoding fits, it looks at the letter statistics, works out which cipher families are the most likely, and searches for keys in that order.

Every answer gets a score for how much better it explains the message than chance would. All ciphers are scored the same way, so their answers can be compared.

The [reference](docs/REFERENCE.md) has the full list of ciphers, the test results, the pattern language and the command line version.

## Privacy

What you paste or open stays on your device and is not saved. Closing the page clears it. The only thing DecryptOr remembers is which word list you chose.

Four things use the internet, and only when you use them:

- **Link Identifier** sends the links you paste to zenscerne.xyz, which checks whether they work.
- **Profile Lookup** sends the name you enter to zenscerne.xyz, which looks up the public profile.
- **HTTP request** and **DNS over HTTPS** are CyberChef operations. They wait until you click **Run**.

zenscerne.xyz only answers sites on its list. If you host your own copy, add `https://NAME.github.io` to `ALLOWED_ORIGIN` in that website's settings on Vercel. Without it, the other tools still work.

## Reporting Issues

If something doesn't work, open an issue and include your browser, the message or file you used, and what you expected to see. Leave out anything private, because issues are public.

A few problems have quick fixes:

- **The message isn't solved.** Check that it was copied completely, and keep its original spaces and capitals. They often show where the words end.
- **The answer is nearly right.** A long random key can leave a few letters wrong. Open the answer as a chain and correct the key.
- **The cipher isn't supported.** Quagmire, homophonic ciphers, book ciphers and VIC aren't covered.
- **The message isn't in English.** Encodings work in any language, but finding a key only works for English.
- **The word list doesn't load.** The full list may need more memory than your device has. Switch back to the usual one.

## Contributing

Bug fixes and new encodings are the easiest to review. For anything larger, open an issue first so we can talk about it.

1. Fork this repository and clone your fork.
2. Create a new branch and make your changes.
3. Run the checks, which take a few minutes:

   ```
   go vet ./...
   go test ./...
   ```

4. Commit, push to your fork, and open a pull request against `main`.

To add an encoding, write a decoder and add one line to `Encodings` in `internal/cipher/encoding.go`. The search, the chains and the list pick it up from there. The [reference](docs/REFERENCE.md#development) explains what each folder is for.

## Licenses

The code is available under the MIT License. For the full text, see [LICENSE](LICENSE).

The word list is available under CC BY-SA 4.0. For its sources, see [DATA.md](DATA.md).

DecryptOr includes [CyberChef](https://github.com/gchq/CyberChef) by GCHQ, [zxing-wasm](https://github.com/Sec-ant/zxing-wasm), [regexp2](https://github.com/dlclark/regexp2) and React, and the typefaces Tektur, IBM Plex Sans and IBM Plex Mono. For their licenses, see [NOTICE.md](NOTICE.md).

The layered search was inspired by [Cryptographer](https://github.com/fosterchild1/Cryptographer), and the pattern language is the one [Nutrimatic](https://github.com/egnor/nutrimatic) uses. DecryptOr shares no code with either of them, and is not affiliated with GCHQ, Nutrimatic or Wordsmith.
