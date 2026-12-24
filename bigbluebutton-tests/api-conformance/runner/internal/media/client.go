// Package media is the runner's side of a media service: a browser that
// opens a join URL in the HTML5 client and joins its audio with a fake
// microphone, for the cases about state that only real media sets, such as
// getMeetingInfo's hasJoinedVoice. env/full-install/media is one.
//
// The service answers JSON over HTTP:
//
//	POST   /sessions               {"url", "audio", "timeoutMs"} -> {"id", "audio"}
//	POST   /sessions/{id}/audio    {"audio", "timeoutMs"}        -> {"audio"}
//	DELETE /sessions/{id}                                        -> {}
//	GET    /healthz                                              -> {"ok": true}
//
// audio is microphone, listen-only or none. A session's call answers once
// the client is in the audio asked for, or with an error when it isn't
// within timeoutMs. Errors are {"error": "..."} with a 4xx or 5xx status.
package media

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Audio modes a session can be in.
const (
	Microphone = "microphone"
	ListenOnly = "listen-only"
	None       = "none"
)

// Client talks to one media service.
type Client struct {
	base  string
	token string // sent as a bearer token when not ""
	hc    *http.Client
}

// NewClient talks to the media service at base, e.g.
// http://127.0.0.1:8098, sending token, when there is one, as a bearer
// token. A service that doesn't accept the connection within 5s isn't
// waited for; each call's own timeout bounds the rest.
func NewClient(base, token string) *Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.DialContext = (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	return &Client{base: strings.TrimSuffix(base, "/"), token: token, hc: &http.Client{Transport: tr}}
}

// Error is the media service refusing or failing a call, with its HTTP
// status.
type Error struct {
	Status int
	Msg    string
}

func (e *Error) Error() string { return fmt.Sprintf("media: %s (HTTP %d)", e.Msg, e.Status) }

// State is what the service says a session is in.
type State struct {
	ID    string `json:"id,omitempty"`
	Audio string `json:"audio"`
}

// Health checks the service answers.
func (c *Client) Health(ctx context.Context) error {
	var v struct{ OK bool }
	if err := c.do(ctx, http.MethodGet, "/healthz", nil, &v); err != nil {
		return err
	}
	if !v.OK {
		return fmt.Errorf("media: %s/healthz doesn't say ok", c.base)
	}
	return nil
}

// Open opens joinURL in a new browser session and joins audio as asked,
// within timeout.
func (c *Client) Open(ctx context.Context, joinURL, audio string, timeout time.Duration) (State, error) {
	var st State
	err := c.do(ctx, http.MethodPost, "/sessions", map[string]any{"url": joinURL, "audio": audio, "timeoutMs": timeout.Milliseconds()}, &st)
	if err == nil && st.ID == "" {
		err = fmt.Errorf("media: the service opened a session but gave no id")
	}
	return st, err
}

// SetAudio moves a session's audio to audio: microphone, listen-only, or
// none to leave it.
func (c *Client) SetAudio(ctx context.Context, id, audio string, timeout time.Duration) (State, error) {
	var st State
	err := c.do(ctx, http.MethodPost, "/sessions/"+url.PathEscape(id)+"/audio", map[string]any{"audio": audio, "timeoutMs": timeout.Milliseconds()}, &st)
	return st, err
}

// Close ends a session: the browser leaves the meeting by closing.
func (c *Client) Close(ctx context.Context, id string) error {
	var v struct{}
	return c.do(ctx, http.MethodDelete, "/sessions/"+url.PathEscape(id), nil, &v)
}

func (c *Client) do(ctx context.Context, method, p string, in, out any) error {
	var body io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+p, body)
	if err != nil {
		return err
	}
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	resp, err := c.hc.Do(req)
	if err != nil {
		return fmt.Errorf("media: %w", err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("media: %w", err)
	}
	if resp.StatusCode/100 != 2 {
		var e struct{ Error string }
		if json.Unmarshal(b, &e) != nil || e.Error == "" {
			e.Error = strings.TrimSpace(string(b))
		}
		return &Error{Status: resp.StatusCode, Msg: e.Error}
	}
	if err := json.Unmarshal(b, out); err != nil {
		return fmt.Errorf("media: the answer to %s %s isn't JSON: %w", method, p, err)
	}
	return nil
}
