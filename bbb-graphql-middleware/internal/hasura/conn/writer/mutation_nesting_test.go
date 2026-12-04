package writer

import (
	"os"
	"os/exec"
	"runtime/debug"
	"strings"
	"testing"

	"bbb-graphql-middleware/internal/common"
)

// selectedOperationIsMutation is whether the operation the reader decides for a query is a
// mutation: the decision parses the query once, through common.ParseQuery.
func selectedOperationIsMutation(query string, operationName string) bool {
	return common.DecideOperation(query, operationName).Type == common.Mutation
}

// Deciding the operation parses the query to tell whether it is a mutation. Like the depth check,
// that parse must not be reached with an unbounded nesting. The child process turns the
// length limits off, so that the query reaches the parse, and lowers the stack limit to
// 16 MiB so the test stays small.
const mutationChildEnv = "MUTATION_NESTING_CHILD"

func TestMutationCheckDoesNotExhaustTheStack(t *testing.T) {
	if os.Getenv(mutationChildEnv) == "1" {
		setLimits(t, 0, 0)
		debug.SetMaxStack(16 << 20)
		query := "subscription S " + strings.Repeat("{a", 200_000) + strings.Repeat("}", 200_000)
		if selectedOperationIsMutation(query, "") {
			os.Exit(3)
		}
		os.Exit(0)
	}

	cmd := exec.Command(os.Args[0], "-test.run=^TestMutationCheckDoesNotExhaustTheStack$")
	cmd.Env = append(os.Environ(), mutationChildEnv+"=1")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("mutation check on a 200000-level query did not complete (%v): %s", err, strings.SplitN(string(out), "\n", 2)[0])
	}
}

func TestMutationCheckOfOrdinaryQueriesUnchanged(t *testing.T) {
	if !selectedOperationIsMutation(`mutation M { chatSendMessage(chatMessageInMarkdownFormat: "{") }`, "M") {
		t.Error("an ordinary mutation is no longer recognized")
	}
	if selectedOperationIsMutation(`subscription S { user { userId } }`, "S") {
		t.Error("an ordinary subscription is read as a mutation")
	}
}

// The same constructs, through the parse that tells whether an operation is a mutation.
const mutationTokensChildEnv = "MUTATION_NESTING_TOKENS_CHILD"

func TestMutationCheckNestingTokensDoNotExhaustTheStack(t *testing.T) {
	queries := nestingTokenQueries()
	if name := os.Getenv(mutationTokensChildEnv); name != "" {
		setLimits(t, 0, 0)
		debug.SetMaxStack(16 << 20)
		if selectedOperationIsMutation(queries[name], "") {
			os.Exit(3)
		}
		os.Exit(0)
	}

	for name := range queries {
		t.Run(name, func(t *testing.T) {
			cmd := exec.Command(os.Args[0], "-test.run=^TestMutationCheckNestingTokensDoNotExhaustTheStack$")
			cmd.Env = append(os.Environ(), mutationTokensChildEnv+"="+name)
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("mutation check did not complete (%v): %s", err, strings.SplitN(string(out), "\n", 2)[0])
			}
		})
	}
}

// With the length and depth checks off and variables present, a document above the nesting bound is
// refused, with the message naming the limit.
func TestLoopRefusesAboveTheNestingBoundWithVariables(t *testing.T) {
	setLimits(t, 0, 0)
	l := startWriterLoop(t)

	forwarded, refusal := l.send(t, loopSubscribe("q1", shallowWithTokens(5001), map[string]any{"x": 1}))
	if forwarded != "" || !strings.Contains(refusal, "braces and brackets") {
		t.Fatalf("expected a refusal naming the nesting limit, got forwarded=%t refusal=%q", forwarded != "", refusal)
	}
}
