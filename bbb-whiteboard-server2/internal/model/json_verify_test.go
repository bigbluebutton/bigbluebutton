package model_test

import "bbb-whiteboard-server2/internal/model"

// Every test of this package reads kept element texts with the check on: each read is compared with
// the reference writer and a difference panics.
func init() { model.VerifyJSON(true) }
