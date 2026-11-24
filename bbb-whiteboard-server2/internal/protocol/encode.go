package protocol

import (
	"bytes"
	"encoding/json"
	"math"

	"bbb-whiteboard-server2/internal/model"
)

// EncodePong is the answer of onClientPing in connection.ts, JSON.stringify({t:'pong',id,ts}) of a
// decoded ping: a number id and ts are written as the JavaScript number they parsed to (a number
// out of range is Infinity, written null), not as the text the client sent.
func EncodePong(m ClientMessage) []byte {
	b := append(make([]byte, 0, 48), `{"t":"pong","id":`...)
	switch id := m.PingID.(type) {
	case string:
		b = model.AppendJSON(b, id)
	case json.Number:
		b = appendNumber(b, id)
	default:
		b = append(b, "null"...)
	}
	b = append(b, `,"ts":`...)
	b = appendNumber(b, m.TS)
	return append(b, '}')
}

// appendNumber writes a JSON number text as JSON.stringify writes the double it parses to.
func appendNumber(b []byte, n json.Number) []byte {
	f := toFloat(n)
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return append(b, "null"...)
	}
	return append(b, numberText(f)...)
}

// EncodeClientMessage writes a decoded message back as client JSON that decodes to the same message
// (a client of the protocol, tests and load harnesses).
func EncodeClientMessage(m ClientMessage) []byte {
	out := map[string]any{"t": m.T}
	switch m.T {
	case "hello":
		out["protocol"] = protocolVersion
		out["clientId"] = m.ClientID
		if m.HasFeatures {
			features := m.Features
			if features == nil {
				features = []string{}
			}
			out["features"] = features
		}
	case "subscribe":
		out["pageId"] = m.PageID
		if m.HasSinceSeq {
			out["sinceSeq"] = m.SinceSeq
		}
	case "commit":
		out["txId"] = m.TxID
		out["pageId"] = m.PageID
		changes := make([]any, len(m.Changes))
		for i, c := range m.Changes {
			if c.Raw != nil {
				changes[i] = c.Raw
			}
		}
		out["changes"] = changes
	case "clearPage":
		out["txId"] = m.TxID
		out["pageId"] = m.PageID
	case "preview":
		out["pageId"] = m.PageID
		switch m.Form {
		case "element":
			out["element"] = m.Element
		case "delta":
			pts := m.Pts
			if pts == nil {
				pts = []int64{}
			}
			out["id"], out["from"], out["pts"] = m.ID, m.From, pts
		case "set":
			set := m.Set
			if set == nil {
				set = map[string]any{}
			}
			out["id"], out["set"] = m.ID, set
		case "end":
			out["id"], out["end"] = m.ID, true
		}
	case "previewResync":
		out["pageId"], out["s"] = m.PageID, m.S
	case "view":
		out["pageId"], out["visible"] = m.PageID, m.Visible
	case "unsubscribe":
		out["pageId"] = m.PageID
	case "ping":
		out["id"], out["ts"] = m.PingID, m.TS
	case "stats":
		if s := m.Stats; s != nil {
			out["apply"] = histograms(s.Apply)
			if s.Delivery != nil {
				out["delivery"] = histograms(s.Delivery)
			}
			if s.RTT != nil {
				out["rtt"] = histogramJSON(*s.RTT)
			}
			out["longtasks"], out["reconnects"] = s.Longtasks, s.Reconnects
			out["previews"] = map[string]any{"applied": s.Previews.Applied, "dropped": s.Previews.Dropped}
		}
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(out); err != nil {
		// Only values the decoder did not produce can fail (a NaN sum, a channel in a change).
		return nil
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte{'\n'})
}

func histograms(parts map[string]HistogramCounts) map[string]any {
	out := make(map[string]any, len(parts))
	for part, h := range parts {
		out[part] = histogramJSON(h)
	}
	return out
}

func histogramJSON(h HistogramCounts) map[string]any {
	counts := h.Counts
	if counts == nil {
		counts = []int64{}
	}
	return map[string]any{"counts": counts, "sum": h.Sum}
}
