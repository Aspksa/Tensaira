"""Local lesson journal and the sources behind each lesson."""
import hashlib
import re
import unicodedata

import lesson_inference

SCHEMA = """
CREATE TABLE IF NOT EXISTS lessons (
  key TEXT PRIMARY KEY, situation TEXT NOT NULL, takeaway TEXT NOT NULL,
  entry_id INTEGER UNIQUE REFERENCES entries(id) ON DELETE CASCADE,
  cancelled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS lesson_sources (
  lesson_key TEXT NOT NULL REFERENCES lessons(key) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  PRIMARY KEY (lesson_key, message_id)
);
CREATE TABLE IF NOT EXISTS lesson_recalls (
  entry_id INTEGER NOT NULL REFERENCES lessons(entry_id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  PRIMARY KEY (entry_id, message_id)
);
"""
PREFIX = re.compile(r"^(?:(?:запомни )?урок|поправка) *:", re.I)


def parse(text):
    prefix = PREFIX.match(text)
    if not prefix:
        return None
    pieces = re.split(r"\s*(?:→|->)\s*", text[prefix.end():].strip(), maxsplit=1)
    if len(pieces) != 2 or not all(0 < len(part.strip()) <= 500 for part in pieces):
        raise ValueError("Формат: «Урок: что случилось → какой вывод»; до 500 знаков в каждой части.")
    situation, takeaway = (part.strip() for part in pieces)
    return situation, takeaway, not prefix[0].lower().startswith("поправка")


def key_for(situation, takeaway):
    normalized = [" ".join(unicodedata.normalize("NFC", part).casefold().split()).replace("ё", "е")
                  for part in (situation, takeaway)]
    # Length framing keeps a pair of arbitrary text fields unambiguous.
    return hashlib.sha256(f"{len(normalized[0])}:{''.join(normalized)}".encode()).hexdigest()


def create_entry(conn, key, situation, takeaway, automatic):
    title = re.sub(r"\s+", " ", takeaway if automatic else situation)[:100]
    body = f"{situation}\n\nУрок: {takeaway}" if automatic else f"Что случилось: {situation}\n\nУрок: {takeaway}"
    entry_id = conn.execute(
        "INSERT INTO entries(category,title,body) VALUES('Опыт',?,?)", (title, body)).lastrowid
    conn.execute("UPDATE lessons SET entry_id=? WHERE key=?", (entry_id, key))
    return entry_id


def observe(conn, message_id, command, *, automatic=False):
    situation, takeaway, explicit = command
    key = key_for(situation, takeaway)
    new = conn.execute("INSERT OR IGNORE INTO lessons(key,situation,takeaway) VALUES(?,?,?)",
                       (key, situation, takeaway)).rowcount
    known = conn.execute("SELECT entry_id,cancelled FROM lessons WHERE key=?", (key,)).fetchone()
    if known["cancelled"]:
        return {"state": "cancelled", "entry_id": known["entry_id"]}
    conn.execute("INSERT INTO lesson_sources VALUES(?,?)", (key, message_id))
    if known["entry_id"]:
        return {"state": "known", "entry_id": known["entry_id"]}
    if not explicit:
        if automatic:
            return {"state": "pending", "entry_id": None} if new else None
        if conn.execute("SELECT COUNT(*) FROM lesson_sources WHERE lesson_key=?", (key,)).fetchone()[0] < 2:
            return {"state": "pending", "entry_id": None}
    entry_id = create_entry(conn, key, situation, takeaway, automatic)
    return {"state": "learned", "entry_id": entry_id}


def learn_from_text(conn, message_id, text):
    candidate = lesson_inference.extract(text)
    if not candidate:
        return None
    event = observe(conn, message_id, (candidate.situation, candidate.takeaway, candidate.confident), automatic=True)
    # Repeated or cancelled assertions require no interrupting notification.
    return event if event and event["state"] in ("learned", "pending") else None


def pending(conn):
    rows = conn.execute("""
        SELECT l.key AS draft_id,l.situation,l.takeaway,m.id AS message_id,m.body,m.created_at
        FROM lessons l JOIN messages m ON m.id=(
            SELECT MAX(message_id) FROM lesson_sources WHERE lesson_key=l.key
        ) WHERE l.entry_id IS NULL AND l.cancelled=0 ORDER BY m.id DESC LIMIT 50
    """)
    return [dict(row) for row in rows]


def review(conn, key, action):
    row = conn.execute("SELECT * FROM lessons WHERE key=? AND entry_id IS NULL AND cancelled=0", (key,)).fetchone()
    if not row:
        return None
    if action == "dismiss":
        conn.execute("UPDATE lessons SET cancelled=1 WHERE key=?", (key,))
        return {"entry_id": None}
    automatic = row["situation"] in (lesson_inference.RULE, lesson_inference.PREFERENCE)
    return {"entry_id": create_entry(conn, key, row["situation"], row["takeaway"], automatic)}


def record_recall(conn, message_id, ids):
    conn.executemany("""
        INSERT OR IGNORE INTO lesson_recalls(entry_id,message_id)
        SELECT entry_id, ? FROM lessons WHERE entry_id=? AND cancelled=0
    """, [(message_id, entry_id) for entry_id in ids])


def read(conn, entry_id):
    row = conn.execute("SELECT * FROM lessons WHERE entry_id=?", (entry_id,)).fetchone()
    if not row:
        return None
    def references(table, column, value):
        sql = f"""SELECT m.id,m.body,m.created_at FROM {table} AS l
                  JOIN messages AS m ON m.id=l.message_id WHERE l.{column}=?"""
        count = conn.execute(f"SELECT COUNT(*) FROM {table} WHERE {column}=?", (value,)).fetchone()[0]
        return count, [dict(item) for item in conn.execute(sql + " ORDER BY m.id DESC LIMIT 10", (value,))]
    source_count, sources = references("lesson_sources", "lesson_key", row["key"])
    recall_count, recalls = references("lesson_recalls", "entry_id", entry_id)
    return {"entry_id": entry_id, "situation": row["situation"], "takeaway": row["takeaway"],
            "cancelled": bool(row["cancelled"]), "source_count": source_count, "sources": sources,
            "recall_count": recall_count, "recalls": recalls}
