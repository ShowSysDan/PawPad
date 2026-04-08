#!/usr/bin/env python3
"""
migrate_to_postgres.py — One-time migration from SQLite → PostgreSQL.

Usage:
    python migrate_to_postgres.py

Reads connection details from db.conf (same directory).
Reads data from instance/pawpad.db (SQLite).
Creates all tables in PostgreSQL (if not already present) and copies every row.

Run this ONCE before switching the app to PostgreSQL.  The app must be stopped
while the migration runs to avoid any concurrent writes to SQLite.

After a successful run the sequences are reset so new rows get correct IDs.
"""

import configparser, os, sqlite3, sys
import psycopg2
import psycopg2.extras

# ── Load config ────────────────────────────────────────────────────────────────

_dir = os.path.dirname(os.path.abspath(__file__))

cfg = configparser.ConfigParser()
cfg.read(os.path.join(_dir, 'db.conf'))

if 'database' not in cfg:
    sys.exit("ERROR: db.conf not found or missing [database] section.")

_db = cfg['database']
PG = {
    'host':     _db.get('host',     'localhost'),
    'port':     int(_db.get('port', '5432')),
    'dbname':   _db.get('name',     'pawpad'),
    'user':     _db.get('user',     ''),
    'password': _db.get('password', ''),
}

SQLITE_PATH = os.path.join(_dir, 'instance', 'pawpad.db')

if not os.path.exists(SQLITE_PATH):
    sys.exit(f"ERROR: SQLite database not found at {SQLITE_PATH}")

# ── Connect ────────────────────────────────────────────────────────────────────

print(f"Connecting to SQLite: {SQLITE_PATH}")
sl = sqlite3.connect(SQLITE_PATH)
sl.row_factory = sqlite3.Row

print(f"Connecting to PostgreSQL: {PG['host']}:{PG['port']}/{PG['dbname']}")
try:
    pg = psycopg2.connect(**PG)
except psycopg2.OperationalError as e:
    sys.exit(f"ERROR: Could not connect to PostgreSQL: {e}")

pg.autocommit = False
cur = pg.cursor()

# ── Create schema ──────────────────────────────────────────────────────────────
# Uses SQLAlchemy via the app so the models stay as the single source of truth.

print("Creating schema via SQLAlchemy (db.create_all) …")
# Temporarily point the app at our PostgreSQL URL so create_all runs there.
from app import app, db
with app.app_context():
    db.create_all()
print("Schema ready.")

# ── Helper ─────────────────────────────────────────────────────────────────────

def migrate_table(table, columns, transform=None):
    """Copy all rows from SQLite table into PostgreSQL table."""
    rows = sl.execute(f"SELECT {', '.join(columns)} FROM {table}").fetchall()
    if not rows:
        print(f"  {table}: 0 rows (skipped)")
        return
    placeholders = ', '.join(['%s'] * len(columns))
    col_list     = ', '.join(columns)
    sql = f"INSERT INTO {table} ({col_list}) VALUES ({placeholders}) ON CONFLICT DO NOTHING"
    for row in rows:
        values = [row[c] for c in columns]
        if transform:
            values = transform(values, row)
        cur.execute(sql, values)
    print(f"  {table}: {len(rows)} rows migrated")

def reset_sequence(table, id_col='id'):
    """Reset PostgreSQL SERIAL sequence to MAX(id) so inserts don't conflict."""
    cur.execute(f"SELECT setval(pg_get_serial_sequence('{table}', '{id_col}'), "
                f"COALESCE(MAX({id_col}), 0) + 1, false) FROM {table}")

# ── Migrate tables in FK-safe order ───────────────────────────────────────────

print("\nMigrating data …")

migrate_table('users',      ['id', 'pin_hash', 'created_at'])
migrate_table('settings',   ['id', 'key', 'value'])
migrate_table('requesters', ['id', 'user_id', 'name'])
migrate_table('tasks',      ['id', 'user_id', 'note', 'requester',
                              'priority', 'status', 'created_at', 'updated_at'])

# Attachments contain BLOB data — wrap bytes in psycopg2.Binary.
attach_cols = ['id', 'task_id', 'filename', 'mimetype', 'size', 'data', 'created_at']

def wrap_binary(values, row):
    # 'data' is at index 5 in attach_cols
    values[5] = psycopg2.Binary(row['data'])
    return values

migrate_table('attachments', attach_cols, transform=wrap_binary)

# ── Reset sequences ────────────────────────────────────────────────────────────

print("\nResetting sequences …")
for t in ('users', 'settings', 'requesters', 'tasks', 'attachments'):
    reset_sequence(t)
    print(f"  {t}_id_seq reset")

# ── Commit & close ─────────────────────────────────────────────────────────────

pg.commit()
cur.close()
pg.close()
sl.close()

print("\nMigration complete. You can now start the app pointing at PostgreSQL.")
