import io
import json
import os
import unittest
from unittest.mock import patch

import cloudru


def event(data):
    return b"data: " + json.dumps(data, ensure_ascii=False).encode() + b"\n\n"


class ProviderTests(unittest.TestCase):
    def test_sse_only_emits_visible_content_and_honors_finish(self):
        wire = b": heartbeat\n\n" + event({"choices": [{"delta": {"reasoning_content": "hidden"}}]})
        wire += event({"choices": [{"delta": {"content": "При"}}]})
        wire += 'data: {"choices":[\ndata: {"delta":{"content":"вет"},"finish_reason":"stop"}]}\n\n'.encode('utf-8')
        self.assertEqual(list(cloudru.text_events(io.BytesIO(wire))), ["При", "вет"])
        self.assertEqual(list(cloudru.text_events(io.BytesIO(b"data: [DONE]\n\n"))), [])

    def test_missing_finish_and_provider_failure_are_not_success(self):
        for wire in (event({"choices": [{"delta": {"content": "partial"}}]}),
                     event({"error": {"message": "sensitive upstream message"}})):
            with self.assertRaises(cloudru.CloudError) as err:
                list(cloudru.text_events(io.BytesIO(wire)))
            self.assertNotIn("sensitive upstream message", str(err.exception))

    def test_catalog_uses_verified_ids_and_request_cap(self):
        model = cloudru.DEFAULT_MODELS[0]
        with patch.object(cloudru, "_CACHE", (0.0, ())), patch.object(cloudru, "open_cloud",
            return_value=io.BytesIO(json.dumps({"data": [
                {"id": model}, {"id": "embedding/not-chat"}
            ]}).encode())) as opened:
            self.assertEqual(cloudru.models(), (model,))
            self.assertEqual(cloudru.models(), (model,))
            opened.assert_called_once_with("/models")
        history = [{"role": "user", "content": "Проверка"}]
        with patch.object(cloudru, "open_cloud", return_value=io.BytesIO(
                event({"choices": [{"delta": {"content": "ответ"}}]}) + b"data: [DONE]\n\n")) as opened:
            self.assertEqual(list(cloudru.stream(model, history)), ["ответ"])
            opened.assert_called_once_with("/chat/completions",
                {"model": model, "messages": history, "stream": True, "max_tokens": 1200})

    def test_unconfigured_never_contacts_provider(self):
        with patch.dict(os.environ, {"CLOUDRU_API_KEY": ""}), patch.object(cloudru._OPENER, "open") as opened:
            self.assertFalse(cloudru.configured())
            with self.assertRaises(cloudru.CloudError):
                cloudru.open_cloud("/models")
            opened.assert_not_called()
