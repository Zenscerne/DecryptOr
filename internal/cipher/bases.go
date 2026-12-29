package cipher

import (
	"bytes"
	"compress/gzip"
	"compress/zlib"
	"encoding/ascii85"
	"encoding/binary"
	"io"
	"math/big"
	"strings"
	"unicode/utf16"
)

// ---- bases that treat the message as one large number ----

const digits = "0123456789"
const upper = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
const lower = "abcdefghijklmnopqrstuvwxyz"

const base62Set = digits + upper + lower

// Bitcoin, Flickr and Ripple order their letters differently.
var base58Sets = []string{
	"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz",
	"123456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ",
	"rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz",
}

func decodeBig(s, set string) []byte {
	s = squash(s)
	if len(s) < 6 || len(s) > 20_000 {
		return nil
	}
	var value [256]uint8
	for i := range len(set) {
		value[set[i]] = uint8(i) + 1
	}
	zeros := 0
	for i := range len(s) {
		v := value[s[i]]
		if v == 0 {
			return nil
		}
		if v == 1 && zeros == i {
			zeros++
		}
	}
	// Five digits at a time fit in 32 bits, and the number is kept in 32-bit
	// pieces, smallest first.
	base := uint64(len(set))
	num := make([]uint32, 0, len(s)/5+2)
	for i := zeros; i < len(s); {
		mul, add := uint64(1), uint64(0)
		for j := 0; j < 5 && i < len(s); j++ {
			mul *= base
			add = add*base + uint64(value[s[i]]-1)
			i++
		}
		for k := range num {
			add += uint64(num[k]) * mul
			num[k] = uint32(add)
			add >>= 32
		}
		if add > 0 {
			num = append(num, uint32(add))
		}
	}
	out := make([]byte, zeros, zeros+4*len(num))
	for k := len(num) - 1; k >= 0; k-- {
		for sh := 24; sh >= 0; sh -= 8 {
			if c := byte(num[k] >> sh); c != 0 || len(out) > zeros {
				out = append(out, c)
			}
		}
	}
	return out
}

func encodeBig(b []byte, set string) string {
	n, base, m := new(big.Int).SetBytes(b), big.NewInt(int64(len(set))), new(big.Int)
	var out []byte
	for n.Sign() > 0 {
		n.DivMod(n, base, m)
		out = append(out, set[m.Int64()])
	}
	for _, c := range b {
		if c != 0 {
			break
		}
		out = append(out, set[0])
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return string(out)
}

func rawBase58(s string) (out [][]byte) {
	for _, set := range base58Sets {
		out = append(out, decodeBig(s, set))
	}
	return
}

func rawBase62(s string) [][]byte {
	return [][]byte{decodeBig(s, base62Set), decodeBig(s, digits+lower+upper), decodeBig(s, upper+lower+digits)}
}

func rawInteger(s string) [][]byte {
	s = strings.TrimSpace(s)
	if len(s) < 10 || !only(s, digits) {
		return nil
	}
	n, _ := new(big.Int).SetString(s, 10)
	return [][]byte{n.Bytes()}
}

// ---- base 45, 85, 91 ----

const base45Set = digits + upper + " $%*+-./:"

func rawBase45(s string) [][]byte {
	s = strings.Trim(s, "\r\n")
	if len(s) < 6 || len(s)%3 == 1 {
		return nil
	}
	var out []byte
	for i := 0; i < len(s); i += 3 {
		v, m := 0, 1
		part := s[i:min(i+3, len(s))]
		for j := range len(part) {
			d := strings.IndexByte(base45Set, part[j])
			if d < 0 {
				return nil
			}
			v += d * m
			m *= 45
		}
		if len(part) == 3 {
			if v > 0xFFFF {
				return nil
			}
			out = append(out, byte(v>>8))
		} else if v > 0xFF {
			return nil
		}
		out = append(out, byte(v))
	}
	return [][]byte{out}
}

func encodeBase45(b []byte) string {
	var out []byte
	for i := 0; i < len(b); i += 2 {
		v, n := int(b[i]), 2
		if i+1 < len(b) {
			v, n = v<<8|int(b[i+1]), 3
		}
		for range n {
			out = append(out, base45Set[v%45])
			v /= 45
		}
	}
	return string(out)
}

const z85Set = digits + lower + upper + ".-:+=^!/*?&<>()[]{}@%$#"

func rawBase85(s string) [][]byte {
	s = squashSpace(s)
	s = strings.TrimSuffix(strings.TrimPrefix(s, "<~"), "~>")
	if len(s) < 5 {
		return nil
	}
	read := func(s string) []byte {
		buf := make([]byte, 4*len(s)+4)
		n, _, err := ascii85.Decode(buf, []byte(s), true)
		if err != nil {
			return nil
		}
		return buf[:n]
	}
	out := [][]byte{read(s)}
	z := []byte(s) // ZeroMQ's alphabet, rewritten as the usual one
	for i, c := range z {
		v := strings.IndexByte(z85Set, c)
		if v < 0 {
			return out
		}
		z[i] = byte(v) + '!'
	}
	return append(out, read(string(z)))
}

func encodeBase85(b []byte) string {
	buf := make([]byte, ascii85.MaxEncodedLen(len(b)))
	return string(buf[:ascii85.Encode(buf, b)])
}

const base91Set = upper + lower + digits + "!#$%&()*+,./:;<=>?@[]^_`{|}~\""

func rawBase91(s string) [][]byte {
	s = squashSpace(s)
	if len(s) < 6 {
		return nil
	}
	var out []byte
	v, bits, n := -1, 0, 0
	for i := range len(s) {
		d := strings.IndexByte(base91Set, s[i])
		if d < 0 {
			return nil
		}
		if v < 0 {
			v = d
			continue
		}
		v += d * 91
		bits |= v << n
		if v&8191 > 88 {
			n += 13
		} else {
			n += 14
		}
		for ; n > 7; n -= 8 {
			out = append(out, byte(bits))
			bits >>= 8
		}
		v = -1
	}
	if v >= 0 {
		out = append(out, byte(bits|v<<n))
	}
	return [][]byte{out}
}

func encodeBase91(b []byte) string {
	var out []byte
	bits, n := 0, 0
	for _, c := range b {
		bits |= int(c) << n
		if n += 8; n > 13 {
			v := bits & 8191
			if v > 88 {
				bits, n = bits>>13, n-13
			} else {
				v = bits & 16383
				bits, n = bits>>14, n-14
			}
			out = append(out, base91Set[v%91], base91Set[v/91])
		}
	}
	if n > 0 {
		out = append(out, base91Set[bits%91])
		if n > 7 || bits > 90 {
			out = append(out, base91Set[bits/91])
		}
	}
	return string(out)
}

func squashSpace(s string) string { return strings.Join(strings.Fields(s), "") }

// ---- uuencode ----

func rawUU(s string) [][]byte {
	var out []byte
	for _, ln := range strings.Split(strings.ReplaceAll(s, "\r", ""), "\n") {
		if strings.HasPrefix(ln, "begin ") || ln == "end" || ln == "`" || ln == "" {
			continue
		}
		n := int(ln[0]-32) & 63
		body := ln[1:]
		if ln[0] < 32 || ln[0] > 96 || n == 0 || len(body) > (n+2)/3*4+1 || len(body) < (n*8+5)/6 {
			return nil
		}
		var b []byte
		for len(body)%4 != 0 {
			body += " "
		}
		for i := 0; i+3 < len(body); i += 4 {
			v := 0
			for j := range 4 {
				if body[i+j] < 32 || body[i+j] > 96 {
					return nil
				}
				v = v<<6 | int(body[i+j]-32)&63
			}
			b = append(b, byte(v>>16), byte(v>>8), byte(v))
		}
		if len(b) < n {
			return nil
		}
		out = append(out, b[:n]...)
	}
	return [][]byte{out}
}

func encodeUU(b []byte) string {
	var out strings.Builder
	sym := func(v int) byte {
		if v &= 63; v == 0 {
			return '`'
		}
		return byte(v + 32)
	}
	for len(b) > 0 {
		n := min(45, len(b))
		out.WriteByte(sym(n))
		for i := 0; i < n; i += 3 {
			var t [3]byte
			copy(t[:], b[i:n])
			v := int(t[0])<<16 | int(t[1])<<8 | int(t[2])
			out.Write([]byte{sym(v >> 18), sym(v >> 12), sym(v >> 6), sym(v)})
		}
		if b = b[n:]; len(b) > 0 {
			out.WriteByte('\n')
		}
	}
	return out.String()
}

// ---- compression and UTF-16 ----

const maxInflated = 4 << 20

func inflate(r io.Reader, err error) [][]byte {
	if err != nil {
		return nil
	}
	b, err := io.ReadAll(io.LimitReader(r, maxInflated))
	if err != nil {
		return nil
	}
	return [][]byte{b}
}

func rawGzip(s string) [][]byte {
	if !strings.HasPrefix(s, "\x1f\x8b") {
		return nil
	}
	r, err := gzip.NewReader(strings.NewReader(s))
	return inflate(r, err)
}

func rawZlib(s string) [][]byte {
	if len(s) < 6 || s[0] != 0x78 {
		return nil
	}
	r, err := zlib.NewReader(strings.NewReader(s))
	return inflate(r, err)
}

func encodeGzip(b []byte) string {
	var out bytes.Buffer
	w := gzip.NewWriter(&out)
	w.Write(b)
	w.Close()
	return out.String()
}

func encodeZlib(b []byte) string {
	var out bytes.Buffer
	w := zlib.NewWriter(&out)
	w.Write(b)
	w.Close()
	return out.String()
}

// rawUTF16 handles text with a zero byte beside every letter, as PowerShell
// commands have once their Base64 is removed.
func rawUTF16(s string) (out [][]byte) {
	if len(s) < 4 || len(s)%2 != 0 || strings.Count(s, "\x00")*3 < len(s) {
		return nil
	}
	for _, o := range []binary.ByteOrder{binary.LittleEndian, binary.BigEndian} {
		u := make([]uint16, len(s)/2)
		for i := range u {
			u[i] = o.Uint16([]byte(s[2*i:]))
		}
		t := strings.TrimPrefix(string(utf16.Decode(u)), "\uFEFF")
		if plain := strings.Map(func(r rune) rune {
			if r < 128 {
				return r
			}
			return -1
		}, t); len(u) >= 4 && len(plain)*5 > len(u)*4 { // the wrong byte order gives Chinese-looking text
			out = append(out, []byte(t))
		}
	}
	return
}

func encodeUTF16(b []byte) string {
	var out []byte
	for _, u := range utf16.Encode([]rune(string(b))) {
		out = append(out, byte(u), byte(u>>8))
	}
	return string(out)
}
