"""Resolve explicit wiki links between local entries, without calling a model."""
from collections import defaultdict
import re
import unicodedata


SCHEMA = """
CREATE TABLE IF NOT EXISTS wiki_edges (
  source_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  target_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  PRIMARY KEY (source_id, target_id),
  CHECK (source_id <> target_id)
);
CREATE INDEX IF NOT EXISTS wiki_edges_by_target ON wiki_edges(target_id);
CREATE TABLE IF NOT EXISTS wiki_choices (
  source_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  title_key TEXT NOT NULL,
  target_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  PRIMARY KEY (source_id, title_key),
  CHECK (source_id <> target_id)
);
CREATE TABLE IF NOT EXISTS wiki_unresolved (
  source_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  title_key TEXT NOT NULL,
  title TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('ambiguous', 'missing')),
  PRIMARY KEY (source_id, title_key)
);
"""

_FENCE = re.compile(r'^ {0,3}(`{3,}|~{3,})(.*)$')
_TICKS = re.compile(r'`+')
_LINK = re.compile(r'(?<!\[)\[\[([^\[\]\r\n]+)\]\](?!\])')


def _display_title(value):
    return " ".join(unicodedata.normalize("NFC", value).split())


def _key(value):
    return unicodedata.normalize("NFC", _display_title(value).casefold())


def _escaped(text, start):
    end = start
    while start and text[start - 1] == "\\":
        start -= 1
    return (end - start) % 2 == 1


def _prose_blocks(body):
    """Split at fences and blank lines; fences can be backticks or tildes."""
    fence = None
    lines = []
    for line in body.splitlines():
        marker = _FENCE.match(line)
        if fence:
            if marker and marker[1][0] == fence[0] and len(marker[1]) >= len(fence) and not marker[2].strip():
                fence = None
        elif marker and (marker[1][0] == "~" or "`" not in marker[2]):
            if lines:
                yield "\n".join(lines)
                lines = []
            fence = marker[1]
        elif not line.strip():
            if lines:
                yield "\n".join(lines)
                lines = []
        else:
            lines.append(line)
    if lines:
        yield "\n".join(lines)


def _prose_spans(text):
    """Skip balanced Markdown inline code spans; unmatched backticks are text."""
    runs = list(_TICKS.finditer(text))
    next_same = {}
    close_at = {}
    for i in range(len(runs) - 1, -1, -1):
        size = len(runs[i][0])
        close_at[i] = next_same.get(size)
        next_same[size] = i
    i = start = 0
    while i < len(runs):
        close = close_at[i]
        if close is not None and not _escaped(text, runs[i].start()):
            yield text[start:runs[i].start()]
            start = runs[close].end()
            i = close + 1
        else:
            i += 1
    yield text[start:]


def _references(body):
    # Fast path for the common case of unlinked notes.
    if "[[" not in body:
        return
    for block in _prose_blocks(body):
        for span in _prose_spans(block):
            for match in _LINK.finditer(span):
                if not _escaped(span, match.start()):
                    title = _display_title(match[1].partition("|")[0])
                    if title:
                        yield title


def edge_pairs(conn):
    return {tuple(row) for row in conn.execute("SELECT source_id, target_id FROM wiki_edges")}


def delta(before, after):
    def describe(pairs):
        return [{"source_id": src, "target_id": dst, "kind": "wiki"}
                for src, dst in sorted(pairs)[:100]]
    added, removed = after - before, before - after
    return {"added": describe(added), "removed": describe(removed),
            "added_count": len(added), "removed_count": len(removed)}


def choose(conn, source, title, target):
    key = _key(title)
    issue = conn.execute(
        "SELECT 1 FROM wiki_unresolved WHERE source_id=? AND title_key=? AND reason='ambiguous'",
        (source, key),
    ).fetchone()
    row = conn.execute("SELECT title, demo FROM entries WHERE id=?", (target,)).fetchone()
    if not issue or not row or row["demo"] or _key(row["title"]) != key or source == target:
        raise ValueError("Эта запись больше не подходит. Обновите карту.")
    conn.execute(
        "INSERT INTO wiki_choices VALUES (?,?,?) ON CONFLICT(source_id,title_key)"
        " DO UPDATE SET target_id=excluded.target_id",
        (source, key, target),
    )


def rebuild(conn):
    """Refresh the graph inside the caller's entry write transaction."""
    targets = defaultdict(list)
    for row in conn.execute("SELECT id, title FROM entries ORDER BY id"):
        targets[_key(row["title"])].append(row["id"])
    choices = {(row["source_id"], row["title_key"]): row["target_id"]
               for row in conn.execute("SELECT * FROM wiki_choices")}
    edges = []
    issues = []
    valid_choices = set()
    for row in conn.execute("SELECT id, body FROM entries ORDER BY id"):
        source = row["id"]
        seen = set()
        for title in _references(row["body"]):
            key = _key(title)
            if key in seen:
                continue
            seen.add(key)
            matches = targets.get(key, [])
            choice = choices.get((source, key))
            if choice in matches and choice != source:
                valid_choices.add((source, key))
                edges.append((source, choice))
            elif len(matches) == 1:
                if matches[0] != source:
                    edges.append((source, matches[0]))
            else:
                issues.append((source, key, title, "ambiguous" if matches else "missing"))
    conn.executemany("DELETE FROM wiki_choices WHERE source_id=? AND title_key=?",
                     choices.keys() - valid_choices)
    edges = set(edges)
    conn.execute("DELETE FROM wiki_edges")
    conn.execute("DELETE FROM wiki_unresolved")
    conn.executemany("INSERT INTO wiki_edges VALUES (?, ?)", edges)
    conn.executemany("INSERT INTO wiki_unresolved VALUES (?, ?, ?, ?)", issues)
    return edges


def read(conn, include_choices=False):
    edges = [dict(row) for row in conn.execute(
        "SELECT source_id, target_id, 'wiki' AS kind FROM wiki_edges ORDER BY source_id, target_id"
    )]
    unresolved = [dict(row) for row in conn.execute(
        "SELECT source_id, title, reason FROM wiki_unresolved ORDER BY source_id, title_key"
    )]
    if include_choices and any(row["reason"] == "ambiguous" for row in unresolved):
        targets = defaultdict(list)
        for row in conn.execute("SELECT id, title FROM entries WHERE demo=0 ORDER BY id"):
            targets[_key(row["title"])].append(row["id"])
        for row in unresolved:
            if row["reason"] == "ambiguous":
                row["candidates"] = [i for i in targets[_key(row["title"])] if i != row["source_id"]]
    return {"edges": edges, "unresolved": unresolved}
