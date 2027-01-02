"""Real offline embeddings/Qdrant integration tests; requires explicit model setup."""
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

REPO = Path(__file__).resolve().parents[1]
SOURCE = (REPO / "src-tauri" / "src" / "relay_vectors.py").read_text(encoding="utf-8")
# Fail a successful search if any imported dependency tries to use a network socket.
NETWORK_GUARD = """import socket
def deny_network(*args, **kwargs):
    raise AssertionError('Network access is forbidden in the worker')
socket.socket.connect = deny_network
socket.socket.connect_ex = deny_network
socket.create_connection = deny_network
socket.getaddrinfo = deny_network
"""


class RelayVectorsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        assets = Path.home() / ".cache" / "tesseracq-relay" / "models" / "minilm"
        for name in ("model_quantized.onnx", "tokenizer.json"):
            if not (assets / name).is_file():
                raise RuntimeError("Run python -I scripts/setup_relay_vectors.py before these integration tests.")
        cls.temporary = tempfile.TemporaryDirectory(prefix="relay-vectors-test-")
        cls.home = Path(cls.temporary.name)
        target = cls.home / ".cache" / "tesseracq-relay" / "models" / "minilm"
        target.mkdir(parents=True)
        for name in ("model_quantized.onnx", "tokenizer.json"):
            shutil.copyfile(assets / name, target / name)
        cls.cwd = cls.home / "untrusted-project"
        cls.cwd.mkdir()
        # -I must exclude the caller's working directory from module resolution.
        for name in ("numpy.py", "onnxruntime.py", "qdrant_client.py", "tokenizers.py"):
            (cls.cwd / name).write_text("raise RuntimeError('Imported project code')\n", encoding="utf-8")
        allowed = ("SYSTEMROOT", "WINDIR", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA")
        cls.environment = {name: os.environ[name] for name in allowed if name in os.environ}
        cls.environment.update({"USERPROFILE": str(cls.home), "HOME": str(cls.home),
                                "PATH": str(Path(sys.executable).parent)})
        # Import trusted installed packages for cache inspection without .pth execution.
        exec(SOURCE, {"__name__": "relay_vector_inspection"})

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def project(self, suffix=""):
        return hashlib.sha256((self.id() + suffix).encode("utf-8")).hexdigest()

    def request(self, data=None, raw=None, network_guard=True, environment=None):
        content = raw if raw is not None else json.dumps(data, ensure_ascii=False).encode("utf-8")
        started = time.monotonic()
        result = subprocess.run([sys.executable, "-I", "-c", (NETWORK_GUARD if network_guard else "") + SOURCE],
                                input=content, capture_output=True, cwd=self.cwd,
                                env=environment or self.environment, timeout=90)
        self.assertEqual(result.returncode, 0, result.stderr.decode("utf-8", errors="replace"))
        self.assertEqual(result.stderr, b"")
        self.assertLess(len(result.stdout), 64 * 1024)
        value = json.loads(result.stdout.decode("utf-8"))
        if "error" not in value:
            self.assertEqual(set(value), {"matches", "cached"})
            self.assertLessEqual(len(value["matches"]), 8)
            for match in value["matches"]:
                self.assertTrue(math.isfinite(match["score"]))
                self.assertGreaterEqual(match["score"], -1)
                self.assertLessEqual(match["score"], 1)
        print("worker %.3fs cached=%s" % (time.monotonic() - started, value.get("cached", "error")), flush=True)
        return value

    def search(self, project, query, passages):
        value = self.request({"project": project, "query": query, "passages": passages})
        self.assertNotIn("error", value, value)
        return value

    def inspect_points(self, project):
        from qdrant_client import QdrantClient
        client = QdrantClient(path=str(self.home / ".cache" / "tesseracq-relay" / "vectors" / project))
        try:
            names = [item.name for item in client.get_collections().collections]
            if not names:
                return []
            return client.scroll(names[0], limit=256, with_payload=True, with_vectors=False)[0]
        finally:
            client.close()

    def test_paraphrase_cache_reorder_isolation_and_stale_cleanup(self):
        project = self.project()
        query = "saving snapshots of database tables"
        passages = ["A backup creates a durable copy of stored records.",
                    "The sculpture rotates over a glass surface.",
                    "Invoice totals use cents and include shipping charges."]
        first = self.search(project, query, passages)
        self.assertEqual(first["cached"], 0)
        self.assertEqual(first["matches"][0]["index"], 0)
        self.assertGreater(first["matches"][0]["score"], first["matches"][1]["score"] + 0.1)
        warm = self.search(project, query, list(reversed(passages)))
        self.assertEqual(warm["cached"], 3)
        self.assertEqual(warm["matches"][0]["index"], 2)
        self.assertAlmostEqual(first["matches"][0]["score"], warm["matches"][0]["score"], places=5)
        other = self.search(self.project("other"), query, [passages[0]])
        self.assertEqual(other["cached"], 0)
        self.assertEqual(len(self.inspect_points(project)), 3)
        removed = self.search(project, query, [passages[1]])
        self.assertEqual(removed["cached"], 1)
        self.assertEqual([m["index"] for m in removed["matches"]], [0])
        points = self.inspect_points(project)
        self.assertEqual(len(points), 1)
        self.assertEqual(points[0].payload, {"digest": hashlib.sha256(passages[1].encode()).hexdigest()})
        self.assertEqual(self.search(project, "", []), {"matches": [], "cached": 0})
        self.assertEqual(self.inspect_points(project), [])

    def test_duplicate_unicode_and_no_raw_persistence(self):
        project = self.project()
        query = "relay-query-private-marker-41c5 how to preserve stored data?"
        passage = "relay-note-private-marker-9912 Simpan salinan rekod. 数据备份 preserves stored records."
        first = self.search(project, query, [passage, passage])
        self.assertEqual(first["cached"], 0)
        self.assertEqual({m["index"] for m in first["matches"]}, {0, 1})
        self.assertEqual(self.search(project, query, [passage, passage])["cached"], 2)
        cache = self.home / ".cache" / "tesseracq-relay" / "vectors" / project
        for path in cache.rglob("*"):
            if path.is_file():
                contents = path.read_bytes()
                for raw in (query, passage, "relay-query-private-marker-41c5", "relay-note-private-marker-9912"):
                    self.assertNotIn(raw.encode("utf-8"), contents, path.name)
                    self.assertNotIn(raw.encode("utf-16-le"), contents, path.name)

    def test_validation_and_command_line_budget(self):
        self.assertLess(len(subprocess.list2cmdline([sys.executable, "-I", "-c", SOURCE])), 30000)
        valid = {"project": self.project(), "query": "backup", "passages": ["Store a copy."]}
        cases = [dict(valid, project="../outside"), dict(valid, project="A" * 64),
                 dict(valid, query="x" * 6001), dict(valid, passages=["x"] * 257),
                 dict(valid, passages=["x" * 1151]), dict(valid, passages=[" "]),
                 dict(valid, passages=[3]), dict(valid, query=""), dict(valid, extra="ignored")]
        for data in cases:
            with self.subTest(data=list(data)):
                value = self.request(data)
                self.assertEqual(set(value), {"error"})
        for raw in (b"invalid-json", b"\xff", b"x" * (2 * 1024 * 1024 + 1)):
            self.assertEqual(set(self.request(raw=raw)), {"error"})

    def test_missing_and_tampered_assets_fail_without_network(self):
        tokenizer = self.home / ".cache" / "tesseracq-relay" / "models" / "minilm" / "tokenizer.json"
        original = tokenizer.read_bytes()
        try:
            tokenizer.write_bytes(b"invalid asset")
            value = self.request({"project": self.project(), "query": "backup", "passages": ["Store a copy."]})
            self.assertIn("Run scripts/setup_relay_vectors.py", value["error"])
            tokenizer.unlink()
            value = self.request({"project": self.project(), "query": "backup", "passages": ["Store a copy."]})
            self.assertIn("Run scripts/setup_relay_vectors.py", value["error"])
            self.assertEqual(self.search(self.project(), "", []), {"matches": [], "cached": 0})
        finally:
            tokenizer.write_bytes(original)

    def test_match_limit(self):
        value = self.search(self.project(), "data backups", ["Backup record copy number %d." % i for i in range(12)])
        self.assertEqual(len(value["matches"]), 8)

    def test_cache_directory_link_guard(self):
        link = self.home / ".cache" / "tesseracq-relay" / "vectors" / self.project("link")
        link.parent.mkdir(parents=True, exist_ok=True)
        junction = False
        try:
            link.symlink_to(self.cwd, target_is_directory=True)
        except OSError:
            if os.name != "nt":
                raise
            import _winapi
            _winapi.CreateJunction(str(self.cwd), str(link))
            junction = True
        try:
            result = self.request({"project": self.project("link"), "query": "backup", "passages": ["copy"]})
            self.assertIn("must not be links", result["error"])
            self.assertFalse((self.cwd / ".lock").exists())
        finally:
            if junction:
                link.rmdir()
            else:
                link.unlink()


if __name__ == "__main__":
    unittest.main(verbosity=2)
