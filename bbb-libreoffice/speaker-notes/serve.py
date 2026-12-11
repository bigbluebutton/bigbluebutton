"""Convert a presentation sent by bbb-web over the private Unix socket."""

from http.server import BaseHTTPRequestHandler
from pathlib import Path
from socketserver import ThreadingMixIn, UnixStreamServer
from threading import BoundedSemaphore
import shutil
import subprocess
import tarfile
import tempfile


SOCKET = Path("/run/speaker-notes/conversion.sock")
CONVERTER = Path(__file__).with_name("convert-with-speaker-notes.sh")
CONVERSIONS = BoundedSemaphore(4)


class ConversionHandler(BaseHTTPRequestHandler):
    # HTTP logging expects address tuples, while Unix sockets have no client IP.
    def address_string(self):
        return "bbb-web"

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            budget = int(self.headers.get("Conversion-Timeout", "0"))
            notes_deadline = int(self.headers.get("Notes-Deadline", "0"))
        except ValueError:
            self.send_error(400)
            return
        if length <= 0 or not 1 <= budget <= 997 or not 1 <= notes_deadline <= 499:
            self.send_error(400)
            return
        if not CONVERSIONS.acquire(blocking=False):
            self.send_error(503)
            return
        try:
            self.connection.settimeout(budget)
            with tempfile.TemporaryDirectory() as directory:
                self.convert(Path(directory), length, budget, notes_deadline)
        finally:
            CONVERSIONS.release()

    def convert(self, job, length, budget, notes_deadline):
        with (job / "file").open("wb") as source:
            while length:
                chunk = self.rfile.read(min(length, 65536))
                if not chunk:
                    return
                source.write(chunk)
                length -= len(chunk)

        # Coreutils timeout signals the complete office process group.
        subprocess.run(
            ["timeout", "-k", "1s", str(budget), "sh", str(CONVERTER), str(notes_deadline), str(job)],
            env={"PATH": "/usr/bin:/bin", "HOME": str(job), "TMPDIR": str(job)},
            check=False,
        )
        pdf = job / "file.pdf"
        if not pdf.is_file():
            self.send_error(500)
            return

        archive = job / "result.tar"
        with tarfile.open(archive, "w") as result:
            result.add(pdf, arcname=pdf.name)
            notes = job / "speakernotes"
            if (notes / ".complete").is_file():
                result.add(notes, arcname=notes.name)
        self.send_response(200)
        self.send_header("Content-Type", "application/x-tar")
        self.send_header("Content-Length", str(archive.stat().st_size))
        self.end_headers()
        with archive.open("rb") as result:
            shutil.copyfileobj(result, self.wfile)


class ConversionServer(ThreadingMixIn, UnixStreamServer):
    daemon_threads = True


if __name__ == "__main__":
    SOCKET.unlink(missing_ok=True)
    with ConversionServer(str(SOCKET), ConversionHandler) as server:
        SOCKET.chmod(0o600)
        server.serve_forever()
