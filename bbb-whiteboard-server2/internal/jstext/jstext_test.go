package jstext_test

import (
	"testing"

	"bbb-whiteboard-server2/internal/jstext"
)

// TestDecodeURIComponent: the answers of Node 20's decodeURIComponent (URIError is an error).
func TestDecodeURIComponent(t *testing.T) {
	cases := []struct {
		in, out string
		ok      bool
	}{
		{"slide.1%2F3", "slide.1/3", true},
		{"slide%2E1%2f3", "slide.1/3", true},
		{"caf%C3%A9", "café", true},
		{"%F0%9F%98%80", "😀", true},
		{"a+b", "a+b", true},
		{"100%", "", false},
		{"%ZZ", "", false},
		{"%E0", "", false},
		{"%C3", "", false},
		{"%FF", "", false},
		{"%ED%A0%80", "", false},
		{"%C0%AF", "", false},
		{"%C3a", "", false},
	}
	for _, c := range cases {
		got, err := jstext.DecodeURIComponent(c.in)
		if (err == nil) != c.ok || got != c.out {
			t.Errorf("DecodeURIComponent(%q) = %q, %v; want %q ok %v", c.in, got, err, c.out, c.ok)
		}
	}
}

// TestMember: JSON.stringify(JSON.parse(text)[key]), the client's key order kept.
func TestMember(t *testing.T) {
	v, err := jstext.Parse([]byte(`{"t":"preview","element":{"id":"p1","z":1.0,"a":[2e0]},"element":{"id":"p2","y":true,"b":1}}`))
	if err != nil {
		t.Fatal(err)
	}
	m, ok := v.Member("element")
	if !ok || string(m.Append(nil)) != `{"id":"p2","y":true,"b":1}` {
		t.Fatalf("member %s %v", m.Append(nil), ok)
	}
	if _, ok := v.Member("nope"); ok {
		t.Fatalf("a missing member was found")
	}
	arr, _ := jstext.Parse([]byte(`[1]`))
	if _, ok := arr.Member("0"); ok {
		t.Fatalf("an array has members")
	}
}
