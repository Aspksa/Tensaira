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
        model = "deepseek-ai/DeepSeek-V4.1-Flash"
        with patch.object(cloudru, "_CACHE", (0.0, ((), ()))), patch.object(cloudru, "open_cloud",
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

    def test_catalog_keeps_advertised_ids_and_separates_specialized_models(self):
        chat = ["openai/gpt-5.4-mini", "Qwen/Qwen3.6-35B-A3B", "deepseek-ai/DeepSeek-V4-Flash"]
        expected_other = [
            {"id": "BAAI/bge-m3", "kind": "embedding"},
            {"id": "google/gemini-2.5-flash-image", "kind": "image"},
            {"id": "new/provider", "kind": "unknown"},
            {"id": "openai/whisper-large-v3", "kind": "audio"},
        ]
        ids = chat + [row["id"] for row in expected_other] + chat[:1]
        response = io.BytesIO(json.dumps({"data": [{"id": item} for item in ids]}).encode())
        overrides = {"TENSAIRA_CLOUD_MODELS": "BAAI/bge-m3,absent/provider"}
        with patch.dict(os.environ, overrides), patch.object(cloudru, "_CACHE", (0.0, ((), ()))), \
                patch.object(cloudru, "open_cloud", return_value=response) as opened:
            available = cloudru.catalog()
            self.assertEqual(available["models"], tuple(sorted(chat, key=str.casefold)))
            self.assertEqual(available["other_models"], expected_other)
            self.assertEqual(available["total_models"], len(chat) + len(expected_other))
            self.assertEqual(cloudru.models(), available["models"])
            opened.assert_called_once_with("/models")

    def test_explicit_chat_overrides_are_not_truncated(self):
        extras = [f"example/chat-{i:02}" for i in range(40)]
        response = io.BytesIO(json.dumps({"data": [{"id": item} for item in reversed(extras)]}).encode())
        overrides = {"TENSAIRA_CLOUD_MODELS": ",".join(extras + ["example/missing"])}
        with patch.dict(os.environ, overrides), patch.object(cloudru, "_CACHE", (0.0, ((), ()))), \
                patch.object(cloudru, "open_cloud", return_value=response):
            self.assertEqual(cloudru.models(), tuple(extras))
            self.assertEqual(cloudru.catalog()["total_models"], 40)

    def test_unconfigured_never_contacts_provider(self):
        with patch.dict(os.environ, {"CLOUDRU_API_KEY": ""}), patch.object(cloudru._OPENER, "open") as opened:
            self.assertFalse(cloudru.configured())
            with self.assertRaises(cloudru.CloudError):
                cloudru.open_cloud("/models")
            opened.assert_not_called()
