//go:build unix

package telemetry

import "syscall"

// processCPUSeconds is the user and system CPU time of the process (getrusage), what Node's
// process.cpuUsage reads.
func processCPUSeconds() float64 {
	var ru syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &ru); err != nil {
		return 0
	}
	return float64(ru.Utime.Sec+ru.Stime.Sec) + float64(ru.Utime.Usec+ru.Stime.Usec)/1e6
}
