package akka

import (
	"encoding/json"
	"math"
	"regexp"
	"strconv"
	"strings"

	"bbb-whiteboard-server/internal/model"
)

// SnapshotUser is one user of a snapshot response.
type SnapshotUser struct {
	UserID                string `json:"userId"`
	Role                  string `json:"role"`
	Presenter             bool   `json:"presenter"`
	WhiteboardWriteAccess bool   `json:"whiteboardWriteAccess"`
	Locked                bool   `json:"locked"`
}

// Snapshot is the body of WhiteboardAccessSnapshotRespMsg (meetings.ts Snapshot). A field of the
// wrong type in akka's JSON is its zero value.
type Snapshot struct {
	RequestID                  string         `json:"requestId"`
	WhiteboardEngine           string         `json:"whiteboardEngine"`
	Users                      []SnapshotUser `json:"users"`
	HideViewersAnnotation      bool           `json:"hideViewersAnnotation"`
	MultiUserWhiteboardEnabled bool           `json:"multiUserWhiteboardEnabled"`
}

// decodeSnapshot reads a snapshot response body; wrong typed fields are zero.
func decodeSnapshot(body map[string]any) Snapshot {
	s := Snapshot{
		RequestID:                  stringField(body, "requestId"),
		WhiteboardEngine:           stringField(body, "whiteboardEngine"),
		HideViewersAnnotation:      flag(body, "hideViewersAnnotation"),
		MultiUserWhiteboardEnabled: flag(body, "multiUserWhiteboardEnabled"),
	}
	if users, ok := body["users"].([]any); ok {
		s.Users = make([]SnapshotUser, len(users))
		for i, u := range users {
			obj, _ := u.(map[string]any)
			s.Users[i] = SnapshotUser{
				UserID:                stringField(obj, "userId"),
				Role:                  stringField(obj, "role"),
				Presenter:             flag(obj, "presenter"),
				WhiteboardWriteAccess: flag(obj, "whiteboardWriteAccess"),
				Locked:                flag(obj, "locked"),
			}
		}
	}
	return s
}

// Event is one decoded akka event, one of the types below.
type Event interface{ isEvent() }

// The events with the coercions of handleAkka: a string field is String(value) of JavaScript (a
// missing field is "undefined", a number its ECMAScript text); a flag is value === true.
type (
	// SnapshotEvent is WhiteboardAccessSnapshotRespMsg.
	SnapshotEvent struct{ Snapshot Snapshot }
	// PresenterEvent is PresenterAssignedEvtMsg (body.presenterId).
	PresenterEvent struct{ PresenterID string }
	// WriteAccessEvent is SetUserWhiteboardWriteAccessEvtMsg (body.userId, body.whiteboardWriteAccess).
	WriteAccessEvent struct {
		UserID      string
		WriteAccess bool
	}
	// RoleEvent is UserRoleChangedEvtMsg (body.userId, body.role).
	RoleEvent struct{ UserID, Role string }
	// LockedEvent is UserLockedInMeetingEvtMsg (body.userId, body.locked).
	LockedEvent struct {
		UserID string
		Locked bool
	}
	// LockSettingsEvent is LockSettingsInMeetingChangedEvtMsg (body.hideViewersAnnotation).
	LockSettingsEvent struct{ HideViewersAnnotation bool }
	// JoinedEvent is UserJoinedMeetingEvtMsg (body.intId, body.role, body.presenter, body.locked).
	JoinedEvent struct {
		UserID, Role      string
		Presenter, Locked bool
	}
	// LeftEvent is UserLeftMeetingEvtMsg (body.intId).
	LeftEvent struct{ UserID string }
	// EndedEvent is MeetingEndingEvtMsg or MeetingDestroyedEvtMsg.
	EndedEvent struct{ Name string }
	// PollEvent is PollResultForWhiteboardEvtMsg as drawPollResult reads it: Valid false when pageId
	// does not match pageIDPattern or answers is not an array (ignored with a warning). Numbers are
	// finite numbers or their fallback (width 300, height 200, the others 0).
	PollEvent struct {
		PageID      string
		RequesterID string
		Result      model.PollResult
		Valid       bool
	}
)

func (SnapshotEvent) isEvent()     {}
func (PresenterEvent) isEvent()    {}
func (WriteAccessEvent) isEvent()  {}
func (RoleEvent) isEvent()         {}
func (LockedEvent) isEvent()       {}
func (LockSettingsEvent) isEvent() {}
func (JoinedEvent) isEvent()       {}
func (LeftEvent) isEvent()         {}
func (EndedEvent) isEvent()        {}
func (PollEvent) isEvent()         {}

// Decode is the typed event of a parsed message (every handled name decodes).
func Decode(m Message) Event {
	b := m.Body
	switch m.Name {
	case SnapshotResp:
		return SnapshotEvent{Snapshot: decodeSnapshot(b)}
	case PresenterAssigned:
		return PresenterEvent{PresenterID: str(b, "presenterId")}
	case WriteAccess:
		return WriteAccessEvent{UserID: str(b, "userId"), WriteAccess: flag(b, "whiteboardWriteAccess")}
	case RoleChanged:
		return RoleEvent{UserID: str(b, "userId"), Role: str(b, "role")}
	case UserLocked:
		return LockedEvent{UserID: str(b, "userId"), Locked: flag(b, "locked")}
	case LockSettings:
		return LockSettingsEvent{HideViewersAnnotation: flag(b, "hideViewersAnnotation")}
	case UserJoined:
		return JoinedEvent{UserID: str(b, "intId"), Role: str(b, "role"), Presenter: flag(b, "presenter"), Locked: flag(b, "locked")}
	case UserLeft:
		return LeftEvent{UserID: str(b, "intId")}
	case MeetingEnding, MeetingDestroyed:
		return EndedEvent{Name: m.Name}
	case PollResult:
		return decodePoll(b)
	}
	return nil
}

// pageIDPattern is the page id check of protocol.ValidPageID, the check of drawPollResult: the
// opaque page id, or the <presentationId>/<num> form page ids had before.
var pageIDPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,100}(/[0-9]{1,5})?$`)

// decodePoll is the coercion of drawPollResult before anything is drawn.
func decodePoll(b map[string]any) PollEvent {
	ev := PollEvent{PageID: str(b, "pageId"), RequesterID: str(b, "requesterId")}
	answers, isList := b["answers"].([]any)
	if !pageIDPattern.MatchString(ev.PageID) || !isList {
		return ev
	}
	ev.Valid = true
	r := model.PollResult{
		PollID:         str(b, "pollId"),
		QuestionType:   strOrEmpty(b, "questionType"),
		Answers:        make([]model.PollAnswer, len(answers)),
		NumRespondents: toInt(num(b["numRespondents"], 0)),
		NumResponders:  toInt(num(b["numResponders"], 0)),
		X:              num(b["x"], 0),
		Y:              num(b["y"], 0),
		Width:          num(b["width"], 300),
		Height:         num(b["height"], 200),
	}
	if text, ok := b["questionText"].(string); ok {
		r.QuestionText = text
	}
	for i, a := range answers {
		// A primitive entry reads as an object with no fields, as its properties are undefined in
		// JavaScript (null or undefined would throw there; here it is the same empty answer).
		obj, _ := a.(map[string]any)
		r.Answers[i] = model.PollAnswer{
			ID:              toInt(num(obj["id"], 0)),
			Key:             strOrEmpty(obj, "key"),
			NumVotes:        toInt(num(obj["numVotes"], 0)),
			IsCorrectAnswer: flag(obj, "isCorrectAnswer"),
		}
	}
	ev.Result = r
	return ev
}

// str is String(body[key]): "undefined" for a missing field.
func str(body map[string]any, key string) string {
	v, present := body[key]
	return jsString(v, present)
}

// strOrEmpty is the String of the field, with null and a missing field as the empty string (the
// nullish fallback of drawPollResult).
func strOrEmpty(body map[string]any, key string) string {
	v := body[key]
	if v == nil {
		return ""
	}
	return jsString(v, true)
}

// stringField is the field when it is a string, else "" (the snapshot's zero value rule).
func stringField(body map[string]any, key string) string {
	s, _ := body[key].(string)
	return s
}

// flag is body[key] === true.
func flag(body map[string]any, key string) bool {
	v, _ := body[key].(bool)
	return v
}

// num is drawPollResult's num: a finite number, else the fallback.
func num(v any, fallback float64) float64 {
	f, ok := jsNumber(v)
	if !ok || math.IsInf(f, 0) || math.IsNaN(f) {
		return fallback
	}
	return f
}

// toInt is the model's integer field of a JavaScript number (the model keeps counts and ids as
// int): truncated, and clamped at the int range.
func toInt(f float64) int {
	switch {
	case f >= math.MaxInt:
		return math.MaxInt
	case f <= math.MinInt:
		return math.MinInt
	}
	return int(f)
}

// jsNumber reads v as a JavaScript number (typeof v === 'number'): the json.Number of a parsed body
// (a literal past the float64 range is Infinity, as JSON.parse makes it) or a Go number of a
// hand-built message.
func jsNumber(v any) (float64, bool) {
	switch n := v.(type) {
	case json.Number:
		f, err := strconv.ParseFloat(string(n), 64)
		if err != nil {
			if ne, ok := err.(*strconv.NumError); !ok || ne.Err != strconv.ErrRange {
				return 0, false
			}
		}
		return f, true
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case int32:
		return float64(n), true
	}
	return 0, false
}

// jsString is JavaScript String(v) for the values of a parsed body; present false is undefined.
func jsString(v any, present bool) string {
	if !present {
		return "undefined"
	}
	if f, ok := jsNumber(v); ok {
		switch {
		case math.IsInf(f, 1):
			return "Infinity"
		case math.IsInf(f, -1):
			return "-Infinity"
		case math.IsNaN(f):
			return "NaN"
		}
		// The ECMAScript text of the double, as the model writes numbers.
		return string(model.AppendJSON(nil, v))
	}
	switch x := v.(type) {
	case nil:
		return "null"
	case bool:
		if x {
			return "true"
		}
		return "false"
	case string:
		return x
	case []any:
		parts := make([]string, len(x))
		for i, e := range x {
			// Array.prototype.join writes null and undefined as the empty string.
			if e != nil {
				parts[i] = jsString(e, true)
			}
		}
		return strings.Join(parts, ",")
	}
	return "[object Object]"
}
