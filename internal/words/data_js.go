package words

import (
	"errors"
	"unsafe"
)

// In the browser the lists are downloaded when they are first needed, and the
// parts of the phrase index are unpacked by several workers at once.
const inBrowser = true

var given *index

func phraseIndex() (*index, error) {
	if given == nil {
		return nil, errors.New("The word list hasn't been loaded")
	}
	return given, nil
}

// UseLists takes the anagram lists.
func UseLists(b []byte) { readLists(b) }

// UseStored makes a small index the one that is searched.
func UseStored(b []byte) (err error) {
	given, err = unpack(b)
	return err
}

// A Part is an unpacked part of the index, in a form that can be handed from one
// worker to another.
type Part struct {
	Edges, Ahead []byte
	Root         uint32
	Size         int
	Total        float64
}

const edgeSize = int(unsafe.Sizeof(edge{}))

func bytesOf[T any](s []T) []byte {
	if len(s) == 0 {
		return nil
	}
	return unsafe.Slice((*byte)(unsafe.Pointer(&s[0])), len(s)*int(unsafe.Sizeof(s[0])))
}

// Unpack reads one part, as Pack wrote it.
func Unpack(b []byte) (Part, error) {
	x, err := unpack(Join(b))
	if err != nil {
		return Part{}, err
	}
	return Part{bytesOf(x.edges), bytesOf(x.ahead), x.root, x.size, x.total}, nil
}

// Gather makes room for parts, whose Edges and Ahead have to be filled in before
// Use puts them together. Only their lengths, in edges, are needed for it.
func Gather(edges []int) []Part {
	n := 0
	for _, k := range edges {
		n += k
	}
	const spare = 1 << 14
	given = nil
	x := &index{edges: make([]edge, n, n+spare), ahead: make([]uint32, n, n+spare)}
	parts, at := make([]Part, len(edges)), 0
	for i, k := range edges {
		parts[i] = Part{Edges: bytesOf(x.edges[at : at+k]), Ahead: bytesOf(x.ahead[at : at+k])}
		at += k
	}
	gathering = x
	return parts
}

var gathering *index

// Use makes the gathered parts the index that is searched.
func Use(parts []Part) error {
	x, at := gathering, 0
	for i := range parts {
		p := &parts[i]
		k := len(p.Edges) / edgeSize
		x.move(at, at+k)
		root := p.Root + uint32(at)
		at += k
		x.size += p.Size
		x.total = p.Total
		if i == 0 {
			x.root = root
			continue
		}
		var err error
		if x.root, err = x.merge(x.root, root, 0); err != nil {
			return err
		}
	}
	for _, e := range x.run(x.root) {
		x.top = max(x.top, e.best)
	}
	given, gathering = x, nil
	loaded.x = nil
	return nil
}
