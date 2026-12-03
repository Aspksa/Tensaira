"""Cloud.ru Foundation Models; server-side key and explicit streaming calls."""
from http.client import HTTPException
import json
import os
import re
import threading
import time
from urllib import error, request

BASE = "https://foundation-models.api.cloud.ru/v1"
DEFAULT_MODELS = (
    "deepseek-ai/DeepSeek-V4.1-Flash", "Qwen/Qwen3-Coder-Next",
    "ai-sage/GigaChat3-10B-A1.8B", "openai/gpt-oss-120b", "MiniMaxAI/MiniMax-M3",
)
TOKEN_LIMIT = 1200
MODEL_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,159}\Z")
_CACHE = (0.0, ())
_LOCK = threading.Lock()
_RUNTIME_KEY = None


class CloudError(Exception):
    """Only contain a safe message for the local UI."""


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


_OPENER = request.build_opener(NoRedirect())


def active_key():
    if _RUNTIME_KEY is not None:
        return _RUNTIME_KEY
    return os.environ.get("CLOUDRU_API_KEY", "").strip()


def configured():
    return bool(active_key())


def set_runtime_key(value):
    global _RUNTIME_KEY, _CACHE
    with _LOCK:
        _RUNTIME_KEY = value
        _CACHE = (0.0, ())


def open_cloud(path, payload=None):
    key = active_key()
    if not key:
        raise CloudError("Ключ Cloud.ru не настроен.")
    headers = {"Authorization": f"Bearer {key}", "Accept": "application/json"}
    data = None
    if payload is not None:
        headers.update({"Content-Type": "application/json", "Accept": "text/event-stream"})
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    try:
        return _OPENER.open(request.Request(BASE + path, data=data, headers=headers), timeout=35)
    except error.HTTPError as exc:
        status = exc.code
        exc.close()
        friendly = {400:"Cloud.ru отклонил параметры запроса.", 401:"Cloud.ru не принял ключ.",
                    402:"Проверьте баланс Cloud.ru.", 403:"У ключа нет доступа к операции.",
                    404:"Модель больше недоступна для этого ключа.", 429:"Достигнут лимит Cloud.ru."}
        raise CloudError(friendly.get(status, f"Cloud.ru вернул ошибку HTTP {status}.")) from None
    except (OSError, ValueError, HTTPException):
        raise CloudError("Не удалось подключиться к Cloud.ru.") from None


def models():
    # The catalog also contains embedding, OCR and other non-chat models.
    # Limit the UI to explicitly allowed text model IDs present for this key.
    global _CACHE
    allowed = tuple(dict.fromkeys((*DEFAULT_MODELS, *(
        item.strip() for item in os.environ.get("TENSAIRA_CLOUD_MODELS", "").split(",")
        if MODEL_ID.fullmatch(item.strip())
    ))))[:32]
    with _LOCK:
        until, saved = _CACHE
        if until > time.monotonic():
            return saved
        with open_cloud("/models") as response:
            try:
                raw = response.read(1024 * 1024 + 1)
                if len(raw) > 1024 * 1024:
                    raise ValueError()
                objects = json.loads(raw)["data"]
                if not isinstance(objects, list):
                    raise ValueError()
                available = {x["id"].lower(): x["id"] for x in objects if isinstance(x, dict)
                             and isinstance(x.get("id"), str) and MODEL_ID.fullmatch(x["id"])}
            except (OSError, KeyError, TypeError, ValueError, HTTPException):
                raise CloudError("Не удалось прочитать список моделей Cloud.ru.") from None
        found = tuple(available[x.lower()] for x in allowed if x.lower() in available)
        _CACHE = (time.monotonic() + 120.0, found)
        return found


def text_events(source):
    """Decode bounded SSE records and expose only user-visible delta.content."""
    fields = []
    count = 0
    complete = False
    deadline = time.monotonic() + 120
    while True:
        raw = source.readline(262145)
        count += len(raw)
        if len(raw) > 262144 or count > 4 * 1024 * 1024 or time.monotonic() > deadline:
            raise CloudError("Поток Cloud.ru превысил допустимый размер или время.")
        if raw:
            line = raw.decode("utf-8").rstrip("\r\n")
            if line.startswith("data:"):
                fields.append(line[5:].lstrip(" "))
            if line:
                continue
        if fields:
            item = "\n".join(fields)
            fields.clear()
            if item == "[DONE]":
                return
            try:
                decoded = json.loads(item)
                if not isinstance(decoded, dict) or decoded.get("error"):
                    raise ValueError()
                choices = decoded.get("choices") or []
                first = choices[0] if choices else {}
                delta = (first.get("delta") or {}).get("content")
                if isinstance(delta, str) and delta:
                    delta.encode("utf-8")
                    yield delta
                complete = complete or first.get("finish_reason") in ("stop", "length")
                if first.get("finish_reason") == "content_filter":
                    raise CloudError("Ответ остановлен фильтром Cloud.ru.")
            except (AttributeError, IndexError, KeyError, TypeError, ValueError):
                raise CloudError("Cloud.ru вернул неподдерживаемый фрагмент ответа.") from None
        if not raw:
            if complete:
                return
            raise CloudError("Соединение с Cloud.ru прервалось до конца ответа.")


def stream(model, messages):
    payload = {"model": model, "messages": messages, "stream": True, "max_tokens": TOKEN_LIMIT}
    try:
        with open_cloud("/chat/completions", payload) as source:
            yield from text_events(source)
    except (OSError, UnicodeError, HTTPException):
        raise CloudError("Не удалось дочитать ответ Cloud.ru.") from None
