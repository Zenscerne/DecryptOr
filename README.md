<p align="center">
  <img src="docs/logo.png" alt="decryptor" width="720">
</p>

### [open the website](https://zenscerne.github.io/DecryptOr/)

## overview

decryptor is a website for solving cryptic puzzles. paste a ciphertext and it works out what it is and decodes it, without being told the cipher or the key. everything runs in your browser and there is nothing to install.

![decryptor with a solved ciphertext, two layers deep](docs/screenshot.png)

it provides:

- automatic decoding for [145 ciphers and encodings](docs/REFERENCE.md#ciphers-and-encodings), up to 30 layers deep
- key finding for vigenère, substitution, transposition, playfair, hill, enigma and more
- every cyberchef operation, which you can combine with the ciphers and edit step by step
- [image tools](docs/REFERENCE.md#image) for barcodes and qr codes (hidden, broken or drawn with dots), hidden pictures, symbol ciphers, hidden bits, metadata, gifshuffle and outguess
- [audio tools](docs/REFERENCE.md#audio) for text, pictures and codes in spectrograms, faint morse, phone keys, tones, modems, packet radio, slow-scan tv and midi
- [word tools](docs/REFERENCE.md#word-tools), with nutrimatic patterns, regex and anagrams over up to 22.8 million words and phrases
- [link tools](docs/REFERENCE.md#links) that try an id on the sites it could belong to, and take links apart
- solvers for lights out, nonogram, minesweeper, loopover, slider, sudoku, sokoban and laser mirrors

it recognises [spammimic](https://www.spammimic.com/) text too, and hands it to their site when you press the button.

it doesn't cover quagmire, homophonic ciphers, book ciphers or vic, and it can only find keys for english messages.

## usage

paste something on the decode page, or drop a file on any page. if you have a guess at the key or know a word in the answer, type it in. very short messages can fit lots of different keys, so for those you get a list of possible answers instead of one.

the full documentation can be found [here](docs/REFERENCE.md).
hosting your own copy is explained [here](docs/REFERENCE.md#hosting-your-own-copy).

## what makes it so fast?

the decoder is written in go and compiled to webassembly. common encodings go through a fast lane first. for everything else, it looks at the letter statistics, guesses the likeliest ciphers and tries those first. quick attempts always run before slow ones, and it stops once an answer is beyond doubt.

## benchmarks

these were done on a two-core machine with 160 letters of text and no hint of the cipher or key. each one is the average of 4 messages.

| cipher | key | solved | time |
|---|---|---|---|
| caesar, rail fence | any | 4/4 | 6ms |
| substitution | random | 4/4 | 109ms |
| vigenère, beaufort, porta, gronsfeld | word | 4/4 | 102ms |
| vigenère | 26 random letters | 4/4 | 499ms |
| columnar | random | 4/4 | 147ms |
| hill 2x2 | random | 4/4 | 31ms |
| playfair | word | 4/4 | 45ms |
| playfair | random | 3/4 | 2.3s |
| bifid | word | 4/4 | 430ms |
| enigma | no plugboard | 4/4 | 2.5s |

the other ciphers and lengths, and a comparison with nutrimatic, can be found [here](docs/REFERENCE.md#accuracy-and-speed).

## privacy

what you paste or open stays on your device and isn't saved. only links, spammimic and two cyberchef operations (http request and dns over https) send anything, and only when you use them. the font is loaded from zenscerne.xyz.

## credits

the code is [mit](LICENSE) and the word list is [cc by-sa 4.0](DATA.md). the zekton font is by typodermic and isn't part of this repo. it includes [cyberchef](https://github.com/gchq/CyberChef), [zxing-wasm](https://github.com/Sec-ant/zxing-wasm), [regexp2](https://github.com/dlclark/regexp2) and react, with their licenses [here](NOTICE.md). inspired by [cryptographer](https://github.com/fosterchild1/Cryptographer) and [nutrimatic](https://github.com/egnor/nutrimatic), and not affiliated with any of them.
