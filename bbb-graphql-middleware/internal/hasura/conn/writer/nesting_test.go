package writer

import (
	"errors"
	"os"
	"os/exec"
	"runtime/debug"
	"strings"
	"testing"

	"bbb-graphql-middleware/internal/common"
)

// calculateQueryDepth is the depth the writer checks: the document parsed by common.ParseQuery,
// which every parse of a client query goes through, measured by documentDepth.
func calculateQueryDepth(query string) (int, error) {
	document, err := common.ParseQuery(query)
	if err != nil {
		return 0, err
	}
	return documentDepth(document), nil
}

// depthRefusal runs the depth check on a query as the reader passes it on, with its operation
// decided.
func depthRefusal(query string, operationName string, maxDepth int) string {
	return queryDepthRefusal(common.DecideOperation(query, operationName), query, operationName, maxDepth)
}

// The depth computation runs graphql-go's recursive descent parser, which has no nesting limit of its
// own. Exhausting a goroutine stack is a fatal runtime error, not a panic: no recover can contain
// it. To keep the test small and deterministic the child process lowers the stack limit to 16 MiB
// (debug.SetMaxStack) instead of producing a query large enough for the default 1 GiB limit.
const deepQueryChildEnv = "DEEP_QUERY_CHILD"

func deeplyNestedQuery(levels int) string {
	return "subscription S " + strings.Repeat("{a", levels) + strings.Repeat("}", levels)
}

func TestDeepQueryDoesNotExhaustTheStack(t *testing.T) {
	queries := map[string]string{
		"plain nesting": deeplyNestedQuery(200_000),
		// Each level closes a brace inside a string argument, which the parser does not count.
		"braces in string arguments": "subscription S " + strings.Repeat(`{a(x:"}")`, 200_000) + strings.Repeat("}", 200_000),
	}
	if name := os.Getenv(deepQueryChildEnv); name != "" {
		debug.SetMaxStack(16 << 20)
		// The query must be refused (an error) or reported as too deep, never as shallow.
		if depth, err := calculateQueryDepth(queries[name]); err == nil && depth <= 6 {
			os.Exit(3)
		}
		os.Exit(0)
	}

	for name := range queries {
		t.Run(name, func(t *testing.T) {
			cmd := exec.Command(os.Args[0], "-test.run=^TestDeepQueryDoesNotExhaustTheStack$")
			cmd.Env = append(os.Environ(), deepQueryChildEnv+"="+name)
			out, err := cmd.CombinedOutput()
			if err != nil {
				firstLine := strings.SplitN(string(out), "\n", 2)[0]
				t.Fatalf("depth calculation on a 200000-level query did not complete (%v): %s", err, firstLine)
			}
		})
	}
}

// An ordinary query keeps its parsed depth.
func TestDepthOfOrdinaryQueryUnchanged(t *testing.T) {
	query := `subscription S { user(where: {meetingId: {_eq: "}{"}}) { userId # {{{
  voice { talking } } }`
	depth, err := calculateQueryDepth(query)
	if err != nil || depth != 3 {
		t.Fatalf("expected depth 3, got %d (%v)", depth, err)
	}
}

// Queries whose nesting reaches the recursive GraphQL parser through constructs other than plain
// selection sets. The depth computation must refuse each of them without parsing it. The child
// process lowers the stack limit to 16 MiB so the test stays small.
const nestingTokensChildEnv = "NESTING_TOKENS_CHILD"

const nestingLevels = 200_000

func nestingTokenQueries() map[string]string {
	deepSelection := strings.Repeat("{a", nestingLevels) + strings.Repeat("}", nestingLevels)

	// One variable whose list type consumes a stray closing brace, repeated: the parser reads the
	// brace as the end of the list and goes on, so it never stops before the selection set.
	strayClosings := make([]string, 0, nestingLevels)
	for i := 0; i < nestingLevels; i++ {
		strayClosings = append(strayClosings, "$v"+strings.Repeat("a", 1+i%5)+": [}")
	}

	return map[string]string{
		"list value in an argument":   "subscription S { a(x: " + strings.Repeat("[", nestingLevels) + strings.Repeat("]", nestingLevels) + ") { b } }",
		"list type of a variable":     "subscription S($v: " + strings.Repeat("[", nestingLevels) + "Int" + strings.Repeat("]", nestingLevels) + ") { a }",
		"escaped triple quote":        `subscription S { a(x: """ \""" """) ` + deepSelection + " }",
		"closings before the nesting": "subscription S(" + strings.Join(strayClosings, " ") + ") " + deepSelection,
	}
}

func TestNestingTokensDoNotExhaustTheStack(t *testing.T) {
	queries := nestingTokenQueries()
	if name := os.Getenv(nestingTokensChildEnv); name != "" {
		debug.SetMaxStack(16 << 20)
		// The query must be refused (an error) or reported as too deep, never as shallow.
		if depth, err := calculateQueryDepth(queries[name]); err == nil && depth <= 6 {
			os.Exit(3)
		}
		os.Exit(0)
	}

	for name := range queries {
		t.Run(name, func(t *testing.T) {
			cmd := exec.Command(os.Args[0], "-test.run=^TestNestingTokensDoNotExhaustTheStack$")
			cmd.Env = append(os.Environ(), nestingTokensChildEnv+"="+name)
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("depth computation did not complete (%v): %s", err, strings.SplitN(string(out), "\n", 2)[0])
			}
		})
	}
}

// A query right at the bound is still parsed, and fits in a stack well below the default limit:
// with the limit lowered to 16 MiB, each recursive construct nested to the full bound parses to
// completion. One token more is refused without parsing.
const nestingBoundChildEnv = "NESTING_TOKENS_BOUND_CHILD"

func nestedToTokens(kind string, tokens int) string {
	n := tokens
	switch kind {
	case "selection sets":
		return "subscription S " + strings.Repeat("{a", n) + strings.Repeat("}", n)
	case "list value":
		return "subscription S { a(x: " + strings.Repeat("[", n-1) + strings.Repeat("]", n-1) + ") }"
	case "object value":
		return "subscription S { a(x: " + strings.Repeat("{b: ", n-1) + "1" + strings.Repeat("}", n-1) + ") }"
	case "list type":
		return "subscription S($v: " + strings.Repeat("[", n-1) + "Int" + strings.Repeat("]", n-1) + ") { a }"
	}
	panic(kind)
}

var nestingKinds = []string{"selection sets", "list value", "object value", "list type"}

func TestQueryAtTheNestingBoundParses(t *testing.T) {
	if kind := os.Getenv(nestingBoundChildEnv); kind != "" {
		debug.SetMaxStack(16 << 20)
		query := nestedToTokens(kind, common.MaxNestingTokens)
		if common.CountNestingTokens(query) != common.MaxNestingTokens {
			os.Exit(4) // the query must sit exactly at the bound
		}
		if _, err := calculateQueryDepth(query); err != nil {
			os.Exit(5) // it must be parsed, not refused
		}
		os.Exit(0)
	}

	for _, kind := range nestingKinds {
		t.Run(kind, func(t *testing.T) {
			cmd := exec.Command(os.Args[0], "-test.run=^TestQueryAtTheNestingBoundParses$")
			cmd.Env = append(os.Environ(), nestingBoundChildEnv+"="+kind)
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("a query at the bound did not parse within 16 MiB of stack (%v): %s", err, strings.SplitN(string(out), "\n", 2)[0])
			}
		})
	}
}

func TestQueryAboveTheNestingBoundIsRefused(t *testing.T) {
	for _, kind := range nestingKinds {
		query := nestedToTokens(kind, common.MaxNestingTokens+1)
		if _, err := calculateQueryDepth(query); err == nil || !strings.Contains(err.Error(), "braces and brackets") {
			t.Errorf("%s one above the bound: expected a refusal naming the limit, got %v", kind, err)
		}
	}
}

// The depth check refuses a query past the nesting bound with the bound's message, wherever it runs
// in the loop. A query that does not parse keeps its previous treatment: depth 0, let through.
func TestDepthRefusalOfTheNestingBound(t *testing.T) {
	above := shallowCompact(common.MaxNestingTokens + 1)

	if _, err := calculateQueryDepth(above); !errors.Is(err, common.ErrTooManyNestingTokens) {
		t.Errorf("past the bound, the depth computation must return the bound's error, got %v", err)
	}
	if refusal := depthRefusal(above, "S", 6); !strings.Contains(refusal, "braces and brackets and the max allowed is") {
		t.Errorf("past the bound, the depth check must refuse with the bound's message, got %q", refusal)
	}
	if refusal := depthRefusal(above, "S", common.MaxNestingTokens*10); refusal == "" {
		t.Error("past the bound, the depth check must refuse whatever max_query_depth is")
	}

	unparsable := "subscription S { a { b "
	if _, err := calculateQueryDepth(unparsable); err == nil || errors.Is(err, common.ErrTooManyNestingTokens) {
		t.Errorf("a syntax error must stay a parse error, got %v", err)
	}
	if refusal := depthRefusal(unparsable, "S", 6); refusal != "" {
		t.Errorf("a query that does not parse must be let through as before, got %q", refusal)
	}

	deep := "subscription S " + strings.Repeat("{a", 8) + strings.Repeat("}", 8)
	if refusal := depthRefusal(deep, "S", 6); !strings.Contains(refusal, "is not valid with depth 8 and the max allowed is 6") {
		t.Errorf("an ordinary deep query must keep the depth message, got %q", refusal)
	}
}
