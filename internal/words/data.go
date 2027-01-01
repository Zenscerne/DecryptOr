package words

import (
	"encoding/binary"
	"errors"
	"fmt"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"time"
)

// The index takes over half a gigabyte once it is unpacked, so it is let go
// when nothing has asked for it in a while.
const keepFor = 20 * time.Minute

var loaded struct {
	sync.Mutex
	x    *index
	idle *time.Timer
}

func phrases() (*index, error) {
	loaded.Lock()
	defer loaded.Unlock()
	if loaded.x == nil {
		debug.SetGCPercent(15) // letting the heap double, as Go usually does, is too much here
		x, err := phraseIndex()
		if err != nil {
			return nil, err
		}
		loaded.x = x
		debug.FreeOSMemory()
	}
	if inBrowser { // which doesn't take memory back
		return loaded.x, nil
	}
	if loaded.idle == nil {
		loaded.idle = time.AfterFunc(keepFor, forget)
	}
	loaded.idle.Reset(keepFor)
	return loaded.x, nil
}

func forget() {
	loaded.Lock()
	loaded.x = nil
	loaded.Unlock()
	debug.FreeOSMemory()
}

// Load gets the phrase index ready, so that the first search doesn't wait.
func Load() { phrases() }

// Size is how many words and phrases there are to search.
func Size() int {
	x, err := phrases()
	if err != nil {
		return 0
	}
	return x.size
}

// Find looks for words and phrases that fit a pattern, most common first. When
// no known phrase fits it joins several together.
func Find(pattern string, lim Limits) (Found, error) {
	m := newMachine()
	id, err := parsePattern(m, pattern)
	if err != nil {
		return Found{}, err
	}
	x, err := phrases()
	if err != nil {
		return Found{}, err
	}
	s := &searcher{x: x, m: m, join: !lim.Known}
	f := s.run(id, lim)
	if s.count > maxSteps/20 {
		s.streams = nil
		go debug.FreeOSMemory() // a long search can take a gigabyte
	}
	if m.full && len(f.Matches) == 0 {
		return f, errComplex
	}
	return f, nil
}

// Language is a word list to make anagrams from.
type Language struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

var Languages = []Language{
	{"english", "English"}, {"obscure", "English + obscure words"}, {"german", "Deutsch (German)"}, {"spanish", "Español (Spanish)"},
	{"esperanto", "Esperanto"}, {"french", "Français (French)"}, {"italian", "Italiano (Italian)"}, {"latin", "Latin"},
	{"dutch", "Nederlands (Dutch)"}, {"portuguese", "Português (Portuguese)"}, {"swedish", "Svenska (Swedish)"}, {"names", "Names only"},
}

// The lists are stored one after another. Each has a name, a size and a block
// that spell writes.
var lists = map[string]func() ([]word, error){}

func readLists(b []byte) {
	for len(b) > 5 {
		n := int(b[0])
		name := string(b[1 : 1+n])
		size := int(binary.LittleEndian.Uint32(b[1+n:]))
		block := b[5+n : 5+n+size]
		b = b[5+n+size:]
		lists[name] = sync.OnceValues(func() ([]word, error) { return unpackList(block) })
	}
}

const (
	wordEnd = 26 // after the letters
	oddOne  = 27 // a capital, an accent or a hyphen, whose byte follows
	listEnd = 63 // instead of how much is the same as the word before
	before3 = 28 * 28 * 28
)

func letter(b byte) uint32 {
	if b >= 'a' && b <= 'z' {
		return uint32(b - 'a')
	}
	return oddOne
}

// spell codes sorted words: how many letters are the same as in the
// word before, how rare it is, and the letters that are left, which are guessed
// from the three before them and from what the word before had there.
func spell(c *coder, words []string, rare []uint8, got func(w []byte, rare uint8)) error {
	same, how := chances(32*32*64), chances(128*128)
	after, first := chances(before3*32), chances(before3*32)
	odd, after2, first2 := chances(28*256), chances(28*28*32), chances(28*28*32)
	var prev, w []byte
	wasSame, wasHow := uint32(0), uint32(0)
	for i := 0; ; i++ {
		n, r := uint32(listEnd), uint32(0)
		if c.write && i < len(words) {
			w = append(w[:0], words[i]...)
			for n = 0; int(n) < len(prev) && int(n) < len(w) && prev[n] == w[n]; n++ {
			}
			r = uint32(rare[i])
		}
		if n = c.tree(same[(min(uint32(len(prev)), 31)*32+min(wasSame, 31))*64:], 6, n); n == listEnd {
			return nil
		}
		if int(n) > len(prev) {
			return errDamaged
		}
		r = c.tree(how[wasHow*128:], 7, r)
		if !c.write {
			w = append(w[:0], prev[:n]...)
		}
		back := func(k int) uint32 {
			if k < 0 {
				return wordEnd
			}
			return letter(w[k])
		}
		for at := int(n); ; at++ {
			v := uint32(wordEnd)
			if c.write && at < len(w) {
				v = letter(w[at])
			}
			ctx := (back(at-1)*28+back(at-2))*27 + back(at-3)
			p, q := after[ctx*32:], after2[(back(at-1)*28+back(at-2))*32:]
			if at == int(n) {
				was := uint32(wordEnd)
				if at < len(prev) {
					was = letter(prev[at])
				}
				p = first[((back(at-1)*28+back(at-2))*28+was)*32:]
				q = first2[(back(at-1)*28+was)*32:]
			}
			if v = c.twice(p, q, 5, v); v > oddOne || at >= 200 {
				return errDamaged
			}
			if v == wordEnd {
				break
			}
			b := uint32('a') + v
			if v == oddOne {
				if c.write {
					b = uint32(w[at])
				}
				b = c.tree(odd[back(at-1)*256:], 8, b)
			}
			if !c.write {
				w = append(w, byte(b))
			}
		}
		got(w, uint8(r))
		wasSame, wasHow = n, r
		prev, w = w, prev
	}
}

func unpackList(block []byte) ([]word, error) {
	var out []word
	if err := spell(newReader(block), nil, nil, func(w []byte, rare uint8) { out = append(out, word{string(w), -float32(rare) / 8}) }); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, errors.New("damaged word list")
	}
	// The most common first, which the search relies on.
	slices.SortStableFunc(out, func(a, b word) int {
		switch {
		case a.score > b.score:
			return -1
		case a.score < b.score:
			return 1
		}
		return 0
	})
	return out, nil
}

// PackList builds the stored form of one list from words and the logs of how
// often they turn up. Words must be sorted, without repeats.
func PackList(name string, words []string, logs []float64) []byte {
	rare := make([]uint8, len(logs))
	for i, l := range logs {
		rare[i] = uint8(min(76, max(0, int(-l*8+0.5))))
	}
	c := newWriter()
	spell(c, words, rare, func([]byte, uint8) {})
	z := c.finish()
	out := append([]byte{byte(len(name))}, name...)
	out = binary.LittleEndian.AppendUint32(out, uint32(len(z)))
	return append(out, z...)
}

func wordList(id string) ([]word, error) {
	if id == "" {
		id = "english"
	}
	get := func(name string) ([]word, error) {
		f := lists[name]
		if f == nil {
			return nil, fmt.Errorf("there is no word list called %q", id)
		}
		return f()
	}
	if id != "obscure" {
		return get(strings.ToLower(id))
	}
	a, err := get("english")
	if err != nil {
		return nil, err
	}
	b, err := get("obscure")
	if err != nil {
		return nil, err
	}
	return slices.Concat(a, b), nil // every obscure word is rarer
}
