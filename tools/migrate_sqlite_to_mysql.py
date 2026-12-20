"""Copy everything from the old SQLite database (navilink.db) into MySQL.

    python tools/migrate_sqlite_to_mysql.py path/to/navilink.db [path/to/campus.json]

Safe to run again: rows are replaced by id, nothing is deleted. Passwords keep working (the hashes are copied as they are).
Logins (sessions) are not copied - everybody simply logs in once more.
"""
import datetime
import json
import os
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import config  # noqa: E402
import db as database  # noqa: E402


def main(path, campus_path=None):
    if not os.path.isfile(path):
        sys.exit(f'Cannot find {path}')
    src = sqlite3.connect(path)
    src.row_factory = sqlite3.Row
    have = {r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    database.ensure_database()
    out = database.standalone()
    database.create_schema(out)
    now = datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S')

    READ = {'users': 'SELECT * FROM users', 'students': 'SELECT * FROM students', 'events': 'SELECT * FROM events', 'announcements': 'SELECT * FROM announcements',
            'notifications': 'SELECT * FROM notifications', 'schedules': 'SELECT * FROM schedules', 'encrypted_vault': 'SELECT * FROM encrypted_vault',
            'routes': 'SELECT * FROM routes', 'activity': 'SELECT * FROM activity'}

    def rows(table):
        return [dict(r) for r in src.execute(READ[table])] if table in have else []

    def blank(v):
        return None if v in ('', None) else v

    def copy(table, sql, build):
        data = rows(table)
        out.executemany(sql, [t for t in (build(r) for r in data) if t])
        out.commit()
        print(f'  {table:<16} {len(data)} rows')

    print(f'Copying {path}  ->  {config.DB_USER}@{config.DB_HOST}/{config.DB_NAME}')
    copy('users', 'REPLACE INTO users (id, username, password, role, name, details, email, phone, address, avatar, archived, archived_at, notif_seen) '
                  'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
         lambda r: (r['id'], r['username'], r['password'], r['role'], r['name'], r.get('details'), r.get('email') or '', r.get('phone') or '',
                    r.get('address') or '', blank(r.get('avatar')), r.get('archived') or 0, blank(r.get('archived_at')), r.get('notif_seen') or 0))
    copy('students', 'REPLACE INTO students (student_id, name, program, status, year_level, guardian, contact, archived, archived_at) VALUES (?,?,?,?,?,?,?,?,?)',
         lambda r: (r['student_id'], r['name'], r['program'], r['status'], r.get('year_level') or '', r.get('guardian') or '', r.get('contact') or '',
                    r.get('archived') or 0, blank(r.get('archived_at'))))

    def event(r):
        try:
            datetime.date.fromisoformat(r['ts'])
        except (TypeError, ValueError):
            print('  (skipped an event with an invalid date:', r['title'], ')')
            return None
        return (r['id'], r['ts'], r['title'][:100], r['detail'][:160])
    copy('events', 'REPLACE INTO events (id, ts, title, detail) VALUES (?,?,?,?)', event)
    copy('announcements', 'REPLACE INTO announcements (id, text, created, image) VALUES (?,?,?,?)',
         lambda r: (r['id'], r['text'], blank(r.get('created')) or now[:10], blank(r.get('image'))))
    copy('notifications', 'REPLACE INTO notifications (id, kind, text, link, at, ref_id) VALUES (?,?,?,?,?,?)',
         lambda r: (r['id'], r['kind'], r['text'][:255], r['link'], blank(r.get('at')) or now, r.get('ref_id') or 0))
    copy('schedules', 'REPLACE INTO schedules (username, data) VALUES (?,?)', lambda r: (r['username'], r['data']))
    copy('encrypted_vault', 'REPLACE INTO encrypted_vault (id, username, ciphertext, salt, iv, updated_at) VALUES (?,?,?,?,?,?)',
         lambda r: (r['id'], r['username'], r['ciphertext'], r['salt'], r['iv'], blank(r.get('updated_at')) or now))
    copy('routes', 'REPLACE INTO routes (id, username, src, dst, algo, meters, at) VALUES (?,?,?,?,?,?,?)',
         lambda r: (r['id'], r.get('username'), (r.get('src') or '')[:120], (r.get('dst') or '')[:120], (r.get('algo') or '')[:30],
                    r.get('meters'), blank(r.get('at')) or now))
    have_ids = {r[0] for r in out.execute('SELECT id FROM activity').fetchall()}      # the log is append-only: add missing lines, never replace
    copy('activity', 'INSERT INTO activity (id, msg, actor, role, at, ip, sref, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?,?)',
         lambda r: None if r['id'] in have_ids else (r['id'], r['msg'][:600], r.get('actor') or '', r.get('role') or '', blank(r.get('at')) or now, '', '', '', ''))

    campus_path = campus_path or os.path.join(os.path.dirname(os.path.abspath(path)), 'campus.json')
    if os.path.isfile(campus_path):
        with open(campus_path, encoding='utf-8') as f:
            data = json.dumps(json.load(f))
        if out.execute("UPDATE meta SET v=? WHERE k='campus'", (data,)).rowcount == 0:
            out.execute("INSERT INTO meta (k, n, v) VALUES ('campus', 0, ?)", (data,))
        out.commit()
        print('  campus map       copied from', campus_path)
    if out.execute("SELECT 1 FROM meta WHERE k='rev'").fetchone() is None:
        out.execute("INSERT INTO meta (k, n) VALUES ('rev', 0)")
        out.commit()
    print('Done. Start the site and log in with your usual accounts.')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None)
