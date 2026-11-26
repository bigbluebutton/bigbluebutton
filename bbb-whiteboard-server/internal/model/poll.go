package model

import (
	"crypto/sha1"
	"encoding/base64"
	"math"
	"strings"
)

// Poll results on the board (DESIGN.md section 8): akka-apps sends the result and where it goes;
// the server turns it into native Excalidraw elements, one group: a white card, the question, and per
// answer its label, a bar and the vote count (poll.ts).

// PollAnswer is one answer of a published poll.
type PollAnswer struct {
	ID              int    `json:"id"`
	Key             string `json:"key"`
	NumVotes        int    `json:"numVotes"`
	IsCorrectAnswer bool   `json:"isCorrectAnswer"`
}

// PollResult is a published poll and the place and size its card takes.
type PollResult struct {
	PollID         string       `json:"pollId"`
	QuestionText   string       `json:"questionText"`
	QuestionType   string       `json:"questionType"`
	Answers        []PollAnswer `json:"answers"`
	NumRespondents int          `json:"numRespondents"`
	NumResponders  int          `json:"numResponders"`
	X              float64      `json:"x"`
	Y              float64      `json:"y"`
	Width          float64      `json:"width"`
	Height         float64      `json:"height"`
}

// PollKind is customData.bbb.kind of the elements of a poll result.
const PollKind = "poll-result"

// The layout numbers are variables, not constants: Go evaluates constant expressions exactly,
// JavaScript in float64, and the results must be the float64 ones. Products feeding a sum are
// converted explicitly so the compiler never fuses them into one rounding.
var (
	pollPadding      = 12.0
	pollQuestionFont = 20.0
	pollRowFont      = 18.0
	pollLineHeight   = 1.25
	pollCharWidth    = 0.55
	pollLabelShare   = 0.35
)

const (
	pollFontFamily = 6 // Nunito, Excalidraw's "Normal" font
	pollStroke     = "#1e1e1e"
	pollBar        = "#a5d8ff"
	pollBarCorrect = "#b2f2bb"
)

// PollElementID is the stable id of one part of a poll: re-publishing the same poll replaces its
// elements instead of adding more.
func PollElementID(pollID, part string) string {
	sum := sha1.Sum([]byte(pollID))
	hash := base64.RawURLEncoding.EncodeToString(sum[:])[:16]
	return "poll-" + hash + "-" + part
}

// textWidth is a rough width of a text at a font size; the editor measures the real one.
func textWidth(text string, fontSize float64) float64 {
	return math.Max(1, math.Ceil(float64(float64(utf16Len(text))*fontSize)*pollCharWidth))
}

// wrap wraps the question to the card width by character count, like akka's sizing of the shape.
func wrap(text string, maxChars float64) string {
	var lines []string
	line := ""
	for _, word := range strings.FieldsFunc(text, isJSSpace) {
		if line != "" && float64(utf16Len(line)+1+utf16Len(word)) > maxChars {
			lines = append(lines, line)
			line = word
		} else if line != "" {
			line = line + " " + word
		} else {
			line = word
		}
	}
	if line != "" {
		lines = append(lines, line)
	}
	return strings.Join(lines, "\n")
}

func pollBase(id, typ, role string, x, y, width, height float64) Element {
	return Element{
		"id":              id,
		"type":            typ,
		"pollRole":        role,
		"x":               num(x),
		"y":               num(y),
		"width":           num(width),
		"height":          num(height),
		"angle":           num(0),
		"strokeColor":     pollStroke,
		"backgroundColor": "transparent",
		"fillStyle":       "solid",
		"strokeWidth":     num(1),
		"strokeStyle":     "solid",
		"roughness":       num(0),
		"opacity":         num(100),
		"groupIds":        []any{},
		"frameId":         nil,
		"roundness":       nil,
		"seed":            num(1),
		"isDeleted":       false,
		"boundElements":   nil,
		"link":            nil,
		"locked":          false,
	}
}

func pollText(id string, x, y float64, value string, fontSize float64, alignRight bool) Element {
	lines := strings.Split(value, "\n")
	width := math.Inf(-1)
	for _, l := range lines {
		width = math.Max(width, textWidth(l, fontSize))
	}
	height := math.Ceil(float64(float64(len(lines))*fontSize) * pollLineHeight)
	left, align := x, "left"
	if alignRight {
		left, align = x-width, "right"
	}
	el := pollBase(id, "text", "part", left, y, width, height)
	el["text"] = value
	el["originalText"] = value
	el["fontSize"] = num(fontSize)
	el["fontFamily"] = num(pollFontFamily)
	el["textAlign"] = align
	el["verticalAlign"] = "top"
	el["containerId"] = nil
	el["autoResize"] = true
	el["lineHeight"] = num(pollLineHeight)
	return el
}

// jsRound is Math.round: the nearest integer, halves towards +Infinity.
func jsRound(x float64) float64 {
	f := math.Floor(x)
	if x-f >= 0.5 {
		f++
	}
	return f
}

// PollResultElements are the elements of one poll result, card first, in drawing order; votes are
// shown as "count (percent%)". pollRole says which element stands for the poll (the card); the board
// removes it before storing.
func PollResultElements(r PollResult) []Element {
	x, y, width := r.X, r.Y, r.Width
	group := PollElementID(r.PollID, "group")
	var out []Element

	question := ""
	if trimmed := strings.TrimFunc(r.QuestionText, isJSSpace); trimmed != "" {
		question = wrap(trimmed, math.Max(10, math.Floor((width-2*pollPadding)/float64(pollQuestionFont*pollCharWidth))))
	}
	questionHeight := 0.0
	if question != "" {
		questionHeight = math.Ceil(float64(float64(len(strings.Split(question, "\n")))*pollQuestionFont)*pollLineHeight) + pollPadding
	}
	rowHeight := math.Max(float64(pollRowFont*pollLineHeight)+8, 32)
	height := math.Max(r.Height, float64(pollPadding*2)+questionHeight+float64(rowHeight*float64(len(r.Answers))))

	card := pollBase(PollElementID(r.PollID, "card"), "rectangle", "card", x, y, width, height)
	card["backgroundColor"] = "#ffffff"
	card["strokeWidth"] = num(2)
	out = append(out, card)
	if question != "" {
		out = append(out, pollText(PollElementID(r.PollID, "question"), x+pollPadding, y+pollPadding, question, pollQuestionFont, false))
	}

	total := 0.0
	widest := 20.0
	for _, a := range r.Answers {
		total += float64(a.NumVotes)
		widest = math.Max(widest, textWidth(a.Key, pollRowFont))
	}
	labelWidth := math.Min(float64(width*pollLabelShare), widest+8)
	countWidth := textWidth("000 (100%)", pollRowFont)
	barLeft := x + pollPadding + labelWidth
	barMax := math.Max(1, width-2*pollPadding-labelWidth-countWidth-8)
	for i, answer := range r.Answers {
		top := y + pollPadding + questionHeight + float64(float64(i)*rowHeight)
		percent := 0.0
		if total > 0 {
			percent = jsRound(float64(float64(answer.NumVotes)/total) * 100)
		}
		out = append(out, pollText(PollElementID(r.PollID, "key-"+itoa(i)), x+pollPadding, top+4, answer.Key, pollRowFont, false))
		bar := pollBase(PollElementID(r.PollID, "bar-"+itoa(i)), "rectangle", "part", barLeft, top+4,
			math.Max(2, jsRound(float64(barMax*percent)/100)), rowHeight-12)
		if answer.IsCorrectAnswer {
			bar["backgroundColor"], bar["strokeColor"] = pollBarCorrect, "#2f9e44"
		} else {
			bar["backgroundColor"], bar["strokeColor"] = pollBar, "#1971c2"
		}
		out = append(out, bar)
		out = append(out, pollText(PollElementID(r.PollID, "count-"+itoa(i)), x+width-pollPadding, top+4,
			itoa(answer.NumVotes)+" ("+numberText(percent)+"%)", pollRowFont, true))
	}

	for _, el := range out {
		el["groupIds"] = []any{group}
	}
	return out
}

func itoa(i int) string { return numberText(float64(i)) }
