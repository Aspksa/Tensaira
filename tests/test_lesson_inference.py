import json
from tempfile import TemporaryDirectory
import unittest
from urllib.request import Request, urlopen

from lesson_inference import extract
from test_server import request, run_server


class InferenceTest(unittest.TestCase):
    def test_normal_statements(self):
        for text in (
            "Нет, мы всегда сверяем топливо с журналом.",
            "Я предпочитаю короткие ответы с примерами.",
            "В отчётах даты пишем цифрами.",
            "У нас принято проверять итог по накладным.",
            "Теперь на запуске проверяем соединение.",
        ):
            with self.subTest(text=text):
                self.assertTrue(extract(text).confident)
        self.assertFalse(extract("Возможно, мне удобнее отчёт по пятницам.").confident)

    def test_does_not_promote_commands_examples_temporary_notes_or_questions(self):
        for text in (
            "Сегодня сверь топливо с журналом.",
            "Теперь у меня ошибка при запуске.",
            "Всегда добавляй сегодня новую карточку.",
            "Напиши, почему мы всегда сверяем топливо.",
            "Мы всегда сверяем топливо?",
            "В этом примере мы всегда сверяем топливо.",
            "Он сказал: «Мы всегда сверяем топливо».",
            "Если бы мы всегда сверяли топливо, было бы легче.",
            "Мой пароль всегда лежит в этой папке.",
            "Проверь, как мы обычно считаем расходы топлива.",
        ):
            with self.subTest(text=text):
                self.assertIsNone(extract(text))

    def test_active_draft_review_and_privacy_in_real_server(self):
        with TemporaryDirectory() as data, run_server(data, fake_cloud=True) as url:
            def post(text, ids=None):
                return request(url + "/api/messages", {"body": text, "memory_ids": ids or []})[1]
            self.assertNotIn("lesson_event", post("Сегодня сверь топливо с журналом."))
            statement = "Мы всегда сверяем топливо с журналом private local only."
            learned = post("Нет, " + statement)["lesson_event"]["entry_id"]
            self.assertNotIn("lesson_event", post(statement))
            reminder = post("Как сверить топливо?", [learned])
            self.assertEqual(reminder["memory_matches"][0]["lesson_takeaway"], statement[:-1])
            uncertain = "Возможно, мне удобнее отчёт по пятницам."
            self.assertEqual(post(uncertain)["lesson_event"]["state"], "pending")
            self.assertNotIn("lesson_event", post(uncertain))
            drafts = request(url + "/api/lessons/pending")[1]
            self.assertEqual(len(drafts), 1)
            key = drafts[0]["draft_id"]
            approved = request(url + "/api/lessons/review", {"draft_id": key, "action": "approve"})[1]["entry_id"]
            self.assertEqual(request(url + "/api/lessons/pending")[1], [])
            self.assertTrue(approved)
            post("Наверное, мне удобнее отчёт по вторникам.")
            other = request(url + "/api/lessons/pending")[1][0]["draft_id"]
            request(url + "/api/lessons/review", {"draft_id": other, "action": "dismiss"})
            self.assertNotIn("lesson_event", post("Мне удобнее отчёт по вторникам."))
            req = Request(url + "/api/cloud/chat", json.dumps({
                "model": "deepseek-ai/DeepSeek-V4.1-Flash", "body": "В отчётах даты пишем цифрами.",
                "allow_paid": True, "memory_ids": [learned],
            }).encode(), {"Content-Type": "application/json"})
            with urlopen(req, timeout=5) as response:
                stream = [json.loads(line) for line in response]
            self.assertEqual(stream[0]["message"]["lesson_event"]["state"], "learned")
            self.assertEqual(stream[-1]["type"], "done")
            self.assertEqual(len([r for r in request(url + "/api/entries")[1] if r["lesson"]]), 3)
