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

if __name__ == "__main__":
    unittest.main()
