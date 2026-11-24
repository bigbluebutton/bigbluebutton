package main

// What both children of a cluster share: the control socket to the primary (fd 3), the answers to
// its metrics and health requests, ready, and the telemetry tag.

import (
	"encoding/binary"
	"log/slog"
	"os"

	"bbb-whiteboard-server2/internal/cluster/control"
	"bbb-whiteboard-server2/internal/cluster/wire"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/telemetry"
)

// childControl opens the control socket inherited as fd 3; handle gets the messages that are not
// answers, on the link's reader goroutine (it must not block: the work goes to goroutines).
func childControl(maxFrame int, handle func(link *control.Link, m wire.Msg)) (*control.Link, error) {
	c, err := control.Inherited(control.ControlFD)
	if err != nil {
		return nil, err
	}
	var link *control.Link
	link = control.NewLink(c, maxFrame, func(m wire.Msg) { handle(link, m) })
	go func() { _ = link.Run() }()
	return link, nil
}

// replyMetrics answers a MetricsReq with this process's families (the scrape time gauges refreshed).
func replyMetrics(link *control.Link, m wire.Msg) {
	id, _, err := control.SplitID(m.Body)
	if err != nil {
		return
	}
	go link.Reply(control.Metrics, id, control.Page(metrics.Handler()))
}

// replyHealth answers a HealthReq with report().
func replyHealth(link *control.Link, m wire.Msg, report func() []byte) {
	id, _, err := control.SplitID(m.Body)
	if err != nil {
		return
	}
	go link.Reply(control.Health, id, report())
}

// sendReady tells the primary this child serves.
func sendReady(link *control.Link, log *slog.Logger) {
	if !link.Send(control.Ready, binary.BigEndian.AppendUint32(nil, uint32(os.Getpid()))) {
		log.Error("ready not sent, the control socket is gone")
	}
}

// tagTelemetry tags the summary line with the worker: `[p0/telemetry] summary`.
func tagTelemetry(worker string) { telemetry.Default.SetTag(worker + "/telemetry") }
