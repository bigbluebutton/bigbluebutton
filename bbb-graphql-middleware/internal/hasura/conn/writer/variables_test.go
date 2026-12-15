package writer

import (
	"encoding/json"
	"strings"
	"testing"

	"bbb-graphql-middleware/config"
	"bbb-graphql-middleware/internal/common"
)

// variablesWithEncodedLength returns variables whose JSON encoding is exactly length bytes.
func variablesWithEncodedLength(t *testing.T, length int) map[string]interface{} {
	t.Helper()
	variables := map[string]interface{}{"value": strings.Repeat("x", length-len(`{"value":""}`))}
	if encoded, _ := json.Marshal(variables); len(encoded) != length {
		t.Fatalf("variables fixture encodes to %d bytes, want %d", len(encoded), length)
	}
	return variables
}

// annotationBatchVariables has the shape of the annotations the whiteboard sends again when it
// reconnects: a batch of annotations, about 107 KB once encoded.
func annotationBatchVariables(t *testing.T) map[string]interface{} {
	t.Helper()
	annotations := make([]map[string]interface{}, 20)
	for index := range annotations {
		annotations[index] = map[string]interface{}{
			"id":     "shape:annotation-" + strings.Repeat("0", 3) + string(rune('a'+index)),
			"pageId": "page-1",
			"annotationInfo": map[string]interface{}{
				"type":  "draw",
				"props": map[string]interface{}{"segments": strings.Repeat("{\"x\":120.5,\"y\":340.25,\"z\":0.5},", 137)},
			},
		}
	}
	variables := map[string]interface{}{"pageId": "page-1", "annotations": annotations}
	encoded, err := json.Marshal(variables)
	if err != nil {
		t.Fatalf("encode annotation batch: %v", err)
	}
	if len(encoded) < 100_000 || len(encoded) > 115_000 {
		t.Fatalf("annotation batch encodes to %d bytes, want about 107 KB", len(encoded))
	}
	return variables
}

const annotationSubmit = "mutation PresAnnotationSubmit($pageId: String!, $annotations: json!) { presAnnotationSubmit(pageId: $pageId, annotations: $annotations) }"

func TestValidateQueryVariablesLength(t *testing.T) {
	for _, test := range []struct {
		name      string
		maxLength int
		length    int
		wantError bool
	}{
		{name: "under the limit", maxLength: 10000, length: 9990},
		{name: "at the limit", maxLength: 10000, length: 10000},
		{name: "one byte over the limit", maxLength: 10000, length: 10001, wantError: true},
		{name: "about twice the limit", maxLength: 10000, length: 20000, wantError: true},
		{name: "far over the limit", maxLength: 10000, length: 110000, wantError: true},
		{name: "disabled with zero", maxLength: 0, length: 110000},
		{name: "disabled with a negative value", maxLength: -1, length: 110000},
	} {
		t.Run(test.name, func(t *testing.T) {
			length, err := validateQueryVariablesLength(variablesWithEncodedLength(t, test.length), test.maxLength)
			if length != test.length {
				t.Errorf("reported length = %d, want %d", length, test.length)
			}
			if (err != nil) != test.wantError {
				t.Errorf("error = %v, wantError %v", err, test.wantError)
			}
		})
	}
}

func TestTheConfiguredVariablesLimitIs10000(t *testing.T) {
	if got := config.GetConfig().Server.MaxQueryVariablesLength; got != 10000 {
		t.Fatalf("max_query_variables_length = %d, want 10000", got)
	}
}

// Only a mutation the document selects unambiguously skips the limit. Anything else, including a
// document that does not parse or whose selection is missing or ambiguous, is checked.
func TestValidateOperationVariablesLengthUsesTheSelectedOperation(t *testing.T) {
	for _, test := range []struct {
		name          string
		document      string
		operationName string
		wantError     bool
	}{
		{name: "query", document: "query ReadData($payload: String!) { readData(payload: $payload) }", operationName: "ReadData", wantError: true},
		{name: "subscription", document: "subscription WatchData($payload: String!) { watchData(payload: $payload) }", operationName: "WatchData", wantError: true},
		{name: "mutation", document: "mutation SaveData($payload: String!) { saveData(payload: $payload) }", operationName: "SaveData"},
		{name: "sole mutation without an operation name", document: "mutation SaveData($payload: String!) { saveData(payload: $payload) }"},
		{name: "mutation after a comment", document: "\n# client operation\n mutation SaveData($payload: String!) { saveData(payload: $payload) }", operationName: "SaveData"},
		{
			name: "subscription selected next to a mutation",
			document: `mutation SaveData($payload: String!) { saveData(payload: $payload) }
				subscription WatchData($payload: String!) { watchData(payload: $payload) }`,
			operationName: "WatchData",
			wantError:     true,
		},
		{
			name: "mutation selected next to a subscription",
			document: `subscription WatchData($payload: String!) { watchData(payload: $payload) }
				mutation SaveData($payload: String!) { saveData(payload: $payload) }`,
			operationName: "SaveData",
		},
		{
			name: "several operations without an operation name",
			document: `mutation SaveData($payload: String!) { saveData(payload: $payload) }
				query ReadData($payload: String!) { readData(payload: $payload) }`,
			wantError: true,
		},
		{
			name: "two operations with the selected name",
			document: `mutation SharedName($payload: String!) { saveData(payload: $payload) }
				query SharedName($payload: String!) { readData(payload: $payload) }`,
			operationName: "SharedName",
			wantError:     true,
		},
		{name: "selected operation missing", document: "mutation SaveData($payload: String!) { saveData(payload: $payload) }", operationName: "OtherOperation", wantError: true},
		{name: "document that does not parse", document: "mutation SaveData(", operationName: "SaveData", wantError: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			operation := common.DecideOperation(test.document, test.operationName)
			_, err := validateOperationVariablesLength(operation, variablesWithEncodedLength(t, 10001), 10000)
			if (err != nil) != test.wantError {
				t.Errorf("error = %v, wantError %v", err, test.wantError)
			}
		})
	}
}

func TestValidateOperationVariablesLengthAcceptsAnAnnotationBatch(t *testing.T) {
	operation := common.DecideOperation(annotationSubmit, "PresAnnotationSubmit")
	if _, err := validateOperationVariablesLength(operation, annotationBatchVariables(t), 10000); err != nil {
		t.Fatalf("annotation batch refused: %v", err)
	}
}

// The writer loop refuses a query or a subscription whose variables are over the limit before it
// reaches Hasura, and lets through the ones under it and a large mutation.
func TestTheWriterRefusesOperationsWithVariablesOverTheLimit(t *testing.T) {
	refused := []struct {
		name      string
		query     string
		variables map[string]interface{}
	}{
		{"subscription", "subscription Users($where: user_bool_exp) { user(where: $where) { userId } }", variablesWithEncodedLength(t, 32000)},
		{"query", "query Users($where: user_bool_exp) { user(where: $where) { userId } }", variablesWithEncodedLength(t, 20000)},
		{"subscription far over the limit", "subscription Users($where: user_bool_exp) { user(where: $where) { userId } }", variablesWithEncodedLength(t, 110000)},
	}
	for _, test := range refused {
		t.Run("refuses "+test.name, func(t *testing.T) {
			w := startTestWriter(t)
			w.send("1", test.query, test.variables)
			w.expectBrowserError(t, "variables length")
			w.expectNotForwarded(t)
			if _, exists := w.active("1"); exists {
				t.Error("refused operation was stored")
			}
		})
	}

	accepted := []struct {
		name      string
		query     string
		variables map[string]interface{}
	}{
		{"subscription under the limit", "subscription Users($where: user_bool_exp) { user(where: $where) { userId } }", variablesWithEncodedLength(t, 9990)},
		{"annotation batch mutation", annotationSubmit, annotationBatchVariables(t)},
	}
	for _, test := range accepted {
		t.Run("forwards "+test.name, func(t *testing.T) {
			w := startTestWriter(t)
			w.send("1", test.query, test.variables)
			w.expectForwarded(t)
			w.expectNoBrowserMessage(t)
		})
	}
}

// With two operations in the document, the one the operation name selects decides the check.
func TestTheWriterChecksTheSelectedOperation(t *testing.T) {
	document := `mutation SaveData($payload: String!) { saveData(payload: $payload) }
		subscription WatchData($payload: String!) { user { userId } }`
	variables := variablesWithEncodedLength(t, 32000)

	t.Run("selected subscription is refused", func(t *testing.T) {
		w := startTestWriter(t)
		w.sendDecided(subscribeWithName("1", "WatchData", document, variables))
		w.expectBrowserError(t, "variables length")
		w.expectNotForwarded(t)
	})

	t.Run("selected mutation is forwarded", func(t *testing.T) {
		w := startTestWriter(t)
		w.sendDecided(subscribeWithName("1", "SaveData", document, variables))
		w.expectForwarded(t)
	})

	t.Run("no selection is refused", func(t *testing.T) {
		w := startTestWriter(t)
		w.sendDecided(subscribeWithName("1", "", document, variables))
		w.expectBrowserError(t, "variables length")
		w.expectNotForwarded(t)
	})
}
