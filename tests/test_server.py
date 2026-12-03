"""Smoke-test the real local server, including restart persistence."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from contextlib import contextmanager
from urllib.request import Request, urlopen
from urllib.error import HTTPError

ROOT = Path(__file__).resolve().parents[1]

@contextmanager
def run_server(data):
    proc = subprocess.Popen([sys.executable, "-u", str(ROOT / "server.py"), "--port", "19415"],
                            env=dict(os.environ, TENSAIRA_DATA=data), stdout=subprocess.PIPE,
                            text=True)
    try:
        url = proc.stdout.readline().strip()
        assert url.startswith("http://127.0.0.1:"), f"Server failed to start: {url}"
        yield url
    finally:
        proc.terminate()
        proc.wait(timeout=10)
        proc.stdout.close()

def request(url, data=None, headers=None):
    if data is not None:
        req = Request(url, json.dumps(data).encode(), {"Content-Type": "application/json", **(headers or {})})
    else:
        req = Request(url, headers=headers or {})
    with urlopen(req, timeout=5) as res:
        return res.status, json.load(res)

class Flow(unittest.TestCase):
    def test_seed_save_reject_foreign_origin_and_restart(self):
        with tempfile.TemporaryDirectory() as data:
            with run_server(data) as url:
                with urlopen(url, timeout=5) as res:
                    self.assertIn(b"tensaira", res.read().lower())
                rows = request(url + "/api/entries")[1]
                self.assertEqual(len(rows), 36)
                self.assertTrue(all(x["demo"] for x in rows))
                with self.assertRaises(HTTPError) as err:
                    request(url + "/api/messages", {"body": "foreign"}, {"Origin": "https://example.com"})
                self.assertEqual(err.exception.code, 403)
                with self.assertRaises(HTTPError) as err:
                    request(url + "/api/entries", {"title": "", "body": "bad", "category": "Идеи"})
                self.assertEqual(err.exception.code, 400)
                status, entry = request(url + "/api/entries", {"title": "Звезда", "body": "Текст", "category": "Идеи"})
                self.assertEqual(status, 201)
                self.assertFalse(entry["demo"])
                self.assertEqual(request(url + "/api/messages", {"body": "Привет"})[0], 201)
                output = subprocess.check_output([sys.executable, str(ROOT / "server.py"), "--port", "19415"],
                                                 env=dict(os.environ, TENSAIRA_DATA=data), text=True, timeout=10)
                self.assertEqual(output.strip(), url)
            with run_server(data) as url:
                self.assertEqual(len(request(url + "/api/entries")[1]), 37)
                self.assertEqual(request(url + "/api/messages")[1][0]["body"], "Привет")

    def test_import_add_update_and_persistence(self):
        with tempfile.TemporaryDirectory() as data:
            first = {"source": "Роман", "category": "Документы",
                     "files": [{"path": "часть 1/сцена.md", "body": "## Начало\nПривет.\n"},
                               {"path": "часть 2/сцена.md", "body": "## Продолжение\n"},
                               {"path": "notes.TXT", "body": ""}]}
            with run_server(data) as url:
                self.assertEqual(request(url + "/api/import", first), (200, {"added": 3, "updated": 0, "unchanged": 0}))
                rows = request(url + "/api/entries")[1]
                self.assertEqual(len(rows), 39)
                imported = {row["import_path"]: row for row in rows if row["import_source"] == "Роман"}
                original_id = imported["часть 1/сцена.md"]["id"]
                self.assertEqual(imported["часть 1/сцена.md"]["body"], "## Начало\nПривет.\n")
                self.assertEqual(request(url + "/api/import", first)[1], {"added": 0, "updated": 0, "unchanged": 3})
                first["files"][0]["body"] = "Новая версия\n"
                self.assertEqual(request(url + "/api/import", first)[1], {"added": 0, "updated": 1, "unchanged": 2})
                second = dict(first, source="Другой роман", files=first["files"][:1])
                self.assertEqual(request(url + "/api/import", second)[1], {"added": 1, "updated": 0, "unchanged": 0})
            with run_server(data) as url:
                rows = request(url + "/api/entries")[1]
                self.assertEqual(len(rows), 40)
                self.assertEqual(sum(r["demo"] for r in rows), 36)
                row = next(r for r in rows if r["id"] == original_id)
                self.assertEqual(row["body"], "Новая версия\n")
                self.assertEqual(row["import_source"], "Роман")

    def test_import_rejects_bad_batch_without_partial_write(self):
        with tempfile.TemporaryDirectory() as data, run_server(data) as url:
            source = {"source": "Документы", "category": "Документы"}
            good = {"path": "legal.md", "body": "text"}
            for invalid in [{"path": "../bad.txt", "body": "x"},
                            {"path": "x.exe", "body": "x"},
                            {"path": "large.md", "body": "x" * (256 * 1024 + 1)},
                            {"path": "binary.txt", "body": "zero\0byte"},
                            good]:
                with self.subTest(path=invalid["path"]), self.assertRaises(HTTPError) as err:
                    request(url + "/api/import", dict(source, files=[good, invalid]))
                self.assertEqual(err.exception.code, 400)
            with self.assertRaises(HTTPError) as err:
                request(url + "/api/import", dict(source, files=[good]), {"Origin": "https://example.com"})
            self.assertEqual(err.exception.code, 403)
            self.assertEqual(len(request(url + "/api/entries")[1]), 36)


if __name__ == "__main__":
    unittest.main()
