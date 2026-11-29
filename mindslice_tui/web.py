"""A read-only graph view of the workspace in the browser: cards as circles, relations as arrows.

``mindslice-tui --web`` serves it on localhost with the standard library's HTTP server. The page
asks for ``/api/graph`` (a fresh snapshot each time) and ``/api/card`` (one card's body). Like
browsing in the TUI it writes no memory; review and bake stay in the terminal.
"""

from __future__ import annotations

import json
import socket
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from mindslice import MindSliceError

from .store import Snapshot, Store

STATIC = Path(__file__).with_name("web")
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml"}


def graph(snapshot: Snapshot) -> dict[str, Any]:
    """Nodes, edges and mounts of a snapshot, as the page draws them.

    Edge kinds are the engine's (``wikilink``, ``extends``, ``supersedes``) plus ``shadows``, from the card
    that wins a path to each card it hides in a lower mount. A staged create is a node without a card."""
    nodes = []
    for address, card in snapshot.cards.items():
        nodes.append({
            "address": address, "mount": card.mount, "path": card.path, "title": card.title,
            "summary": card.summary, "tags": list(card.tags), "aliases": list(card.aliases),
            "always": card.always, "superseded": snapshot.is_superseded(address),
            "shadowed": address in snapshot.shadowed, "problems": list(card.problems),
            "reads": card.read_count, "dangling": [e.raw for e in snapshot.dangling(address)],
            "pending": snapshot.pending.get(address, {}).get("change"),
        })
    for address, item in snapshot.pending.items():
        if address not in snapshot.cards:
            mount, _, path = address.partition("/")
            nodes.append({"address": address, "mount": mount, "path": path, "title": item["title"],
                          "summary": "", "tags": [], "aliases": [], "always": item["always"], "superseded": False,
                          "shadowed": False, "problems": [], "reads": 0, "dangling": [], "pending": item["change"]})
    seen, edges = set(), []
    for out in snapshot.out_edges.values():
        for e in out:
            if e.dst and (e.src, e.dst, e.kind) not in seen:
                seen.add((e.src, e.dst, e.kind))
                edges.append({"source": e.src, "target": e.dst, "kind": e.kind})
    for address in snapshot.shadowed:
        winner = next(a for a in [*snapshot.same_path(address), address] if a not in snapshot.shadowed)
        edges.append({"source": winner, "target": address, "kind": "shadows"})
    mounts = [{"alias": m.alias, "kind": m.kind, "version": m.version, "description": m.description}
              for m in snapshot.mounts]
    return {"root": str(snapshot.root), "mounts": mounts, "nodes": nodes, "edges": edges}


class Handler(BaseHTTPRequestHandler):
    store: Store
    snapshot: Snapshot | None = None

    def do_GET(self) -> None:
        url = urlparse(self.path)
        try:
            if url.path == "/":
                self.file("index.html")
            elif url.path.startswith("/static/"):
                self.file(url.path.removeprefix("/static/"))
            elif url.path == "/api/graph":
                type(self).snapshot = self.store.load()
                self.json(graph(self.snapshot))
            elif url.path == "/api/card":
                address = parse_qs(url.query).get("address", [""])[0]
                known = self.snapshot and address in self.snapshot.cards
                self.json({"address": address,
                           "markdown": self.store.markdown(self.snapshot, address) if known else None})
            else:
                self.send_error(HTTPStatus.NOT_FOUND)
        except MindSliceError as error:
            self.json({"error": str(error)}, HTTPStatus.SERVICE_UNAVAILABLE)

    def file(self, name: str) -> None:
        path = STATIC / name
        if path.parent != STATIC or path.suffix not in TYPES or not path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        self.send(path.read_bytes(), f"{TYPES[path.suffix]}; charset=utf-8")

    def json(self, data: Any, status: HTTPStatus = HTTPStatus.OK) -> None:
        self.send(json.dumps(data, ensure_ascii=False).encode(), "application/json; charset=utf-8", status)

    def send(self, body: bytes, content_type: str, status: HTTPStatus = HTTPStatus.OK) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args: Any) -> None:  # quiet: one line per request is noise here
        pass


def server(store: Store, port: int = 0, host: str = "127.0.0.1") -> HTTPServer:
    """A server on ``host`` (``port`` 0 picks a free one). Single-threaded, so the engine's SQLite
    connection is only used from the thread that serves."""
    handler = type("BoundHandler", (Handler,), {"store": store, "snapshot": None})
    return HTTPServer((host, port), handler)


def lan_address() -> str:
    """This machine's address on the local network (no packet is sent), or its host name."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(("10.255.255.255", 1))
            return probe.getsockname()[0]
        except OSError:
            return socket.gethostname()


def serve(store: Store, port: int, lang: str, open_browser: bool = True, host: str = "127.0.0.1") -> None:
    httpd = server(store, port, host)
    url = f"http://127.0.0.1:{httpd.server_port}/?lang={lang}"
    print(f"MindSlice graph: {url}  (ctrl+c stops)", flush=True)
    if host not in ("127.0.0.1", "localhost", "::1"):
        shown = lan_address() if host in ("0.0.0.0", "") else host
        print(f"On the network: http://{shown}:{httpd.server_port}/?lang={lang}\n"
              "Warning: anyone who can reach this address can read every card; there is no password.", flush=True)
    if open_browser:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
