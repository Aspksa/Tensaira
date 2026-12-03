"""Local-only HTTP server and SQLite storage for Tensaira."""
import argparse
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import socket
import sqlite3
import urllib.request
from urllib.parse import urlsplit
import webbrowser

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("TENSAIRA_DATA", ROOT / "data")).resolve()
DIST = ROOT / "dist"
GROUPS = ("Память", "Знания", "Навыки", "Опыт", "Личность", "Документы",
          "Проекты", "Решения", "Идеи", "Задачи", "Истории", "Связи")

@contextmanager
def db():
    conn = sqlite3.connect(DATA / "tensaira.sqlite3", timeout=5)
    conn.row_factory = sqlite3.Row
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
        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY, body TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY);
        """)
        if c.execute("INSERT OR IGNORE INTO settings VALUES ('demo_v1')").rowcount:
            c.executemany("INSERT INTO entries(category,title,body,demo) VALUES(?,?,?,1)", (
                (group, title, "Демонстрационная запись. Она показывает, как записи этого раздела появляются на орбите.")
                for group in GROUPS for title in (f"{group}: первая звезда", f"{group}: заметка", f"{group}: наблюдение")
            ))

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
        if path == "/api/status":
            return self.json(200, {"app": "tensaira", "data": str(DATA)})
        if path in ("/api/entries", "/api/messages"):
            table = "entries" if path.endswith("entries") else "messages"
            with db() as c:
                rows = [dict(row) for row in c.execute(f"SELECT * FROM {table} ORDER BY id")]
            if table == "entries":
                for row in rows:
                    row["demo"] = bool(row["demo"])
            return self.json(200, rows)
        if path.startswith("/api/"):
            return self.json(404, {"error": "Маршрут не найден."})
        return super().do_GET()

    def do_POST(self):
        origin = self.headers.get("Origin")
        if not self.trusted_host() or origin not in (None, f"http://127.0.0.1:{self.server.server_port}"):
            return self.json(403, {"error": "Доступен только локальный адрес."})
        path = urlsplit(self.path).path
        if path not in ("/api/entries", "/api/messages"):
            return self.json(404, {"error": "Маршрут не найден."})
        if self.headers.get_content_type() != "application/json":
            return self.json(415, {"error": "Ожидается JSON."})
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if not 0 < n <= 32_000:
                raise ValueError()
            value = json.loads(self.rfile.read(n))
            if not isinstance(value, dict):
                raise ValueError()
            body = clean(value.get("body"), 4000)
            if path == "/api/entries":
                title, category = clean(value.get("title"), 100), value.get("category")
                if category not in GROUPS:
                    raise ValueError()
        except (ValueError, UnicodeError):
            return self.json(400, {"error": "Проверьте заполнение полей и длину текста."})
        with db() as c:
            if path == "/api/entries":
                row_id = c.execute("INSERT INTO entries(category,title,body) VALUES(?,?,?)",
                                   (category, title, body)).lastrowid
                row = {"id": row_id, "category": category, "title": title, "body": body, "demo": False}
            else:
                row_id = c.execute("INSERT INTO messages(body) VALUES(?)", (body,)).lastrowid
                row = dict(c.execute("SELECT * FROM messages WHERE id=?", (row_id,)).fetchone())
        return self.json(201, row)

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


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--open", action="store_true")
    args = parser.parse_args()
    if not (1024 <= args.port <= 65516):
        parser.error("port must be 1024–65516")
    if not (DIST / "index.html").is_file():
        parser.exit(1, "Frontend missing. Run npm ci and npm run build first.\n")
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
