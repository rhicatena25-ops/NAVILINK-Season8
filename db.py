"""MySQL / MariaDB access for NAVILINK (PyMySQL, with a small connection pool).

The rest of the app keeps writing   db().execute('... WHERE id=?', (x,)).fetchone()   - this module turns the ?
placeholders into %s, hands out pooled connections and returns rows you can read by name OR by position.
"""
import functools
import logging
import os
import queue
import threading
import time

import pymysql
from pymysql.constants import CLIENT, FIELD_TYPE
from pymysql.converters import conversions
from pymysql.cursors import DictCursor

import config

IntegrityError = pymysql.err.IntegrityError
DataError = pymysql.err.DataError
DatabaseError = pymysql.err.MySQLError


class Row(dict):
    """row['name'] or row[0]; unpacks like a tuple:  for (n,) in db().execute(...)"""

    def __getitem__(self, k):
        if isinstance(k, int):
            return list(self.values())[k]
        return dict.__getitem__(self, k)

    def __iter__(self):
        return iter(self.values())


class RowCursor(DictCursor):
    dict_type = Row


# DATE / DATETIME come back as plain text ("2026-12-08 01:10:40") - exactly what the browser code expects
CONV = conversions.copy()
for _t in (FIELD_TYPE.DATETIME, FIELD_TYPE.TIMESTAMP, FIELD_TYPE.DATE):
    CONV[_t] = lambda s: s


@functools.lru_cache(maxsize=1024)
def _q(sql):
    return sql.replace('%', '%%').replace('?', '%s')


def _kwargs(database=True):
    kw = dict(host=config.DB_HOST, port=config.DB_PORT, user=config.DB_USER, password=config.DB_PASSWORD,
              charset='utf8mb4', cursorclass=RowCursor, autocommit=False, conv=CONV,
              client_flag=CLIENT.FOUND_ROWS,          # UPDATE reports rows MATCHED (not only changed) - the app relies on it
              connect_timeout=10, read_timeout=60, write_timeout=60)
    if database:
        kw['database'] = config.DB_NAME
    if config.DB_SSL_CA:
        kw['ssl'] = {'ca': config.DB_SSL_CA}
    return kw


class Db:
    """One checked-out connection. Same handy .execute() / .commit() the app always used."""

    def __init__(self, conn):
        self.conn = conn

    def execute(self, sql, params=()):
        cur = self.conn.cursor()
        cur.execute(_q(sql), params)
        return cur

    def executemany(self, sql, rows):
        cur = self.conn.cursor()
        cur.executemany(_q(sql), rows)
        return cur

    def commit(self):
        self.conn.commit()


class Pool:
    def __init__(self, size):
        self.size = max(1, size)
        self.free = queue.LifoQueue()
        self.slots = threading.BoundedSemaphore(self.size)

    def acquire(self):
        if not self.slots.acquire(timeout=30):
            raise RuntimeError('The database is busy (no free connection after 30 s).')
        try:
            while True:
                try:
                    conn, used = self.free.get_nowait()
                except queue.Empty:
                    return Db(pymysql.connect(**_kwargs()))
                if time.time() - used > 30:                 # idle for a while: make sure MySQL did not hang up
                    try:
                        conn.ping(reconnect=False)
                    except Exception:
                        self._close(conn)
                        continue
                return Db(conn)
        except BaseException:
            self.slots.release()
            raise

    def release(self, db):
        try:
            db.conn.rollback()                              # nothing half-done is ever kept
            self.free.put((db.conn, time.time()))
        except Exception:
            self._close(db.conn)
        finally:
            self.slots.release()

    @staticmethod
    def _close(conn):
        try:
            conn.close()
        except Exception as e:
            logging.debug('closing a database connection failed: %s', e)


POOL = Pool(config.DB_POOL)


def standalone():
    """A connection outside a web request (setup scripts, migrations). Close it with .conn.close()."""
    return Db(pymysql.connect(**_kwargs()))


def ensure_database():
    if not config.DB_AUTOCREATE:
        return
    try:
        conn = pymysql.connect(**_kwargs(database=False))
    except Exception as e:
        logging.info('Could not connect without a database name (%s); continuing.', e)
        return
    try:
        with conn.cursor() as cur:
            cur.execute('CREATE DATABASE IF NOT EXISTS `%s` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci' % config.DB_NAME.replace('`', ''))
        conn.commit()
    except Exception as e:                                  # no permission - assume the database already exists
        logging.info('Could not run CREATE DATABASE (%s); assuming it exists.', e)
    finally:
        conn.close()


def statements(path):
    """Split schema.sql into single statements (comment lines dropped)."""
    with open(path, encoding='utf-8') as f:
        text = '\n'.join(l for l in f.read().splitlines() if not l.strip().startswith('--'))
    return [s.strip() for s in text.split(';') if s.strip()]


def create_schema(conn_db, path=None):
    for stmt in statements(path or os.path.join(config.BASE, 'schema.sql')):
        conn_db.execute(stmt)
    conn_db.commit()


def has_information_schema():
    """False on stand-ins that have no information_schema (only used by the self-check page)."""
    return True
