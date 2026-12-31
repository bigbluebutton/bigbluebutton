package streamingserver

import (
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"bbb-graphql-middleware/config"
	"bbb-graphql-middleware/internal/common"
)

func resetStrokes(t *testing.T) {
	t.Helper()
	clear := func() { currentStrokes = make(map[string]map[string]currentStroke) }
	clear()
	t.Cleanup(clear)
}

func strokeEvent(userId string, hidden any, stroke string) common.RedisMessage {
	var decoded map[string]any
	if err := json.Unmarshal([]byte(stroke), &decoded); err != nil {
		panic(err)
	}
	body := map[string]any{"whiteboardId": "pres/1", "stroke": decoded}
	if hidden != nil {
		body["hiddenForLockedViewers"] = hidden
	}
	return msgFor(testMeetingId, userId, body)
}

func recordEvent(message common.RedisMessage) { RecordStrokes("SendWhiteboardStrokeEvtMsg", message) }

const (
	fullStroke = `{"id":"shape:a","rev":1,"base":0,"segments":[{"type":"free","points":[1,2,50]}],"shape":{"type":"draw"}}`
	nextStroke = `{"id":"shape:a","rev":2,"base":1,"from":[0,1],"segments":[{"type":"free","points":[3,4,50]}]}`
)

// The cases are written by bigbluebutton-html5 (live-strokes/stroke.test.js).
func TestStrokeUpdatesGiveTheStrokeOfTheClient(t *testing.T) {
	content, err := os.ReadFile("testdata/strokes.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Messages []strokeMessage
		Segments []strokeSegment
	}
	if err := json.Unmarshal(content, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) < 30 {
		t.Fatalf("only %d cases", len(cases))
	}
	for i, c := range cases {
		var stroke strokeMessage
		for _, message := range c.Messages {
			var applied bool
			if stroke, applied = stroke.apply(message); !applied {
				t.Fatalf("case %d: rev %d was not applied", i, message.Rev)
			}
		}
		if !reflect.DeepEqual(stroke.Segments, c.Segments) {
			t.Errorf("case %d: got %v, want %v", i, stroke.Segments, c.Segments)
		}
	}
}

func TestStrokeGoesToThoseWhoMaySeeIt(t *testing.T) {
	tests := []struct {
		name   string
		hidden any
		want   map[string]int
	}{
		{"visible", false, map[string]int{"author": 0, "locked": 1, "notLocked": 1, "left": 0, "unsettled": 1}},
		{"hidden by the lock", true, map[string]int{"author": 0, "locked": 0, "notLocked": 1, "left": 0, "unsettled": 0}},
		{"lock not told", nil, map[string]int{"author": 0, "locked": 0, "notLocked": 1, "left": 0, "unsettled": 0}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			conns := map[string]*common.BrowserConnection{
				"author":    newConn("author", config.OpLiveStrokeStream, true, notLockedVars()),
				"locked":    newConn("locked", config.OpLiveStrokeStream, true, lockedVars()),
				"notLocked": newConn("notLocked", config.OpLiveStrokeStream, true, notLockedVars()),
				"left":      newConn("left", config.OpLiveStrokeStream, false, notLockedVars()),
				"unsettled": newConn("unsettled", config.OpLiveStrokeStream, true, notLockedVars()),
			}
			conns["unsettled"].MarkSessionVariablesStale(common.ReconnectionAffectsMembership("lock_user_changed"))
			other := newConn("other", config.OpLiveStrokeStream, true, notLockedVars())
			other.MeetingId = otherMeeting
			conns["other"] = other

			HandleSendWhiteboardStrokeEvtMsg(strokeEvent("author", tt.hidden, fullStroke), &sync.RWMutex{}, conns)
			for name, conn := range conns {
				got := drain(conn)
				if len(got) != tt.want[name] {
					t.Errorf("%s got %d messages, want %d", name, len(got), tt.want[name])
				}
				if len(got) == 1 && (!strings.Contains(got[0], `"id":"q-`+name) || !strings.Contains(got[0], `"points":[1,2,50]`)) {
					t.Errorf("%s got %s", name, got[0])
				}
			}
		})
	}
}

func replayedStrokes(t *testing.T, userId string, vars map[string]string) []strokeMessage {
	t.Helper()
	conn := newConn(userId, config.OpLiveStrokeStream, true, vars)
	if !sendStreamReplay(conn, config.OpLiveStrokeStream, "q") {
		t.Fatal("no replay for a member")
	}
	var frame struct {
		Payload struct {
			Data struct {
				Rows []struct{ Stroke strokeMessage } `json:"pres_live_stroke_stream"`
			}
		}
	}
	got := drain(conn)
	if len(got) != 1 || json.Unmarshal([]byte(got[0]), &frame) != nil {
		t.Fatalf("unexpected replay %v", got)
	}
	strokes := []strokeMessage{}
	for _, row := range frame.Payload.Data.Rows {
		strokes = append(strokes, row.Stroke)
	}
	return strokes
}

func TestStrokeReplay(t *testing.T) {
	resetStrokes(t)
	recordEvent(strokeEvent("author", true, fullStroke))
	recordEvent(strokeEvent("author", true, nextStroke))

	got := replayedStrokes(t, "late", notLockedVars())
	if len(got) != 1 || got[0].Base != 0 || got[0].Rev != 2 || got[0].Shape["type"] != "draw" ||
		!reflect.DeepEqual(got[0].Segments, []strokeSegment{{"free", []float64{1, 2, 50, 3, 4, 50}}}) {
		t.Errorf("late joiner got %+v", got)
	}
	if got := replayedStrokes(t, "locked", lockedVars()); len(got) != 0 {
		t.Errorf("locked viewer got %+v", got)
	}
	if got := replayedStrokes(t, "author", notLockedVars()); len(got) != 0 {
		t.Errorf("author got %+v", got)
	}
	outsider := newConn("outsider", config.OpLiveStrokeStream, false, notLockedVars())
	if SendCurrentStrokes(outsider, "q") || len(drain(outsider)) != 0 {
		t.Error("someone who is not in the meeting got a replay")
	}
}

func TestStrokeReplayEnds(t *testing.T) {
	event := func(name string, body map[string]any) func() {
		return func() { RecordStrokes(name, msgFor(testMeetingId, "author", body)) }
	}
	tests := map[string]func(){
		"ended":     func() { recordEvent(strokeEvent("author", false, `{"id":"shape:a","rev":2,"state":"ended"}`)) },
		"cancelled": func() { recordEvent(strokeEvent("author", false, `{"id":"shape:a","rev":2,"state":"cancelled"}`)) },
		"builds on a message that was missed": func() {
			recordEvent(strokeEvent("author", false, strings.Replace(nextStroke, `"base":1`, `"base":5`, 1)))
		},
		"points past the end": func() {
			recordEvent(strokeEvent("author", false, strings.Replace(nextStroke, `[0,1]`, `[0,9]`, 1)))
		},
		"segment past the end": func() {
			recordEvent(strokeEvent("author", false, strings.Replace(nextStroke, `[0,1]`, `[7,0]`, 1)))
		},
		"slide changed":  event("SetCurrentPageEvtMsg", nil),
		"access changed": event("ModifyWhiteboardAccessEvtMsg", nil),
		"locks changed":  event("LockSettingsInMeetingChangedEvtMsg", nil),
		"author left":    event("UserLeftMeetingEvtMsg", nil),
		"meeting ended":  event("MeetingEndedEvtMsg", map[string]any{"meetingId": testMeetingId}),
		"nothing heard for long": func() {
			current := currentStrokes[testMeetingId]["author"]
			current.updatedAt = time.Now().Add(-strokeLifetime)
			currentStrokes[testMeetingId]["author"] = current
		},
	}
	for name, end := range tests {
		t.Run(name, func(t *testing.T) {
			resetStrokes(t)
			recordEvent(strokeEvent("author", false, fullStroke))
			if got := replayedStrokes(t, "late", notLockedVars()); len(got) != 1 {
				t.Fatalf("got %d strokes before, want 1", len(got))
			}
			end()
			if got := replayedStrokes(t, "late", notLockedVars()); len(got) != 0 {
				t.Errorf("still replayed: %+v", got)
			}
		})
	}
}
