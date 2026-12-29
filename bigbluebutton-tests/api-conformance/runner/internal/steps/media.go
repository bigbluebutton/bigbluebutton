package steps

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/assert"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/client"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/media"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/report"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
)

// mediaTimeout bounds a media step that sets no timeout: the client has to
// load and its audio to connect, which takes longer than a presence join.
const mediaTimeout = 90 * time.Second

// mediaGrace is how long the runner waits for the media service past the
// step's own timeout, which the service keeps to, so that its answer
// says what went wrong.
const mediaGrace = 15 * time.Second

// media runs a media step: a browser user joins through the HTML5 client,
// moves their audio, or leaves. Its document is the audio the user is in.
func (x *exec) media(ctx context.Context, phase string, index int, s spec.Step, sr *report.StepResult) {
	m := s.Media
	timeout := cmp.Or(m.Timeout, mediaTimeout)
	ctx, cancel := context.WithTimeout(ctx, timeout+mediaGrace)
	defer cancel()
	id := x.browsers[m.As]
	var req *client.Prepared
	var st media.State
	var err error
	switch {
	case m.Action == "join":
		// The browser sends the join, so that the session's cookies are its
		// own: the runner only signs it.
		cs := &spec.CallStep{Method: "GET", URL: m.JoinURL}
		if m.JoinURL == "" {
			cs.Call, cs.HasCall, cs.Params = "join", true, m.Args
		}
		if req, err = x.prepare(cs); err != nil {
			sr.Status, sr.Message, sr.Stopped = report.Error, err.Error(), true
			return
		}
		sr.Request = x.requestInfo(req)
		if st, err = x.r.Media.Open(ctx, req.URL, m.Audio, timeout); err == nil {
			x.browsers[m.As] = st.ID
		}
	case id == "":
		sr.Status, sr.Message = report.Error, m.As+" has no browser: their join failed or they left"
		return
	case m.Action == "audio":
		st, err = x.r.Media.SetAudio(ctx, id, m.Audio, timeout)
	case m.Action == "leave":
		// A close that fails keeps the session's id, for the end of the
		// case to close it again.
		if err = x.r.Media.Close(ctx, id); err == nil || mediaGone(err) {
			delete(x.browsers, m.As)
		}
		st.Audio = media.None
	}
	if err != nil && !mediaRefused(err) {
		// The service couldn't do what the step asked, which says nothing
		// about the server.
		sr.Status, sr.Message = report.Error, err.Error()
		sr.Stopped = m.Action == "join"
		return
	}
	var extra []assert.Result
	if err != nil {
		extra = append(extra, assert.Result{What: m.Action, Expected: "done", Actual: err.Error()})
		st.Audio = ""
	}
	doc, _ := json.Marshal(map[string]string{"audio": st.Audio})
	x.document(phase, index, s, req, doc, extra, sr)
	if err != nil && m.Action == "join" {
		sr.Stopped = true // later steps would act as a user who isn't there
	}
}

// mediaRefused says whether the media service failed a step because the
// client didn't get where it asked within its time: the server's doing,
// unlike a service that can't be reached or a session it doesn't know.
func mediaRefused(err error) bool {
	var e *media.Error
	return errors.As(err, &e) && e.Status == http.StatusUnprocessableEntity
}

// mediaGone says whether the media service doesn't know a session: it has
// ended it already.
func mediaGone(err error) bool {
	var e *media.Error
	return errors.As(err, &e) && e.Status == http.StatusNotFound
}

// usesMedia says whether a case has a media step.
func usesMedia(c *spec.Case) bool {
	for _, s := range append(append([]spec.Step{}, c.Steps...), c.Teardown...) {
		if s.Kind == spec.KindMedia {
			return true
		}
	}
	return false
}

// closeBrowsers ends every media session a case left open, whatever
// happened in it.
func (x *exec) closeBrowsers() {
	var wg sync.WaitGroup
	for _, id := range x.browsers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			_ = x.r.Media.Close(ctx, id) // best effort: the service ends idle sessions itself
		}()
	}
	wg.Wait()
	clear(x.browsers)
}
