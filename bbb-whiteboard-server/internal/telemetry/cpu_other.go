//go:build !unix

package telemetry

// processCPUSeconds has no reading off unix (the server runs on Linux); cpuUtil stays 0 there.
func processCPUSeconds() float64 { return 0 }
