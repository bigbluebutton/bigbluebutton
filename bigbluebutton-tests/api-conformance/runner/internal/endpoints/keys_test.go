package endpoints

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
)

// controller writes keys the ways bbb-web's controllers do, and some ways
// that aren't keys.
const controller = `class ApiController {
  private static final String ERROR_MALFORMED_XML = "malformedXml"
  private static final String ERROR_MALFORMED_XML_MESSAGE = "The request body contains malformed XML."
  def create = {
    invalid("checksumError", "You did not pass the checksum security check")
    // invalid("commentedOut", "x")
    respondWithConference(existing, "duplicateWarning", "This conference was already in existence.");
    respondWithInsertDocument(RESP_CODE_FAILED, "invalidFilename",
        "The name (from its url, or (else) its filename) has no extension")
    invalid(ERROR_MALFORMED_XML, ERROR_MALFORMED_XML_MESSAGE)
    invalid(validationResponse.getKey(), validationResponse.getValue())
    invalid("${dynamic}", "x")
    respondWithConference(newMeeting, null, null)
    buildEndRunning()
    String msgKey = "successfullyJoined"
    String key = "notAKey"
    errors.addError(new String[] { "invalidFormat", "Meeting id contains invalid characters." });
    String[] algs = new String[] {"sha1", "sha256"}
  }
  private void invalid(key, msg, redirectResponse = false) {}
}
`

// common writes keys the ways bbb-common-web does.
const common = `@NotEmpty(key = "missingParamMeetingID", message = "You must provide a meeting ID")
public @interface Size {
    /**
     * key() default "inAComment"
     */
    String key() default "sizeError";
}
public class ApiErrors {
    public void missingParamError(String param) {
        errors.add(new String[] {"MissingParam", "You did not pass a " + param + " parameter."});
    }
}
String NO_RECORDINGS = "<response><messageKey>noRecordings</messageKey></response>";
String TEMPLATE = "<messageKey>${msgKey}</messageKey>";
val resFailed = GetRecTextTracksResultFailed(FAILED, "noCaptionsFound", "No captions found for " + recordId)
val result = PutRecTextTrackResult(SUCCESS, track.recordId, messageKey = "upload_text_track_success", message = "ok")
val body = Body(messageKey = "", podId = msg.podId)
`

func TestScanKeySource(t *testing.T) {
	keys := func(src []KeySource) []string {
		var out []string
		for _, s := range src {
			out = append(out, s.Key)
		}
		return out
	}
	got := ScanKeySource("ApiController.groovy", controller)
	if want := []string{"checksumError", "duplicateWarning", "invalidFilename", "malformedXml", "successfullyJoined", "invalidFormat"}; !reflect.DeepEqual(keys(got), want) {
		t.Errorf("controller: %v, want %v", keys(got), want)
	}
	if got[0] != (KeySource{"checksumError", "ApiController.groovy", 5}) || got[2].Line != 8 {
		t.Errorf("controller: %+v", got)
	}
	got = ScanKeySource("common", common)
	if want := []string{"missingParamMeetingID", "sizeError", "MissingParam", "noRecordings", "noCaptionsFound", "upload_text_track_success"}; !reflect.DeepEqual(keys(got), want) {
		t.Errorf("common: %v, want %v", keys(got), want)
	}
	if got := ScanKeySource("x", "invalid("); len(got) != 0 {
		t.Errorf("a call that doesn't end: %v", got)
	}
}

func TestCallArgs(t *testing.T) {
	for _, tt := range []struct {
		src  string
		want []string
	}{
		{`a, "b,c", f(x, y), 'd)', "e\"f", [1, 2]) rest`, []string{"a", `"b,c"`, "f(x, y)", "'d)'", `"e\"f"`, "[1, 2]"}},
		{")", []string{""}},
		{"a, b", []string{"a"}}, // no end: what was read
	} {
		if got := callArgs(tt.src); !reflect.DeepEqual(got, tt.want) {
			t.Errorf("callArgs(%q) = %q, want %q", tt.src, got, tt.want)
		}
	}
}

func TestScanKeys(t *testing.T) {
	root := t.TempDir()
	write := func(name, data string) {
		t.Helper()
		p := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, d := range KeyDirs {
		if err := os.MkdirAll(filepath.Join(root, filepath.FromSlash(d)), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := ScanKeys(root); err == nil || !strings.Contains(err.Error(), "no keys found under") {
		t.Errorf("no keys: %v", err)
	}
	write("bigbluebutton-web/grails-app/controllers/org/x/ApiController.groovy", controller)
	write("bbb-common-web/src/main/java/org/bigbluebutton/api/ApiErrors.java", common)
	write("bbb-common-web/src/main/scala/org/bigbluebutton/api2/Helper.scala", `GetRecTextTracksResultFailed(FAILED, "noCaptionsFound", "x")`)
	write("bbb-common-web/src/main/java/org/bigbluebutton/api/notes.txt", `invalid("notCode", "x")`)
	got, err := ScanKeys(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 13 || got[0].File != "bigbluebutton-web/grails-app/controllers/org/x/ApiController.groovy" {
		t.Errorf("%d keys: %+v", len(got), got)
	}
	for _, s := range got {
		if s.Key == "notCode" {
			t.Errorf("a .txt file was scanned: %+v", s)
		}
	}
	if err := os.RemoveAll(filepath.Join(root, "bbb-common-web")); err != nil {
		t.Fatal(err)
	}
	if _, err := ScanKeys(root); err == nil {
		t.Error("a directory that isn't there: no error")
	}
}

func TestRecordedKeys(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "create"), 0o755); err != nil {
		t.Fatal(err)
	}
	rec := `# Recorded by bbb-conform record.
case create.keys
target bbb-web

== step 1: call create
/response/messageKey "checksumError"
$.response.messageKey "noRecordings"
/response/errors/error/key "nonUniqueVoiceBridge"
location ${baseUrl}?errors=[{"message":"m","key":"missingParamFullName"},{"key":"fullNameTooLong"}]
/response/messageKey ""
/response/messageKey "a"b"
/response/message "messageKey"

== step 2: call join (document)
/response/messageKey "documented"
`
	if err := os.WriteFile(filepath.Join(dir, "create", "create.keys.txt"), []byte(rec), 0o644); err != nil {
		t.Fatal(err)
	}
	cases := []*spec.Case{{ID: "create.keys", Endpoint: "create"}, {ID: "create.none", Endpoint: "create"}}
	got, err := RecordedKeys(dir, cases)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][]string{"create.keys": {"checksumError", "noRecordings", "nonUniqueVoiceBridge", "missingParamFullName", "fullNameTooLong"}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	// A recording that doesn't parse.
	if err := os.WriteFile(filepath.Join(dir, "create", "create.none.txt"), []byte("case other\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := RecordedKeys(dir, cases); err == nil || !strings.Contains(err.Error(), `records case "other"`) {
		t.Errorf("a bad recording: %v", err)
	}
}

func TestExpectedKeys(t *testing.T) {
	if got := expectedKeys(nil); got != nil {
		t.Errorf("nil: %v", got)
	}
	e := &spec.Expect{
		MessageKey: &spec.Matcher{Op: "eq", Arg: ""},
		XPath: []spec.NamedMatcher{
			{Key: "/response/messageKey", M: spec.Matcher{Op: "eq", Arg: "notThisWay"}},
			{Key: "/response/errors/error/key", M: spec.Matcher{Op: "regex", Arg: "a|b"}},
			{Key: "/response/errors/error/key", M: spec.Matcher{Op: "eq", Arg: "nonUniqueVoiceBridge"}},
		},
		Redirect: &spec.RedirectExpect{Query: []spec.NamedMatcher{
			{Key: "other", M: spec.Matcher{Op: "eq", Arg: `"key":"no"`}},
			{Key: "errors", M: spec.Matcher{Op: "regex", Arg: `"key":"(a|b)"`}},
			{Key: "errors", M: spec.Matcher{Op: "eq", Arg: `[{"message":"m","key":"checksumError"}]`}},
		}},
	}
	if got, want := expectedKeys(e), []string{"nonUniqueVoiceBridge", "checksumError"}; !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

func TestKeyLess(t *testing.T) {
	keys := []string{"validationError", "Params required", "noRecordings", "nonUniqueVoiceBridge", "MissingParam", "missingParamMeetingID", "missingparam"}
	want := []string{"MissingParam", "missingparam", "missingParamMeetingID", "nonUniqueVoiceBridge", "noRecordings", "Params required", "validationError"}
	sorted := append([]string{}, keys...)
	for i := range sorted {
		for j := i + 1; j < len(sorted); j++ {
			if keyLess(sorted[j], sorted[i]) {
				sorted[i], sorted[j] = sorted[j], sorted[i]
			}
		}
	}
	if !reflect.DeepEqual(sorted, want) {
		t.Errorf("got %v, want %v", sorted, want)
	}
}
