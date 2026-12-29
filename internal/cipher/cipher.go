// Package cipher encrypts and decrypts the Vigenère family.
//
// Letters are handled as positions in an Alphabet. Case is kept, and anything
// that is not a letter passes through without using up a key letter.
package cipher

import (
	"fmt"
	"strings"
)

// Mode is a cipher that combines each letter with one key letter.
type Mode int

const (
	Vigenere        Mode = iota // P = C - K
	Beaufort                    // P = K - C
	VariantBeaufort             // P = C + K
	Autokey                     // P = C - K, and the plaintext extends the key
	Gronsfeld                   // Vigenere with digits for a key
	Porta                       // 13 reciprocal alphabets, one per pair of key letters
	PortaReverse                // Porta with the tables stepping the other way
)

// AllModes are the ones a letter key works for without special handling.
var AllModes = []Mode{Vigenere, Beaufort, VariantBeaufort, Autokey}

var EveryMode = []Mode{Vigenere, Beaufort, VariantBeaufort, Autokey, Gronsfeld, Porta, PortaReverse}

func (m Mode) String() string {
	return [...]string{"vigenere", "beaufort", "variant", "autokey", "gronsfeld", "porta", "porta-reverse"}[m]
}

// Combine undoes one letter: x is the ciphertext position and k the key
// position. Autokey callers pass the running key.
func (m Mode) Combine(x, k int) int {
	switch m {
	case Beaufort:
		return (k - x + 26) % 26
	case VariantBeaufort:
		return (x + k) % 26
	case Porta, PortaReverse:
		s := k / 2
		if m == PortaReverse {
			s = (13 - s) % 13
		}
		if x < 13 {
			return (x+s)%13 + 13
		}
		return (x - s) % 13
	}
	return (x - k + 26) % 26
}

// KeyFor is the reverse question: which key position turns x into p? Porta
// gives the first of its two answers, and false when no key does it.
func (m Mode) KeyFor(x, p int) (int, bool) {
	switch m {
	case Beaufort:
		return (x + p) % 26, true
	case VariantBeaufort:
		return (p - x + 26) % 26, true
	case Gronsfeld:
		k := (x - p + 26) % 26
		return k, k < 10
	case Porta, PortaReverse:
		for k := 0; k < 26; k += 2 {
			if m.Combine(x, k) == p {
				return k, true
			}
		}
		return 0, false
	}
	return (x - p + 26) % 26, true
}

// Alphabet is an ordering of A-Z.
type Alphabet struct {
	Letter [26]uint8 // position -> letter (0 = A)
	Pos    [26]uint8 // letter -> position
}

var Standard = mustAlphabet("")

func mustAlphabet(s string) *Alphabet {
	a, err := NewAlphabet(s)
	if err != nil {
		panic(err)
	}
	return a
}

// NewAlphabet accepts a full 26-letter order or a keyword, which is written
// first with the unused letters following ("KRYPTOS" -> KRYPTOSABCDEFGHIJLMNQUVWXZ).
func NewAlphabet(s string) (*Alphabet, error) {
	a := &Alphabet{}
	var used [26]bool
	n := 0
	for _, r := range strings.ToUpper(s) + "ABCDEFGHIJKLMNOPQRSTUVWXYZ" {
		if r < 'A' || r > 'Z' {
			return nil, fmt.Errorf("alphabet may only contain letters, found %q", r)
		}
		if c := uint8(r - 'A'); !used[c] {
			used[c] = true
			a.Letter[n], a.Pos[c] = c, uint8(n)
			n++
		}
	}
	return a, nil
}

func (a *Alphabet) String() string { return Text(a.Letter[:]) }

// Text turns letter numbers (0-25) into a string.
func Text(l []uint8) string {
	b := make([]byte, len(l))
	for i, c := range l {
		b[i] = 'A' + c
	}
	return string(b)
}

// Letters returns the letters of s as numbers, ignoring everything else.
func Letters(s string) []uint8 {
	out := make([]uint8, 0, len(s))
	for i := 0; i < len(s); i++ {
		if c := s[i] | 0x20; c >= 'a' && c <= 'z' {
			out = append(out, c-'a')
		}
	}
	return out
}

// DecryptLetters works on bare letter numbers.
func DecryptLetters(ct, key []uint8, m Mode, a *Alphabet) []uint8 {
	out := make([]uint8, len(ct))
	L := len(key)
	for i, l := range ct {
		k := 0
		if m == Autokey && i >= L {
			k = int(a.Pos[out[i-L]])
		} else {
			k = int(a.Pos[key[i%L]])
		}
		out[i] = a.Letter[m.Combine(int(a.Pos[l]), k)]
	}
	return out
}

func EncryptLetters(pt, key []uint8, m Mode, a *Alphabet) []uint8 {
	out := make([]uint8, len(pt))
	L := len(key)
	for i, l := range pt {
		k := 0
		if m == Autokey && i >= L {
			k = int(a.Pos[pt[i-L]])
		} else {
			k = int(a.Pos[key[i%L]])
		}
		x := int(a.Pos[l])
		switch m {
		case Beaufort, Porta, PortaReverse: // reciprocal
			x = m.Combine(x, k)
		case VariantBeaufort:
			x = (x - k + 26) % 26
		default:
			x = (x + k) % 26
		}
		out[i] = a.Letter[x]
	}
	return out
}

// ModeKey reads a key as typed. Gronsfeld keys are digits, stored as A-J.
func ModeKey(key string, m Mode) ([]uint8, error) {
	if m != Gronsfeld {
		if k := Letters(key); len(k) > 0 {
			return k, nil
		}
		return nil, fmt.Errorf("the key has no letters in it")
	}
	var k []uint8
	for _, r := range key {
		if r >= '0' && r <= '9' {
			k = append(k, uint8(r-'0'))
		}
	}
	if len(k) == 0 {
		return nil, fmt.Errorf("a Gronsfeld key is a number, such as 31415")
	}
	return k, nil
}

// ShowKey is the opposite of ModeKey.
func ShowKey(k []uint8, m Mode) string {
	s := []byte(Text(k))
	if m == Gronsfeld {
		for i := range s {
			s[i] = s[i] - 'A' + '0'
		}
	}
	return string(s)
}

func Decrypt(text, key string, m Mode, a *Alphabet) (string, error) {
	k, err := ModeKey(key, m)
	if err != nil {
		return "", err
	}
	return Overlay(text, DecryptLetters(Letters(text), k, m, a)), nil
}

func Encrypt(text, key string, m Mode, a *Alphabet) (string, error) {
	k, err := ModeKey(key, m)
	if err != nil {
		return "", err
	}
	return Overlay(text, EncryptLetters(Letters(text), k, m, a)), nil
}

// Overlay writes letters over the letters of text, keeping case and layout.
func Overlay(text string, letters []uint8) string {
	b := []byte(text)
	n := 0
	for i, c := range b {
		if l := c | 0x20; l >= 'a' && l <= 'z' {
			b[i] = letters[n] + 'A' | c&0x20
			n++
		}
	}
	return string(b)
}
