// Package sink stands in for the services a BigBlueButton server calls out
// to. It records the requests it gets, callbacks and fetches alike,
// answers each as its URL asks, and serves fixture files. The runner reads
// what it recorded from the same port. Run it for tests only: anyone who
// reaches its port can read what it recorded.
//
// The first segment of a path is its key:
//
//	/<key>[/...]                      recorded; 200 with no body
//	/<key>/fixtures/<path>            recorded; a file from the fixtures directory, padded with spaces to _size bytes if given
//	/<key>/fixtures/generated/<name>  recorded; a generated file of _size bytes
//	/<key>/conversion/<id>            recorded; a presentation conversion suite fixture
//	/fixtures/<path>                  the same files, not recorded
//	/conversion/<id>                  the same fixtures, not recorded
//	/_received?key=K                  the requests recorded under K
//	/_info                            the sink's instance and last sequence number
//
// Query params that start with an underscore change the answer; see
// parseModifiers. /_received answers only requests addressed to the sink
// by an IP address, localhost or a name in Hosts, and carrying Token as a
// bearer token when there is one: what it holds is the server's.
package sink

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/convfix"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/guard"
)

const (
	maxWait    = 30 * time.Second
	maxDelay   = 120 * time.Second
	maxDiscard = 256 << 20 // the most of a body read past MaxBody
	// fixturesDir is the path segment fixtures are served under, and
	// generatedDir the one under it that generated files are.
	fixturesDir  = "fixtures"
	generatedDir = "generated"
	// conversionDir is the path segment the conversion suite's
	// fixtures are served under, by ID.
	conversionDir = "conversion"
)

// Config configures a sink.
type Config struct {
	Fixtures string   // the fixtures directory; "" serves none
	Repo     string   // the repository, or its convfix.Dirs, for the conversion suite's fixtures; "" serves none
	HTTPAddr string   // where it also serves plain HTTP, for /_info; "" for nowhere
	Hosts    []string // host names /_received answers to, besides IP addresses and localhost
	Token    string   // the bearer token /_received needs; "" for none
	MaxBytes int
	MaxAge   time.Duration
}

// Server is a running sink. It reads fixtures through an os.Root, so
// nothing outside the fixtures directory can be served, and the
// conversion suite's through another, on the repository.
type Server struct {
	cfg      Config
	instance string
	log      *Log
	root     *os.Root
	repo     *os.Root
}

// New starts a sink.
func New(cfg Config) (*Server, error) {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	s := &Server{cfg: cfg, instance: hex.EncodeToString(b), log: NewLog(cfg.MaxBytes, cfg.MaxAge)}
	if cfg.Fixtures != "" {
		root, err := os.OpenRoot(cfg.Fixtures)
		if err != nil {
			return nil, err
		}
		s.root = root
	}
	if cfg.Repo != "" {
		repo, err := os.OpenRoot(cfg.Repo)
		if err != nil {
			s.Close()
			return nil, err
		}
		s.repo = repo
	}
	return s, nil
}

// Close stops serving fixtures.
func (s *Server) Close() {
	if s.root != nil {
		s.root.Close()
	}
	if s.repo != nil {
		s.repo.Close()
	}
}

// ServeHTTP records and answers a request, or serves the sink's own API.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	key, rest, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
	switch {
	case key == "_info":
		writeJSON(w, Info{Instance: s.instance, Seq: s.log.Last(), Fixtures: s.cfg.Fixtures, HTTP: s.cfg.HTTPAddr}, 0, nil)
	case key == "_received":
		if status, err := s.mayRead(r); err != nil {
			writeJSON(w, nil, status, err)
			return
		}
		v, status, err := s.received(r)
		writeJSON(w, v, status, err)
	case key == "" || strings.HasPrefix(key, "_"):
		writeJSON(w, nil, http.StatusNotFound, errors.New("no such path: requests go to /<key>/..., fixtures to /fixtures/<path> or /conversion/<id>, and /_received?key=<key> lists a key's requests"))
	case key == fixturesDir || key == conversionDir:
		a, status, err := s.prepare(r, key+"/"+rest, false)
		if err != nil {
			fail(w, status, err)
			return
		}
		s.answer(w, r, a, 0)
	default:
		// Recorded with what went wrong, if anything: a step then sees
		// that the server didn't get the answer the case asked for.
		a, status, err := s.prepare(r, rest, true)
		seq := s.record(r, key, err)
		if err != nil {
			fail(w, status, err)
			return
		}
		s.answer(w, r, a, seq)
	}
}

// mayRead says why r may not read what the sink recorded, or returns nil.
func (s *Server) mayRead(r *http.Request) (int, error) {
	if !guard.AnswersTo(r.Host, s.cfg.Hosts) {
		return http.StatusMisdirectedRequest, fmt.Errorf("the sink doesn't answer to %q: start it with --hosts naming it", r.Host)
	}
	if !guard.BearerOK(r, s.cfg.Token) {
		return http.StatusUnauthorized, errors.New("the sink needs its token (BBB_SINK_TOKEN) as a bearer token")
	}
	return 0, nil
}

// CheckKey says why requests can't be recorded under key, or returns nil:
// a key is the first segment of a request's path, and the sink keeps
// fixtures, conversion and names that start with an underscore for itself.
func CheckKey(key string) error {
	switch {
	case key == "":
		return errors.New("a sink key can't be empty")
	case strings.Contains(key, "/"):
		return fmt.Errorf("sink key %q isn't one path segment", key)
	case key == fixturesDir || key == conversionDir || strings.HasPrefix(key, "_"):
		return fmt.Errorf("the sink keeps %q for itself, so it can't be a key", key)
	}
	return nil
}

// record logs a request under key, with as much of its body as the sink
// keeps and why it can't answer as asked, if it can't, and returns its
// sequence number.
func (s *Server) record(r *http.Request, key string, problem error) int64 {
	body, _ := io.ReadAll(io.LimitReader(r.Body, MaxBody))
	more, _ := io.Copy(io.Discard, io.LimitReader(r.Body, maxDiscard))
	h := r.Header.Clone()
	h.Set("Host", r.Host)
	req := Request{Key: key, Method: r.Method, Path: r.URL.EscapedPath(), RawQuery: r.URL.RawQuery, Header: h,
		BodySize: int64(len(body)) + more, BodyTruncated: more > 0}
	if problem != nil {
		req.SinkError = problem.Error()
	}
	if len(body) > 0 {
		if utf8.Valid(body) {
			req.Body = string(body)
		} else {
			req.Body, req.BodyEncoding = base64.StdEncoding.EncodeToString(body), "base64"
		}
	}
	return s.log.Append(req)
}

// modifiers are what a request's query asks of its answer.
type modifiers struct {
	status   int           // _status: the answer's status
	delay    time.Duration // _delay: how long to wait before answering
	redirect string        // _redirect: a Location to send, with a 302 or _status; self for the request's own URL
	ctype    string        // _type: the answer's Content-Type
	first    int           // _first: how many requests to the path the others apply to
	after    int           // _after: how many requests to the path come before those they apply to
	expand   bool          // _expand: a fixture's {{origin}} becomes the sink's address as requested
	// _size, a generated file's length or the length a fixture is padded
	// to, is read where the file is opened.
}

// changesAnswer says whether m asks for anything but a plain answer.
func (m modifiers) changesAnswer() bool {
	return m.status != 0 || m.delay > 0 || m.redirect != "" || m.ctype != ""
}

var knownModifiers = []string{"_status", "_delay", "_redirect", "_type", "_first", "_after", "_expand", "_size"}

// parseModifiers reads the query params that start with an underscore.
// One it doesn't know is an error, so a misspelt one isn't ignored.
func parseModifiers(q url.Values) (modifiers, error) {
	var m modifiers
	for name := range q {
		if strings.HasPrefix(name, "_") && !slices.Contains(knownModifiers, name) {
			return m, fmt.Errorf("unknown modifier %s (known: %s)", name, strings.Join(knownModifiers, ", "))
		}
	}
	if v := q.Get("_status"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 200 || n > 599 {
			return m, fmt.Errorf("bad _status %q: a status from 200 to 599", v)
		}
		m.status = n
	}
	if v := q.Get("_delay"); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d < 0 || d > maxDelay {
			return m, fmt.Errorf("bad _delay %q: a duration up to %s", v, maxDelay)
		}
		m.delay = d
	}
	m.redirect, m.ctype = q.Get("_redirect"), q.Get("_type")
	if m.redirect != "" && m.status != 0 && m.status/100 != 3 {
		return m, fmt.Errorf("_status %d isn't a redirect, which _redirect needs", m.status)
	}
	if v := q.Get("_first"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			return m, fmt.Errorf("bad _first %q: a number of requests, at least 1", v)
		}
		if !m.changesAnswer() {
			return m, errors.New("_first limits _status, _delay, _redirect or _type, and none is given")
		}
		m.first = n
	}
	if v := q.Get("_expand"); v != "" {
		if v != "1" {
			return m, fmt.Errorf("bad _expand %q: 1", v)
		}
		m.expand = true
	}
	if v := q.Get("_after"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 {
			return m, fmt.Errorf("bad _after %q: a number of requests, at least 1", v)
		}
		if !m.changesAnswer() {
			return m, errors.New("_after delays _status, _delay, _redirect or _type, and none is given")
		}
		m.after = n
	}
	return m, nil
}

// answering is how the sink will answer a request: its modifiers, and the
// fixture to send, if any.
type answering struct {
	m modifiers
	f *file
}

// prepare reads how a request asks to be answered, and opens the fixture
// it asks for, with the status to answer when it can't be answered so.
// rest is its path after the key: a fixture when it starts with
// fixtures/ or conversion/, else nothing. recorded says whether it is
// recorded.
func (s *Server) prepare(r *http.Request, rest string, recorded bool) (answering, int, error) {
	m, err := parseModifiers(r.URL.Query())
	name, isFixture := strings.CutPrefix(rest, fixturesDir+"/")
	id, isConversion := strings.CutPrefix(rest, conversionDir+"/")
	switch {
	case err != nil:
	case r.URL.Query().Has("_size") && !isFixture:
		err = errors.New("_size is for fixture files: fixtures/<path>")
	case m.expand && (!isFixture || strings.HasPrefix(name, generatedDir+"/")):
		err = errors.New("_expand is for fixture files: fixtures/<path>")
	case (m.first > 0 || m.after > 0) && !recorded:
		err = errors.New("_first and _after need a key: the sink counts a path's requests in what it recorded")
	}
	if err != nil {
		return answering{}, http.StatusBadRequest, err
	}
	a := answering{m: m}
	if isConversion {
		f, status, err := s.openConversion(id)
		if err != nil {
			return answering{}, status, err
		}
		a.f = f
	}
	if isFixture {
		f, status, err := s.open(name, r.URL.Query().Get("_size"))
		if err != nil {
			return answering{}, status, err
		}
		if m.expand {
			if err := f.expand(origin(r)); err != nil {
				// answer closes the files it sends; this one goes no further.
				f.close()
				return answering{}, http.StatusInternalServerError, err
			}
		}
		if r.URL.Query().Has("_size") && !strings.HasPrefix(name, generatedDir+"/") {
			if status, err := f.pad(r.URL.Query().Get("_size")); err != nil {
				f.close()
				return answering{}, status, err
			}
		}
		a.f = f
	}
	return a, 0, nil
}

// answer answers a request as prepare found it asks. seq is the request's
// number in the log, 0 when it isn't recorded.
func (s *Server) answer(w http.ResponseWriter, r *http.Request, a answering, seq int64) {
	m, f := a.m, a.f
	if f != nil {
		defer f.close()
	}
	// The others apply to the requests to the path after the first
	// _after, and with _first, to that many of them; the rest get a plain
	// answer.
	if m.first > 0 || m.after > 0 {
		n := s.log.countBefore(r.URL.EscapedPath(), seq)
		if n < m.after || (m.first > 0 && n >= m.after+m.first) {
			m = modifiers{}
		}
	}
	if m.delay > 0 {
		select {
		case <-time.After(m.delay):
		case <-r.Context().Done():
			return
		}
	}
	if m.redirect != "" {
		loc := m.redirect
		if loc == "self" {
			// The request's own URL: with _first=N, a chain of N
			// redirects that ends where it began.
			loc = r.URL.RequestURI()
		}
		w.Header().Set("Location", loc)
		w.WriteHeader(cmp.Or(m.status, http.StatusFound))
		return
	}
	if m.ctype != "" {
		w.Header().Set("Content-Type", m.ctype)
	}
	if f == nil {
		if m.ctype == "" {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		}
		w.WriteHeader(cmp.Or(m.status, http.StatusOK))
		return
	}
	if m.status == 0 {
		http.ServeContent(w, r, f.name, f.modTime, f.content)
		return
	}
	if m.ctype == "" {
		w.Header().Set("Content-Type", cmp.Or(mime.TypeByExtension(path.Ext(f.name)), "application/octet-stream"))
	}
	w.WriteHeader(m.status)
	if r.Method != http.MethodHead {
		io.Copy(w, f.content)
	}
}

// file is a fixture to send.
type file struct {
	content io.ReadSeeker
	name    string
	modTime time.Time
	close   func()
}

// origin is the scheme and host a request reached the sink at, such as
// https://sink.test:8444.
func origin(r *http.Request) string {
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	return scheme + "://" + r.Host
}

// maxRewrite is the largest fixture _expand or _size reads into memory.
const maxRewrite = 1 << 20

// expand replaces {{origin}} in the file with o: a fixture that lists URLs
// of other fixtures, such as a plugin manifest list, names the sink the
// way the server reached it.
func (f *file) expand(o string) error {
	b, err := io.ReadAll(io.LimitReader(f.content, maxRewrite+1))
	if err != nil {
		return err
	}
	if len(b) > maxRewrite {
		return fmt.Errorf("_expand reads fixtures of up to %d bytes", maxRewrite)
	}
	f.content = bytes.NewReader(bytes.ReplaceAll(b, []byte("{{origin}}"), []byte(o)))
	return nil
}

// pad adds spaces at the end of the file until it is size bytes long, so
// that a JSON or XML fixture, which trailing spaces don't change, can be
// made exactly as long as a server's limit, or one byte longer. It
// returns the status to answer when it can't.
func (f *file) pad(size string) (int, error) {
	n, err := strconv.Atoi(size)
	if err != nil || n < 0 || n > MaxGenerated {
		return http.StatusBadRequest, fmt.Errorf("bad _size %q: a number of bytes up to %d", size, MaxGenerated)
	}
	b, err := io.ReadAll(io.LimitReader(f.content, maxRewrite+1))
	if err != nil {
		return http.StatusInternalServerError, err
	}
	switch {
	case len(b) > maxRewrite:
		return http.StatusInternalServerError, fmt.Errorf("_size pads fixtures of up to %d bytes", maxRewrite)
	case len(b) > n:
		return http.StatusBadRequest, fmt.Errorf("the fixture is %d bytes, more than _size", len(b))
	}
	ps := parts{literal(b), repeat(' ', n-len(b))}
	f.content = io.NewSectionReader(ps, 0, ps.size())
	return 0, nil
}

// open finds the fixture at p, or generates it, with the status to answer
// when it can't.
func (s *Server) open(p, size string) (*file, int, error) {
	if name, ok := strings.CutPrefix(p, generatedDir+"/"); ok {
		content, err := generate(name, size)
		if err != nil {
			return nil, http.StatusBadRequest, err
		}
		return &file{content: content, name: path.Base(name), close: func() {}}, 0, nil
	}
	if s.root == nil {
		return nil, http.StatusNotFound, errors.New("this sink serves no fixtures")
	}
	return openRegular(s.root, p)
}

// openRegular opens the regular file p in root.
func openRegular(root *os.Root, p string) (*file, int, error) {
	notFound := fmt.Errorf("no fixture %s", p)
	// Only a regular file: opening a named pipe would wait for a writer.
	if st, err := root.Stat(p); err != nil || !st.Mode().IsRegular() {
		return nil, http.StatusNotFound, notFound
	}
	f, err := root.Open(p)
	if err != nil {
		return nil, http.StatusNotFound, notFound
	}
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		f.Close()
		return nil, http.StatusNotFound, notFound
	}
	return &file{content: f, name: st.Name(), modTime: st.ModTime(), close: func() { f.Close() }}, 0, nil
}

// openConversion finds the conversion suite's fixture id, or generates
// it, with the status to answer when it can't.
func (s *Server) openConversion(id string) (*file, int, error) {
	if s.repo == nil {
		return nil, http.StatusNotFound, errors.New("this sink serves no conversion fixtures: start it with --repo")
	}
	fx, err := convfix.Find(s.repo.FS(), id)
	switch {
	case errors.Is(err, convfix.ErrNotFound):
		return nil, http.StatusNotFound, err
	case errors.Is(err, convfix.ErrBadID):
		return nil, http.StatusBadRequest, err
	case err != nil:
		// A manifest the sink can't follow, or one it can't read.
		return nil, http.StatusInternalServerError, err
	case fx.Path == "":
		content, err := generate(fx.Name, strconv.FormatInt(fx.Generated, 10))
		if err != nil {
			return nil, http.StatusBadRequest, err
		}
		return &file{content: content, name: fx.Name, close: func() {}}, 0, nil
	}
	return openRegular(s.repo, fx.Path)
}

// received answers what the runner asks: the requests under a key after
// a sequence number, waiting up to wait for a first one.
func (s *Server) received(r *http.Request) (any, int, error) {
	q := r.URL.Query()
	key := q.Get("key")
	if err := CheckKey(key); err != nil {
		return nil, http.StatusBadRequest, err
	}
	if inst := q.Get("instance"); inst != "" && inst != s.instance {
		return nil, http.StatusConflict, errors.New("the sink restarted: what it recorded before is gone")
	}
	var after int64
	if a := q.Get("after"); a != "" {
		n, err := strconv.ParseInt(a, 10, 64)
		if err != nil || n < 0 {
			return nil, http.StatusBadRequest, fmt.Errorf("bad after %q", a)
		}
		after = n
	}
	var wait time.Duration
	if v := q.Get("wait"); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d < 0 {
			return nil, http.StatusBadRequest, fmt.Errorf("bad wait %q", v)
		}
		wait = d
	}
	ctx, cancel := context.WithTimeout(r.Context(), min(wait, maxWait))
	defer cancel()
	res := Received{Instance: s.instance, Seq: after, Requests: []Request{}}
	for {
		entries, truncated := s.log.After(res.Seq)
		res.Truncated = res.Truncated || truncated
		for _, e := range entries {
			res.Seq = e.Seq
			if e.Key == key {
				res.Requests = append(res.Requests, e)
			}
		}
		if len(res.Requests) > 0 || ctx.Err() != nil {
			return res, 0, nil
		}
		s.log.Wait(ctx, res.Seq)
	}
}

// fail answers a recorded request the sink can't answer as asked.
func fail(w http.ResponseWriter, status int, err error) {
	http.Error(w, "sink: "+err.Error(), status)
}

func writeJSON(w http.ResponseWriter, v any, status int, err error) {
	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		w.WriteHeader(status)
		v = map[string]string{"error": err.Error()}
	}
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	enc.Encode(v)
}
