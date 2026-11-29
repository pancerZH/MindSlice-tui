import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from mindslice_tui.store import Store
from mindslice_tui.web import graph, server

from tests.fixture import build, memory_digest


class WebTest(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = build(Path(tmp.name))
        self.digest = memory_digest(self.root)
        self.store = Store(self.root)
        self.addCleanup(self.store.close)

    def test_graph(self) -> None:
        data = graph(self.store.load())
        nodes = {n["address"]: n for n in data["nodes"]}
        edges = {(e["source"], e["target"], e["kind"]) for e in data["edges"]}
        self.assertEqual([m["alias"] for m in data["mounts"]], ["@overlay", "@base"])
        self.assertIn(("@overlay/notes/alpha", "@overlay/notes/beta", "wikilink"), edges)
        self.assertIn(("@overlay/notes/new", "@overlay/notes/old", "supersedes"), edges)
        self.assertIn(("@overlay/notes/ext", "@overlay/notes/old", "extends"), edges)
        self.assertIn(("@overlay/team/lead", "@base/team/lead", "shadows"), edges)
        self.assertEqual(nodes["@overlay/notes/alpha"]["dangling"], ["missing/card"])
        self.assertTrue(nodes["@overlay/notes/old"]["superseded"])
        self.assertTrue(nodes["@base/team/lead"]["shadowed"])
        self.assertTrue(nodes["@overlay/prefs/language"]["always"])
        self.assertEqual(nodes["@overlay/notes/beta"]["pending"], "modify")
        self.assertTrue(all(e["source"] in nodes and e["target"] in nodes for e in data["edges"]))

    def test_server_writes_no_memory(self) -> None:
        httpd = server(self.store)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        base = f"http://127.0.0.1:{httpd.server_port}"

        def get(path: str) -> bytes:
            with urllib.request.urlopen(base + path) as response:
                return response.read()

        self.assertIn(b"MindSlice", get("/"))
        self.assertIn(b"d3js.org", get("/static/d3.min.js"))
        self.assertIn(b"<svg", get("/static/icon.svg"))
        self.assertEqual(len(json.loads(get("/api/graph"))["nodes"]), 10)
        card = json.loads(get("/api/card?address=%40overlay%2Fnotes%2Falpha"))
        self.assertIn("[notes/beta](<@overlay/notes/beta>)", card["markdown"])
        self.assertIsNone(json.loads(get("/api/card?address=%40overlay%2Fnope"))["markdown"])
        for path in ("/static/../store.py", "/static/missing.js", "/nope"):
            with self.assertRaises(urllib.error.HTTPError):
                get(path)
        self.assertEqual(memory_digest(self.root), self.digest)
