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
def run_server(data, fake_cloud=False, test_key=None):
    runner = ROOT / ("tests/cloud_fixture.py" if fake_cloud else "server.py")
    proc = subprocess.Popen([sys.executable, "-u", str(runner), "--port", "19415"],
                            env=dict(os.environ, TENSAIRA_DATA=data, CLOUDRU_API_KEY=("test-key" if fake_cloud else "") if test_key is None else test_key),
                            stdout=subprocess.PIPE,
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
                page = Request(url, headers={"If-Modified-Since": "Fri, 01 Jan 2100 00:00:00 GMT"})
                with urlopen(page, timeout=5) as res:
                    self.assertEqual(res.status, 200)
                    self.assertEqual(res.headers["Cache-Control"], "no-store")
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

    def test_memory_matches_are_local_persistent_and_only_bound_to_the_corresponding_message(self):
        with tempfile.TemporaryDirectory() as data:
            with run_server(data, fake_cloud=True) as url:
                _, created = request(url + "/api/entries", {
                    "title": "Смета", "body": "private local only", "category": "Документы",
                })
                entry_id = created["id"]
                _, msg = request(url + "/api/messages", {"body": "Проверка локального чата",
                                                          "memory_ids": [entry_id, 1, entry_id]})
                self.assertEqual([it["id"] for it in msg["memory_matches"]], [entry_id])
                self.assertNotIn("body", msg["memory_matches"][0])
                with self.assertRaises(HTTPError) as err:
                    request(url + "/api/messages", {"body": "Некорректный запрос", "memory_ids": [True]})
                self.assertEqual(err.exception.code, 400)
                model = request(url + "/api/cloud/models")[1]["models"][0]
                req = Request(url + "/api/cloud/chat", json.dumps({
                    "body": "Ответ на запрос", "model": model, "allow_paid": True,
                    "memory_ids": [entry_id],
                }).encode(), {"Content-Type": "application/json"})
                with urlopen(req, timeout=5) as res:
                    events = [json.loads(line) for line in res]
                self.assertNotIn("memory_matches", events[0]["message"])
                self.assertEqual(events[-1]["message"]["memory_matches"][0]["id"], entry_id)
                self.assertNotIn("private local only", repr(events))
            with run_server(data) as url:
                _, rows = request(url + "/api/messages")
                self.assertEqual(len(rows), 3)
                self.assertEqual(rows[0]["memory_matches"][0]["title"], "Смета")
                self.assertNotIn("memory_matches", rows[1])
                self.assertEqual(rows[2]["memory_matches"][0]["id"], entry_id)

    def test_pin_and_unpin_persist_across_restarts(self):
        with tempfile.TemporaryDirectory() as data:
            with run_server(data) as url:
                self.assertTrue(all(row["pinned"] is False for row in request(url + "/api/entries")[1]))
                status, entry = request(url + "/api/entries", {
                    "title": "Избранное", "body": "Важная запись", "category": "Идеи",
                })
                self.assertEqual(status, 201)
                self.assertIs(entry["pinned"], False)
                entry_id = entry["id"]
                pinned = {"id": entry_id, "pinned": True}
                self.assertEqual(request(url + "/api/entries/pin", pinned), (200, pinned))
                self.assertEqual(request(url + "/api/entries/pin", pinned), (200, pinned))
            with run_server(data) as url:
                rows = request(url + "/api/entries")[1]
                self.assertEqual([row["id"] for row in rows if row["pinned"] is True], [entry_id])
                unpinned = {"id": entry_id, "pinned": False}
                self.assertEqual(request(url + "/api/entries/pin", unpinned), (200, unpinned))
                self.assertEqual(request(url + "/api/entries/pin", unpinned), (200, unpinned))
            with run_server(data) as url:
                self.assertTrue(all(row["pinned"] is False for row in request(url + "/api/entries")[1]))

    def test_pin_rejects_malformed_and_nonexistent_entries(self):
        with tempfile.TemporaryDirectory() as data, run_server(data) as url:
            for payload in ({"pinned": True}, {"id": 1}, {"id": False, "pinned": True},
                            {"id": "1", "pinned": True}, {"id": 0, "pinned": True},
                            {"id": 2**63, "pinned": True}, {"id": 1, "pinned": 1}):
                with self.subTest(payload=payload), self.assertRaises(HTTPError) as err:
                    request(url + "/api/entries/pin", payload)
                self.assertEqual(err.exception.code, 400)
            for pinned in (True, False):
                with self.assertRaises(HTTPError) as err:
                    request(url + "/api/entries/pin", {"id": 10000, "pinned": pinned})
                self.assertEqual(err.exception.code, 404)
            self.assertTrue(all(row["pinned"] is False for row in request(url + "/api/entries")[1]))

    def test_import_add_update_and_persistence(self):
        with tempfile.TemporaryDirectory() as data:
            first = {"source": "Роман", "category": "Документы",
                     "files": [{"path": "часть 1/сцена.md", "body": "## Начало\nПривет.\n"},
                               {"path": "часть 2/сцена.md", "body": "## Продолжение\n"},
                               {"path": "notes.TXT", "body": ""}]}
            with run_server(data) as url:
                def import_counts(payload):
                    status, result = request(url + "/api/import", payload)
                    self.assertEqual(status, 200)
                    return {key: result[key] for key in ("added", "updated", "unchanged")}
                self.assertEqual(import_counts(first), {"added": 3, "updated": 0, "unchanged": 0})
                rows = request(url + "/api/entries")[1]
                self.assertEqual(len(rows), 39)
                imported = {row["import_path"]: row for row in rows if row["import_source"] == "Роман"}
                original_id = imported["часть 1/сцена.md"]["id"]
                self.assertEqual(imported["часть 1/сцена.md"]["body"], "## Начало\nПривет.\n")
                self.assertEqual(import_counts(first), {"added": 0, "updated": 0, "unchanged": 3})
                first["files"][0]["body"] = "Новая версия\n"
                self.assertEqual(import_counts(first), {"added": 0, "updated": 1, "unchanged": 2})
                second = dict(first, source="Другой роман", files=first["files"][:1])
                self.assertEqual(import_counts(second), {"added": 1, "updated": 0, "unchanged": 0})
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


    def test_cloud_paid_gate_stream_and_storage(self):
        with tempfile.TemporaryDirectory() as data, run_server(data, fake_cloud=True) as url:
            status, state = request(url + "/api/cloud/models")
            self.assertEqual(status, 200)
            self.assertTrue(state["configured"])
            self.assertNotIn("test-key", repr(state))
            model = state["models"][0]
            self.assertEqual(state["other_models"], [{"id": "BAAI/bge-m3", "kind": "embedding"}])
            self.assertEqual(state["total_models"], 2)
            request(url + "/api/messages", {"body": "private local only"})
            request(url + "/api/entries", {"title": "Секретный документ", "category": "Документы",
                                           "body": "private local only"})
            for bad in ({"body": "Привет", "model": model},
                        {"body": "Привет", "model": "embedding/not-chat", "allow_paid": True}):
                with self.assertRaises(HTTPError) as err:
                    request(url + "/api/cloud/chat", bad)
                self.assertEqual(err.exception.code, 400)
            self.assertEqual(len(request(url + "/api/messages")[1]), 1)
            for prompt in ("Привет", "broken"):
                req = Request(url + "/api/cloud/chat",
                              json.dumps({"body": prompt, "model": model, "allow_paid": True}).encode(),
                              {"Content-Type": "application/json"})
                with urlopen(req, timeout=5) as res:
                    self.assertEqual(res.headers.get_content_type(), "application/x-ndjson")
                    events = [json.loads(line) for line in res]
                self.assertEqual([x["type"] for x in events],
                                 ["saved", "delta", "delta", "done" if prompt == "Привет" else "error"])
                self.assertEqual(events[0]["history_count"], 0 if prompt == "Привет" else 2)
                self.assertNotIn("private local only", repr(events))
                self.assertNotIn("internal should not leak", repr(events))
            rows = request(url + "/api/messages")[1]
            self.assertEqual([r["role"] for r in rows], ["user", "user", "assistant", "user"])
            self.assertEqual(rows[2]["body"], "Первая часть и вторая часть.")
            self.assertEqual(rows[2]["model"], model)

    def test_missing_key_keeps_local_chat_without_network(self):
        with tempfile.TemporaryDirectory() as data, run_server(data) as url:
            status, state = request(url + "/api/cloud/models")
            self.assertEqual(status, 200)
            self.assertFalse(state["configured"])
            self.assertEqual(state["models"], [])
            with self.assertRaises(HTTPError) as err:
                request(url + "/api/cloud/chat", {"body": "x", "model": "test/model", "allow_paid": True})
            self.assertEqual(err.exception.code, 503)
            self.assertEqual(request(url + "/api/messages")[1], [])


    def test_save_credential_and_model_without_generation(self):
        dummy = "dummy-credential-that-must-not-be-returned"
        with tempfile.TemporaryDirectory() as data:
            blob = Path(data) / "cloudru.dpapi"
            with run_server(data, fake_cloud=True, test_key="") as url:
                # The fake server permits a catalog lookup, but no chat request is made here.
                path = url + "/api/cloud/settings"
                self.assertFalse(request(path)[1]["configured"])
                with self.assertRaises(HTTPError) as err:
                    request(path, {"action": "save_key", "key": "spaces are invalid"})
                self.assertEqual(err.exception.code, 400)
                with self.assertRaises(HTTPError) as err:
                    request(path, {"action": "save_key", "key": dummy}, {"Origin": "https://example.com"})
                self.assertEqual(err.exception.code, 403)
                config = request(path, {"action": "save_key", "key": dummy})[1]
                self.assertTrue(config["configured"])
                self.assertNotIn(dummy, repr(config))
                self.assertEqual(config["key_source"], "windows" if os.name == "nt" else "session")
                if os.name == "nt":
                    self.assertTrue(blob.is_file())
                    self.assertNotIn(dummy.encode(), blob.read_bytes())
                else:
                    self.assertFalse(blob.exists())
                model = request(url + "/api/cloud/models")[1]["models"][0]
                with self.assertRaises(HTTPError) as err:
                    request(path, {"action": "set_model", "model": "bad/not-available"})
                self.assertEqual(err.exception.code, 400)
                self.assertEqual(request(path, {"action": "set_model", "model": model})[1]["saved_model"], model)
                self.assertEqual(request(url + "/api/messages")[1], [])
                self.assertNotIn(dummy.encode(), (Path(data) / "tensaira.sqlite3").read_bytes())
            with run_server(data, fake_cloud=True, test_key="") as url:
                path = url + "/api/cloud/settings"
                state = request(path)[1]
                self.assertEqual(state["configured"], os.name == "nt")
                self.assertEqual(state["saved_model"], model)
                self.assertFalse(request(path, {"action": "forget_key"})[1]["configured"])
                self.assertEqual(request(path)[1]["saved_model"], "")
                self.assertFalse(blob.exists())


if __name__ == "__main__":
    unittest.main()
