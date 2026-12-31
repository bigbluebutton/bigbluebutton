package streamingserver

import (
	"bytes"
	"encoding/json"
	"sync"
	"time"

	"bbb-graphql-middleware/config"
	"bbb-graphql-middleware/internal/common"
)

// Strokes that are still being drawn. akka-apps has checked who may draw them and what they hold;
// here they go to the connections that may see them, and the current state of each user's stroke
// is kept for those who subscribe while it is being drawn. The format is described in
// bigbluebutton-html5, whiteboard/live-strokes/stroke.js.

const (
	valuesPerPoint = 3
	// The client sends at least one message every 2 seconds while the pen is down.
	strokeLifetime = 6 * time.Second
)

type strokeSegment struct {
	Type   string    `json:"type"`
	Points []float64 `json:"points"`
}

type strokeMessage struct {
	Id       string          `json:"id"`
	Rev      int             `json:"rev"`
	Base     int             `json:"base"`
	From     []int           `json:"from,omitempty"`
	Segments []strokeSegment `json:"segments"`
	State    string          `json:"state,omitempty"`
	IsClosed bool            `json:"isClosed,omitempty"`
	Shape    map[string]any  `json:"shape,omitempty"`
}

type currentStroke struct {
	pageId                 string
	hiddenForLockedViewers bool
	updatedAt              time.Time
	stroke                 strokeMessage // complete: its base is 0
}

var (
	currentStrokes      = make(map[string]map[string]currentStroke) // meetingId -> userId
	currentStrokesMutex sync.RWMutex
)

// apply returns the stroke after a message, and false when the message builds on a state that is
// not known here.
func (s strokeMessage) apply(message strokeMessage) (strokeMessage, bool) {
	if message.Base == 0 {
		return message, true
	}
	if s.Id != message.Id || message.Base > s.Rev || len(message.From) != 2 {
		return s, false
	}

	segment, point := message.From[0], message.From[1]
	if segment < 0 || point < 0 || segment > len(s.Segments) {
		return s, false
	}
	segments := append([]strokeSegment{}, s.Segments[:segment]...)
	tail := message.Segments
	if point > 0 && len(tail) > 0 {
		if segment == len(s.Segments) || point*valuesPerPoint > len(s.Segments[segment].Points) {
			return s, false
		}
		points := append([]float64{}, s.Segments[segment].Points[:point*valuesPerPoint]...)
		segments = append(segments, strokeSegment{Type: tail[0].Type, Points: append(points, tail[0].Points...)})
		tail = tail[1:]
	}

	s.Rev = message.Rev
	s.IsClosed = message.IsClosed
	s.Segments = append(segments, tail...)
	return s, true
}

// RecordStrokes keeps the strokes being drawn up to date. Like RecordMeetingLocks, it must be
// called from the Redis read loop itself, not from a goroutine.
func RecordStrokes(messageName string, receivedMessage common.RedisMessage) {
	meetingId := receivedMessage.Core.Header.MeetingId
	userId := receivedMessage.Core.Header.UserId

	switch messageName {
	case "SendWhiteboardStrokeEvtMsg":
		recordStroke(meetingId, userId, receivedMessage.Core.Body)
	case "UserLeftMeetingEvtMsg":
		removeStroke(meetingId, userId)
	case "SetCurrentPageEvtMsg", "ModifyWhiteboardAccessEvtMsg", "LockSettingsInMeetingChangedEvtMsg":
		// Who may see or draw what has changed. The next message carries the new state.
		removeMeetingStrokes(meetingId)
	case "MeetingEndedEvtMsg":
		if endedMeetingId, ok := receivedMessage.Core.Body["meetingId"].(string); ok {
			removeMeetingStrokes(endedMeetingId)
		}
	}
}

func recordStroke(meetingId string, userId string, body map[string]any) {
	encoded, err := json.Marshal(body["stroke"])
	var message strokeMessage
	if err != nil || json.Unmarshal(encoded, &message) != nil || message.State != "" {
		removeStroke(meetingId, userId)
		return
	}

	currentStrokesMutex.Lock()
	defer currentStrokesMutex.Unlock()

	stroke, applied := currentStrokes[meetingId][userId].stroke.apply(message)
	if !applied {
		delete(currentStrokes[meetingId], userId)
		return
	}
	if currentStrokes[meetingId] == nil {
		currentStrokes[meetingId] = make(map[string]currentStroke)
	}
	pageId, _ := body["whiteboardId"].(string)
	currentStrokes[meetingId][userId] = currentStroke{
		pageId:                 pageId,
		hiddenForLockedViewers: strokeIsHiddenForLockedViewers(body),
		updatedAt:              time.Now(),
		stroke:                 stroke,
	}
}

func removeStroke(meetingId string, userId string) {
	currentStrokesMutex.Lock()
	defer currentStrokesMutex.Unlock()

	delete(currentStrokes[meetingId], userId)
}

func removeMeetingStrokes(meetingId string) {
	currentStrokesMutex.Lock()
	defer currentStrokesMutex.Unlock()

	delete(currentStrokes, meetingId)
}

// Hidden unless the event says otherwise.
func strokeIsHiddenForLockedViewers(eventBody map[string]any) bool {
	hidden, known := eventBody["hiddenForLockedViewers"].(bool)
	return !known || hidden
}

// strokeVisibleTo applies the "see other viewers' annotations" lock the way cursorVisibleTo
// applies the one for cursors.
func strokeVisibleTo(r streamingRecipient, meetingId string, authorId string, hiddenForLockedViewers bool) bool {
	return r.UserId != authorId && cursorVisibleTo(r, meetingId, hiddenForLockedViewers)
}

func strokeRow(pageId string, userId string, stroke any) map[string]any {
	return map[string]any{
		"pageId":     pageId,
		"userId":     userId,
		"stroke":     stroke,
		"__typename": "pres_live_stroke",
	}
}

func strokeFrame(queryId string, rows []any) []byte {
	frame, _ := json.Marshal(map[string]any{
		"id":   queryId,
		"type": "next",
		"payload": map[string]any{
			"data": map[string]any{
				"pres_live_stroke_stream": rows,
			},
		},
	})
	return frame
}

func HandleSendWhiteboardStrokeEvtMsg(receivedMessage common.RedisMessage, browserConnectionsMutex *sync.RWMutex, browserConnections map[string]*common.BrowserConnection) {
	meetingId := receivedMessage.Core.Header.MeetingId
	authorId := receivedMessage.Core.Header.UserId
	body := receivedMessage.Core.Body
	pageId, _ := body["whiteboardId"].(string)
	hidden := strokeIsHiddenForLockedViewers(body)
	frame := strokeFrame(QueryIdPlaceholder, []any{strokeRow(pageId, authorId, body["stroke"])})

	recipients := make([]*common.BrowserConnection, 0)
	browserConnectionsMutex.RLock()
	for _, bc := range browserConnections {
		if strokeVisibleTo(snapshotStreamingRecipient(bc), meetingId, authorId, hidden) {
			recipients = append(recipients, bc)
		}
	}
	browserConnectionsMutex.RUnlock()

	for _, bc := range recipients {
		bc.ActiveStreamingsMutex.RLock()
		queryIds := bc.ActiveStreamings[config.OpLiveStrokeStream]
		bc.ActiveStreamingsMutex.RUnlock()
		for _, queryId := range queryIds {
			bc.FromHasuraToBrowserChannel.TrySend(bytes.Replace(frame, QueryIdPlaceholderInBytes, []byte(queryId), 1))
		}
	}
}

// SendCurrentStrokes sends a new subscriber the strokes being drawn at the moment, and reports
// whether a frame was sent: see SendPreviousCursorPosition.
func SendCurrentStrokes(browserConnection *common.BrowserConnection, queryId string) bool {
	recipient := snapshotStreamingRecipient(browserConnection)
	if !recipient.inMeeting(recipient.MeetingId) {
		return false
	}

	rows := make([]any, 0)
	currentStrokesMutex.RLock()
	for userId, current := range currentStrokes[recipient.MeetingId] {
		if time.Since(current.updatedAt) < strokeLifetime &&
			strokeVisibleTo(recipient, recipient.MeetingId, userId, current.hiddenForLockedViewers) {
			rows = append(rows, strokeRow(current.pageId, userId, current.stroke))
		}
	}
	currentStrokesMutex.RUnlock()

	browserConnection.FromHasuraToBrowserChannel.SendWait(browserConnection.Context, strokeFrame(queryId, rows))
	return true
}
