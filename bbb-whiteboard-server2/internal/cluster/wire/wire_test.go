package wire

import (
	"bytes"
	"encoding/binary"
	"errors"
	"math"
	"math/rand"
	"reflect"
	"testing"
)

func sample() []Msg {
	big := make([]byte, 3<<20)
	for i := range big {
		big[i] = byte(i * 7)
	}
	return []Msg{
		{Hello, AppendHello(nil, 3, 4242)},
		{Open, AppendOpen(nil, 1, Identity{Remote: "10.0.0.1:5000", MeetingID: "m-é", UserID: "u1", UserName: "Ann", IsModerator: true, SessionToken: "t"})},
		{Data, AppendData(nil, 1, 1_700_000_000_000_000, []byte("hello"))},
		{Ended, []byte{}},
		{Out, AppendData(nil, 1, 5, big)},
		{Frame, AppendFrame(nil, 9, []byte{0x81, 0x00})},
		{Ref, AppendRef(nil, 1, 6, 9)},
		{Drop, AppendDrop(nil, []uint32{9, 10})},
		{Close, AppendConn(nil, 1)},
	}
}

func stream(msgs []Msg) []byte {
	var b []byte
	for _, m := range msgs {
		b = Append(b, m.Type, m.Body)
	}
	return b
}

func equalMsgs(t *testing.T, got, want []Msg) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("got %d messages, want %d", len(got), len(want))
	}
	for i := range want {
		if got[i].Type != want[i].Type || !bytes.Equal(got[i].Body, want[i].Body) {
			t.Fatalf("message %d: got type %d len %d, want type %d len %d", i, got[i].Type, len(got[i].Body), want[i].Type, len(want[i].Body))
		}
	}
}

func TestAppendLayout(t *testing.T) {
	got := Append([]byte{0xff}, Ref, []byte{1, 2, 3})
	want := []byte{0xff, 0, 0, 0, 3, byte(Ref), 1, 2, 3}
	if !bytes.Equal(got, want) {
		t.Fatalf("Append = %v, want %v", got, want)
	}
	if got := Append(nil, Ended, nil); !bytes.Equal(got, []byte{0, 0, 0, 0, byte(Ended)}) {
		t.Fatalf("empty body = %v", got)
	}
}

func TestDecoderChunking(t *testing.T) {
	want := sample()
	s := stream(want)
	cases := []struct {
		name  string
		split func() [][]byte
	}{
		{"one push", func() [][]byte { return [][]byte{s} }},
		{"byte by byte", func() [][]byte {
			// The big body byte by byte is slow; take the small messages only.
			small := stream(want[:4])
			out := make([][]byte, len(small))
			for i := range small {
				out[i] = small[i : i+1]
			}
			return out
		}},
		{"split inside the header", func() [][]byte { return [][]byte{s[:2], s[2:4], s[4:]} }},
		{"empty chunks", func() [][]byte { return [][]byte{{}, s[:7], {}, s[7:], {}} }},
	}
	for seed := int64(1); seed <= 20; seed++ {
		seed := seed
		cases = append(cases, struct {
			name  string
			split func() [][]byte
		}{"random", func() [][]byte {
			r := rand.New(rand.NewSource(seed))
			var out [][]byte
			for off := 0; off < len(s); {
				n := 1 + r.Intn(1<<uint(1+r.Intn(21)))
				if off+n > len(s) {
					n = len(s) - off
				}
				out = append(out, s[off:off+n])
				off += n
			}
			return out
		}})
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var d Decoder
			var got []Msg
			total := 0
			for _, ch := range c.split() {
				total += len(ch)
				ms, err := d.Push(ch)
				if err != nil {
					t.Fatal(err)
				}
				got = append(got, ms...)
			}
			w := want
			if total != len(s) {
				w = want[:4]
			}
			equalMsgs(t, got, w)
		})
	}
}

func TestDecoderSeveralPerPush(t *testing.T) {
	want := []Msg{{Data, []byte("a")}, {Written, AppendTotal(nil, 1, 2)}, {Ended, AppendConn(nil, 1)}}
	s := stream(want)
	var d Decoder
	got, err := d.Push(append(s, s[:3]...))
	if err != nil {
		t.Fatal(err)
	}
	equalMsgs(t, got, want)
	got, err = d.Push(s[3:])
	if err != nil {
		t.Fatal(err)
	}
	equalMsgs(t, got, want)
}

func TestDecoderTooLarge(t *testing.T) {
	d := Decoder{Max: 10}
	ok := Append(nil, Data, make([]byte, 10))
	ms, err := d.Push(ok)
	if err != nil || len(ms) != 1 {
		t.Fatalf("at the max: %d messages, %v", len(ms), err)
	}
	// The header alone is enough to refuse: the body never arrives.
	if _, err := d.Push([]byte{0, 0, 0, 11, byte(Data)}); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("err = %v, want ErrTooLarge", err)
	}
	if _, err := d.Push(ok); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("after the error: %v, want ErrTooLarge", err)
	}
	// The zero value uses DefaultMax; a length of 2^32-1 is refused without allocating it.
	var z Decoder
	if _, err := z.Push([]byte{0xff, 0xff, 0xff, 0xff, 1}); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("zero value: %v", err)
	}
	var z2 Decoder
	h := binary.BigEndian.AppendUint32(nil, DefaultMax)
	if ms, err := z2.Push(append(h, byte(Data))); err != nil || len(ms) != 0 {
		t.Fatalf("DefaultMax header: %d, %v", len(ms), err)
	}
}

// Bodies are owned by the caller: neither the caller's chunk nor a later push may change them.
func TestBodyNotAliased(t *testing.T) {
	var d Decoder
	chunk := Append(nil, Data, []byte("abcdef"))
	chunk = append(chunk, Append(nil, Data, []byte("xyz"))[:6]...) // partial second message
	ms, err := d.Push(chunk)
	if err != nil || len(ms) != 1 {
		t.Fatalf("%d, %v", len(ms), err)
	}
	first := ms[0].Body
	for i := range chunk {
		chunk[i] = 0
	}
	rest := []byte("yz")
	ms2, err := d.Push(rest)
	if err != nil || len(ms2) != 1 || string(ms2[0].Body) != "xyz" {
		t.Fatalf("second: %v %v", ms2, err)
	}
	second := ms2[0].Body
	// More pushes reusing the decoder's buffer.
	for i := 0; i < 50; i++ {
		s := Append(nil, Data, bytes.Repeat([]byte{byte(i)}, 100))
		if _, err := d.Push(s[:50]); err != nil {
			t.Fatal(err)
		}
		if _, err := d.Push(s[50:]); err != nil {
			t.Fatal(err)
		}
	}
	if string(first) != "abcdef" || string(second) != "xyz" {
		t.Fatalf("bodies changed: %q %q", first, second)
	}
}

func TestBodies(t *testing.T) {
	t.Run("hello", func(t *testing.T) {
		e, p, err := DecodeHello(AppendHello(nil, math.MaxUint16, math.MaxUint32))
		if err != nil || e != math.MaxUint16 || p != math.MaxUint32 {
			t.Fatal(e, p, err)
		}
	})
	t.Run("open", func(t *testing.T) {
		id := Identity{Remote: "[::1]:1", MeetingID: "m", UserID: "u", UserName: "Zoë \"q\"", IsModerator: true, IsPresenter: true, SessionToken: "s"}
		c, got, err := DecodeOpen(AppendOpen(nil, 77, id))
		if err != nil || c != 77 || got != id {
			t.Fatal(c, got, err)
		}
		if _, _, err := DecodeOpen(AppendConn(nil, 1)); err == nil {
			t.Fatal("open without JSON accepted")
		}
	})
	t.Run("data", func(t *testing.T) {
		for _, at := range []int64{0, 1, -1, math.MaxInt64} {
			c, a, p, err := DecodeData(AppendData(nil, 5, at, []byte("xy")))
			if err != nil || c != 5 || a != at || string(p) != "xy" {
				t.Fatal(c, a, p, err)
			}
		}
		_, _, p, err := DecodeData(AppendData(nil, 5, 1, nil))
		if err != nil || len(p) != 0 {
			t.Fatal(p, err)
		}
	})
	t.Run("total", func(t *testing.T) {
		c, n, err := DecodeTotal(AppendTotal(nil, 1, math.MaxUint64))
		if err != nil || c != 1 || n != math.MaxUint64 {
			t.Fatal(c, n, err)
		}
	})
	t.Run("conn", func(t *testing.T) {
		c, err := DecodeConn(AppendConn(nil, 0xdeadbeef))
		if err != nil || c != 0xdeadbeef {
			t.Fatal(c, err)
		}
	})
	t.Run("frame", func(t *testing.T) {
		id, p, err := DecodeFrame(AppendFrame(nil, 3, []byte{1, 2}))
		if err != nil || id != 3 || !bytes.Equal(p, []byte{1, 2}) {
			t.Fatal(id, p, err)
		}
	})
	t.Run("ref", func(t *testing.T) {
		c, a, id, err := DecodeRef(AppendRef(nil, 2, 99, 4))
		if err != nil || c != 2 || a != 99 || id != 4 {
			t.Fatal(c, a, id, err)
		}
	})
	t.Run("drop", func(t *testing.T) {
		for _, ids := range [][]uint32{{}, {1}, {1, 2, math.MaxUint32}} {
			got, err := DecodeDrop(AppendDrop(nil, ids))
			if err != nil || !reflect.DeepEqual(got, ids) {
				t.Fatal(got, ids, err)
			}
		}
	})
}

func TestShortBodies(t *testing.T) {
	full := map[string][]byte{
		"hello": AppendHello(nil, 1, 2),
		"open":  AppendOpen(nil, 1, Identity{}),
		"data":  AppendData(nil, 1, 2, nil),
		"total": AppendTotal(nil, 1, 2),
		"conn":  AppendConn(nil, 1),
		"frame": AppendFrame(nil, 1, nil),
		"ref":   AppendRef(nil, 1, 2, 3),
	}
	decode := map[string]func([]byte) error{
		"hello": func(b []byte) error { _, _, err := DecodeHello(b); return err },
		"open":  func(b []byte) error { _, _, err := DecodeOpen(b); return err },
		"data":  func(b []byte) error { _, _, _, err := DecodeData(b); return err },
		"total": func(b []byte) error { _, _, err := DecodeTotal(b); return err },
		"conn":  func(b []byte) error { _, err := DecodeConn(b); return err },
		"frame": func(b []byte) error { _, _, err := DecodeFrame(b); return err },
		"ref":   func(b []byte) error { _, _, _, err := DecodeRef(b); return err },
	}
	fixed := map[string]int{"hello": 6, "open": 4, "data": 12, "total": 12, "conn": 4, "frame": 4, "ref": 16}
	for name, n := range fixed {
		for l := 0; l < n; l++ {
			if err := decode[name](full[name][:l]); !errors.Is(err, ErrShort) {
				t.Errorf("%s of %d bytes: %v, want ErrShort", name, l, err)
			}
		}
	}
	for _, l := range []int{1, 2, 3, 5, 7} {
		if _, err := DecodeDrop(make([]byte, l)); !errors.Is(err, ErrShort) {
			t.Errorf("drop of %d bytes: %v", l, err)
		}
	}
}

func TestNextID(t *testing.T) {
	cases := []struct{ in, want uint32 }{{0, 1}, {1, 2}, {41, 42}, {math.MaxUint32 - 1, math.MaxUint32}, {math.MaxUint32, 1}}
	for _, c := range cases {
		if got := NextID(c.in); got != c.want {
			t.Errorf("NextID(%d) = %d, want %d", c.in, got, c.want)
		}
	}
}

func FuzzDecoder(f *testing.F) {
	f.Add(stream(sample()[:4]), uint8(3), 0)
	f.Add([]byte{0xff, 0xff, 0xff, 0xff, 1}, uint8(1), 0)
	f.Add([]byte{0, 0, 0, 2, 1, 9}, uint8(2), 4)
	f.Fuzz(func(t *testing.T, s []byte, step uint8, max int) {
		if max < 0 || max > 1<<16 {
			max = 0
		}
		n := int(step)%16 + 1
		d := Decoder{Max: max}
		var got []Msg
		for off := 0; off < len(s); off += n {
			end := off + n
			if end > len(s) {
				end = len(s)
			}
			ms, err := d.Push(s[off:end])
			got = append(got, ms...)
			if err != nil {
				break
			}
		}
		// What was decoded re-encodes to a prefix of the input.
		if re := stream(got); !bytes.HasPrefix(s, re) {
			t.Fatalf("re-encoded messages are not a prefix of the input")
		}
		for _, m := range got {
			_, _, _ = DecodeHello(m.Body)
			_, _, _ = DecodeOpen(m.Body)
			_, _, _, _ = DecodeData(m.Body)
			_, _, _ = DecodeTotal(m.Body)
			_, _ = DecodeConn(m.Body)
			_, _, _ = DecodeFrame(m.Body)
			_, _, _, _ = DecodeRef(m.Body)
			_, _ = DecodeDrop(m.Body)
		}
	})
}
