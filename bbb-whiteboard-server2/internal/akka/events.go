package akka

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"unicode"
	"unicode/utf8"
)

// The akka-apps messages the server acts on (HANDLED of src/redis/events.ts).
const (
	SnapshotResp      = "WhiteboardAccessSnapshotRespMsg"
	PresenterAssigned = "PresenterAssignedEvtMsg"
	WriteAccess       = "SetUserWhiteboardWriteAccessEvtMsg"
	RoleChanged       = "UserRoleChangedEvtMsg"
	UserLocked        = "UserLockedInMeetingEvtMsg"
	LockSettings      = "LockSettingsInMeetingChangedEvtMsg"
	UserJoined        = "UserJoinedMeetingEvtMsg"
	UserLeft          = "UserLeftMeetingEvtMsg"
	MeetingEnding     = "MeetingEndingEvtMsg"
	MeetingDestroyed  = "MeetingDestroyedEvtMsg"
	PollResult        = "PollResultForWhiteboardEvtMsg"
)

// Names published by the server.
const (
	SnapshotReq = "WhiteboardAccessSnapshotReqMsg"
	Committed   = "WhiteboardElementsCommittedEvtMsg"
)

// Sender is envelope.routing.sender of what the server publishes.
const Sender = "bbb-whiteboard-server"

// Handled lists the 11 names, in the order of events.ts.
var Handled = []string{SnapshotResp, PresenterAssigned, WriteAccess, RoleChanged, UserLocked,
	LockSettings, UserJoined, UserLeft, MeetingEnding, MeetingDestroyed, PollResult}

// handled maps a name to its constant, so PreFilter returns the constant and never copies the bytes.
var handled = func() map[string]string {
	m := make(map[string]string, len(Handled))
	for _, name := range Handled {
		m[name] = name
	}
	return m
}()

// ErrSnapshotTimeout: akka-apps did not answer the snapshot request in time (the load fails with
// close code 4006, as requestSnapshot's rejection).
var ErrSnapshotTimeout = errors.New("akka: no access snapshot from akka-apps")

var nameKey = []byte(`"name"`)

// PreFilter is the cheap filter before any JSON parsing: the first match of
// /"name"\s*:\s*"([A-Za-z]+)"/ in raw (JavaScript \s), and whether it is one of Handled. It does not
// allocate for a name that is not handled.
func PreFilter(raw []byte) (name string, ok bool) {
	// The regex matches at the leftmost `"name"` where the whole pattern holds, so each occurrence is
	// tried in order and the first that completes decides.
	for from := 0; from < len(raw); {
		i := bytes.Index(raw[from:], nameKey)
		if i < 0 {
			return "", false
		}
		start := from + i
		from = start + 1
		p := skipJSSpace(raw, start+len(nameKey))
		if p >= len(raw) || raw[p] != ':' {
			continue
		}
		p = skipJSSpace(raw, p+1)
		if p >= len(raw) || raw[p] != '"' {
			continue
		}
		p++
		q := p
		for q < len(raw) && isASCIILetter(raw[q]) {
			q++
		}
		if q == p || q >= len(raw) || raw[q] != '"' {
			continue
		}
		name, ok = handled[string(raw[p:q])]
		return name, ok
	}
	return "", false
}

func isASCIILetter(c byte) bool {
	return c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z'
}

// skipJSSpace skips what JavaScript's \s matches: the ASCII spaces, the Unicode space separators,
// the two line separators and the byte order mark.
func skipJSSpace(raw []byte, i int) int {
	for i < len(raw) {
		c := raw[i]
		if c < utf8.RuneSelf {
			switch c {
			case ' ', '\t', '\n', '\v', '\f', '\r':
				i++
				continue
			}
			return i
		}
		r, n := utf8.DecodeRune(raw[i:])
		if r != 0x2028 && r != 0x2029 && r != 0xfeff && !unicode.Is(unicode.Zs, r) {
			return i
		}
		i += n
	}
	return i
}

// Message is parseAkkaMessage's result: name is core.header.name, else envelope.name; meetingId is
// core.header.meetingId, else body.meetingId (a string, or the message is dropped); body is
// core.body (an empty object when absent), decoded with UseNumber.
type Message struct {
	Name      string
	MeetingID string
	Body      map[string]any
}

// Parse is parseAkkaMessage: PreFilter, then the JSON; ok false for anything it drops (the pre-filter,
// invalid JSON, a name not handled after parsing, no string meetingId).
func Parse(raw []byte) (Message, bool) {
	if _, ok := PreFilter(raw); !ok {
		return Message{}, false
	}
	m, _, ok := parse(raw)
	return m, ok
}

// parse is the JSON half of parseAkkaMessage. invalid is true when JSON.parse would have thrown
// (the one drop Node logs).
func parse(raw []byte) (m Message, invalid bool, ok bool) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var parsed any
	if err := dec.Decode(&parsed); err != nil {
		return Message{}, true, false
	}
	// JSON.parse refuses anything after the value.
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return Message{}, true, false
	}
	// The optional chains of Node: a missing or non-object step gives undefined, and ?? falls through
	// for null as well. Indexing a nil map gives nil here, which covers both.
	root, _ := parsed.(map[string]any)
	core, _ := root["core"].(map[string]any)
	header, _ := core["header"].(map[string]any)
	envelope, _ := root["envelope"].(map[string]any)
	name := header["name"]
	if name == nil {
		name = envelope["name"]
	}
	nameStr, isString := name.(string)
	if !isString {
		return Message{}, false, false
	}
	if _, isHandled := handled[nameStr]; !isHandled {
		return Message{}, false, false
	}
	body, _ := core["body"].(map[string]any)
	if body == nil {
		body = map[string]any{}
	}
	meetingID := header["meetingId"]
	if meetingID == nil {
		meetingID = body["meetingId"]
	}
	meetingStr, isString := meetingID.(string)
	if !isString {
		return Message{}, false, false
	}
	return Message{Name: nameStr, MeetingID: meetingStr, Body: body}, false, true
}
