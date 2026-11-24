// The pre-filter and the parser of src/redis/events.ts parseAkkaMessage: the 11 names pass, any
// other name is dropped before the JSON is parsed, the name and meeting id come from the same places
// as in Node.
package akka_test

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/akka"
)

// handledNames is HANDLED of events.ts, in its order.
var handledNames = []string{
	"WhiteboardAccessSnapshotRespMsg",
	"PresenterAssignedEvtMsg",
	"SetUserWhiteboardWriteAccessEvtMsg",
	"UserRoleChangedEvtMsg",
	"UserLockedInMeetingEvtMsg",
	"LockSettingsInMeetingChangedEvtMsg",
	"UserJoinedMeetingEvtMsg",
	"UserLeftMeetingEvtMsg",
	"MeetingEndingEvtMsg",
	"MeetingDestroyedEvtMsg",
	"PollResultForWhiteboardEvtMsg",
}

func TestHandledIsTheNodeList(t *testing.T) {
	if !slices.Equal(akka.Handled, handledNames) {
		t.Fatalf("Handled = %v, want the HANDLED set of events.ts %v", akka.Handled, handledNames)
	}
	consts := []string{akka.SnapshotResp, akka.PresenterAssigned, akka.WriteAccess, akka.RoleChanged,
		akka.UserLocked, akka.LockSettings, akka.UserJoined, akka.UserLeft, akka.MeetingEnding,
		akka.MeetingDestroyed, akka.PollResult}
	if !slices.Equal(consts, handledNames) {
		t.Fatalf("name constants = %v, want %v", consts, handledNames)
	}
	if akka.SnapshotReq != "WhiteboardAccessSnapshotReqMsg" || akka.Committed != "WhiteboardElementsCommittedEvtMsg" {
		t.Errorf("published names %q %q", akka.SnapshotReq, akka.Committed)
	}
	if akka.Sender != "bbb-whiteboard-server" {
		t.Errorf("Sender = %q, want bbb-whiteboard-server", akka.Sender)
	}
}

func TestPreFilterPassesTheElevenNames(t *testing.T) {
	for _, name := range handledNames {
		raw := akkaRaw(name, "m1", `{}`)
		got, ok := akka.PreFilter(raw)
		if !ok || got != name {
			t.Errorf("PreFilter(%s) = %q, %v; want the name and true", name, got, ok)
		}
		if _, ok := akka.Parse(raw); !ok {
			t.Errorf("Parse(%s) dropped a handled message", name)
		}
	}
}

// TestPreFilterNameForms: the regex /"name"\s*:\s*"([A-Za-z]+)"/ of Node, first match only, with
// JavaScript's \s (which includes the Unicode spaces, unlike Go's).
func TestPreFilterNameForms(t *testing.T) {
	const ending = "MeetingEndingEvtMsg"
	tests := []struct {
		label  string
		raw    string
		want   string
		wantOK bool
	}{
		{"no space", `{"name":"` + ending + `"}`, ending, true},
		{"spaces", `{"name" : "` + ending + `"}`, ending, true},
		{"tab newline", "{\"name\"\t:\n\"" + ending + "\"}", ending, true},
		{"cr ff", "{\"name\"\r:\f\"" + ending + "\"}", ending, true},
		{"vertical tab", "{\"name\"\v:\"" + ending + "\"}", ending, true},
		{"nbsp", "{\"name\"\u00a0:\u00a0\"" + ending + "\"}", ending, true},
		{"bom", "{\"name\"\ufeff:\"" + ending + "\"}", ending, true},
		{"line separator", "{\"name\"\u2028:\"" + ending + "\"}", ending, true},
		{"paragraph separator", "{\"name\":\u2029\"" + ending + "\"}", ending, true},
		{"ideographic space", "{\"name\"\u3000:\"" + ending + "\"}", ending, true},
		{"many spaces", `{"name"` + strings.Repeat(" ", 40) + `:` + strings.Repeat("\t", 40) + `"` + ending + `"}`, ending, true},
		{"name deep in the message", `{"envelope":{"routing":{"sender":"x"},"timestamp":1},"core":{"header":{"name":"` + ending + `","meetingId":"m"},"body":{}}}`, ending, true},
		{"unhandled name", `{"name":"UserJoinedVoiceConfToClientEvtMsg"}`, "", false},
		{"first match is unhandled, a handled one later does not count", `{"name" :` + "\t" + `"Nope","core":{"header":{"name":"` + ending + `"}}}`, "", false},
		{"a longer name is not shortened to a handled one", `{"name":"` + ending + `X"}`, "", false},
		{"a name with a digit is not a match, the next one is", `{"name":"X1","core":{"header":{"name":"` + ending + `"}}}`, ending, true},
		{"a non letter in the name", `{"name":"` + ending + "\u00e9" + `"}`, "", false},
		{"non string value, the next name is taken", `{"name":123,"core":{"header":{"name":"` + ending + `"}}}`, ending, true},
		{"key case matters", `{"Name":"` + ending + `"}`, "", false},
		{"key must be exactly name", `{"names":"` + ending + `"}`, "", false},
		{"no name at all", `{"core":{"header":{"meetingId":"m"}}}`, "", false},
		{"empty", ``, "", false},
		{"not json but a name", `name: "` + ending + `"`, "", false},
		{"not json with a quoted name", `garbage "name":"` + ending + `" garbage`, ending, true},
		{"single quotes", `{'name':'` + ending + `'}`, "", false},
		{"lower case handled name", `{"name":"meetingendingevtmsg"}`, "", false},
	}
	for _, tc := range tests {
		got, ok := akka.PreFilter([]byte(tc.raw))
		if ok != tc.wantOK || got != tc.want {
			t.Errorf("%s: PreFilter(%q) = %q, %v; want %q, %v", tc.label, tc.raw, got, ok, tc.want, tc.wantOK)
		}
	}
}

// TestPreFilterNoAllocationForUnhandled: the channel carries every akka-apps message; the filter must
// not allocate for the ones the server ignores.
func TestPreFilterNoAllocationForUnhandled(t *testing.T) {
	if testing.CoverMode() != "" {
		t.Skip("coverage instrumentation allocates")
	}
	raw := akkaRaw("UserJoinedVoiceConfToClientEvtMsg", "m1",
		`{"voiceConf":"12345","intId":"w_abc","voiceUserId":"w_abc","callerName":"Someone","callerNum":"","color":"#ff0000","muted":false,"talking":false,"callingWith":"","listenOnly":false}`)
	if got, ok := akka.PreFilter(raw); ok {
		t.Fatalf("PreFilter passed %q", got)
	}
	allocs := testing.AllocsPerRun(200, func() { akka.PreFilter(raw) })
	if allocs != 0 {
		t.Errorf("PreFilter allocates %.1f times per unhandled message, want 0", allocs)
	}
}

// TestParseNameAndMeetingID: name = core.header.name ?? envelope.name; meetingId =
// core.header.meetingId ?? body.meetingId, and it must be a string; body = core.body ?? {}.
func TestParseNameAndMeetingID(t *testing.T) {
	tests := []struct {
		label   string
		raw     string
		want    akka.Message
		wantOK  bool
		bodyLen int
	}{
		{
			"header name and header meetingId",
			`{"envelope":{"name":"UserLeftMeetingEvtMsg"},"core":{"header":{"name":"UserLeftMeetingEvtMsg","meetingId":"m1"},"body":{"intId":"u1"}}}`,
			akka.Message{Name: "UserLeftMeetingEvtMsg", MeetingID: "m1"}, true, 1,
		},
		{
			"envelope name only, meetingId from the body",
			`{"envelope":{"name":"UserLeftMeetingEvtMsg"},"core":{"body":{"meetingId":"m2","intId":"u1"}}}`,
			akka.Message{Name: "UserLeftMeetingEvtMsg", MeetingID: "m2"}, true, 2,
		},
		{
			"header name wins over the envelope name",
			`{"envelope":{"name":"UserLeftMeetingEvtMsg"},"core":{"header":{"name":"PresenterAssignedEvtMsg","meetingId":"m1"},"body":{"presenterId":"p"}}}`,
			akka.Message{Name: "PresenterAssignedEvtMsg", MeetingID: "m1"}, true, 1,
		},
		{
			"header name not handled although the envelope name is",
			`{"envelope":{"name":"UserLeftMeetingEvtMsg"},"core":{"header":{"name":"UserLeftVoiceConfToClientEvtMsg","meetingId":"m1"},"body":{}}}`,
			akka.Message{}, false, 0,
		},
		{
			"header meetingId wins over the body's",
			`{"core":{"header":{"name":"MeetingEndingEvtMsg","meetingId":"m-header"},"body":{"meetingId":"m-body"}}}`,
			akka.Message{Name: "MeetingEndingEvtMsg", MeetingID: "m-header"}, true, 1,
		},
		{
			"no meetingId anywhere",
			`{"core":{"header":{"name":"MeetingEndingEvtMsg"},"body":{}}}`,
			akka.Message{}, false, 0,
		},
		{
			"header meetingId of the wrong type is not replaced by the body's",
			`{"core":{"header":{"name":"MeetingEndingEvtMsg","meetingId":7},"body":{"meetingId":"m-body"}}}`,
			akka.Message{}, false, 0,
		},
		{
			"body meetingId of the wrong type",
			`{"core":{"header":{"name":"MeetingEndingEvtMsg"},"body":{"meetingId":null}}}`,
			akka.Message{}, false, 0,
		},
		{
			"no body is an empty body",
			`{"core":{"header":{"name":"MeetingDestroyedEvtMsg","meetingId":"m1"}}}`,
			akka.Message{Name: "MeetingDestroyedEvtMsg", MeetingID: "m1"}, true, 0,
		},
		{
			"no core, name from the envelope, no meetingId",
			`{"envelope":{"name":"MeetingDestroyedEvtMsg"}}`,
			akka.Message{}, false, 0,
		},
		{
			"core null",
			`{"envelope":{"name":"MeetingDestroyedEvtMsg"},"core":null}`,
			akka.Message{}, false, 0,
		},
		{
			"name only in the body is not a message name",
			`{"core":{"header":{"meetingId":"m1"},"body":{"name":"MeetingDestroyedEvtMsg"}}}`,
			akka.Message{}, false, 0,
		},
		{
			"invalid JSON after a handled name",
			`{"core":{"header":{"name":"MeetingDestroyedEvtMsg","meetingId":"m1"},"body":{}`,
			akka.Message{}, false, 0,
		},
		{
			"trailing data after the JSON",
			`{"core":{"header":{"name":"MeetingDestroyedEvtMsg","meetingId":"m1"},"body":{}}}x`,
			akka.Message{}, false, 0,
		},
		{
			"a JSON array",
			`[{"name":"MeetingDestroyedEvtMsg"}]`,
			akka.Message{}, false, 0,
		},
		{
			"empty meetingId is still a string",
			`{"core":{"header":{"name":"MeetingDestroyedEvtMsg","meetingId":""},"body":{}}}`,
			akka.Message{Name: "MeetingDestroyedEvtMsg", MeetingID: ""}, true, 0,
		},
	}
	for _, tc := range tests {
		got, ok := akka.Parse([]byte(tc.raw))
		if ok != tc.wantOK {
			t.Errorf("%s: Parse ok = %v, want %v (%+v)", tc.label, ok, tc.wantOK, got)
			continue
		}
		if !ok {
			continue
		}
		if got.Name != tc.want.Name || got.MeetingID != tc.want.MeetingID {
			t.Errorf("%s: Parse = {%q %q}, want {%q %q}", tc.label, got.Name, got.MeetingID, tc.want.Name, tc.want.MeetingID)
		}
		if len(got.Body) != tc.bodyLen {
			t.Errorf("%s: body %v, want %d fields", tc.label, got.Body, tc.bodyLen)
		}
	}
}

// TestParseBodyNumbers: the body is decoded with UseNumber, so a poll's coordinates keep their text
// until drawPollResult's coercion.
func TestParseBodyNumbers(t *testing.T) {
	raw := akkaRaw("PollResultForWhiteboardEvtMsg", "m1",
		`{"pollId":"p1","pageId":"abc/1","requesterId":"u1","x":1.0,"y":-0,"width":12345678901234567890,"answers":[{"id":0,"key":"A","numVotes":2,"isCorrectAnswer":true}],"nested":{"n":1e3}}`)
	m, ok := akka.Parse(raw)
	if !ok {
		t.Fatal("a poll result was dropped")
	}
	want := map[string]json.Number{"x": "1.0", "y": "-0", "width": "12345678901234567890"}
	for key, num := range want {
		got, isNum := m.Body[key].(json.Number)
		if !isNum || got != num {
			t.Errorf("body.%s = %#v, want json.Number(%q)", key, m.Body[key], num)
		}
	}
	answers, _ := m.Body["answers"].([]any)
	if len(answers) != 1 {
		t.Fatalf("body.answers = %#v, want one entry", m.Body["answers"])
	}
	first, _ := answers[0].(map[string]any)
	if votes, isNum := first["numVotes"].(json.Number); !isNum || votes != "2" {
		t.Errorf("answers[0].numVotes = %#v, want json.Number(\"2\")", first["numVotes"])
	}
	if correct, isBool := first["isCorrectAnswer"].(bool); !isBool || !correct {
		t.Errorf("answers[0].isCorrectAnswer = %#v, want true", first["isCorrectAnswer"])
	}
	nested, _ := m.Body["nested"].(map[string]any)
	if n, isNum := nested["n"].(json.Number); !isNum || n != "1e3" {
		t.Errorf("body.nested.n = %#v, want json.Number(\"1e3\")", nested["n"])
	}
}
