"""Synthetic load test for LE-SOFT's isolated SQLite durable outbox.

Run from the repository root with `python performance/sqlite-outbox-pressure.py`.
The script extracts the production outbox schema from DurableOutboxService.ts,
creates a temporary database, and never reads or writes user or remote data.
"""

from __future__ import annotations

import json
import re
import sqlite3
import sys
import tempfile
import time
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SERVICE_SOURCE = ROOT / "electron" / "services" / "outbox" / "DurableOutboxService.ts"
ROWS = int(sys.argv[1]) if len(sys.argv) > 1 else 25_000
if ROWS < 1:
    raise SystemExit("row count must be positive")

source = SERVICE_SOURCE.read_text(encoding="utf-8")
schema_match = re.search(r"this\.db\.exec\(`([\s\S]*?)`\);", source)
if not schema_match:
    raise SystemExit("could not extract the production SQLite schema")

with tempfile.TemporaryDirectory(prefix="lesoft-outbox-pressure-") as temp_dir:
    database_path = Path(temp_dir) / "outbox-pressure.db"
    db = sqlite3.connect(database_path, timeout=30)
    db.execute("PRAGMA journal_mode = WAL")
    db.execute("PRAGMA synchronous = NORMAL")
    db.execute("PRAGMA busy_timeout = 5000")
    db.executescript(schema_match.group(1))
    # The production service creates this index after applying the migration
    # that adds next_attempt_at to databases created by older releases.
    db.executescript("""
        CREATE INDEX IF NOT EXISTS idx_outbox_actionable_due
            ON outbox_operations(next_attempt_at, created_at)
            WHERE status IN ('pending', 'buffered_supabase', 'cleanup_pending');
    """)

    now = int(time.time() * 1000)
    records = [
        (
            f"pressure_{index}",
            "pressure_rows",
            "insert",
            json.dumps({"id": index + 1, "value": f"payload-{index}"}),
            None,
            "id",
            None,
            None,
            None,
            None,
            "supabase",
            "pending",
            0,
            10,
            now + index,
            now + index,
        )
        for index in range(ROWS)
    ]

    start = time.perf_counter()
    with db:
        db.executemany(
            """INSERT INTO outbox_operations (
                id, entity_type, operation, payload_json, filter_json,
                primary_key_col, primary_key_val, upsert_conflict,
                dependency_op_id, metadata_json, target, status,
                retry_count, max_retries, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            records,
        )
    enqueue_ms = (time.perf_counter() - start) * 1000

    pending_target = min(1_000, ROWS)
    completed_target = ROWS - pending_target
    if completed_target:
        with db:
            db.execute(
                """UPDATE outbox_operations SET status = 'completed'
                   WHERE id IN (
                     SELECT id FROM outbox_operations
                     ORDER BY created_at DESC LIMIT ?
                   )""",
                (completed_target,),
            )

    plan = db.execute(
        """EXPLAIN QUERY PLAN
           SELECT id FROM outbox_operations INDEXED BY idx_outbox_actionable_due
           WHERE status IN ('pending', 'buffered_supabase', 'cleanup_pending')
             AND next_attempt_at <= ?
           ORDER BY next_attempt_at ASC, created_at ASC LIMIT 100""",
        (now + 1,),
    ).fetchall()
    query_start = time.perf_counter()
    page = db.execute(
        """SELECT id FROM outbox_operations INDEXED BY idx_outbox_actionable_due
           WHERE status IN ('pending', 'buffered_supabase', 'cleanup_pending')
             AND next_attempt_at <= ?
           ORDER BY next_attempt_at ASC, created_at ASC LIMIT 100""",
        (now + 1,),
    ).fetchall()
    query_ms = (time.perf_counter() - query_start) * 1000
    pending_count = db.execute(
        """SELECT COUNT(*) FROM outbox_operations
           WHERE status IN ('pending', 'buffered_supabase', 'cleanup_pending')"""
    ).fetchone()[0]
    plan_text = " ".join(str(row[3]) for row in plan)

    result = {
        "sqlite_version": sqlite3.sqlite_version,
        "rows_inserted": ROWS,
        "enqueue_ms": round(enqueue_ms, 2),
        "enqueue_rows_per_second": round(ROWS / max(enqueue_ms / 1000, 0.001), 1),
        "pending_rows_after_archive_simulation": pending_count,
        "actionable_page_size": len(page),
        "actionable_page_query_ms": round(query_ms, 3),
        "query_plan": plan_text,
        "used_actionable_partial_index": "idx_outbox_actionable_due" in plan_text,
    }
    print(json.dumps(result, indent=2))
    db.close()

    if pending_count != pending_target or len(page) != min(100, pending_target):
        raise SystemExit("outbox load integrity check failed")
    if not result["used_actionable_partial_index"]:
        raise SystemExit("actionable scan did not use the production partial index")
