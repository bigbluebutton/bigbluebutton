// Package systemtest holds the full-stack integration tests of the Go whiteboard server (build tag
// integration): the real config, store, akka, meetings and gateway wired as the main command wires
// them, against the environment's Postgres (WB_TEST_PG_URL, database bbb_whiteboard_go_test) and
// Redis (WB_TEST_REDIS_ADDR, channels wbtest-<random>).
package systemtest
