package primary

import (
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"strconv"
	"sync"
	"syscall"

	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/control"
	"bbb-whiteboard-server2/internal/cluster/wire"
)

// ExecOptions is how ExecStarter starts the children.
type ExecOptions struct {
	// Path is the binary (os.Executable: every child is this same binary with its role in the
	// environment).
	Path      string
	SocketDir string
	// PassConns: listenMode cluster, every edge gets the socket of the passed connections as fd 4.
	PassConns     bool
	MaxFrameBytes int
}

// ExecStarter starts each child as Path with BBB_WB2_ROLE, BBB_WB2_INDEX and BBB_WB2_SOCKET_DIR, its
// control socket as fd 3 (and fd 4 for an edge with PassConns), stdout and stderr shared.
func ExecStarter(o ExecOptions) Starter {
	return func(spec Spec, recv func(wire.Msg)) (Child, error) {
		ctlParent, ctlChild, err := control.Pair()
		if err != nil {
			return nil, err
		}
		files := []*os.File{ctlChild}
		var connsParent net.Conn
		if o.PassConns && spec.Role == cluster.RoleEdge {
			var connsChild *os.File
			connsParent, connsChild, err = control.Pair()
			if err != nil {
				_ = ctlParent.Close()
				_ = ctlChild.Close()
				return nil, err
			}
			files = append(files, connsChild)
		}
		closeChildEnds := func() {
			for _, f := range files {
				_ = f.Close()
			}
		}
		cmd := exec.Command(o.Path)
		cmd.Env = append(os.Environ(),
			cluster.EnvRole+"="+string(spec.Role),
			cluster.EnvIndex+"="+strconv.Itoa(spec.Index),
			cluster.EnvSocketDir+"="+o.SocketDir,
		)
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		cmd.ExtraFiles = files
		if err := cmd.Start(); err != nil {
			closeChildEnds()
			_ = ctlParent.Close()
			if connsParent != nil {
				_ = connsParent.Close()
			}
			return nil, err
		}
		closeChildEnds()
		c := &execChild{cmd: cmd, exited: make(chan struct{})}
		if connsParent != nil {
			c.conns = connsParent.(*net.UnixConn)
		}
		c.link = control.NewLink(ctlParent, o.MaxFrameBytes, recv)
		go func() { _ = c.link.Run() }()
		go func() {
			_ = cmd.Wait()
			_ = c.link.Close()
			if c.conns != nil {
				_ = c.conns.Close()
			}
			close(c.exited)
		}()
		return c, nil
	}
}

type execChild struct {
	cmd    *exec.Cmd
	link   *control.Link
	connMu sync.Mutex
	conns  *net.UnixConn
	exited chan struct{}
}

func (c *execChild) Pid() int { return c.cmd.Process.Pid }

func (c *execChild) Send(t wire.Type, body []byte) bool { return c.link.Send(t, body) }

func (c *execChild) Request(ctx context.Context, t wire.Type, body []byte) ([]byte, error) {
	return c.link.Request(ctx, t, body)
}

var errNoConns = errors.New("this child has no socket for passed connections")

func (c *execChild) PassConn(conn syscall.Conn) error {
	if c.conns == nil {
		return errNoConns
	}
	// One sender at a time: a byte and its descriptor must not interleave with another's.
	c.connMu.Lock()
	defer c.connMu.Unlock()
	return control.PassConn(c.conns, conn)
}

func (c *execChild) Exited() <-chan struct{} { return c.exited }

func (c *execChild) Kill() { _ = c.cmd.Process.Kill() }
