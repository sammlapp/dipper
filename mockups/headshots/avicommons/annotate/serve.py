"""Serve the annotation page and keep its clicks in annotations.json next to it.

usage: python3 serve.py [port]    then open http://localhost:8766/
"""
import http.server
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ANNOTATIONS = HERE / "annotations.json"


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(HERE), **kwargs)

    def do_GET(self):
        if self.path.split("?")[0] == "/annotations.json" and not ANNOTATIONS.exists():
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b"{}")
            return
        super().do_GET()

    def do_POST(self):
        if self.path != "/annotations.json":
            self.send_error(404)
            return
        body = self.rfile.read(int(self.headers["Content-Length"]))
        json.loads(body)  # refuse to overwrite the file with something that is not JSON
        tmp = ANNOTATIONS.with_suffix(".tmp")
        tmp.write_bytes(body)
        tmp.replace(ANNOTATIONS)
        self.send_response(204)
        self.end_headers()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    print(f"http://localhost:{port}/")
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
