"""Child-process fake Cloud.ru; fail closed if any real network is attempted."""
import io
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cloudru
import server


def fake_open(path, payload=None):
    if path == "/models":
        return io.BytesIO(json.dumps({"data": [{"id": "deepseek-ai/DeepSeek-V4.1-Flash"}, {"id": "BAAI/bge-m3"}]}).encode())
    if path != "/chat/completions" or not payload:
        raise AssertionError("Unexpected upstream call")
    assert payload["stream"] is True and payload["max_tokens"] == 1200
    assert "private local only" not in repr(payload)
    assert "memory_ids" not in payload and "memory_matches" not in payload
    assert all(set(message) == {"role", "content"} for message in payload["messages"])

    class FakeResponse(io.BytesIO):
        def readline(self, size=-1):
            line = super().readline(size)
            if line.startswith(b"data:"):
                time.sleep(.18)
            return line

    items = ["Первая часть", " и вторая часть."]
    frames = [b"data: " + json.dumps({"choices": [{"delta": {"content": text}}]}, ensure_ascii=False).encode()
              + b"\n\n" for text in items]
    if payload["messages"][-1]["content"] == "broken":
        frames.append(b'data: {"error":{"message":"internal should not leak"}}\n\n')
    else:
        frames.append(b"data: [DONE]\n\n")
    return FakeResponse(b"".join(frames))


cloudru.open_cloud = fake_open
server.main()
