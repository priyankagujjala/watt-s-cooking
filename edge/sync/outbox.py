"""SQLite outbox for store-and-forward sync.

Every reading and relay event is written here first (gets a monotonic seq),
then published over MQTT. On ack, rows are marked. On reconnect, unacked
rows are replayed.
"""
import json
import sqlite3
import time
from pathlib import Path
from typing import Any, Dict, List, Optional


class Outbox:
    """Persistent outbox backed by SQLite."""

    def __init__(self, db_path: str) -> None:
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(db_path)
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._create_tables()

    def _create_tables(self) -> None:
        self._conn.executescript("""
            CREATE TABLE IF NOT EXISTS outbox (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                kind TEXT NOT NULL,
                ts TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                acked INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_outbox_unacked
                ON outbox(acked, seq);
            CREATE TABLE IF NOT EXISTS kv (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
        """)
        self._conn.commit()

    def append(self, kind: str, ts: str, data: Dict[str, Any]) -> int:
        """Write a new entry and return the assigned seq number."""
        payload = json.dumps(data)
        cur = self._conn.execute(
            "INSERT INTO outbox (kind, ts, payload_json) VALUES (?, ?, ?)",
            (kind, ts, payload),
        )
        self._conn.commit()
        return cur.lastrowid  # type: ignore[return-value]

    def ack_up_to(self, seq: int) -> int:
        """Mark all entries with seq <= given as acked. Return count."""
        cur = self._conn.execute(
            "UPDATE outbox SET acked = 1 WHERE seq <= ? AND acked = 0",
            (seq,),
        )
        self._conn.commit()
        return cur.rowcount

    def get_unacked(self, limit: int = 200, min_seq: int = 0) -> List[Dict[str, Any]]:
        """Return unacked entries in ascending seq order starting at min_seq."""
        rows = self._conn.execute(
            "SELECT seq, kind, ts, payload_json FROM outbox "
            "WHERE acked = 0 AND seq >= ? ORDER BY seq ASC LIMIT ?",
            (min_seq, limit),
        ).fetchall()
        return [
            {
                "seq": r[0],
                "kind": r[1],
                "ts": r[2],
                "data": json.loads(r[3]),
            }
            for r in rows
        ]

    def get_unacked_count(self) -> int:
        """Return count of unacked entries."""
        row = self._conn.execute(
            "SELECT COUNT(*) FROM outbox WHERE acked = 0"
        ).fetchone()
        return row[0] if row else 0

    def prune(self, max_age_hours: int = 24) -> int:
        """Delete acked rows older than max_age_hours."""
        import datetime
        cutoff = (
            datetime.datetime.now(datetime.timezone.utc)
            - datetime.timedelta(hours=max_age_hours)
        ).strftime("%Y-%m-%dT%H:%M:%SZ")
        cur = self._conn.execute(
            "DELETE FROM outbox WHERE acked = 1 AND ts < ?",
            (cutoff,),
        )
        self._conn.commit()
        return cur.rowcount

    # --- KV store for config caching ---

    def kv_get(self, key: str) -> Optional[str]:
        row = self._conn.execute(
            "SELECT value FROM kv WHERE key = ?", (key,)
        ).fetchone()
        return row[0] if row else None

    def kv_set(self, key: str, value: str) -> None:
        self._conn.execute(
            "INSERT INTO kv (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )
        self._conn.commit()

    def close(self) -> None:
        self._conn.close()
