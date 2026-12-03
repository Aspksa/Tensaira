import json
from tempfile import TemporaryDirectory
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from test_server import request, run_server


class LessonJournal(unittest.TestCase):
    def test_learn_recall_cancel_restore_and_restart(self):
        correction = "Поправка: путевой лист закрыт → сверить топливо с журналом"
        with TemporaryDirectory() as data:
            with run_server(data) as url:
                def post(text, ids=None):
                    return request(url + "/api/messages", {"body": text, "memory_ids": ids or []})[1]
                plain = post("путевой лист закрыт → сверить топливо с журналом")
                self.assertNotIn("lesson_event", plain)
                self.assertEqual(post(correction)["lesson_event"]["state"], "pending")
                self.assertFalse(any(row["lesson"] for row in request(url + "/api/entries")[1]))
                saved = post(correction.upper())
                lesson_id = saved["lesson_event"]["entry_id"]
                self.assertEqual(saved["lesson_event"]["state"], "learned")
                self.assertEqual(post(correction)["lesson_event"], {"state": "known", "entry_id": lesson_id})
                entries = [row for row in request(url + "/api/entries")[1] if row["lesson"]]
                self.assertEqual([(row["id"], row["category"], row["lesson"]) for row in entries],
                                 [(lesson_id, "Опыт", "active")])
                self.assertEqual(post("Как сверить топливо?", [lesson_id])["memory_matches"][0]["id"], lesson_id)
                journal = request(url + "/api/lessons", {"id": lesson_id, "action": "cancel"})[1]
                self.assertTrue(journal["cancelled"])
                self.assertEqual(journal["source_count"], 3)
                self.assertEqual(journal["recall_count"], 1)
                self.assertEqual(journal["recalls"][0]["body"], "Как сверить топливо?")
                self.assertNotIn("memory_matches", post("Как сверить топливо?", [lesson_id]))
                self.assertEqual(post(correction)["lesson_event"]["state"], "cancelled")
            with run_server(data) as url:
                journal = request(url + "/api/lessons", {"id": lesson_id})[1]
                self.assertTrue(journal["cancelled"])
                self.assertEqual(journal["recall_count"], 1)
                self.assertFalse(request(url + "/api/lessons", {"id": lesson_id, "action": "restore"})[1]["cancelled"])
                request(url + "/api/messages", {"body": "Вспомни путевой лист", "memory_ids": [lesson_id]})
                self.assertEqual(request(url + "/api/lessons", {"id": lesson_id})[1]["recall_count"], 2)

    def test_explicit_lesson_is_local_even_when_cloud_is_available(self):
        with TemporaryDirectory() as data, run_server(data, fake_cloud=True) as url:
            command = "Урок: private local only → перепроверить расход"
            with self.assertRaises(HTTPError) as err:
                request(url + "/api/cloud/chat", {"model": "deepseek-ai/DeepSeek-V4.1-Flash",
                                                 "body": command, "allow_paid": True})
            self.assertEqual(err.exception.code, 400)
            with self.assertRaises(HTTPError) as err:
                request(url + "/api/messages", {"body": "Урок: без вывода"})
            self.assertEqual(err.exception.code, 400)
            self.assertEqual(request(url + "/api/messages")[1], [])
            event = request(url + "/api/messages", {"body": command})[1]["lesson_event"]
            self.assertEqual(event["state"], "learned")
            payload = {"model": "deepseek-ai/DeepSeek-V4.1-Flash", "body": "Что с расходом?",
                       "allow_paid": True, "memory_ids": [event["entry_id"]]}
            req = Request(url + "/api/cloud/chat", json.dumps(payload).encode(),
                          {"Content-Type": "application/json"})
            with urlopen(req, timeout=5) as response:
                stream = [json.loads(line) for line in response]
            self.assertEqual(stream[-1]["type"], "done")
            archive = request(url + "/api/lessons", {"id": event["entry_id"]})[1]
            self.assertEqual(archive["recalls"][0]["body"], "Что с расходом?")
