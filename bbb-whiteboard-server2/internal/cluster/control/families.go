package control

import (
	"bytes"
	"errors"
	"io"
	"net/http"

	dto "github.com/prometheus/client_model/go"
	"github.com/prometheus/common/expfmt"
)

// The metrics of a child cross the control socket as the Prometheus delimited protobuf format.
var delimited = expfmt.NewFormat(expfmt.TypeProtoDelim)

// Page is what the metrics page h answers in the delimited protobuf format: the families of the
// registry, gathered as a scrape gathers them (metrics.Handler refreshes its scrape time gauges
// first).
func Page(h http.Handler) []byte {
	r, _ := http.NewRequest(http.MethodGet, "/metrics", nil)
	r.Header.Set("Accept", string(delimited))
	w := &pageWriter{header: http.Header{}}
	h.ServeHTTP(w, r)
	return w.body.Bytes()
}

// pageWriter is an http.ResponseWriter into memory.
type pageWriter struct {
	header http.Header
	body   bytes.Buffer
}

func (w *pageWriter) Header() http.Header         { return w.header }
func (w *pageWriter) WriteHeader(int)             {}
func (w *pageWriter) Write(p []byte) (int, error) { return w.body.Write(p) }

// DecodeFamilies reads the families of a Metrics answer.
func DecodeFamilies(b []byte) ([]*dto.MetricFamily, error) {
	dec := expfmt.NewDecoder(bytes.NewReader(b), delimited)
	var out []*dto.MetricFamily
	for {
		mf := &dto.MetricFamily{}
		if err := dec.Decode(mf); err != nil {
			if errors.Is(err, io.EOF) {
				return out, nil
			}
			return out, err
		}
		out = append(out, mf)
	}
}

// EncodeFamilies is the delimited protobuf of families.
func EncodeFamilies(families []*dto.MetricFamily) ([]byte, error) {
	var b bytes.Buffer
	enc := expfmt.NewEncoder(&b, delimited)
	for _, mf := range families {
		if err := enc.Encode(mf); err != nil {
			return nil, err
		}
	}
	return b.Bytes(), nil
}
