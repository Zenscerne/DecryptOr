//go:build !js

package words

import _ "embed"

//go:embed data/phrases.bin
var phraseData []byte

//go:embed data/lists.bin
var listData []byte

const inBrowser = false

func init() { readLists(listData) }

func phraseIndex() (*index, error) { return unpack(phraseData) }
