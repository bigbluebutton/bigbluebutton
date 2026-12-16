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

// groovy writes keys the other ways Groovy allows, and has comments and
// strings that look like them.
const groovy = `class RecordingController {
  private final static String ERROR_GONE = 'recordingGone'
  static final ERROR_PLAIN = "plainConstant"
  def a = {
    invalid('singleQuoted', "m")
    invalid "command", "m"
    invalid ERROR_GONE, "m"
      respondWithError 'indented', "m"
    invalid(ERROR_PLAIN, "m")
    invalid("live", "m") // invalid("trailingComment", "m")
    /* invalid("blockComment", "m") */ invalid("afterBlock", "m")
    /*
    invalid("insideBlock", "m")
     invalid("insideBlockIndented", "m") */
    invalid("url", "see http://example.com/*not a comment*/") // invalid("x", "y")
    log.info("// invalid(\"inString\", \"m\")")
    log.info('it\'s invalid "notACommand", here')
    respondWithJSONError("jsonError", "m", url)
    render(text: responseBuilder.buildMeeting(meeting, "meetingKey", "m", RESP_CODE_SUCCESS))
    render(text: responseBuilder.buildInsertDocumentResponse('insertKey', "m", RESP_CODE_FAILED))
    response.status = 200
    render(contentType: "application/json") {
      response {
        returncode RESP_CODE_FAILED
        messageKey "builderKey"
        messageKey('builderParens')
        messageKey key
        message msg
      }
    }
    String s = """
      /* not a comment
    """
    invalid("afterTriple", "m")
  }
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
	got = ScanKeySource("RecordingController.groovy", groovy)
	if want := []string{"singleQuoted", "command", "recordingGone", "indented", "plainConstant", "live", "afterBlock", "url",
		"jsonError", "meetingKey", "insertKey", "builderKey", "builderParens", "afterTriple"}; !reflect.DeepEqual(keys(got), want) {
		t.Errorf("groovy: %v, want %v", keys(got), want)
	}
	for _, s := range got {
		if s.Key == "afterBlock" && s.Line != 11 || s.Key == "afterTriple" && s.Line != 34 {
			t.Errorf("groovy: %+v on the wrong line", s)
		}
	}
	if got := ScanKeySource("x", "invalid("); len(got) != 0 {
		t.Errorf("a call that doesn't end: %v", got)
	}
	if got := ScanKeySource("x", `invalid "last", "m"`); !reflect.DeepEqual(keys(got), []string{"last"}) {
		t.Errorf("a command on the last line: %v", got)
	}
	if got := ScanKeySource("x", `x /* invalid("unclosed", "m")`); len(got) != 0 {
		t.Errorf("a comment that doesn't end: %v", got)
	}
	// A triple-quoted string that doesn't end: the rest is read as it is.
	if got := ScanKeySource("x", "s = \"\"\" // x\ninvalid(\"unclosedTriple\", \"m\")"); !reflect.DeepEqual(keys(got), []string{"unclosedTriple"}) {
		t.Errorf("a triple-quoted string that doesn't end: %v", got)
	}
}

func TestStripComments(t *testing.T) {
	for _, tt := range []struct{ src, want string }{
		{"a // b\nc", "a     \nc"},
		{"a /* b\nc */ d", "a     \n     d"},
		{`"// x" // y`, `"// x"     `},
		{`'/*' x /* y */`, `'/*' x        `},
		{`"a\"//b" c`, `"a\"//b" c`},
		{"\"open\n// x", "\"open\n    "},
		{`""" // x """ // y`, `""" // x """     `},
		{`''' /* x ''' /* y */`, `''' /* x '''        `},
		{"a /* b", "a     "},
		{"`a // b\n/* c` // d", "`a // b\n/* c`     "}, // a template literal, over lines
		{"`open // x", "`open // x"},
	} {
		if got := stripComments(tt.src); got != tt.want {
			t.Errorf("stripComments(%q) = %q, want %q", tt.src, got, tt.want)
		}
	}
}

func TestCallArgs(t *testing.T) {
	for _, tt := range []struct {
		src     string
		command bool
		want    []string
	}{
		{`a, "b,c", f(x, y), 'd)', "e\"f", [1, 2]) rest`, false, []string{"a", `"b,c"`, "f(x, y)", "'d)'", `"e\"f"`, "[1, 2]"}},
		{")", false, []string{""}},
		{"a, b", false, []string{"a"}}, // no end: what was read
		{" \"k\", f(x,\ny), \"m\"\nnext", true, []string{`"k"`, "f(x,\ny)", `"m"`}},
		{` "k", "m"`, true, []string{`"k"`, `"m"`}},
	} {
		if got := callArgs(tt.src, tt.command); !reflect.DeepEqual(got, tt.want) {
			t.Errorf("callArgs(%q, %v) = %q, want %q", tt.src, tt.command, got, tt.want)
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
	write("bbb-common-web/src/main/scala/org/bigbluebutton/api2/util/Helper.scala", `GetRecTextTracksResultFailed(FAILED, "noCaptionsFound", "x")`)
	write("bbb-common-web/src/main/java/org/bigbluebutton/api/notes.txt", `invalid("notCode", "x")`)
	// api2's bus code builds akka-apps messages, not responses.
	write("bbb-common-web/src/main/scala/org/bigbluebutton/api2/MsgBuilder.scala", `Body(podId = msg.podId, messageKey = "busKey")`)
	write("bbb-common-web/src/main/scala/org/bigbluebutton/api2/bus/Sender.scala", `Body(messageKey = "busKey")`)
	got, err := ScanKeys(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 13 || got[0].File != "bigbluebutton-web/grails-app/controllers/org/x/ApiController.groovy" {
		t.Errorf("%d keys: %+v", len(got), got)
	}
	for _, s := range got {
		if s.Key == "notCode" || s.Key == "busKey" {
			t.Errorf("scanned: %+v", s)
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
location ${baseUrl}?errors=[{"message":"m & n","key":"missingParamFullName"},{"key":"fullNameTooLong"}]&m=x
location ${baseUrl}?note=[{"key":"notInErrors"}]&m=x
location ${baseUrl}?xerrors=[{"key":"notErrorsEither"}]
location ${baseUrl}?errors=notAList
/response/messageKey ""
/response/messageKey "a"b"
/response/message "messageKey"

== step 2: call join (document)
/response/messageKey "documented"
`
	if err := os.WriteFile(filepath.Join(dir, "create", "create.keys.txt"), []byte(rec), 0o644); err != nil {
		t.Fatal(err)
	}
	stale := strings.ReplaceAll(strings.ReplaceAll(rec, "create.keys", "create.stale"), "call join (document)", "call end (document)")
	if err := os.WriteFile(filepath.Join(dir, "create", "create.stale.txt"), []byte(stale), 0o644); err != nil {
		t.Fatal(err)
	}
	call := func(name, golden string) spec.Step {
		return spec.Step{Kind: spec.KindCall, Golden: golden, Call: &spec.CallStep{Call: name, HasCall: true, Method: "GET"}}
	}
	steps := []spec.Step{call("create", ""), call("join", "document")}
	cases := []*spec.Case{
		{ID: "create.keys", Endpoint: "create", Steps: steps},
		// Its recording was made before its second step became join.
		{ID: "create.stale", Endpoint: "create", Steps: steps},
		{ID: "create.none", Endpoint: "create", Steps: steps},
	}
	// A teardown step and one with ignoreResult, recorded with
	// golden: compare: a difference there only makes a warning, so their
	// keys don't count.
	ignored := call("end", "compare")
	ignored.Call.IgnoreResult = true
	cases = append(cases, &spec.Case{ID: "create.ignored", Endpoint: "create",
		Steps: []spec.Step{call("create", ""), ignored}, Teardown: []spec.Step{call("end", "compare")}})
	if err := os.WriteFile(filepath.Join(dir, "create", "create.ignored.txt"), []byte(`# Recorded by bbb-conform record.
case create.ignored
target bbb-web

== step 1: call create
/response/messageKey "counted"

== step 2: call end
/response/messageKey "ignoredStep"

== teardown 1: call end
/response/messageKey "teardownStep"
`), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err := RecordedKeys(dir, cases)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][]string{"create.keys": {"checksumError", "noRecordings", "nonUniqueVoiceBridge", "missingParamFullName", "fullNameTooLong"},
		"create.ignored": {"counted"}}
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
			{Key: "/response/messageKey", M: spec.Matcher{Op: "eq", Arg: "byXPath"}},
			{Key: "/response/messageKey", M: spec.Matcher{Op: "regex", Arg: "c|d"}},
			{Key: "/response/message", M: spec.Matcher{Op: "eq", Arg: "notAKey"}},
			{Key: "/response/errors/error/key", M: spec.Matcher{Op: "regex", Arg: "a|b"}},
			{Key: "/response/errors/error/key", M: spec.Matcher{Op: "eq", Arg: "nonUniqueVoiceBridge"}},
		},
		JSONPath: []spec.NamedMatcher{
			{Key: "$.response.messageKey", M: spec.Matcher{Op: "eq", Arg: "byJSONPath"}},
			{Key: "$.response.messageKey", M: spec.Matcher{Op: "regex", Arg: "e|f"}},
			{Key: "$.response.messageKey", M: spec.Matcher{Op: "eq", Arg: ""}},
		},
		Redirect: &spec.RedirectExpect{Query: []spec.NamedMatcher{
			{Key: "other", M: spec.Matcher{Op: "eq", Arg: `"key":"no"`}},
			{Key: "errors", M: spec.Matcher{Op: "regex", Arg: `"key":"(a|b)"`}},
			{Key: "errors", M: spec.Matcher{Op: "eq", Arg: `[{"message":"m","key":"checksumError"}]`}},
		}},
	}
	if got, want := expectedKeys(e), []string{"byXPath", "nonUniqueVoiceBridge", "byJSONPath", "checksumError"}; !reflect.DeepEqual(got, want) {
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
