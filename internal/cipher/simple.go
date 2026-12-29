package cipher

import (
	"fmt"
	"strings"
)

// Ciphers that work on whole characters, not just letters.

// AsciiShift undoes a shift of n through the 95 printable characters.
func AsciiShift(s string, n int) string {
	return strings.Map(func(r rune) rune {
		if r >= 32 && r < 127 {
			return 32 + ((r-32-rune(n))%95+95)%95
		}
		return r
	}, s)
}

// XOR combines each byte with the key, repeated. It is its own opposite.
func XOR(s string, key []byte) string {
	b := []byte(s)
	for i := range b {
		b[i] ^= key[i%len(key)]
	}
	return string(b)
}

// Scytale reads every n-th character: text wrapped around a rod and read
// along it. The last turn may be short.
func Scytale(s string, n int, enc bool) string {
	r := []rune(s)
	o := ColumnOrder(len(r), identity(n))
	out := make([]rune, len(r))
	for i, at := range o {
		if enc {
			out[i] = r[at]
		} else {
			out[at] = r[i]
		}
	}
	return string(out)
}

func identity(n int) []int {
	o := make([]int, n)
	for i := range o {
		o[i] = i
	}
	return o
}

// RailText is the rail fence over every character, spaces included.
func RailText(s string, rails, offset int, enc bool) string {
	r := []rune(s)
	out := make([]rune, len(r))
	for i, at := range RailOrder(len(r), rails, offset) {
		if enc {
			out[i] = r[at]
		} else {
			out[at] = r[i]
		}
	}
	return string(out)
}

func ReverseWords(s string) string {
	w := strings.Split(s, " ")
	for i, x := range w {
		w[i] = ReverseText(x)
	}
	return strings.Join(w, " ")
}

func SwapCase(s string) string {
	b := []byte(s)
	for i, c := range b {
		if l := c | 0x20; l >= 'a' && l <= 'z' {
			b[i] ^= 0x20
		}
	}
	return string(b)
}

// ROT18 is ROT13 for letters and ROT5 for digits.
func ROT18(s string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z':
			return 'a' + (r-'a'+13)%26
		case r >= 'A' && r <= 'Z':
			return 'A' + (r-'A'+13)%26
		case r >= '0' && r <= '9':
			return '0' + (r-'0'+5)%10
		}
		return r
	}, s)
}

var leet = strings.NewReplacer("4", "a", "@", "a", "8", "b", "3", "e", "6", "g", "1", "i", "!", "i", "0", "o", "5", "s", "$", "s", "7", "t", "+", "t", "2", "z")
var toLeet = strings.NewReplacer("a", "4", "e", "3", "i", "1", "o", "0", "s", "5", "t", "7", "A", "4", "E", "3", "I", "1", "O", "0", "S", "5", "T", "7")

func UnLeet(s string) string { return leet.Replace(s) }

// Keyboard layouts, key by key. Typing on one while thinking of another gives
// a simple substitution.
var layouts = map[string]string{
	"qwerty":  "`1234567890-=qwertyuiop[]\\asdfghjkl;'zxcvbnm,./~!@#$%^&*()_+QWERTYUIOP{}|ASDFGHJKL:\"ZXCVBNM<>?",
	"dvorak":  "`1234567890[]',.pyfgcrl/=\\aoeuidhtns-;qjkxbmwvz~!@#$%^&*(){}\"<>PYFGCRL?+|AOEUIDHTNS_:QJKXBMWVZ",
	"colemak": "`1234567890-=qwfpgjluy;[]\\arstdhneio'zxcvbkm,./~!@#$%^&*()_+QWFPGJLUY:{}|ARSTDHNEIO\"ZXCVBKM<>?",
	"workman": "`1234567890-=qdrwbjfup;[]\\ashtgyneoi'zxmcvkl,./~!@#$%^&*()_+QDRWBJFUP:{}|ASHTGYNEOI\"ZXMCVKL<>?",
	"azerty":  "²&é\"'(-è_çà)=azertyuiop^$*qsdfghjklmùwxcvbn,;:!~1234567890°+AZERTYUIOP¨£µQSDFGHJKLM%WXCVBN?./§",
	"right":   "", // filled in below: hands one key to the right of where they should be
	"left":    "",
}

// KeyboardKeys lists the usable keys for the keyboard cipher.
var KeyboardKeys = func() []string {
	q := []rune(layouts["qwerty"])
	rows := [][2]int{{0, 13}, {13, 26}, {26, 37}, {37, 47}}
	right, left := append([]rune(nil), q...), append([]rune(nil), q...)
	for _, half := range []int{0, 47} {
		for _, r := range rows {
			for i := r[0]; i < r[1]; i++ {
				right[half+i] = q[half+min(i+1, r[1]-1)]
				left[half+i] = q[half+max(i-1, r[0])]
			}
		}
	}
	layouts["right"], layouts["left"] = string(right), string(left)
	keys := []string{"right", "left"}
	others := []string{"dvorak", "colemak", "workman", "azerty"}
	for _, a := range others {
		keys = append(keys, a+"-qwerty", "qwerty-"+a)
	}
	for _, a := range others { // rarer: neither layout is QWERTY
		for _, b := range others {
			if a != b {
				keys = append(keys, a+"-"+b)
			}
		}
	}
	return keys
}()

// Keyboard turns text typed as "from" back into "to". The key is "from-to", or
// just "right" or "left" for hands in the wrong place.
func Keyboard(s, key string, enc bool) (string, error) {
	from, to, two := strings.Cut(strings.ToLower(strings.TrimSpace(key)), "-")
	if !two {
		to = "qwerty"
	}
	f, t := []rune(layouts[from]), []rune(layouts[to])
	if len(f) == 0 || len(t) == 0 {
		return "", fmt.Errorf("a keyboard key is right, left, or two layouts such as dvorak-qwerty (also colemak, workman, azerty)")
	}
	if enc {
		f, t = t, f
	}
	m := map[rune]rune{}
	for i := range min(len(f), len(t)) {
		if _, ok := m[f[i]]; !ok {
			m[f[i]] = t[i]
		}
	}
	return strings.Map(func(r rune) rune {
		if x, ok := m[r]; ok {
			return x
		}
		return r
	}, s), nil
}
