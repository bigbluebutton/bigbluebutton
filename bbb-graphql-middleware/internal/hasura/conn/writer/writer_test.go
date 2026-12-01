package writer

import (
	"encoding/json"
	"strings"
	"testing"
)

func variablesWithEncodedLength(length int) map[string]interface{} {
	return map[string]interface{}{"value": strings.Repeat("x", length-len(`{"value":""}`))}
}

func TestValidateQueryVariablesLength(t *testing.T) {
	for _, test := range []struct {
		name      string
		maxLength int
		length    int
		wantError bool
	}{
		{name: "under limit", maxLength: 10000, length: 9990},
		{name: "at limit", maxLength: 10000, length: 10000},
		{name: "over limit", maxLength: 10000, length: 10001, wantError: true},
		{name: "about twice the limit", maxLength: 10000, length: 20000, wantError: true},
		{name: "far over the limit", maxLength: 10000, length: 110000, wantError: true},
		{name: "disabled", maxLength: 0, length: 10001},
		{name: "disabled with a negative value", maxLength: -1, length: 10001},
	} {
		t.Run(test.name, func(t *testing.T) {
			length, err := validateQueryVariablesLength(variablesWithEncodedLength(test.length), test.maxLength)
			if length != test.length {
				t.Fatalf("encoded length = %d, want %d", length, test.length)
			}
			if (err != nil) != test.wantError {
				t.Fatalf("error = %v, wantError %v", err, test.wantError)
			}
		})
	}
}

func TestValidateOperationVariablesLength(t *testing.T) {
	largeVariables := variablesWithEncodedLength(10001)

	for _, test := range []struct {
		name          string
		query         string
		operationName string
		wantError     bool
	}{
		{name: "query", query: `query Q { user_current { userId } }`, operationName: "Q", wantError: true},
		{name: "subscription", query: `subscription S { user_current { userId } }`, operationName: "S", wantError: true},
		{name: "mutation", query: `mutation M { userSetRaiseHand(raiseHand: true) }`, operationName: "M"},
		{name: "parse error", query: `query Q {`, operationName: "Q", wantError: true},
		{
			name:          "subscription selected next to a mutation",
			query:         `mutation M { userSetRaiseHand(raiseHand: true) } subscription S { user_current { userId } }`,
			operationName: "S",
			wantError:     true,
		},
		{
			name:          "mutation selected next to a subscription",
			query:         `subscription S { user_current { userId } } mutation M { userSetRaiseHand(raiseHand: true) }`,
			operationName: "M",
		},
		{
			name:          "two operations with the selected name",
			query:         `mutation Shared { userSetRaiseHand(raiseHand: true) } query Shared { user_current { userId } }`,
			operationName: "Shared",
			wantError:     true,
		},
		{
			name:      "multiple operations without operation name",
			query:     `mutation First { userSetRaiseHand(raiseHand: true) } mutation Second { userSetRaiseHand(raiseHand: false) }`,
			wantError: true,
		},
		{
			name:          "operation name does not match",
			query:         `mutation M { userSetRaiseHand(raiseHand: true) }`,
			operationName: "Missing",
			wantError:     true,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, err := validateOperationVariablesLength(test.query, test.operationName, largeVariables, 10000)
			if (err != nil) != test.wantError {
				t.Fatalf("error = %v, wantError %v", err, test.wantError)
			}
		})
	}
}

func TestSelectedOperationIsMutation(t *testing.T) {
	query := `query Q { user_current { userId } } mutation M { userSetRaiseHand(raiseHand: true) }`
	if !selectedOperationIsMutation(query, "M") {
		t.Fatal("named mutation was not selected")
	}
	if selectedOperationIsMutation(query, "Q") {
		t.Fatal("named query was classified as a mutation")
	}
}

// A whiteboard that reconnects sends its annotations again in one mutation of about 107 KB.
func TestValidateOperationVariablesLengthAcceptsAnAnnotationBatch(t *testing.T) {
	annotations := make([]map[string]interface{}, 20)
	for index := range annotations {
		annotations[index] = map[string]interface{}{
			"id":     "shape:annotation-" + string(rune('a'+index)),
			"pageId": "page-1",
			"annotationInfo": map[string]interface{}{
				"type":  "draw",
				"props": map[string]interface{}{"segments": strings.Repeat(`{"x":120.5,"y":340.25,"z":0.5},`, 137)},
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

	_, err = validateOperationVariablesLength(
		"mutation PresAnnotationSubmit($pageId: String!, $annotations: json!) { presAnnotationSubmit(pageId: $pageId, annotations: $annotations) }",
		"PresAnnotationSubmit",
		variables,
		10000,
	)
	if err != nil {
		t.Fatalf("annotation batch refused: %v", err)
	}
}
