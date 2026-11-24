package store

import (
	"encoding/json"
	"math"
	"strconv"

	"bbb-whiteboard-server2/internal/model"
)

// RowOf is the row of a stored element: version, versionNonce and isDeleted read from the element
// as the Node store passes them to pg (a JavaScript number to an integer column; isDeleted true only
// for true). The JSON is the text the board kept with the version (shared, read-only).
func RowOf(s model.Stored) Row {
	id, _ := s.Element["id"].(string)
	deleted, _ := s.Element["isDeleted"].(bool)
	return Row{
		ElementID:    id,
		PageID:       s.PageID,
		Seq:          s.Seq,
		Version:      integer(s.Element["version"]),
		VersionNonce: integer(s.Element["versionNonce"]),
		IsDeleted:    deleted,
		CreatedBy:    s.CreatedBy,
		UpdatedBy:    s.UpdatedBy,
		JSON:         s.JSON(),
	}
}

// integer is a JavaScript number as pg writes it to an integer column. The merge makes both
// columns integers; anything else is 0 (Node would fail the whole flush on it, forever).
func integer(v any) int64 {
	var f float64
	switch n := v.(type) {
	case json.Number:
		parsed, err := strconv.ParseFloat(string(n), 64)
		if err != nil {
			return 0
		}
		f = parsed
	case float64:
		f = n
	case int64:
		return n
	case int:
		return int64(n)
	default:
		return 0
	}
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0
	}
	return int64(math.Trunc(f))
}
