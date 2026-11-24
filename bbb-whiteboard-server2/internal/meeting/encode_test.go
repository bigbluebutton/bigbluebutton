package meeting_test

import (
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/model"
)

// TestCloseCodes: the CLOSE table of src/meetings.ts.
func TestCloseCodes(t *testing.T) {
	cases := []struct {
		name      string
		got, want int
	}{
		{"unauthorized", meeting.CloseUnauthorized, 4001},
		{"userLeft", meeting.CloseUserLeft, 4002},
		{"meetingEnded", meeting.CloseMeetingEnded, 4003},
		{"wrongEngine", meeting.CloseWrongEngine, 4004},
		{"protocol", meeting.CloseProtocol, 4005},
		{"unavailable", meeting.CloseUnavailable, 4006},
		{"idle", meeting.CloseIdle, 4007},
		{"tooManyConnections", meeting.CloseTooManyConnections, 4008},
		{"slowConsumer", meeting.CloseSlowConsumer, 4009},
		{"restart", meeting.CloseRestart, 1012},
		{"busy", meeting.CloseBusy, 1013},
	}
	for _, c := range cases {
		if c.got != c.want {
			t.Errorf("CLOSE.%s = %d, want %d", c.name, c.got, c.want)
		}
	}
	if meeting.CodeUnavailable != "unavailable" || meeting.CodeWrongEngine != "wrongEngine" ||
		meeting.CodeMeetingEnded != "meetingEnded" || meeting.CodeStorageFailed != "storage-unavailable" {
		t.Errorf("load error codes differ from the keys of CLOSE")
	}
}

func TestEncodeWelcome(t *testing.T) {
	got := meeting.EncodeWelcome("u-1", 42, model.Permissions{CanWrite: true, CanEditOthers: false, HideOthers: true})
	want := `{"t":"welcome","userId":"u-1","seq":42,"permissions":{"canWrite":true,"canEditOthers":false,"hideOthers":true}}`
	wantFrame(t, "welcome", got, []byte(want))
}

func TestEncodePermissions(t *testing.T) {
	got := meeting.EncodePermissions(model.Permissions{CanWrite: true, CanEditOthers: true, HideOthers: false})
	wantFrame(t, "permissions", got, []byte(`{"t":"permissions","canWrite":true,"canEditOthers":true,"hideOthers":false}`))
}

func TestEncodeError(t *testing.T) {
	// JSON.stringify escapes the quote and keeps < and > as they are.
	got := meeting.EncodeError("protocol", `a "b" <c> é`)
	wantFrame(t, "error", got, []byte(`{"t":"error","code":"protocol","message":"a \"b\" <c> é"}`))
}

// TestEncodeAck: JSON.stringify({t:'ack', ...ack}) with the board's key order txId, results, seq;
// absent reason and element left out.
func TestEncodeAck(t *testing.T) {
	el := map[string]any{"id": "e1", "version": json.Number("2"), "x": json.Number("1.50")}
	ack := model.CommitAck{
		TxID: "tx-1",
		Results: []model.ChangeResult{
			{ID: "e1", Status: model.StatusAccepted, Element: el},
			{ID: "e2", Status: model.StatusRejected, Reason: model.ReasonForbidden},
			{ID: "e3", Status: model.StatusRejected, Reason: model.ReasonWrongPage, Element: el},
		},
		Seq: 9,
	}
	elJSON := string(model.AppendJSON(nil, el))
	want := `{"t":"ack","txId":"tx-1","results":[{"id":"e1","status":"accepted","element":` + elJSON +
		`},{"id":"e2","status":"rejected","reason":"forbidden"},{"id":"e3","status":"rejected","reason":"wrong-page","element":` + elJSON + `}],"seq":9}`
	wantFrame(t, "ack", meeting.EncodeAck(ack), []byte(want))

	empty := model.CommitAck{TxID: "tx-2", Results: []model.ChangeResult{}, Seq: 0}
	wantFrame(t, "empty ack", meeting.EncodeAck(empty), []byte(`{"t":"ack","txId":"tx-2","results":[],"seq":0}`))
}

// TestEncodeRefusal: the ack of connection.ts for too many changes and rate limits:
// {t:'ack', txId, seq, results} (seq before results), ids by String(c?.id).
func TestEncodeRefusal(t *testing.T) {
	changes := []model.Change{
		{Raw: map[string]any{"id": "a"}},
		{Raw: map[string]any{"id": json.Number("5")}},
		{Raw: nil},
		{Raw: map[string]any{"x": true}},
	}
	got := meeting.EncodeRefusal("tx-9", changes, "too-many-changes", 3)
	want := `{"t":"ack","txId":"tx-9","seq":3,"results":[` +
		`{"id":"a","status":"rejected","reason":"too-many-changes"},` +
		`{"id":"5","status":"rejected","reason":"too-many-changes"},` +
		`{"id":"undefined","status":"rejected","reason":"too-many-changes"},` +
		`{"id":"undefined","status":"rejected","reason":"too-many-changes"}]}`
	wantFrame(t, "refusal", got, []byte(want))
	wantFrame(t, "empty refusal", meeting.EncodeRefusal("tx-0", nil, "rate-limited", 0),
		[]byte(`{"t":"ack","txId":"tx-0","seq":0,"results":[]}`))
}

// TestApplySnapshot: every user of the snapshot replaces its record; the others stay; the two
// meeting flags are taken as they are (applySnapshot of meetings.ts).
func TestApplySnapshot(t *testing.T) {
	a := model.NewAccess()
	a.EnsureUser("keep", true, false)
	a.EnsureUser("u1", true, true)
	a.HideViewersAnnotation = true
	a.MultiUserWhiteboardEnabled = true
	meeting.ApplySnapshot(a, akka.Snapshot{
		WhiteboardEngine: "excalidraw",
		Users: []akka.SnapshotUser{
			{UserID: "u1", Role: model.Viewer, Presenter: false, WhiteboardWriteAccess: true, Locked: true},
			{UserID: "u2", Role: model.Moderator, Presenter: true},
		},
		HideViewersAnnotation:      false,
		MultiUserWhiteboardEnabled: false,
	})
	if u, _ := a.User("u1"); u != (model.UserAccess{Role: model.Viewer, WriteAccess: true, Locked: true}) {
		t.Errorf("u1 = %+v", u)
	}
	if u, _ := a.User("u2"); u != (model.UserAccess{Role: model.Moderator, Presenter: true}) {
		t.Errorf("u2 = %+v", u)
	}
	if u, ok := a.User("keep"); !ok || u.Role != model.Moderator {
		t.Errorf("a user not in the snapshot changed: %+v %v", u, ok)
	}
	if a.HideViewersAnnotation || a.MultiUserWhiteboardEnabled {
		t.Errorf("flags not taken from the snapshot")
	}
	meeting.ApplySnapshot(a, akka.Snapshot{HideViewersAnnotation: true, MultiUserWhiteboardEnabled: true})
	if !a.HideViewersAnnotation || !a.MultiUserWhiteboardEnabled {
		t.Errorf("flags not set from the snapshot")
	}
}

// TestOptionsFrom: the defaults of the Go default.yml, and the actor constants.
func TestOptionsFrom(t *testing.T) {
	c, err := config.Parse(config.DefaultYAML, nil)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	got := meeting.OptionsFrom(c)
	want := testOptions()
	// The protocol section (B4) is checked by its own tests; this one is about the B2 fields.
	wantProtocol, _ := meeting.ProtocolOptionsFrom(c)
	if !reflect.DeepEqual(got.Protocol, wantProtocol) {
		t.Fatalf("OptionsFrom(defaults).Protocol\n got %+v\nwant %+v", got.Protocol, wantProtocol)
	}
	got.Protocol = want.Protocol
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("OptionsFrom(defaults)\n got %+v\nwant %+v", got, want)
	}
	c.Memory.PageIdleMinutes = 0.5
	c.Memory.TombstoneHorizonMinutes = 1.5
	c.Broadcast.PreviewBatchMs = 0
	c.Server.SnapshotTimeoutMs = 1200
	got = meeting.OptionsFrom(c)
	if got.PageIdle != 30*time.Second || got.TombstoneHorizon != 90*time.Second || got.PreviewBatch != 0 || got.SnapshotTimeout != 1200*time.Millisecond {
		t.Fatalf("durations not converted: %+v", got)
	}
}
