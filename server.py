"""Local-only HTTP server and SQLite storage for Tensaira."""
import argparse
import getpass
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import socket
import sqlite3
import sys
import unicodedata
import urllib.request
from urllib.parse import urlsplit
import warnings
import webbrowser

import cloudru
import lessons
import wiki_graph
from cloud_credentials import KeyStore

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("TENSAIRA_DATA", ROOT / "data")).resolve()
DIST = ROOT / "dist"
KEYS = KeyStore(DATA / "cloudru.dpapi")
GROUPS = ("Память", "Знания", "Навыки", "Опыт", "Личность", "Документы",
          "Проекты", "Решения", "Идеи", "Задачи", "Истории", "Связи")
IMPORT_LIMIT = 100
FILE_LIMIT = 256 * 1024
BATCH_TEXT_LIMIT = 4 * 1024 * 1024
IMPORT_REQUEST_LIMIT = 9 * 1024 * 1024

@contextmanager
def db():
    conn = sqlite3.connect(DATA / "tensaira.sqlite3", timeout=5)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        with conn:
            yield conn
    finally:
        conn.close()

def init():
    DATA.mkdir(parents=True, exist_ok=True)
    with db() as c:
        c.execute("PRAGMA journal_mode=WAL")
        c.executescript("""
        CREATE TABLE IF NOT EXISTS entries (
          id INTEGER PRIMARY KEY, category TEXT NOT NULL, title TEXT NOT NULL,
          body TEXT NOT NULL, demo INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS entry_pins (
          entry_id INTEGER PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY, body TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS message_matches (
          message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
          ordinal INTEGER NOT NULL,
          PRIMARY KEY (message_id, entry_id)
        );
        CREATE INDEX IF NOT EXISTS message_matches_by_entry ON message_matches(entry_id);
        CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS preferences (name TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS document_imports (
          source TEXT NOT NULL, relative_path TEXT NOT NULL,
          entry_id INTEGER NOT NULL UNIQUE REFERENCES entries(id) ON DELETE CASCADE,
          PRIMARY KEY (source, relative_path)
        );
        """ + wiki_graph.SCHEMA + lessons.SCHEMA)
        c.execute("BEGIN IMMEDIATE")
        columns = {row["name"] for row in c.execute("PRAGMA table_info(messages)")}
        if "role" not in columns:
            c.execute("ALTER TABLE messages ADD COLUMN role TEXT NOT NULL DEFAULT 'user'")
        if "model" not in columns:
            c.execute("ALTER TABLE messages ADD COLUMN model TEXT")
        if c.execute("INSERT OR IGNORE INTO settings VALUES ('demo_v1')").rowcount:
            c.executemany("INSERT INTO entries(category,title,body,demo) VALUES(?,?,?,1)", (
                (group, title, "Демонстрационная запись. Она показывает, как записи этого раздела появляются на орбите.")
                for group in GROUPS for title in (f"{group}: первая звезда", f"{group}: заметка", f"{group}: наблюдение")
            ))
        wiki_graph.rebuild(c)

def memory_ids(value):
    if not isinstance(value, list) or len(value) > 8:
        raise ValueError()
    if any(type(i) is not int or not 1 <= i < (1 << 63) for i in value):
        raise ValueError()
    return list(dict.fromkeys(value))


def save_matches(c, msg_id, ids):
    c.executemany("""
        INSERT INTO message_matches(message_id,entry_id,ordinal)
        SELECT ?, id, ? FROM entries WHERE id=? AND demo=0
          AND NOT EXISTS (SELECT 1 FROM lessons WHERE entry_id=entries.id AND cancelled=1)
    """, [(msg_id, ordinal, entry_id) for ordinal, entry_id in enumerate(ids)])


def messages_with_matches(c, msg_id=None):
    rows = ([dict(row) for row in c.execute("SELECT * FROM messages ORDER BY id")] if msg_id is None else
            [dict(c.execute("SELECT * FROM messages WHERE id=?", (msg_id,)).fetchone())])
    if not rows:
        return rows
    by_id = {row["id"]: row for row in rows}
    for ref in c.execute("""
        SELECT m.message_id, e.id, e.title, e.category, d.source AS import_source, d.relative_path AS import_path, l.takeaway AS lesson_takeaway
        FROM message_matches m JOIN entries e ON e.id=m.entry_id
        LEFT JOIN document_imports d ON d.entry_id=e.id
        LEFT JOIN lessons l ON l.entry_id=e.id AND l.cancelled=0
    """ + (" WHERE m.message_id=?" if msg_id is not None else "") +
                         " ORDER BY m.message_id,m.ordinal", (msg_id,) if msg_id is not None else ()):
        ref = dict(ref)
        by_id[ref.pop("message_id")].setdefault("memory_matches", []).append(ref)
    return rows


def default_model():
    with db() as c:
        row = c.execute("SELECT value FROM preferences WHERE name='cloud_default_model'").fetchone()
    return row["value"] if row else ""


def save_default_model(value):
    with db() as c:
        c.execute("""
            INSERT INTO preferences(name,value) VALUES ('cloud_default_model',?)
            ON CONFLICT(name) DO UPDATE SET value=excluded.value
        """, (value,))


def cloud_state():
    return {**KEYS.state(), "saved_model": default_model()}


class LocalServer(ThreadingHTTPServer):
    def server_bind(self):
        if os.name == "nt":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            self.allow_reuse_address = False
        return super().server_bind()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIST), **kwargs)

    def json(self, status, value):
        raw = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
        super().end_headers()

    def trusted_host(self):
        return self.headers.get("Host", "") == f"127.0.0.1:{self.server.server_port}"

    def do_GET(self):
        if not self.trusted_host():
            return self.json(403, {"error": "Доступен только локальный адрес."})
        path = urlsplit(self.path).path
        if path == "/api/cloud/settings":
            return self.json(200, cloud_state())
        if path == "/api/cloud/models":
            state = cloud_state()
            empty_catalog = {"models": [], "other_models": [], "total_models": 0}
            if not state["configured"]:
                return self.json(200, {**state, **empty_catalog})
            try:
                return self.json(200, {**state, **cloudru.catalog()})
            except cloudru.CloudError as exc:
                return self.json(200, {**state, **empty_catalog, "error": str(exc)})
        if path == "/api/status":
            return self.json(200, {"app": "tensaira", "data": str(DATA)})
        if path == "/api/graph":
            with db() as c:
                c.execute("BEGIN")
                graph = wiki_graph.read(c, include_choices=urlsplit(self.path).query == "choices=1")
            return self.json(200, graph)
        if path == "/api/entries":
            with db() as c:
                rows = [dict(row) for row in c.execute("""
                    SELECT entries.*, document_imports.source AS import_source,
                           document_imports.relative_path AS import_path,
                           entry_pins.entry_id IS NOT NULL AS pinned,
                           CASE WHEN lessons.entry_id IS NULL THEN NULL
                                WHEN lessons.cancelled=1 THEN 'cancelled' ELSE 'active' END AS lesson
                    FROM entries LEFT JOIN document_imports ON document_imports.entry_id=entries.id
                    LEFT JOIN entry_pins ON entry_pins.entry_id=entries.id
                    LEFT JOIN lessons ON lessons.entry_id=entries.id
                    ORDER BY entries.id
                """)]
            for row in rows:
                row["demo"] = bool(row["demo"])
                row["pinned"] = bool(row["pinned"])
            return self.json(200, rows)
        if path == "/api/lessons/pending":
            with db() as c:
                return self.json(200, lessons.pending(c))
        if path == "/api/messages":
            with db() as c:
                c.execute("BEGIN")
                return self.json(200, messages_with_matches(c))
        if path.startswith("/api/"):
            return self.json(404, {"error": "Маршрут не найден."})
        if path in ("/", "/index.html"):
            # Never keep an old HTML entry page after installing a new bundle.
            try:
                page = (DIST / "index.html").read_bytes()
            except OSError:
                return self.send_error(404)
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(page)))
            self.end_headers()
            self.wfile.write(page)
            return
        return super().do_GET()

    def do_POST(self):
        origin = self.headers.get("Origin")
        if not self.trusted_host() or origin not in (None, f"http://127.0.0.1:{self.server.server_port}"):
            return self.json(403, {"error": "Доступен только локальный адрес."})
        path = urlsplit(self.path).path
        if path not in ("/api/entries", "/api/entries/pin", "/api/messages", "/api/import",
                        "/api/cloud/chat", "/api/cloud/settings", "/api/graph/choose", "/api/lessons", "/api/lessons/review"):
            return self.json(404, {"error": "Маршрут не найден."})
        if self.headers.get_content_type() != "application/json":
            return self.json(415, {"error": "Ожидается JSON."})
        try:
            n = int(self.headers.get("Content-Length", "0"))
            limit = IMPORT_REQUEST_LIMIT if path == "/api/import" else 32_000
            if n > limit:
                return self.json(413, {"error": "Слишком много данных для одного запроса."})
            if n <= 0:
                raise ValueError()
            value = json.loads(self.rfile.read(n))
            if not isinstance(value, dict):
                raise ValueError()
            if path == "/api/cloud/settings":
                return self.update_cloud_settings(value)
            if path == "/api/lessons":
                return self.lesson_details(value)
            if path == "/api/lessons/review":
                return self.lesson_review(value)
            if path == "/api/cloud/chat":
                body = clean(value.get("body"), 4000)
                body.encode("utf-8")
                if lessons.PREFIX.match(body):
                    return self.json(400, {"error": "Уроки сохраняются только в локальный дневник."})
                model = clean(value.get("model"), 160)
                return self.cloud_chat(model, body, value.get("allow_paid"), memory_ids(value.get("memory_ids", [])))
            if path == "/api/entries/pin":
                entry_id, pinned = value.get("id"), value.get("pinned")
                if type(entry_id) is not int or not 1 <= entry_id < (1 << 63) or type(pinned) is not bool:
                    return self.json(400, {"error": "Укажите номер записи и состояние закрепления."})
                return self.update_entry_pin(entry_id, pinned)
            if path == "/api/graph/choose":
                source, target = value.get("source_id"), value.get("target_id")
                title = clean(value.get("title"), 4000)
                if any(type(x) is not int or not 1 <= x < (1 << 63) for x in (source, target)):
                    raise ValueError()
                try:
                    with db() as c:
                        c.execute("BEGIN IMMEDIATE")
                        before = wiki_graph.edge_pairs(c)
                        wiki_graph.choose(c, source, title, target)
                        trace = wiki_graph.delta(before, wiki_graph.rebuild(c))
                except ValueError as err:
                    return self.json(409, {"error": str(err)})
                return self.json(200, {"trace": trace})
            if path == "/api/import":
                try:
                    source, category, files = parse_import(value)
                except (ValueError, RecursionError) as err:
                    return self.json(400, {"error": str(err) or "Некорректные данные импорта."})
                return self.json(200, save_import(source, category, files))
            body = clean(value.get("body"), 4000)
            if path == "/api/messages":
                matches = memory_ids(value.get("memory_ids", []))
                body.encode("utf-8")
                try:
                    lesson_command = lessons.parse(body)
                except ValueError as exc:
                    return self.json(400, {"error": str(exc)})
            if path == "/api/entries":
                title, category = clean(value.get("title"), 100), value.get("category")
                if category not in GROUPS:
                    raise ValueError()
        except (ValueError, RecursionError):
            return self.json(400, {"error": "Проверьте заполнение полей и длину текста."})
        with db() as c:
            if path == "/api/entries":
                row_id = c.execute("INSERT INTO entries(category,title,body) VALUES(?,?,?)",
                                   (category, title, body)).lastrowid
                before = wiki_graph.edge_pairs(c)
                trace = wiki_graph.delta(before, wiki_graph.rebuild(c))
                row = {"id": row_id, "category": category, "title": title, "body": body, "demo": False,
                       "trace": trace, "pinned": False}
            else:
                row_id = c.execute("INSERT INTO messages(body) VALUES(?)", (body,)).lastrowid
                if lesson_command:
                    event = lessons.observe(c, row_id, lesson_command)
                else:
                    save_matches(c, row_id, matches)
                    lessons.record_recall(c, row_id, matches)
                    event = lessons.learn_from_text(c, row_id, body)
                if event and event["state"] == "learned":
                    wiki_graph.rebuild(c)
                row = messages_with_matches(c, row_id)[0]
                if event:
                    row["lesson_event"] = event
        return self.json(201, row)

    def lesson_review(self, value):
        key, action = value.get("draft_id"), value.get("action")
        if (not isinstance(key, str) or len(key) != 64 or any(ch not in "0123456789abcdef" for ch in key)
                or action not in ("approve", "dismiss")):
            return self.json(400, {"error": "Выберите черновик урока и действие."})
        with db() as c:
            c.execute("BEGIN IMMEDIATE")
            result = lessons.review(c, key, action)
            if result and result["entry_id"]:
                wiki_graph.rebuild(c)
        return self.json(200, result) if result else self.json(404, {"error": "Черновик уже обработан."})

    def lesson_details(self, value):
        entry_id, action = value.get("id"), value.get("action", "read")
        if type(entry_id) is not int or not 1 <= entry_id < (1 << 63) or action not in ("read", "cancel", "restore"):
            return self.json(400, {"error": "Укажите урок и действие."})
        with db() as c:
            c.execute("BEGIN" if action == "read" else "BEGIN IMMEDIATE")
            if action != "read":
                c.execute("UPDATE lessons SET cancelled=? WHERE entry_id=?", (int(action == "cancel"), entry_id))
            data = lessons.read(c, entry_id)
        return self.json(200, data) if data else self.json(404, {"error": "Урок не найден."})

    def update_entry_pin(self, entry_id, pinned):
        with db() as c:
            c.execute("BEGIN IMMEDIATE")
            exists = c.execute("SELECT 1 FROM entries WHERE id=?", (entry_id,)).fetchone() is not None
            if exists and pinned:
                c.execute("INSERT OR IGNORE INTO entry_pins(entry_id) VALUES(?)", (entry_id,))
            elif exists:
                c.execute("DELETE FROM entry_pins WHERE entry_id=?", (entry_id,))
        if not exists:
            return self.json(404, {"error": "Запись не найдена."})
        return self.json(200, {"id": entry_id, "pinned": pinned})

    def update_cloud_settings(self, data):
        try:
            action = data.get("action")
            if action == "save_key":
                KEYS.save(data.get("key"))
            elif action == "forget_key":
                KEYS.forget()
                save_default_model("")
            elif action == "set_model":
                model = data.get("model")
                if not isinstance(model, str) or len(model) > 160:
                    raise ValueError("Укажите допустимую модель.")
                if model and model not in cloudru.models():
                    raise ValueError("Эта модель недоступна с текущим ключом Cloud.ru.")
                save_default_model(model)
            else:
                raise ValueError("Неизвестная настройка Cloud.ru.")
        except ValueError as exc:
            return self.json(400, {"error": str(exc)})
        except cloudru.CloudError as exc:
            return self.json(502, {"error": str(exc)})
        except OSError:
            return self.json(500, {"error": "Не удалось записать или удалить защищённый ключ на этом компьютере."})
        return self.json(200, cloud_state())

    def cloud_chat(self, model, body, allow_paid, local_matches):
        if allow_paid is not True:
            return self.json(400, {"error": "Для генерации подтвердите отправку в Cloud.ru."})
        if not cloudru.configured():
            return self.json(503, {"error": "Ключ Cloud.ru не настроен."})
        try:
            if model not in cloudru.models():
                return self.json(400, {"error": "Выберите доступную текстовую модель Cloud.ru."})
        except cloudru.CloudError as exc:
            return self.json(502, {"error": str(exc)})
        with db() as c:
            previous = c.execute(
                "SELECT role, body FROM messages WHERE model=? ORDER BY id DESC LIMIT 6", (model,)
            ).fetchall()
            user_id = c.execute("INSERT INTO messages(body,role,model) VALUES(?, 'user', ?)", (body, model)).lastrowid
            lessons.record_recall(c, user_id, local_matches)
            event = lessons.learn_from_text(c, user_id, body)
            if event and event["state"] == "learned":
                wiki_graph.rebuild(c)
            sent = dict(c.execute("SELECT * FROM messages WHERE id=?", (user_id,)).fetchone())
            if event:
                sent["lesson_event"] = event
        # Keep the recent cloud dialogue bounded; local-only notes and documents are excluded.
        remaining, history = 8000, []
        for row in previous:
            if not remaining:
                break
            snippet = row["body"][:min(2500, remaining)]
            history.append({"role": row["role"], "content": snippet})
            remaining -= len(snippet)
        history.reverse()
        while history and history[0]["role"] == "assistant":
            history.pop(0)
        history.append({"role": "user", "content": body})
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

        def emit(event, **details):
            self.wfile.write(json.dumps({"type": event, **details}, ensure_ascii=False).encode("utf-8") + b"\n")
            self.wfile.flush()

        parts, length = [], 0
        upstream = cloudru.stream(model, history)
        try:
            emit("saved", message=sent, history_count=len(history) - 1)
            for part in upstream:
                length += len(part)
                if length > 64_000:
                    raise cloudru.CloudError("Ответ превысил локальный лимит.")
                parts.append(part)
                emit("delta", text=part)
            answer = "".join(parts)
            if not answer.strip():
                raise cloudru.CloudError("Cloud.ru не вернул текст ответа.")
            with db() as c:
                mid = c.execute("INSERT INTO messages(body,role,model) VALUES(?, 'assistant', ?)", (answer, model)).lastrowid
                # Atlas annotations stay in local SQLite; only dialogue was sent upstream.
                save_matches(c, mid, local_matches)
                row = messages_with_matches(c, mid)[0]
            emit("done", message=row)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except cloudru.CloudError as exc:
            try:
                emit("error", error=str(exc))
            except (BrokenPipeError, ConnectionResetError):
                pass
        finally:
            upstream.close()


def parse_import(value):
    """Validate user-selected text data, never resolve the supplied paths on disk."""
    source = unicodedata.normalize("NFC", clean(value.get("source"), 120))
    if any(ord(ch) < 32 for ch in source):
        raise ValueError("Недопустимое название источника.")
    source.encode("utf-8")
    category, items = value.get("category"), value.get("files")
    if category not in GROUPS:
        raise ValueError("Выберите раздел карты.")
    if not isinstance(items, list) or not 1 <= len(items) <= IMPORT_LIMIT:
        raise ValueError("За раз можно импортировать от 1 до 100 файлов.")
    seen, files, total = set(), [], 0
    for item in items:
        if not isinstance(item, dict):
            raise ValueError("Недопустимая запись в списке файлов.")
        path, body = item.get("path"), item.get("body")
        if not isinstance(path, str) or not 1 <= len(path) <= 1024:
            raise ValueError("Слишком длинное или пустое имя файла.")
        path = unicodedata.normalize("NFC", path)
        path.encode("utf-8")
        parts = path.split("/")
        if any(part in ("", ".", "..") for part in parts) or any(
                ord(ch) < 32 or ch in "\\:" for ch in path):
            raise ValueError("Нужен безопасный относительный путь к файлу.")
        filename, extension = os.path.splitext(parts[-1])
        if extension.lower() not in (".txt", ".md", ".markdown"):
            raise ValueError("Поддерживаются только TXT и Markdown.")
        if path in seen:
            raise ValueError("Во входном списке есть одинаковые пути.")
        if not isinstance(body, str) or chr(0) in body:
            raise ValueError("В файле должен быть текст UTF-8.")
        size = len(body.encode("utf-8"))
        if size > FILE_LIMIT:
            raise ValueError("Один файл может занимать не больше 256 КиБ.")
        total += size
        if total > BATCH_TEXT_LIMIT:
            raise ValueError("Общий размер текста не должен превышать 4 МиБ.")
        seen.add(path)
        files.append((path, filename.strip()[:100] or parts[-1][:100], body))
    return source, category, files


def save_import(source, category, files):
    counts = dict(added=0, updated=0, unchanged=0)
    changed = []
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        for path, title, body in files:
            prior = c.execute("""
                SELECT entries.id, entries.title, entries.body, entries.category
                FROM document_imports JOIN entries ON entries.id=document_imports.entry_id
                WHERE document_imports.source=? AND document_imports.relative_path=?
            """, (source, path)).fetchone()
            if prior is None:
                entry_id = c.execute("INSERT INTO entries(category,title,body) VALUES(?,?,?)",
                                     (category, title, body)).lastrowid
                c.execute("INSERT INTO document_imports(source,relative_path,entry_id) VALUES(?,?,?)",
                          (source, path, entry_id))
                counts["added"] += 1
                changed.append(entry_id)
            elif (prior["title"], prior["body"], prior["category"]) == (title, body, category):
                counts["unchanged"] += 1
            else:
                c.execute("UPDATE entries SET category=?, title=?, body=? WHERE id=?",
                          (category, title, body, prior["id"]))
                counts["updated"] += 1
                changed.append(prior["id"])
        before = wiki_graph.edge_pairs(c) if changed else set()
        after = wiki_graph.rebuild(c) if changed else set()
        return {**counts, "changed_ids": changed, "trace": wiki_graph.delta(before, after)}


def clean(value, limit):
    if not isinstance(value, str) or not (0 < len(value.strip()) <= limit):
        raise ValueError()
    return value.strip()

def own_instance(port):
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(
                f"http://127.0.0.1:{port}/api/status", timeout=.35) as res:
            return json.load(res) == {"app": "tensaira", "data": str(DATA)}
    except (OSError, ValueError):
        return False

def ready(url, should_open):
    print(url, flush=True)
    if should_open:
        webbrowser.open(url)


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--open", action="store_true")
    parser.add_argument("--cloud", action="store_true", help="enter Cloud.ru key for this session")
    args = parser.parse_args(argv)
    if not (1024 <= args.port <= 65516):
        parser.error("port must be 1024–65516")
    if not (DIST / "index.html").is_file():
        parser.exit(1, "Frontend missing. Run npm ci and npm run build first.\n")
    KEYS.load()
    if args.cloud and not cloudru.configured():
        if any(own_instance(port) for port in range(args.port, args.port + 20)):
            parser.exit(1, "Close the existing Tensaira window before starting a Cloud.ru session.\n")
        if not sys.stdin.isatty():
            parser.exit(1, "Cloud.ru key input requires an interactive console or CLOUDRU_API_KEY.\n")
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                key = getpass.getpass("Cloud.ru API key (this session only, Enter to skip): ").strip()
        except getpass.GetPassWarning:
            parser.exit(1, "Hidden input unavailable. Use CLOUDRU_API_KEY instead.\n")
        except (EOFError, KeyboardInterrupt):
            return
        if key:
            cloudru.set_runtime_key(key)
            KEYS.source = "session"
    init()
    for port in range(args.port, args.port + 20):
        url = f"http://127.0.0.1:{port}"
        if own_instance(port):
            ready(url, args.open)
            return
        try:
            httpd = LocalServer(("127.0.0.1", port), Handler)
        except OSError:
            if own_instance(port):
                ready(url, args.open)
                return
            continue
        with httpd:
            ready(url, args.open)
            try:
                httpd.serve_forever()
            except KeyboardInterrupt:
                pass
        return
    parser.exit(1, "No local port available.\n")

if __name__ == "__main__":
    main()
