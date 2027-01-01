package words

// Quick makes a small index out of the commonest phrases of a stored one, for
// answering while the whole one is still on its way. It keeps every phrase down
// to some weight, so that whatever it finds is what the whole one puts first.
func Quick(stored []byte, many int) ([]byte, int, error) {
	x, err := unpack(stored)
	if err != nil {
		return nil, 0, err
	}
	var at [256]int
	x.each(func(_ []byte, w uint8) bool { at[w]++; return true })
	least, n := 255, 0
	for least > 1 && n+at[least] <= many {
		n += at[least]
		least--
	}
	b := NewBuilder()
	x.each(func(t []byte, w uint8) bool {
		if int(w) > least {
			b.Add(string(t), w)
		}
		return true
	})
	return Join(b.Pack(x.total)), n, nil
}
