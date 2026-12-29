package cipher

import (
	"fmt"
	"strconv"
	"strings"
)

// ChainStep is one operation in a chain.
type ChainStep struct {
	Name   string
	Key    string
	Encode bool
	Params Params

	text string // as written
}

func (s ChainStep) String() string { return s.text }

func (s ChainStep) Run(text string) (string, error) {
	in := text
	if !s.Encode && EncodingNamed(s.Name) != nil && Readable([]byte(text)) {
		in = strings.TrimSpace(text)
	}
	return Convert(s.Name, in, s.Key, s.Params, s.Encode)
}

// ParseChain reads steps such as "base64 > caesar 13 > to vigenere KEY
// alphabet KRYPTOS". Line breaks and | also separate steps.
func ParseChain(chain string) ([]ChainStep, error) {
	var out []ChainStep
	for _, part := range strings.FieldsFunc(chain, func(r rune) bool { return r == '>' || r == '|' || r == '\n' }) {
		part = strings.TrimSpace(part)
		f := strings.Fields(part)
		if len(f) == 0 {
			continue
		}
		st := ChainStep{text: strings.Join(f, " ")}
		switch strings.ToLower(f[0]) {
		case "to":
			st.Encode = true
			f = f[1:]
		case "from":
			f = f[1:]
		}
		if len(f) == 0 {
			return nil, fmt.Errorf("%q is missing a cipher", part)
		}
		name, rest := f[0], f[1:]
		var err error
		if st.Name, err = Find(name); err != nil {
			return nil, err
		}
		var key []string
		for i := 0; i < len(rest); i++ {
			w := strings.ToLower(rest[i])
			value := ""
			if i+1 < len(rest) {
				value = rest[i+1]
			}
			switch {
			case strings.HasPrefix(w, "#"):
				if st.Params.Reading, err = strconv.Atoi(w[1:]); err != nil {
					return nil, fmt.Errorf("%q should be a number, such as #2", w)
				}
				continue
			case value == "":
				key = append(key, rest[i])
				continue
			case w == "period" && (rest[i] == w || strings.Trim(value, digits) == ""): // PERIOD in capitals may be a key
				if st.Params.Period, err = strconv.Atoi(value); err != nil || st.Params.Period < 0 {
					return nil, fmt.Errorf("the period should be a number, not %q", value)
				}
			case w == "alphabet" && (rest[i] == w || len(key) > 0):
				if st.Params.Alphabet, err = NewAlphabet(value); err != nil {
					return nil, err
				}
			default:
				key = append(key, rest[i])
				continue
			}
			i++
		}
		st.Key = strings.Join(key, " ")
		if strings.EqualFold(name, "rot13") && st.Key == "" {
			st.Key = "13"
		}
		if NeedsKey(st.Name) && st.Key == "" {
			return nil, fmt.Errorf("%s needs a key: %s", st.Name, KeyHelp(st.Name))
		}
		out = append(out, st)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("the chain is empty")
	}
	return out, nil
}
