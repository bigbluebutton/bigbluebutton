// Decode: the coercions of handleAkka and drawPollResult (src/meetings.ts) per event. The expected
// values were produced by running those expressions on Node 20 over the same JSON bodies.
package akka_test

import (
	"math"
	"reflect"
	"strings"
	"testing"

	"bbb-whiteboard-server/internal/akka"
	"bbb-whiteboard-server/internal/model"
)

// decodeBody parses raw as akka-apps would publish it and decodes it.
func decodeBody(t *testing.T, name, body string) akka.Event {
	t.Helper()
	m, ok := akka.Parse(akkaRaw(name, "m1", body))
	if !ok {
		t.Fatalf("Parse(%s %s) dropped the message", name, body)
	}
	return akka.Decode(m)
}

// stringCases is String(body.v) of JavaScript for the JSON text of v ("" for a missing field).
var stringCases = []struct{ json, want string }{
	{"", "undefined"},
	{"null", "null"},
	{"5", "5"},
	{"1.5", "1.5"},
	{"1e21", "1e+21"},
	{"1e-7", "1e-7"},
	{"0.10", "0.1"},
	{"-0", "0"},
	{"1e400", "Infinity"},
	{"-1e400", "-Infinity"},
	{"true", "true"},
	{`[1,null,"a",[2,3]]`, "1,,a,2,3"},
	{"{}", "[object Object]"},
	{"[{}]", "[object Object]"},
	{`""`, ""},
	{`"x"`, "x"},
	{"[]", ""},
	{"[null]", ""},
}

// field is `"key":json,` or nothing for a missing field.
func field(key, json string) string {
	if json == "" {
		return ""
	}
	return `"` + key + `":` + json + `,`
}

func TestDecodeStringFields(t *testing.T) {
	for _, c := range stringCases {
		t.Run(c.json, func(t *testing.T) {
			body := func(key string) string { return "{" + field(key, c.json) + `"other":0}` }
			if got := decodeBody(t, akka.PresenterAssigned, body("presenterId")); got != (akka.PresenterEvent{PresenterID: c.want}) {
				t.Errorf("presenter: %#v, want PresenterID %q", got, c.want)
			}
			if got := decodeBody(t, akka.WriteAccess, body("userId")).(akka.WriteAccessEvent); got.UserID != c.want {
				t.Errorf("write access userId: %q, want %q", got.UserID, c.want)
			}
			if got := decodeBody(t, akka.RoleChanged, body("role")).(akka.RoleEvent); got.Role != c.want || got.UserID != "undefined" {
				t.Errorf("role: %#v, want Role %q UserID undefined", got, c.want)
			}
			if got := decodeBody(t, akka.UserLocked, body("userId")).(akka.LockedEvent); got.UserID != c.want {
				t.Errorf("locked userId: %q, want %q", got.UserID, c.want)
			}
			if got := decodeBody(t, akka.UserJoined, body("intId")).(akka.JoinedEvent); got.UserID != c.want || got.Role != "undefined" {
				t.Errorf("joined: %#v, want UserID %q Role undefined", got, c.want)
			}
			if got := decodeBody(t, akka.UserLeft, body("intId")); got != (akka.LeftEvent{UserID: c.want}) {
				t.Errorf("left: %#v, want UserID %q", got, c.want)
			}
		})
	}
}

// TestDecodeFlags: a flag is value === true; nothing else counts, not "true", not 1.
func TestDecodeFlags(t *testing.T) {
	for _, c := range stringCases {
		t.Run(c.json, func(t *testing.T) {
			want := c.json == "true"
			body := func(key string) string { return "{" + field(key, c.json) + `"userId":"u1"}` }
			if got := decodeBody(t, akka.WriteAccess, body("whiteboardWriteAccess")); got != (akka.WriteAccessEvent{UserID: "u1", WriteAccess: want}) {
				t.Errorf("write access: %#v, want %v", got, want)
			}
			if got := decodeBody(t, akka.UserLocked, body("locked")); got != (akka.LockedEvent{UserID: "u1", Locked: want}) {
				t.Errorf("locked: %#v, want %v", got, want)
			}
			if got := decodeBody(t, akka.LockSettings, body("hideViewersAnnotation")); got != (akka.LockSettingsEvent{HideViewersAnnotation: want}) {
				t.Errorf("lock settings: %#v, want %v", got, want)
			}
			joined := decodeBody(t, akka.UserJoined, "{"+field("presenter", c.json)+field("locked", c.json)+`"intId":"u1","role":"VIEWER"}`)
			if joined != (akka.JoinedEvent{UserID: "u1", Role: "VIEWER", Presenter: want, Locked: want}) {
				t.Errorf("joined: %#v, want presenter and locked %v", joined, want)
			}
		})
	}
}

func TestDecodeEndedAndSnapshot(t *testing.T) {
	for _, name := range []string{akka.MeetingEnding, akka.MeetingDestroyed} {
		if got := decodeBody(t, name, `{"reason":"x"}`); got != (akka.EndedEvent{Name: name}) {
			t.Errorf("%s: %#v", name, got)
		}
	}
	got, ok := decodeBody(t, akka.SnapshotResp, `{"requestId":"r1","whiteboardEngine":"excalidraw","users":[{"userId":"u1","role":"VIEWER","presenter":false,"whiteboardWriteAccess":true,"locked":"yes"}],"hideViewersAnnotation":1,"multiUserWhiteboardEnabled":true}`).(akka.SnapshotEvent)
	if !ok {
		t.Fatalf("snapshot response decodes to %T", got)
	}
	want := akka.Snapshot{
		RequestID: "r1", WhiteboardEngine: "excalidraw",
		Users:                      []akka.SnapshotUser{{UserID: "u1", Role: "VIEWER", WhiteboardWriteAccess: true}},
		MultiUserWhiteboardEnabled: true,
	}
	if !reflect.DeepEqual(got.Snapshot, want) {
		t.Errorf("snapshot %+v, want %+v", got.Snapshot, want)
	}
}

func TestDecodePoll(t *testing.T) {
	defaults := func(pageID string) akka.PollEvent {
		return akka.PollEvent{PageID: pageID, RequesterID: "undefined", Valid: true, Result: model.PollResult{
			PollID: "undefined", Answers: []model.PollAnswer{}, Width: 300, Height: 200,
		}}
	}
	invalid := func(pageID string) akka.PollEvent {
		return akka.PollEvent{PageID: pageID, RequesterID: "undefined"}
	}
	long := strings.Repeat("a", 100)
	cases := []struct {
		name, body string
		want       akka.PollEvent
	}{
		{"nothing", `{}`, invalid("undefined")},
		{"answers an object", `{"pageId":"p/1","answers":{}}`, invalid("p/1")},
		{"answers a string", `{"pageId":"p/1","answers":"a"}`, invalid("p/1")},
		{"page index of six digits", `{"pageId":"p/123456","answers":[]}`, invalid("p/123456")},
		{"space in the presentation id", `{"pageId":"p 1/1","answers":[]}`, invalid("p 1/1")},
		{"presentation id of 101", `{"pageId":"a` + long + `/1","answers":[]}`, invalid("a" + long + "/1")},
		{"trailing newline", `{"pageId":"p/1\n","answers":[]}`, invalid("p/1\n")},
		{"presentation id of 100", `{"pageId":"` + long + `/1","answers":[]}`, defaults(long + "/1")},
		{"every fallback", `{"pageId":"p/1","answers":[]}`, defaults("p/1")},
		{"opaque page id", `{"pageId":"3f2b8c1e-5d4a-4f6b-9c7d-0e1a2b3c4d5e","answers":[]}`, defaults("3f2b8c1e-5d4a-4f6b-9c7d-0e1a2b3c4d5e")},
		{"empty page id", `{"pageId":"","answers":[]}`, invalid("")},
		{"well typed", `{"pageId":"pres-1.a_b/12","requesterId":"u1","pollId":"poll-1","questionText":"Q?","questionType":"YN",` +
			`"answers":[{"id":0,"key":"Yes","numVotes":2,"isCorrectAnswer":true},{"id":1,"key":"No","numVotes":1}],` +
			`"numRespondents":3,"numResponders":3,"x":10.5,"y":-4,"width":400,"height":250}`,
			akka.PollEvent{PageID: "pres-1.a_b/12", RequesterID: "u1", Valid: true, Result: model.PollResult{
				PollID: "poll-1", QuestionText: "Q?", QuestionType: "YN",
				Answers: []model.PollAnswer{
					{ID: 0, Key: "Yes", NumVotes: 2, IsCorrectAnswer: true},
					{ID: 1, Key: "No", NumVotes: 1},
				},
				NumRespondents: 3, NumResponders: 3, X: 10.5, Y: -4, Width: 400, Height: 250,
			}}},
		{"wrong types", `{"pageId":"p/1","questionText":5,"questionType":null,"pollId":7,` +
			`"answers":[{"id":"1","key":5,"numVotes":true,"isCorrectAnswer":"true"},{"key":null},5,"s",[1]],` +
			`"numRespondents":"3","numResponders":1e400,"x":"1","y":null,"width":1e400,"height":"200"}`,
			akka.PollEvent{PageID: "p/1", RequesterID: "undefined", Valid: true, Result: model.PollResult{
				PollID:  "7",
				Answers: []model.PollAnswer{{Key: "5"}, {}, {}, {}, {}},
				Width:   300, Height: 200,
			}}},
		{"finite numbers are kept, even zero and negative sizes", `{"pageId":"p/1","answers":[],"width":0,"height":-1,"x":-1e400}`,
			func() akka.PollEvent {
				ev := defaults("p/1")
				ev.Result.Width, ev.Result.Height = 0, -1
				return ev
			}()},
		{"String of an array and an object", `{"pageId":"p/1","questionType":["a","b"],"answers":[{"key":{"a":1}}]}`,
			func() akka.PollEvent {
				ev := defaults("p/1")
				ev.Result.QuestionType = "a,b"
				ev.Result.Answers = []model.PollAnswer{{Key: "[object Object]"}}
				return ev
			}()},
		// Node throws on a null entry (a.id outside its try block); the Go server reads it as an empty
		// answer instead of failing the whole result.
		{"null answer entry", `{"pageId":"p/1","answers":[null]}`,
			func() akka.PollEvent {
				ev := defaults("p/1")
				ev.Result.Answers = []model.PollAnswer{{}}
				return ev
			}()},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := decodeBody(t, akka.PollResult, c.body)
			if !reflect.DeepEqual(got, c.want) {
				t.Errorf("Decode =\n%+v\nwant\n%+v", got, c.want)
			}
		})
	}
}

// TestDecodePollIntegers: the model keeps counts and answer ids as int. A fractional number is
// truncated and a huge one clamped (Node keeps the double; akka-apps only sends integers).
func TestDecodePollIntegers(t *testing.T) {
	got := decodeBody(t, akka.PollResult, `{"pageId":"p/1","numRespondents":2.7,"numResponders":-1e300,`+
		`"answers":[{"id":1e300,"numVotes":-2.5}]}`).(akka.PollEvent)
	if got.Result.NumRespondents != 2 || got.Result.NumResponders != math.MinInt {
		t.Errorf("counts %d %d, want 2 and MinInt", got.Result.NumRespondents, got.Result.NumResponders)
	}
	if a := got.Result.Answers; len(a) != 1 || a[0].ID != math.MaxInt || a[0].NumVotes != -2 {
		t.Errorf("answers %+v, want id MaxInt and numVotes -2", a)
	}
}
