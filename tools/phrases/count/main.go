//go:build linux

// count counts every phrase of 2 to maxN words seen at least min times.
// A phrase can only be common if both of its shorter halves are, so each length
// only looks where the length below succeeded.
package main

import (
	"bufio"
	"fmt"
	"os"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"
)

const workers = 2

func main() {
	dir := os.Args[1]
	least, _ := strconv.Atoi(os.Args[2])
	maxN, _ := strconv.Atoi(os.Args[3])
	sketchBits, _ := strconv.Atoi(os.Args[4])
	var names []string
	var counts []uint32
	f, _ := os.Open(dir + "/vocab.txt")
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		w, c, _ := strings.Cut(sc.Text(), "\t")
		v, _ := strconv.Atoi(c)
		counts = append(counts, uint32(v))
		if v < least {
			names = append(names, "")
		} else {
			names = append(names, strings.Clone(w))
		}
	}
	tf, _ := os.Open(dir + "/tokens.bin")
	st, _ := tf.Stat()
	m, err := syscall.Mmap(int(tf.Fd()), 0, int(st.Size()), syscall.PROT_READ, syscall.MAP_SHARED)
	if err != nil {
		panic(err)
	}
	syscall.Madvise(m, syscall.MADV_SEQUENTIAL)
	tok := unsafe.Slice((*uint32)(unsafe.Pointer(&m[0])), len(m)/4)
	n := len(tok)
	ok := make([]uint64, n/64+2)
	parallel := func(fn func(lo, hi int)) {
		// chunks rather than halves, so that both workers read nearby pages
		const chunk = 1 << 24
		var next int64
		var wg sync.WaitGroup
		for range workers {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for {
					lo := int(atomic.AddInt64(&next, chunk)) - chunk
					if lo >= n {
						return
					}
					fn(lo, min(n, lo+chunk))
				}
			}()
		}
		wg.Wait()
	}
	parallel(func(lo, hi int) {
		for i := lo; i < hi; i++ {
			if t := tok[i]; t != 0 && counts[t] >= uint32(least) {
				ok[i>>6] |= 1 << (i & 63)
			}
		}
	})
	of, _ := os.Create(dir + "/phrases.txt")
	out := bufio.NewWriterSize(of, 1<<22)
	sketch := make([]uint32, 1<<(sketchBits-2)) // 4 saturating bytes each
	T := time.Now()
	hash := func(i, k int) uint64 {
		h := uint64(0x9E3779B97F4A7C15)
		for j := range k {
			h ^= uint64(tok[i+j])
			h *= 0xff51afd7ed558ccd
			h ^= h >> 32
		}
		h *= 0xc4ceb9fe1a85ec53
		return h ^ h>>29
	}
	bit := func(b []uint64, i int) bool { return b[i>>6]>>(i&63)&1 == 1 }
	for k := 2; k <= maxN; k++ {
		clear(sketch)
		mask := uint64(len(sketch)*4 - 1)
		parallel(func(lo, hi int) {
			for i := lo; i < hi && i+k <= n; i++ {
				if !bit(ok, i) || !bit(ok, i+1) {
					continue
				}
				s := hash(i, k) & mask
				p, sh := &sketch[s>>2], (s&3)*8
				for {
					v := atomic.LoadUint32(p)
					if v>>sh&255 >= uint32(least) {
						break
					}
					if atomic.CompareAndSwapUint32(p, v, v+1<<sh) {
						break
					}
				}
			}
		})
		// exact counts of what is left
		cand := 0
		for _, v := range sketch {
			for ; v != 0; v >>= 8 {
				if v&255 >= uint32(least) {
					cand++
				}
			}
		}
		bits := 20
		for 1<<bits < cand*8/5 {
			bits++
		}
		fmt.Println(k, "candidates", cand, "bits", bits, time.Since(T).Round(time.Second))
		keys, cnt, at := make([]uint64, 1<<bits), make([]uint32, 1<<bits), make([]uint32, 1<<bits)
		hm := uint64(1<<bits - 1)
		slot := func(h uint64, add bool) int {
			for s := (h >> 20) & hm; ; s = (s + 1) & hm {
				v := atomic.LoadUint64(&keys[s])
				if v == h {
					return int(s)
				}
				if v == 0 {
					if !add {
						return -1
					}
					if atomic.CompareAndSwapUint64(&keys[s], 0, h) || atomic.LoadUint64(&keys[s]) == h {
						return int(s)
					}
				}
			}
		}
		parallel(func(lo, hi int) {
			for i := lo; i < hi && i+k <= n; i++ {
				if bit(ok, i) && bit(ok, i+1) {
					h := hash(i, k)
					s := h & mask
					if sketch[s>>2]>>((s&3)*8)&255 >= uint32(least) {
						x := slot(h|1, true)
						if atomic.AddUint32(&cnt[x], 1) == 1 {
							at[x] = uint32(i)
						}
					}
				}
			}
		})
		next := make([]uint64, len(ok))
		parallel(func(lo, hi int) { // chunk size is a multiple of 64
			for i := lo; i < hi && i+k <= n; i++ {
				if bit(ok, i) && bit(ok, i+1) {
					h := hash(i, k)
					s := h & mask
					if sketch[s>>2]>>((s&3)*8)&255 >= uint32(least) {
						if x := slot(h|1, false); x >= 0 && cnt[x] >= uint32(least) {
							next[i>>6] |= 1 << (i & 63)
						}
					}
				}
			}
		})
		kept, used := 0, 0
		for x, c := range cnt {
			if keys[x] != 0 {
				used++
			}
			if c < uint32(least) {
				continue
			}
			kept++
			for j := range k {
				if j > 0 {
					out.WriteByte(' ')
				}
				out.WriteString(names[tok[int(at[x])+j]])
			}
			out.WriteByte('\t')
			out.WriteString(strconv.Itoa(int(c)))
			out.WriteByte('\n')
		}
		ok = next
		keys, cnt, at = nil, nil, nil
		runtime.GC()
		debug.FreeOSMemory()
		fmt.Printf("%d words: %d phrases, table %d of %d, %v\n", k, kept, used, len(keys), time.Since(T).Round(time.Second))
	}
	out.Flush()
}
