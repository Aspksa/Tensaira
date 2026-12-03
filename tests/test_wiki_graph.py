"""Integration tests for the local memory graph, with no Cloud.ru calls."""
from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest
from urllib.error import HTTPError

from test_server import request, run_server


def add(url, title, body="Заметка"):
    return request(url + "/api/entries", {"title": title, "body": body, "category": "Идеи"})[1]["id"]


def graph(url):
    status, payload = request(url + "/api/graph")
    if status != 200:
        raise AssertionError(status)
    return payload


def edge(source, target):
    return {"source_id": source, "target_id": target, "kind": "wiki"}


def issue(source, title, reason):
    return {"source_id": source, "title": title, "reason": reason}


class WikiGraphFlow(unittest.TestCase):
    def test_existing_database_is_backfilled_at_startup(self):
        with tempfile.TemporaryDirectory() as data:
            database = Path(data) / "tensaira.sqlite3"
            with closing(sqlite3.connect(database)) as conn, conn:
                conn.executescript("""
                    CREATE TABLE entries (
                      id INTEGER PRIMARY KEY, category TEXT NOT NULL, title TEXT NOT NULL,
                      body TEXT NOT NULL, demo INTEGER NOT NULL DEFAULT 0
                    );
                    INSERT INTO entries VALUES (12, 'Идеи', 'Глава', '[[Герой]] secret body', 0);
                    INSERT INTO entries VALUES (98, 'Идеи', 'Герой', 'private target', 0);
                """)
            with run_server(data) as url:
                self.assertEqual(graph(url), {"edges": [edge(12, 98)], "unresolved": []})
            with closing(sqlite3.connect(database)) as conn:
                self.assertEqual(conn.execute("SELECT * FROM wiki_edges").fetchall(), [(12, 98)])

    def test_late_target_ambiguity_and_reference_syntax(self):
        with tempfile.TemporaryDirectory() as data, run_server(data) as url:
            source = add(url, "Дневник", """[[дневник]] [[  Ёжик   в тумане | мой герой  ]]
[[ЁЖИК В ТУМАНЕ]] [[Второй]] [[Нет записи]] [[нет записи|дубль]]
`[[код]]` и `` `[[ещё код]]` ``
```md
[[блок кода]]
```
   ~~~ md
[[ещё блок кода]]
   ~~~
\\[[экранировано]] [[[лишние скобки]]] [[|только подпись]]
""")
            self.assertEqual(graph(url), {
                "edges": [],
                "unresolved": [issue(source, "Второй", "missing"),
                               issue(source, "Нет записи", "missing"),
                               issue(source, "Ёжик в тумане", "missing")],
            })
            hero = add(url, "Ёжик в тумане", "[[Дневник]]")
            second = add(url, "второй")
            self.assertEqual(graph(url), {
                "edges": [edge(source, hero), edge(source, second), edge(hero, source)],
                "unresolved": [issue(source, "Нет записи", "missing")],
            })
            add(url, "ёЖИК   в тумане")
            self.assertEqual(graph(url), {
                "edges": [edge(source, second), edge(hero, source)],
                "unresolved": [issue(source, "Нет записи", "missing"),
                               issue(source, "Ёжик в тумане", "ambiguous")],
            })

    def test_import_update_removes_edges_keeps_identity_and_resolves_unambiguous_titles(self):
        with tempfile.TemporaryDirectory() as data, run_server(data) as url:
            payload = {"source": "Архив", "category": "Документы",
                       "files": [{"path": "история.md", "body": "[[цель]]"},
                                 {"path": "цель.md", "body": "единственная цель"}]}
            self.assertEqual(request(url + "/api/import", payload)[1]["added"], 2)
            imported = {row["import_path"]: row["id"] for row in request(url + "/api/entries")[1]
                        if row["import_source"] == "Архив"}
            source, target = imported["история.md"], imported["цель.md"]
            self.assertEqual(graph(url), {"edges": [edge(source, target)], "unresolved": []})
            add(url, "ЦЕЛЬ")
            self.assertEqual(graph(url), {"edges": [], "unresolved": [issue(source, "цель", "ambiguous")]})
            payload["files"][0]["body"] = "Новая версия: [[другая]]"
            self.assertEqual(request(url + "/api/import", payload)[1]["updated"], 1)
            self.assertEqual(graph(url), {"edges": [], "unresolved": [issue(source, "другая", "missing")]})
            other = add(url, "Другая")
            self.assertEqual(graph(url), {"edges": [edge(source, other)], "unresolved": []})
            payload["files"][0]["body"] = "Удалена последняя ссылка"
            self.assertEqual(request(url + "/api/import", payload)[1]["updated"], 1)
            self.assertEqual(graph(url), {"edges": [], "unresolved": []})

    def test_trace_records_actual_change_and_manual_choice_survives_restart(self):
        with tempfile.TemporaryDirectory() as data:
            with run_server(data) as url:
                item = request(url + "/api/entries", {
                    "title": "Источник", "body": "[[Имя]]", "category": "Идеи",
                })[1]
                source = item["id"]
                self.assertEqual(item["trace"]["added_count"], 0)
                imported = {"source": "Архив", "category": "Документы",
                            "files": [{"path": "папка/Имя.md", "body": "первый"}]}
                first_import = request(url + "/api/import", imported)[1]
                target = first_import["changed_ids"][0]
                self.assertEqual(first_import["trace"]["added"], [edge(source, target)])
                same = request(url + "/api/import", imported)[1]
                self.assertEqual((same["changed_ids"], same["trace"]["added_count"]), ([], 0))
                duplicate = request(url + "/api/entries", {
                    "title": "ИМЯ", "body": "второй", "category": "Идеи",
                })[1]
                self.assertEqual(duplicate["trace"]["removed"], [edge(source, target)])
                status, choices = request(url + "/api/graph?choices=1")
                self.assertEqual(status, 200)
                self.assertEqual(choices["unresolved"][0]["candidates"], [target, duplicate["id"]])
                route = url + "/api/graph/choose"
                with self.assertRaises(HTTPError) as rejected:
                    request(route, {"source_id": source, "title": "Имя", "target_id": source})
                self.assertEqual(rejected.exception.code, 409)
                status, result = request(route, {"source_id": source, "title": "Имя", "target_id": target})
                self.assertEqual(status, 200)
                self.assertEqual(result["trace"]["added"], [edge(source, target)])
                self.assertEqual(graph(url)["unresolved"], [])
            with run_server(data) as url:
                self.assertEqual(graph(url), {"edges": [edge(source, target)], "unresolved": []})
