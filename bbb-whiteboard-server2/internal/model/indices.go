package model

import (
	"sort"
	"strings"

	"bbb-whiteboard-server2/internal/fracdex"
)

// IndexedItem is one element of a page as the index repair sees it; Index is any JSON value.
type IndexedItem struct {
	ID    string
	Index any
}

// smallestInt is the integer part the library generates (before "A" + 25 zeros + "1") and then
// refuses as an end.
var smallestInt = "A" + strings.Repeat("0", 26)

// IsValidKey says whether v is a fractional index the library accepts (an empty or malformed key is
// not): a non-empty string for which generateKeyBetween(v, null) does not throw.
func IsValidKey(v any) bool {
	key, ok := v.(string)
	if !ok || key == "" {
		return false
	}
	_, err := fracdex.KeyBetween(key, "", true, false)
	return err == nil
}

// RepairIndices finds the elements of one page whose index is missing, invalid, or not strictly
// greater than the one before it in Excalidraw's order (by index, then id, in UTF-16 order), and gives
// each a new index between its neighbours (indices.ts repairIndices). The repairs come in the order
// the repair visits them; an id given twice keeps its first place with its last key, as a JavaScript
// Map does.
//
// One difference from the Node repair, on purpose: below "A" + 25 zeros + "1" the library gives the
// smallest integer, which it then refuses as an end. With one element to place there the Node repair
// returns that key and so does this one. With more, the Node repair throws on the next one (and the
// commit with it); this one gives every element a valid key instead, the first the smallest integer
// with the fraction "V".
func RepairIndices(items []IndexedItem) [][2]string {
	type entry struct {
		id    string
		key   string
		valid bool
	}
	ordered := make([]entry, len(items))
	for i, item := range items {
		key, _ := item.Index.(string)
		ordered[i] = entry{id: item.ID, key: key, valid: IsValidKey(item.Index)}
		if !ordered[i].valid {
			ordered[i].key = ""
		}
	}
	// No key sorts first, as the empty string.
	sort.SliceStable(ordered, func(i, j int) bool {
		if c := compareJS(ordered[i].key, ordered[j].key); c != 0 {
			return c < 0
		}
		return compareJS(ordered[i].id, ordered[j].id) < 0
	})

	at := func(i int) (string, string, bool) { return ordered[i].id, ordered[i].key, ordered[i].valid }
	repairs, ok := repairOrdered(len(ordered), at, false)
	if !ok {
		// The Node repair throws: walk again without giving the smallest integer. If it still throws (a
		// key outside ASCII the library builds and then refuses), nothing is repaired, as in Node.
		repairs, _ = repairOrdered(len(ordered), at, true)
	}
	return repairs
}

// repairOrdered is the walk of the repair over the sorted items. ok false is where the Node repair
// throws: a key to place above the smallest integer it gave the item before. With avoidSmallest the
// smallest integer is never given (see RepairIndices), so the walk always completes.
func repairOrdered(n int, at func(int) (id, key string, valid bool), avoidSmallest bool) ([][2]string, bool) {
	var repairs [][2]string
	place := map[string]int{}
	previous, hasPrevious := "", false
	for i := 0; i < n; i++ {
		id, current, valid := at(i)
		if valid && (!hasPrevious || compareJS(current, previous) > 0) {
			previous, hasPrevious = current, true
			continue
		}
		// The next valid index above previous, if any, bounds the new key.
		next, hasNext := "", false
		for j := i + 1; j < n; j++ {
			_, candidate, ok := at(j)
			if ok && (!hasPrevious || compareJS(candidate, previous) > 0) {
				next, hasNext = candidate, true
				break
			}
		}
		key, err := fracdex.KeyBetween(previous, next, hasPrevious, hasNext)
		if err != nil {
			// The Node repair throws here. With base-62 keys only the smallest integer as previous
			// does that; a key built from characters outside ASCII can also be one the library refuses.
			return nil, false
		}
		if avoidSmallest && key == smallestInt {
			// next is "A" + 25 zeros + "1", the only end below which the library gives it.
			key = smallestInt + "V"
		}
		if j, seen := place[id]; seen {
			repairs[j][1] = key
		} else {
			place[id] = len(repairs)
			repairs = append(repairs, [2]string{id, key})
		}
		previous, hasPrevious = key, true
	}
	return repairs, true
}
