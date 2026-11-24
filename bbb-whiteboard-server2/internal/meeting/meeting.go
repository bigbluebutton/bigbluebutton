// Package meeting is one actor per meeting (spec B 4.1; src/meetings.ts, src/batch.ts and the board
// half of src/ws/connection.ts): the board, the access mirror, the subscriptions, the ordered release
// of acks and elements after their COMMIT, the akka events, the poll drawing and page residency.
//
// Concurrency: each meeting is one goroutine that owns its board, access, subscriptions, sentSeq
// and persisted seq; nothing of it is locked. Everything reaches it through its mailbox (bounded,
// Options.MailboxSize): client messages (Session.Post), akka events (Registry.Route), the answers of
// its helper goroutines (snapshot requests, page loads, row recalls, the end of a meeting). Two
// wake-ups bypass the mailbox so they can never be lost or block their sender: the flusher's
// Persisted (a coalesced signal: the actor reads the tracker's seq when it wakes) and Session.Leave.
// The actor never blocks on I/O or on a socket: it writes to a Peer only with non-blocking calls.
// The registry's own map (meeting id to actor) has a mutex; no board does.
//
// Release order (B2B3-SPEC 2 item 2, src/batch.ts): every merge that wrote rows is queued for the
// store and kept in the actor's release queue under its seq; so is every ack that must not overtake
// elements (a duplicate answered from memory, a commit whose changes were all rejected: both at their
// ack seq). When Persisted reaches a seq, everything queued at or below it is one batch, sent as
// Batcher.flush sends a flush: per page, the readers that wrote nothing get one shared
// {"t":"elements","pageId","seq","by","elements"} frame (filtered per reader under
// hideViewersAnnotation); each author gets the others' elements and its own ack (and the elements an
// index repair changed beside its own) interleaved in seq order; then the late acks. sentSeq rises
// to the batch's highest seq, and each commit of the batch is published as
// WhiteboardElementsCommittedEvtMsg in seq order (events.publishCommits). Nothing is sent or
// published before its COMMIT. Refusal acks (too many changes, rate limited) go out at once at
// sentSeq, which never announces an element not yet sent.
package meeting

import (
	"context"
	"errors"
	"log/slog"
	"strconv"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/protocol"
	"bbb-whiteboard-server2/internal/store"
)

// Close codes (CLOSE of src/meetings.ts).
const (
	CloseUnauthorized       = 4001
	CloseUserLeft           = 4002
	CloseMeetingEnded       = 4003
	CloseWrongEngine        = 4004
	CloseProtocol           = 4005
	CloseUnavailable        = 4006
	CloseIdle               = 4007
	CloseTooManyConnections = 4008
	CloseSlowConsumer       = 4009
	CloseRestart            = 1012
	CloseBusy               = 1013
)

// Load error codes (LoadError.code of meetings.ts, the keys of CLOSE).
const (
	CodeUnavailable   = "unavailable"
	CodeWrongEngine   = "wrongEngine"
	CodeMeetingEnded  = "meetingEnded"
	CodeStorageFailed = "storage-unavailable"
)

// LoadError is a meeting that cannot be opened: the socket gets {t:"error",code,message} and is
// closed with CloseCode (attach() of connection.ts). Code is CodeUnavailable (snapshot timeout,
// a Postgres error), CodeWrongEngine or CodeMeetingEnded.
type LoadError struct {
	Code      string
	Message   string
	CloseCode int
}

func (e *LoadError) Error() string { return e.Code + ": " + e.Message }

// ErrClosed: the session left, or the meeting ended or is shutting down.
var ErrClosed = errors.New("meeting: closed")

// Identity is who a socket is, from the six headers of nginx's auth_request (Identity of
// connection.ts).
type Identity struct {
	MeetingID    string
	UserID       string
	UserName     string
	IsModerator  bool
	IsPresenter  bool
	SessionToken string
}

// Outbound is one item of a connection's reliable lane: a ready frame (Frame) or a page answer
// (Page), never both. Items leave in the order they were sent.
type Outbound struct {
	Frame []byte
	Page  *PageAnswer
}

// Peer is one connected socket as the actor sees it (Peer of meetings.ts), implemented by the
// gateway's connection. Every method is non-blocking and safe for concurrent use.
type Peer interface {
	UserID() string
	// Send appends to the reliable lane; false when the connection is closed (nothing queued, and a
	// page answer's Done is not called). The lane has no item cap below the gateway's hard bound: the
	// slow consumer rule is the caller's (QueuedBytes over limits.maxBufferedBytes before an elements
	// frame closes it with 4009, as broadcast and the batcher do).
	Send(item Outbound) bool
	// SendPreview queues a previews frame on the lane; every accepted frame is written, in the order
	// of the Send and SendPreview calls (ws sends each one in send order). False when skipped:
	// closed, or QueuedBytes over limits.previewMaxBufferedBytes (skipsPreviews).
	SendPreview(frame []byte) bool
	// QueuedBytes is what the lane and the previews hold, not yet written (bufferedAmount); a page
	// answer counts its EstimatedBytes until it is written.
	QueuedBytes() int64
	// Close closes with code and reason, once (a second call is ignored).
	Close(code int, reason string)
}

// Store is what the actors need of persistence (store.Store in production, a fake in tests). The
// load and read methods block and are called on helper goroutines; Write, Overloaded, SetPersisted,
// PersistedSeq and Forget are called on the actor and never block.
type Store interface {
	EnsureMeeting(ctx context.Context, meetingID string) error
	LoadMeeting(ctx context.Context, meetingID string) ([]model.Stored, int64, error)
	LoadShell(ctx context.Context, meetingID string) (model.Shell, error)
	LoadPage(ctx context.Context, meetingID, pageID string, horizon time.Duration) (model.PageLoad, error)
	LoadElements(ctx context.Context, meetingID string, ids []string) ([]model.Stored, error)
	MarkEnded(ctx context.Context, meetingID string) error
	Write(w store.PendingWrite) error
	Overloaded() bool
	SetPersisted(meetingID string, seq int64)
	PersistedSeq(meetingID string) (int64, bool)
	WhenPersisted(ctx context.Context, meetingID string, seq int64) error
	Forget(meetingID string)
}

// Snapshots is the access snapshot source (akka.Snapshotter in production).
type Snapshots interface {
	Request(ctx context.Context, meetingID string, fresh bool) (akka.Snapshot, error)
}

// Options are the settings the actors use.
type Options struct {
	Limits              model.Limits
	MaxChangesPerCommit int
	PageChunkSize       int
	// MaxBufferedBytes: a peer with more queued is closed with 4009 instead of getting elements.
	MaxBufferedBytes int64
	// BatchElements: the v1 fan-out of src/batch.ts (true, the default) or one send per commit.
	BatchElements bool
	// PreviewBatch: previews of a page go out at most this often; 0 relays each at once.
	PreviewBatch   time.Duration
	PublishCommits bool
	// SnapshotTimeout bounds the load's snapshot request (server.snapshotTimeoutMs).
	SnapshotTimeout time.Duration

	MemoryEnabled          bool
	PageIdle               time.Duration
	MaxResidentElements    int
	TombstoneHorizon       time.Duration
	TombstoneHorizonFactor int
	SnapshotEntries        int

	// MailboxSize is the capacity of each actor's mailbox (4096).
	MailboxSize int
	// AkkaBacklog is how many akka events wait, per meeting, while its mailbox is full, before Route
	// drops new ones (MailboxSize when 0). Route itself never waits.
	AkkaBacklog int
	// EndedMemory is how many ended meeting ids are remembered (10000).
	EndedMemory int
	// LoadTimeout bounds each read of the store (the meeting's load, a page, recalled rows), so a
	// connection that hangs fails like any read (4006) instead of holding the socket forever (30 s,
	// the flusher's store.FlushTimeout).
	LoadTimeout time.Duration

	// Protocol is the output protocol (B4): the tick, the streams, the tiers, shared compression.
	Protocol ProtocolOptions
}

func minutes(m float64) time.Duration { return time.Duration(m * float64(time.Minute)) }

// OptionsFrom reads the settings; MailboxSize 4096, AkkaBacklog 4096, EndedMemory 10000, LoadTimeout
// 30 s.
func OptionsFrom(c *config.Config) Options {
	protocol, _ := ProtocolOptionsFrom(c)
	return Options{
		Limits:                 model.Limits{MaxElementsPerPage: c.Limits.MaxElementsPerPage, MaxElementBytes: c.Limits.MaxElementBytes},
		MaxChangesPerCommit:    c.Limits.MaxChangesPerCommit,
		PageChunkSize:          c.Limits.PageChunkSize,
		MaxBufferedBytes:       int64(c.Limits.MaxBufferedBytes),
		BatchElements:          c.Broadcast.BatchElements,
		PreviewBatch:           time.Duration(c.Broadcast.PreviewBatchMs) * time.Millisecond,
		PublishCommits:         c.Events.PublishCommits,
		SnapshotTimeout:        time.Duration(c.Server.SnapshotTimeoutMs) * time.Millisecond,
		MemoryEnabled:          c.Memory.Enabled,
		PageIdle:               minutes(c.Memory.PageIdleMinutes),
		MaxResidentElements:    c.Memory.MaxResidentElements,
		TombstoneHorizon:       minutes(c.Memory.TombstoneHorizonMinutes),
		TombstoneHorizonFactor: c.Memory.TombstoneHorizonFactor,
		SnapshotEntries:        c.Memory.SnapshotEntries,
		MailboxSize:            4096,
		AkkaBacklog:            4096,
		EndedMemory:            10000,
		LoadTimeout:            store.FlushTimeout,
		Protocol:               protocol,
	}
}

// Deps are the actors' collaborators.
type Deps struct {
	Store     Store
	Snapshots Snapshots
	Publisher akka.Publisher
	Clock     clock.Clock
	// Nonce gives versionNonces (nil: random, as the board's default).
	Nonce func() int64
	Log   *slog.Logger
}

// Inbound is one client message for the actor, decoded and checked by the reader: hello (decoded
// without error), subscribe, commit and clearPage. RateLimited: the reader's token bucket refused it
// (the actor answers the refusal ack at sentSeq).
//
// Reply (added for the gateway) is an answer of the connection itself (an error frame) that must
// leave in message order, behind what the actor answers to the earlier messages of the session; with
// CloseCode the socket is closed after it (hello with a wrong protocol: 4005). Msg is ignored then.
type Inbound struct {
	Msg         protocol.ClientMessage
	RateLimited bool

	Reply       []byte
	CloseCode   int
	CloseReason string

	// Preview is the element JSON of a preview (Msg.T "preview", within maxElementBytes) that
	// follows a subscribe the published view does not show yet. It goes through the mailbox so that
	// it is handled after that subscribe (connection.ts handles a socket's messages in order); the
	// actor relays it when the peer is subscribed to the page and may write.
	Preview []byte

	// Caps is set on a hello by the gateway: what the socket was granted (nil: nothing negotiated).
	Caps *Caps

	// stamp is set by Session.Post: the message's place among the previews of the meeting.
	stamp uint64
	// received is when Session.Post took it.
	received time.Time
	// posted is the wall time of Session.Post (wb_stage_seconds{stage="actor_queue_wait"}).
	posted time.Time
}

// ApplySnapshot is applySnapshot of meetings.ts: every user of the snapshot replaces its record,
// then hideViewersAnnotation and multiUserWhiteboardEnabled.
func ApplySnapshot(access *model.Access, s akka.Snapshot) {
	for _, u := range s.Users {
		role, presenter, write, locked := u.Role, u.Presenter, u.WhiteboardWriteAccess, u.Locked
		// Update over a fresh record replaces every field (access.users.set of Node).
		access.Update(u.UserID, model.UserAccessChange{Role: &role, Presenter: &presenter, WriteAccess: &write, Locked: &locked})
	}
	access.HideViewersAnnotation = s.HideViewersAnnotation
	access.MultiUserWhiteboardEnabled = s.MultiUserWhiteboardEnabled
}

func appendBool(b []byte, v bool) []byte {
	if v {
		return append(b, "true"...)
	}
	return append(b, "false"...)
}

func appendPermissions(b []byte, p model.Permissions) []byte {
	b = append(b, `"canWrite":`...)
	b = appendBool(b, p.CanWrite)
	b = append(b, `,"canEditOthers":`...)
	b = appendBool(b, p.CanEditOthers)
	b = append(b, `,"hideOthers":`...)
	return appendBool(b, p.HideOthers)
}

// EncodeWelcome is the v1 welcome: {"t":"welcome","userId":U,"seq":S,"permissions":{"canWrite",
// "canEditOthers","hideOthers"}}.
func EncodeWelcome(userID string, seq int64, p model.Permissions) []byte {
	b := append(make([]byte, 0, 128), `{"t":"welcome","userId":`...)
	b = model.AppendJSON(b, userID)
	b = append(b, `,"seq":`...)
	b = strconv.AppendInt(b, seq, 10)
	b = append(b, `,"permissions":{`...)
	b = appendPermissions(b, p)
	return append(b, '}', '}')
}

// EncodeAck is JSON.stringify({t:'ack', ...ack}): {"t":"ack","txId","results":[{"id","status",
// "reason"?,"element"?}],"seq"}, absent fields omitted, elements as model.AppendJSON writes them (the
// texts the board kept with the versions).
func EncodeAck(ack model.CommitAck) []byte {
	size := 64 + 128*len(ack.Results)
	for _, r := range ack.Results {
		if r.Element != nil {
			size += len(r.JSON())
		}
	}
	b := append(make([]byte, 0, size), `{"t":"ack","txId":`...)
	b = model.AppendJSON(b, ack.TxID)
	b = append(b, `,"results":[`...)
	for i, r := range ack.Results {
		if i > 0 {
			b = append(b, ',')
		}
		b = append(b, `{"id":`...)
		b = model.AppendJSON(b, r.ID)
		b = append(b, `,"status":`...)
		b = model.AppendJSON(b, r.Status)
		if r.Reason != "" {
			b = append(b, `,"reason":`...)
			b = model.AppendJSON(b, r.Reason)
		}
		if r.Element != nil {
			b = append(b, `,"element":`...)
			b = append(b, r.JSON()...)
		}
		b = append(b, '}')
	}
	b = append(b, `],"seq":`...)
	b = strconv.AppendInt(b, ack.Seq, 10)
	return append(b, '}')
}

// EncodeRefusal is the ack of a refused commit: every change rejected with reason, ids by
// protocol.ChangeIDText, at seq.
func EncodeRefusal(txID string, changes []model.Change, reason string, seq int64) []byte {
	b := append(make([]byte, 0, 64+64*len(changes)), `{"t":"ack","txId":`...)
	b = model.AppendJSON(b, txID)
	b = append(b, `,"seq":`...)
	b = strconv.AppendInt(b, seq, 10)
	b = append(b, `,"results":[`...)
	for i, c := range changes {
		if i > 0 {
			b = append(b, ',')
		}
		b = append(b, `{"id":`...)
		b = model.AppendJSON(b, protocol.ChangeIDText(c))
		b = append(b, `,"status":"rejected","reason":`...)
		b = model.AppendJSON(b, reason)
		b = append(b, '}')
	}
	return append(b, ']', '}')
}

// EncodeError is {"t":"error","code","message"}.
func EncodeError(code, message string) []byte {
	b := append(make([]byte, 0, 48+len(message)), `{"t":"error","code":`...)
	b = model.AppendJSON(b, code)
	b = append(b, `,"message":`...)
	b = model.AppendJSON(b, message)
	return append(b, '}')
}

// EncodePermissions is {"t":"permissions","canWrite","canEditOthers","hideOthers"}.
func EncodePermissions(p model.Permissions) []byte {
	b := append(make([]byte, 0, 96), `{"t":"permissions",`...)
	b = appendPermissions(b, p)
	return append(b, '}')
}
