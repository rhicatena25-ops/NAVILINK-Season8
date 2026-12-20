import base64
import calendar
import collections
import datetime
import gzip
import hashlib
import hmac
import http.client
import importlib.metadata as importlib_metadata
import json
import logging
import math
import os
import re
import secrets
import ssl
import sys
import time
import urllib.parse
from functools import wraps
from logging.handlers import RotatingFileHandler

from flask import Flask, Response, abort, g, jsonify, redirect, request, send_from_directory
from werkzeug.exceptions import HTTPException
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash

import config
import db as database
from db import DataError, IntegrityError
from policy import password_problem

BASE = config.BASE
PAGE = 'NAVILINK-na-dating-CAMPUS.html'
GUEST_PASSWORD = config.GUEST_PASSWORD or ''      # empty = guests cannot log in
COOKIE = config.COOKIE_NAME
IDLE_SECONDS = config.IDLE_MINUTES * 60
STATUS = ('Enrolled', 'On leave', 'Dropped')
SESSION_HOURS = config.SESSION_HOURS
CDN = config.CDN
PORT = int(os.environ.get('NAVILINK_PORT') or (sys.argv[sys.argv.index('--port') + 1] if '--port' in sys.argv else config.PORT))
INSTANCE = config.INSTANCE or f'app-{PORT}'    # shown in the X-Served-By header (handy behind a load balancer)

try:
    from zoneinfo import ZoneInfo
    TZ = ZoneInfo(config.TIMEZONE)
except Exception:                                # tzdata missing (Windows: pip install tzdata) - use the computer's own clock
    TZ = None


def now():
    return datetime.datetime.now(TZ).strftime('%Y-%m-%d %H:%M:%S')


def today():
    return datetime.datetime.now(TZ).strftime('%Y-%m-%d')


app = Flask(__name__, static_folder=None)
app.config['MAX_CONTENT_LENGTH'] = 12 * 1024 * 1024        # pictures / encrypted schedule images
if config.BEHIND_PROXY:                                       # nginx or the host's load balancer is in front: trust X-Forwarded-*
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)

# Logs go to the console (and to logs/navilink.log when NAVILINK_LOG_FILE=1)
logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
if config.flag('NAVILINK_LOG_FILE'):
    os.makedirs(os.path.join(BASE, 'logs'), exist_ok=True)
    _h = RotatingFileHandler(os.path.join(BASE, 'logs', 'navilink.log'), maxBytes=2_000_000, backupCount=5, encoding='utf-8')
    _h.setFormatter(logging.Formatter('%(asctime)s %(levelname)s %(message)s'))
    logging.getLogger().addHandler(_h)

HASH = config.PASSWORD_HASH


def seed_accounts(conn):
    """Optional demo data: only when NAVILINK_SEED_DEMO=1. Missing accounts from the JSON file are added."""
    if not config.SEED_DEMO:
        return
    path = config.DEMO_ACCOUNTS
    if not os.path.exists(path):
        logging.warning('NAVILINK_SEED_DEMO is on but %s was not found - nothing was seeded.', path)
        return
    with open(path, encoding='utf-8') as f:
        accounts = json.load(f)
    for role, rows in accounts.items():
        for a in rows:
            extra = json.dumps({k: v for k, v in a.items() if k not in ('username', 'password', 'name')})
            if conn.execute('SELECT 1 FROM users WHERE username=?', (a['username'],)).fetchone() is None:
                conn.execute('INSERT INTO users (username, password, role, name, details) VALUES (?,?,?,?,?)',
                             (a['username'], generate_password_hash(a['password'], method=HASH), role, a['name'], extra))
            if role == 'student' and conn.execute('SELECT 1 FROM students WHERE student_id=?', (a['id'],)).fetchone() is None:
                conn.execute('INSERT INTO students (student_id, name, program, status) VALUES (?,?,?,?)',
                             (a['id'], a['name'], a['program'], 'Enrolled'))


NEW_COLUMNS = (                      # for databases created by an earlier version of NAVILINK
    ('activity', 'ip', "VARCHAR(45) NOT NULL DEFAULT ''"), ('activity', 'sref', "VARCHAR(24) NOT NULL DEFAULT ''"),
    ('activity', 'prev_hash', "CHAR(64) NOT NULL DEFAULT ''"), ('activity', 'hash', "CHAR(64) NOT NULL DEFAULT ''"),
    ('sessions', 'last_seen', 'DOUBLE NOT NULL DEFAULT 0'),
)
ALTERS = {f'{t}.{c}': f'ALTER TABLE {t} ADD COLUMN {c} {ddl}' for t, c, ddl in NEW_COLUMNS}


def upgrade_schema(conn):
    for key, stmt in ALTERS.items():
        try:
            conn.execute(stmt)
            logging.info('Database upgraded: added %s', key)
        except Exception as e:                                    # 'Duplicate column name' = already there
            if 'uplicate column' not in str(e):
                raise


TRIGGERS = {
    'activity_no_update': "CREATE TRIGGER activity_no_update BEFORE UPDATE ON activity FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The activity log is append-only.'",
    'activity_no_delete': "CREATE TRIGGER activity_no_delete BEFORE DELETE ON activity FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The activity log is append-only.'",
}


def make_log_append_only(conn):
    """MySQL itself refuses to change or delete a line of the system log - not even the website's own database user can."""
    for name, stmt in TRIGGERS.items():
        try:
            if conn.execute('SELECT 1 FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME = ?', (name,)).fetchone():
                continue
            conn.execute(stmt)
        except Exception as e:
            logging.warning('Could not make the activity log append-only (%s). Give the database user the TRIGGER privilege. %s', name, e)


def init_db():
    """Create the database / tables if they are missing. A MySQL lock stops several server processes doing it at once."""
    database.ensure_database()
    conn = database.standalone()
    try:
        conn.execute("SELECT GET_LOCK('navilink_init', 60)").fetchone()
        try:
            database.create_schema(conn)
            upgrade_schema(conn)
            if conn.execute("SELECT 1 FROM meta WHERE k='rev'").fetchone() is None:
                conn.execute("INSERT INTO meta (k, n) VALUES ('rev', 0)")
            if conn.execute("SELECT 1 FROM meta WHERE k='audit_head'").fetchone() is None:
                last = conn.execute("SELECT hash FROM activity WHERE hash <> '' ORDER BY id DESC LIMIT 1").fetchone()
                conn.execute("INSERT INTO meta (k, n, v) VALUES ('audit_head', 0, ?)", (last[0] if last else ZERO,))
            conn.commit()
            make_log_append_only(conn)
            seed_accounts(conn)
            conn.commit()
        finally:
            conn.execute("SELECT RELEASE_LOCK('navilink_init')").fetchone()
    finally:
        conn.conn.close()


def db():
    if 'db' not in g:
        g.db = database.POOL.acquire()
    return g.db


@app.teardown_appcontext
def close_db(_):
    conn = g.pop('db', None)
    if conn:
        database.POOL.release(conn)


ZERO = '0' * 64


def audit_hash(prev, at, actor, role, ip, sref, msg):
    return hashlib.sha256('|'.join((prev, at, actor, role, ip, sref, msg)).encode('utf-8')).hexdigest()


def log(msg, actor=None, role=None):
    """Write one line to the system log: WHO (account, role, address, login), WHEN and WHAT.
    Every line carries the hash of the line before it, so editing or removing any entry breaks the chain (see /api/audit/verify)."""
    user = g.get('user')
    if actor is None and user:
        actor, role = user['username'], user['role']
        if role == 'guest':
            actor = 'guest (' + user['name'] + ')'
    actor, role, msg = (actor or 'system')[:80], (role or '')[:20], msg[:600]
    at, ip, sref = now(), client_ip() if request else '', g.get('sref', '') if request else ''
    head = db().execute("SELECT v FROM meta WHERE k='audit_head' FOR UPDATE").fetchone()    # one writer at a time keeps the chain in order
    if head is None:
        db().execute("INSERT INTO meta (k, n, v) VALUES ('audit_head', 0, ?)", (ZERO,))
        prev = ZERO
    else:
        prev = head[0] or ZERO
    h = audit_hash(prev, at, actor, role, ip, sref, msg)
    db().execute('INSERT INTO activity (msg, actor, role, at, ip, sref, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?)',
                 (msg, actor, role, at, ip, sref, prev, h))
    db().execute("UPDATE meta SET v=? WHERE k='audit_head'", (h,))
    g.logged = True


def session_get(tok):
    if not tok:
        return None
    r = db().execute('SELECT data, created, last_seen FROM sessions WHERE token=?', (tok,)).fetchone()
    if not r:
        return None
    t = time.time()
    if t - r['created'] > SESSION_HOURS * 3600 or t - (r['last_seen'] or r['created']) > IDLE_SECONDS:
        db().execute('DELETE FROM sessions WHERE token=?', (tok,))      # too old, or nobody touched it for a while
        db().commit()
        return None
    if t - (r['last_seen'] or 0) > 60:
        db().execute('UPDATE sessions SET last_seen=? WHERE token=?', (t, tok))
        db().commit()
    g.sref = session_ref(tok)
    return json.loads(r['data'])


def session_save(tok, user):
    cur = db().execute('UPDATE sessions SET username=?, data=? WHERE token=?', (user['username'], json.dumps(user), tok))
    if cur.rowcount == 0:
        t = time.time()
        db().execute('INSERT INTO sessions (token, username, data, created, last_seen) VALUES (?,?,?,?,?)',
                     (tok, user['username'], json.dumps(user), t, t))


def auth(*roles):
    def deco(fn):
        @wraps(fn)
        def wrapper(*a, **k):
            user = session_get(token())
            if not user:
                return jsonify(success=False, message='Please log in again.'), 401
            if roles and user['role'] not in roles:
                g.user = user
                log(f"Blocked: {request.method} {request.path} is not allowed for the {user['role']} role")
                db().commit()
                return jsonify(success=False, message='Not allowed for your role.'), 403
            g.user = user
            return fn(*a, **k)
        return wrapper
    return deco


HITS = {}


def over_limit(key, limit):
    t = time.time()
    q = HITS.setdefault(key, collections.deque())
    while q and q[0] < t - 60:
        q.popleft()
    if len(q) >= limit:
        return True
    q.append(t)
    return False


def rate_limited(ip):
    """One address may send 4x the limit (a school's computers share one address); one login (cookie) the plain limit."""
    if len(HITS) > 5000:                                  # forget keys that went quiet
        t = time.time()
        for k in [k for k, v in HITS.items() if not v or v[-1] < t - 60]:
            HITS.pop(k, None)
    tok = token()
    per_login = config.RATE_LIMIT * (4 if request.path.startswith('/api/evaluation/') else 1)      # the evaluation page sends hundreds of timing requests
    return over_limit('ip:' + ip, config.RATE_LIMIT * 4) or (bool(tok) and over_limit('t:' + session_ref(tok), per_login))


@app.before_request
def guard():
    """Runs before every /api/ call: slow down floods, and refuse state-changing calls that come from another website."""
    if not request.path.startswith('/api/'):
        return None
    if rate_limited(client_ip()):
        resp = jsonify(success=False, message='Too many requests. Please slow down and try again in a moment.')
        resp.status_code = 429
        resp.headers['Retry-After'] = '30'
        return resp
    if request.method in ('POST', 'PUT', 'PATCH', 'DELETE'):
        origin = request.headers.get('Origin')
        site = request.headers.get('Sec-Fetch-Site')
        if (origin and urllib.parse.urlsplit(origin).netloc != request.host) or (site and site not in ('same-origin', 'none')):
            return jsonify(success=False, message='Request refused (it did not come from this website).'), 403
    return None


def body():
    d = request.get_json(silent=True)
    return d if isinstance(d, dict) else {}


def token():
    """The login lives in an HttpOnly cookie, so page scripts (and any injected script) can never read it."""
    return request.cookies.get(COOKIE, '')[:80]


def is_https():
    return request.is_secure or config.HTTPS


def session_ref(tok):
    """A short fingerprint of a login. It is written next to every logged action (the token itself never is)."""
    return hashlib.sha256(tok.encode()).hexdigest()[:24] if tok else ''


IMAGE_MAGIC = {'data:image/jpeg;base64': (b'\xff\xd8\xff',), 'data:image/png;base64': (b'\x89PNG\r\n\x1a\n',), 'data:image/webp;base64': (b'RIFF',)}


def image_problem(img, limit):
    """None when `img` is a genuine JPEG / PNG / WebP data URL of acceptable size, otherwise a message."""
    head, _, payload = img.partition(',')
    if head not in IMAGE_MAGIC or len(img) > limit:
        return 'Choose a JPG, PNG or WebP picture (it is resized automatically).'
    try:
        raw = base64.b64decode(payload, validate=True)
    except ValueError:
        return 'That picture could not be read.'
    if not raw.startswith(IMAGE_MAGIC[head]) or (head.endswith('webp;base64') and raw[8:12] != b'WEBP'):
        return 'That file is not really a picture of that type.'
    return None


def client_ip():
    return (request.remote_addr or '?')[:45]


@app.errorhandler(Exception)
def on_error(e):
    if isinstance(e, HTTPException):
        return e
    if isinstance(e, IntegrityError):
        return jsonify(success=False, message='That record already exists.'), 409
    if isinstance(e, (DataError, AttributeError, TypeError, ValueError, KeyError)):
        # wrong kind of data from the browser (a list where text was expected, text too long ...) is the sender's mistake, not a crash
        app.logger.warning('Invalid input on %s %s: %r', request.method, request.path, e)
        return jsonify(success=False, message='Some of the information you sent is not valid.'), 400
    app.logger.exception(e)
    return jsonify(success=False, message=f'Server error: {e}' if config.DEBUG else 'Something went wrong on the server. Please try again.'), 500


@app.errorhandler(404)
def not_found(e):
    if request.path.startswith('/api/'):
        return jsonify(success=False, message='Not found.'), 404
    return html_page('404.html', 404)


@app.errorhandler(413)
def too_big(e):
    return jsonify(success=False, message='That file is too large.'), 413


PAGES_CACHE = {}
VENDOR = os.path.join(BASE, 'vendor')


def vendored():
    """True when python tools/vendor.py has stored Leaflet and SweetAlert on this server (no outside website is needed then)."""
    return all(os.path.isfile(os.path.join(VENDOR, p)) for p in ('leaflet/leaflet.js', 'sweetalert2/sweetalert2.min.js'))


def csp_for(inline_hashes):
    """A strict Content-Security-Policy: scripts and styles only from this website (plus the CDN fallback while vendor/ is empty)."""
    fallback = '' if vendored() else ' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com'
    cdn = (' ' + CDN) if CDN else ''
    return ("default-src 'self'; script-src 'self'%s%s %s; style-src 'self'%s%s; font-src 'self'%s; "
            "img-src 'self' data: blob: https://tile.openstreetmap.org https://server.arcgisonline.com%s; connect-src 'self'; "
            "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'; manifest-src 'self'") % (
        fallback, cdn, inline_hashes, fallback, cdn, cdn, cdn)


def html_page(name, status=200):
    """HTML pages are read once (re-read if the file changes). With NAVILINK_CDN set, css/ and js/ links point at the CDN."""
    path = os.path.join(BASE, name)
    mtime = os.path.getmtime(path)
    hit = PAGES_CACHE.get(name)
    if not hit or hit[0] != mtime:
        with open(path, encoding='utf-8') as f:
            html = f.read()
        if CDN:
            html = re.sub(r'((?:src|href)=")((?:js|css|fonts)/)', lambda m: m.group(1) + CDN + '/' + m.group(2), html)
        # the one tiny inline <script> (it applies the saved light/dark theme) is allowed by its hash; every other inline script is refused
        hashes = ' '.join("'sha256-%s'" % base64.b64encode(hashlib.sha256(m.encode()).digest()).decode()
                          for m in re.findall(r'<script>(.*?)</script>', html, re.S))
        hit = PAGES_CACHE[name] = (mtime, html, hashes)
    resp = Response(hit[1], mimetype='text/html', status=status)
    resp.headers['Content-Security-Policy'] = csp_for(hit[2])
    return resp


@app.get('/')
def index():
    return html_page(PAGE)


ROOT_FILES = {'robots.txt': 'text/plain', 'favicon.svg': 'image/svg+xml', 'favicon.png': 'image/png'}
MEMBERS = ('admin', 'teacher', 'staff', 'student')
# which roles may open which page (the server enforces this, not only the menu)
PAGE_ROLES = {
    'dashboard.html': None, 'navigation.html': None, 'events.html': None, 'announcements.html': None, 'notifications.html': None,
    'schedule.html': MEMBERS, 'profile.html': MEMBERS,
    'students.html': ('admin', 'teacher'), 'students_archive.html': ('admin', 'teacher'),
    'users.html': ('admin',), 'users_archive.html': ('admin',), 'logs.html': ('admin',), 'evaluation.html': ('admin',),
}
STATIC_TYPES = {'css': ('.css',), 'js': ('.js',), 'fonts': ('.woff', '.ttf', '.txt'),
                'vendor': ('.js', '.css', '.png', '.woff', '.woff2', '.txt'), 'img': ('.png',)}


@app.get('/<path:name>')
def site_files(name):
    """Serve only the page .html files, robots.txt, the icon and the css/ js/ fonts/ vendor/ folders - never the code or any data.
    Pages that need a login are not even sent to somebody who is not logged in."""
    top = name.split('/')[0]
    if '/' not in name and name in ROOT_FILES and os.path.isfile(os.path.join(BASE, name)):
        return send_from_directory(BASE, name, mimetype=ROOT_FILES[name], max_age=86400)
    if '/' not in name and name in PAGE_ROLES and os.path.isfile(os.path.join(BASE, name)):
        user = session_get(token())
        if not user:
            return redirect('/', code=302)
        if PAGE_ROLES[name] and user['role'] not in PAGE_ROLES[name]:
            return redirect('/dashboard.html', code=302)
        resp = html_page(name)
        resp.headers['Cache-Control'] = 'no-store'
        return resp
    if top in STATIC_TYPES and name.lower().endswith(STATIC_TYPES[top]) and '..' not in name:
        return send_from_directory(BASE, name)
    abort(404)


# ── Speed: caching, ETags and gzip ──
CACHE = {}              # short-lived cache for the heavy dashboard queries
GZIPPED = {}            # compressed copies of static files, kept in memory
COMPRESSIBLE = ('application/json', 'text/html', 'text/css', 'text/javascript', 'application/javascript', 'image/svg+xml')


def db_stamp():
    """A counter in the database that goes up after every change (see optimize()), so every server process
    notices a write made by another one and never serves a stale cached answer."""
    r = db().execute("SELECT n FROM meta WHERE k='rev'").fetchone()
    return r[0] if r else 0


def ttl_cache(seconds):
    """Cache a JSON endpoint for a few seconds. Any write - from this or another process - makes it fresh again."""
    def deco(fn):
        @wraps(fn)
        def wrapper(*a, **k):
            stamp = db_stamp()
            hit = CACHE.get(fn.__name__)
            if hit and time.time() - hit[0] < seconds and hit[2] == stamp:
                return Response(hit[1], mimetype='application/json')
            resp = fn(*a, **k)
            if getattr(resp, 'status_code', 200) == 200:
                CACHE[fn.__name__] = (time.time(), resp.get_data(), stamp)
            return resp
        return wrapper
    return deco


SENSITIVE = ('/api/students', '/api/users', '/api/me', '/api/activity', '/api/notifications', '/api/schedule', '/api/vault',
             '/api/profile', '/api/audit', '/api/evaluation')      # personal data: never stored in the browser's cache
UNSAFE = ('POST', 'PUT', 'PATCH', 'DELETE')
NO_AUTOLOG = ('/api/login', '/api/notifications/read', '/api/evaluation/update-probe', '/api/evaluation/login-probe')


def security_headers(resp):
    h = resp.headers
    if config.INSTANCE:                                        # only shown when you named the instance yourself (load-balancer debugging)
        h['X-Served-By'] = INSTANCE
    h['X-Content-Type-Options'] = 'nosniff'
    h['X-Frame-Options'] = 'DENY'
    h['Referrer-Policy'] = 'strict-origin-when-cross-origin'
    h['Permissions-Policy'] = 'geolocation=(self), camera=(), microphone=(), payment=(), usb=()'
    h['Cross-Origin-Opener-Policy'] = 'same-origin'
    h['Cross-Origin-Resource-Policy'] = 'same-origin'
    h['Cross-Origin-Embedder-Policy'] = 'credentialless'
    h['X-Permitted-Cross-Domain-Policies'] = 'none'
    if 'Content-Security-Policy' not in h:                     # answers that are not pages (data, scripts, images): allow nothing
        h['Content-Security-Policy'] = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    if is_https():
        h['Strict-Transport-Security'] = 'max-age=63072000; includeSubDomains'
    return resp


@app.after_request
def optimize(resp):
    security_headers(resp)
    path = request.path
    if request.method != 'GET':
        if path.startswith('/api/'):
            CACHE.clear()
            resp.headers['Cache-Control'] = 'no-store'
            if resp.status_code < 400 and request.method in UNSAFE and path not in NO_AUTOLOG:
                try:
                    if not g.get('logged'):                          # every change is on record, even if its own code forgot to say so
                        log(f'{request.method} {path}')
                    db().execute("UPDATE meta SET n = n + 1 WHERE k='rev'")   # tell every server process that data changed
                    db().commit()
                except Exception:
                    app.logger.exception('could not finish the audit / cache bookkeeping')
        return resp
    if resp.status_code != 200 or 'no-store' in resp.headers.get('Cache-Control', ''):
        return resp
    sensitive = path.startswith(SENSITIVE)
    if path.startswith('/api/'):
        resp.headers['Cache-Control'] = 'no-store' if sensitive else 'private, no-cache'   # answers differ per user
        resp.vary.add('Cookie')
    elif path.endswith(('.js', '.css')):
        # files are published as name.min.js?v=hash: a new build gets a new URL, so they can be cached for a year
        resp.headers['Cache-Control'] = 'public, max-age=31536000, immutable' if request.args.get('v') else 'public, max-age=300'
    elif path.endswith('.html') or path == '/':
        resp.headers['Cache-Control'] = 'no-cache'
    mime = resp.mimetype
    if mime not in COMPRESSIBLE:
        return resp
    static = resp.direct_passthrough
    data = raw = key = None
    if static:
        key = (path, resp.headers.get('ETag'))
        data = GZIPPED.get(key) if 'gzip' in request.headers.get('Accept-Encoding', '') else None
        if data is None:
            resp.direct_passthrough = False
            raw = resp.get_data()
        else:
            raw = None
    else:
        raw = resp.get_data()
        etag = 'W/"' + hashlib.sha256(raw).hexdigest()[:32] + '"'          # lets the browser reuse an unchanged answer (304)
        if not sensitive:
            resp.headers['ETag'] = etag
        if not sensitive and request.headers.get('If-None-Match') == etag:
            not_modified = Response(status=304)
            for h in ('ETag', 'Cache-Control', 'Vary', 'Content-Security-Policy'):   # a 304 must repeat the page's own policy
                if h in resp.headers:
                    not_modified.headers[h] = resp.headers[h]
            return security_headers(not_modified)
    resp.vary.add('Accept-Encoding')
    if 'gzip' in request.headers.get('Accept-Encoding', '') and not resp.headers.get('Content-Encoding'):
        if not (static and data is not None) and raw is not None and len(raw) >= 600:
            data = gzip.compress(raw, 6)
            if static:
                GZIPPED[key] = data
                if len(GZIPPED) > 200:
                    GZIPPED.clear()
        if data is not None:
            resp.direct_passthrough = False
            resp.set_data(data)
            resp.headers['Content-Encoding'] = 'gzip'
    return resp


@app.get('/api/health')
def api_health():
    """Used by the load balancer to see which instances are alive."""
    try:
        db().execute('SELECT 1').fetchone()
    except Exception:
        app.logger.exception('health check failed')
        return jsonify(status='database unavailable'), 503
    return jsonify(status='ok')


LOGIN_WINDOW = 15 * 60          # seconds
LOGIN_MAX_PER_ACCOUNT = 8        # wrong passwords per computer + username in the window
LOGIN_MAX_PER_IP = 100            # a school shares one address, so this is generous
LOGIN_MAX_PER_NAME = 30          # wrong passwords for one account from ANY address (slows a spread-out guessing attack)
DUMMY_HASH = generate_password_hash('not-a-real-password', method=HASH)


def login_blocked(ip, who):
    since = time.time() - LOGIN_WINDOW
    a = db().execute('SELECT COUNT(*) FROM login_attempts WHERE ip=? AND username=? AND at>?', (ip, who, since)).fetchone()[0]
    b = db().execute('SELECT COUNT(*) FROM login_attempts WHERE ip=? AND at>?', (ip, since)).fetchone()[0]
    c = db().execute('SELECT COUNT(*) FROM login_attempts WHERE username=? AND at>?', (who, since)).fetchone()[0] if who else 0
    return a >= LOGIN_MAX_PER_ACCOUNT or b >= LOGIN_MAX_PER_IP or c >= LOGIN_MAX_PER_NAME


def login_failed(ip, who):
    db().execute('INSERT INTO login_attempts (ip, username, at) VALUES (?,?,?)', (ip, who, time.time()))
    db().execute('DELETE FROM login_attempts WHERE at < ?', (time.time() - LOGIN_WINDOW,))


def verify_member(who, role, pw):
    """The password check of the real login (also used by the evaluation timing probe). Returns (row, None) when the
    sign-in is good, or (row, 'archived') / (None, 'bad')."""
    row = db().execute('SELECT * FROM users WHERE username=? AND role=?', (who, role)).fetchone()
    if not row:
        check_password_hash(DUMMY_HASH, pw)                   # same waiting time whether or not the account exists
        return None, 'bad'
    if not check_password_hash(row['password'], pw):
        return None, 'bad'
    if row['archived']:
        return row, 'archived'
    if not row['password'].startswith(HASH + '$'):             # older, weaker hash: upgrade it now that we know the password
        db().execute('UPDATE users SET password=? WHERE username=?', (generate_password_hash(pw, method=HASH), row['username']))
    return row, None


@app.get('/api/public-config')
def public_config():
    return jsonify(guest=bool(GUEST_PASSWORD), vendor=vendored())


def set_login_cookie(resp, tok):
    resp.set_cookie(COOKIE, tok, max_age=SESSION_HOURS * 3600, httponly=True, secure=is_https(), samesite='Strict', path='/')
    return resp


@app.post('/api/login')
def api_login():
    d = body()
    role, pw = str(d.get('role') or '')[:10], str(d.get('password') or '')[:200]
    ip = client_ip()
    who = ('guest' if role == 'guest' else str(d.get('username') or '').strip().lower())[:40]
    if login_blocked(ip, who):
        return jsonify(success=False, message='Too many failed attempts. Please wait 15 minutes and try again.'), 429
    if role == 'guest':
        name = str(d.get('name') or '').strip()[:60]
        if not GUEST_PASSWORD:
            return jsonify(success=False, message='Guest access is turned off.'), 403
        if not name or not hmac.compare_digest(pw.encode(), GUEST_PASSWORD.encode()):
            login_failed(ip, who)
            log('Failed login attempt as guest', actor='guest (' + name[:40] + ')', role='guest')
            db().commit()
            return jsonify(success=False, message='Wrong guest name or password.'), 401
        user = {'username': 'guest', 'role': 'guest', 'name': name, 'details': {}, 'notif_seen': latest_notification()}
    else:
        row, problem = verify_member(who, role, pw)
        if problem == 'bad':
            login_failed(ip, who)
            log(f'Failed login attempt as {role}', actor=who, role=role)
            db().commit()
            return jsonify(success=False, message='Invalid username or password'), 401
        if problem == 'archived':
            log('Login blocked (archived account)', actor=row['username'], role=row['role'])
            db().commit()
            return jsonify(success=False, message='This account has been archived. Please contact an administrator.'), 403
        user = {'username': row['username'], 'role': row['role'], 'name': row['name'],
                'details': json.loads(row['details'] or '{}')}
    tok = secrets.token_urlsafe(32)                              # 256 random bits; a new one at every login
    db().execute('DELETE FROM login_attempts WHERE ip=? AND username=?', (ip, who))
    db().execute('DELETE FROM sessions WHERE created < ?', (time.time() - SESSION_HOURS * 3600,))   # tidy expired logins
    session_save(tok, user)
    g.user, g.sref = user, session_ref(tok)
    log('Logged in')
    db().commit()
    return set_login_cookie(jsonify(success=True, user=user), tok)


@app.post('/api/logout')
@auth()
def api_logout():
    log('Logged out')
    db().execute('DELETE FROM sessions WHERE token=?', (token(),))
    db().commit()
    resp = jsonify(success=True)
    resp.delete_cookie(COOKIE, path='/', secure=is_https(), httponly=True, samesite='Strict')
    return resp


@app.get('/api/events')
@auth()
def get_events():
    rows = db().execute('SELECT id, ts, title, detail FROM events ORDER BY ts').fetchall()
    return jsonify(events=[dict(r) for r in rows])


@app.post('/api/events')
@auth('admin')
def add_event():
    d = body()
    title, ts, detail = (str(d.get(k) or '').strip() for k in ('title', 'ts', 'detail'))
    if not (title and ts and detail):
        return jsonify(success=False, message='Missing data'), 400
    if len(title) > 100 or len(detail) > 160:
        return jsonify(success=False, message='The event name (max 100) or details (max 160) are too long.'), 400
    try:
        when = datetime.date.fromisoformat(ts)
    except ValueError:
        return jsonify(success=False, message='That date is not valid.'), 400
    if not 2000 <= when.year <= 2100:
        return jsonify(success=False, message='Choose a date between the years 2000 and 2100.'), 400
    cur = db().execute('INSERT INTO events (ts, title, detail) VALUES (?,?,?)', (ts, title, detail))
    notify('event', 'New event: ' + title, 'events.html', cur.lastrowid)
    log('Event created: ' + title)
    db().commit()
    return jsonify(success=True, event={'id': cur.lastrowid, 'ts': ts, 'title': title, 'detail': detail})


@app.delete('/api/events/<int:eid>')
@auth('admin')
def del_event(eid):
    row = db().execute('SELECT title FROM events WHERE id=?', (eid,)).fetchone()
    if not row:
        return jsonify(success=False, message='Event not found'), 404
    db().execute('DELETE FROM events WHERE id=?', (eid,))
    drop_notifications('event', eid)
    log('Event deleted: ' + row['title'])
    db().commit()
    return jsonify(success=True)


@app.get('/api/announcements')
@auth()
def get_anns():
    pics = request.args.get('images') == '1'      # pictures are only sent when the page asks (keeps the dashboard light)
    rows = db().execute('SELECT id, text, created AS date, image FROM announcements ORDER BY id DESC').fetchall()
    return jsonify(announcements=[{'id': r['id'], 'text': r['text'], 'date': r['date'], 'has_image': bool(r['image']),
                                   **({'image': r['image']} if pics else {})} for r in rows])


@app.post('/api/announcements')
@auth('admin')
def add_ann():
    d = body()
    text = (d.get('text') or '').strip()
    image = str(d.get('image') or '')
    if not text:
        return jsonify(success=False, message='Missing data'), 400
    if image and image_problem(image, 1_500_000):
        return jsonify(success=False, message=image_problem(image, 1_500_000)), 400
    if len(text) > 500:
        return jsonify(success=False, message='Announcements can be up to 500 characters.'), 400
    cur = db().execute('INSERT INTO announcements (text, created, image) VALUES (?,?,?)', (text, today(), image or None))
    notify('announcement', 'New announcement: ' + text[:80], 'announcements.html', cur.lastrowid)
    log('Announcement posted: ' + text)
    db().commit()
    return get_anns()


@app.delete('/api/announcements/<int:aid>')
@auth('admin')
def del_ann(aid):
    row = db().execute('SELECT text FROM announcements WHERE id=?', (aid,)).fetchone()
    if not row:
        return jsonify(success=False, message='Announcement not found'), 404
    db().execute('DELETE FROM announcements WHERE id=?', (aid,))
    drop_notifications('announcement', aid)
    log('Announcement deleted: ' + row['text'])
    db().commit()
    return get_anns()


STUDENT_FIELDS = {'name': 100, 'program': 40, 'year_level': 40, 'guardian': 120, 'contact': 20}
PHONE = re.compile(r'^[0-9+()\-\s]{7,20}$')
STUDENT_UPDATE = {      # one fixed statement per editable column
    'name': 'UPDATE students SET name=? WHERE student_id=?',
    'program': 'UPDATE students SET program=? WHERE student_id=?',
    'year_level': 'UPDATE students SET year_level=? WHERE student_id=?',
    'guardian': 'UPDATE students SET guardian=? WHERE student_id=?',
    'contact': 'UPDATE students SET contact=? WHERE student_id=?',
    'status': 'UPDATE students SET status=? WHERE student_id=?',
}
STUDENT_ID = re.compile(r'^[A-Za-z0-9][A-Za-z0-9-]{2,19}$')        # e.g. 2026-1001


def next_student_id():
    last = db().execute("SELECT MAX(CAST(SUBSTR(student_id, 6) AS UNSIGNED)) FROM students").fetchone()[0] or 0
    return f'2026-{last + 1:04d}'


def plain_text(v):
    """A form value must be plain text or a number - a list or object (e.g. {"a": 1}) would otherwise be saved as the text "{'a': 1}"."""
    if isinstance(v, (dict, list, tuple, set)):
        raise ValueError('Text fields must be plain text')
    return str(v or '').strip()


def student_fields(d, require):
    out = {}
    for k, limit in STUDENT_FIELDS.items():
        if k in d:
            v = plain_text(d.get(k))
            if len(v) > limit:
                raise ValueError(f"{k.replace('_', ' ')} is too long (max {limit} characters)")
            out[k] = v
    if (require and not (out.get('name') and out.get('program'))) or \
            any(k in out and not out[k] for k in ('name', 'program')):
        raise ValueError('Name and program are required')
    if out.get('contact') and not PHONE.match(out['contact']):
        raise ValueError('Contact number can only use digits, spaces, +, - and parentheses')
    return out


def student_rows(arch):
    return db().execute('SELECT student_id AS id, name, program, year_level, guardian, contact, status, archived_at '
                        'FROM students WHERE archived=? ORDER BY student_id', (arch,)).fetchall()


@app.get('/api/students')
@auth('admin', 'teacher')
def get_students():
    arch = 1 if request.args.get('archived') == '1' else 0
    rows = student_rows(arch)
    if not (request.args.get('quiet') == '1' and g.user['role'] == 'admin'):      # who looked at personal data is on record too
        log('Viewed the ' + ('archived ' if arch else '') + 'student records')
        db().commit()
    return jsonify(students=[dict(r) for r in rows])


@app.post('/api/students')
@auth('admin', 'teacher')
def add_student():
    try:
        f = student_fields(body(), True)
    except ValueError as e:
        return jsonify(success=False, message=str(e)), 400
    custom = str(body().get('id') or '').strip()    # optional: an admin may type the ID instead of getting the next number
    if custom:
        if not STUDENT_ID.match(custom):
            return jsonify(success=False, message='Student ID: 3-20 letters, numbers or dashes (e.g. 2026-1001).'), 400
        if db().execute('SELECT 1 FROM students WHERE student_id=?', (custom,)).fetchone():
            return jsonify(success=False, message='That student ID is already used.'), 409
    for attempt in range(5):                       # two people adding at the same moment could pick the same number: try again
        s = {'id': custom or next_student_id(), 'name': f['name'], 'program': f['program'], 'year_level': f.get('year_level', ''),
             'guardian': f.get('guardian', ''), 'contact': f.get('contact', ''), 'status': 'Enrolled'}
        try:
            db().execute('INSERT INTO students (student_id, name, program, year_level, guardian, contact, status) '
                         'VALUES (?,?,?,?,?,?,?)',
                         (s['id'], s['name'], s['program'], s['year_level'], s['guardian'], s['contact'], s['status']))
            break
        except IntegrityError:
            db().conn.rollback()
            if custom:
                return jsonify(success=False, message='That student ID is already used.'), 409
    else:
        return jsonify(success=False, message='Could not create a student number. Please try again.'), 409
    log(f"Student added: {s['name']} ({s['id']})")
    db().commit()
    return jsonify(success=True, student=s)


@app.patch('/api/students/<sid>')
@auth('admin', 'teacher')
def update_student(sid):
    d = body()
    try:
        f = student_fields(d, False)
    except ValueError as e:
        return jsonify(success=False, message=str(e)), 400
    details = bool(f)
    if 'status' in d:
        if d['status'] not in STATUS:
            return jsonify(success=False, message='Invalid status'), 400
        f['status'] = d['status']
    new_id = str(d.get('id') or '').strip() if 'id' in d else ''
    if new_id == sid:
        new_id = ''
    if new_id:
        if not STUDENT_ID.match(new_id):
            return jsonify(success=False, message='Student ID: 3-20 letters, numbers or dashes (e.g. 2026-1001).'), 400
        if db().execute('SELECT 1 FROM students WHERE student_id=?', (new_id,)).fetchone():
            return jsonify(success=False, message='That student ID is already used.'), 409
    if not f and not new_id:
        return jsonify(success=False, message='Nothing to update'), 400
    if not db().execute('SELECT 1 FROM students WHERE student_id=?', (sid,)).fetchone():
        return jsonify(success=False, message='Student not found'), 404
    for k, v in f.items():
        db().execute(STUDENT_UPDATE[k], (v, sid))
    if new_id:
        try:
            db().execute('UPDATE students SET student_id=? WHERE student_id=?', (new_id, sid))
        except IntegrityError:
            db().conn.rollback()
            return jsonify(success=False, message='That student ID is already used.'), 409
        relink_student_account(sid, new_id)
        log(f'Student ID changed: {sid} to {new_id}')
    if details:
        log('Student updated: ' + (new_id or sid))
    if 'status' in d:
        log(f"Student {new_id or sid} status set to {d['status']}")
    db().commit()
    return jsonify(success=True, id=new_id or sid)


def relink_student_account(old, new):
    """A student's login account remembers the student ID too (and so do their open logins) - keep them in step."""
    for r in db().execute("SELECT username, details FROM users WHERE role='student'").fetchall():
        det = json.loads(r['details'] or '{}')
        if det.get('id') != old:
            continue
        det['id'] = new
        db().execute('UPDATE users SET details=? WHERE username=?', (json.dumps(det), r['username']))
        for sess in db().execute('SELECT token, data FROM sessions WHERE username=?', (r['username'],)).fetchall():
            u = json.loads(sess['data'])
            u.setdefault('details', {})['id'] = new
            db().execute('UPDATE sessions SET data=? WHERE token=?', (json.dumps(u), sess['token']))


@app.post('/api/students/<sid>/archive')
@auth('admin', 'teacher')
def archive_student(sid):
    """Students are never deleted (their history is needed) - they are archived and can be restored."""
    cur = db().execute('UPDATE students SET archived=1, archived_at=? WHERE student_id=? AND archived=0', (now(), sid))
    if cur.rowcount == 0:
        return jsonify(success=False, message='Student not found.'), 404
    log('Student archived: ' + sid)
    db().commit()
    return jsonify(success=True)


@app.post('/api/students/<sid>/restore')
@auth('admin', 'teacher')
def restore_student(sid):
    cur = db().execute("UPDATE students SET archived=0, archived_at=NULL WHERE student_id=? AND archived=1", (sid,))
    if cur.rowcount == 0:
        return jsonify(success=False, message='Archived student not found.'), 404
    log('Student restored: ' + sid)
    db().commit()
    return jsonify(success=True)


@app.get('/api/users')
@auth('admin')
def get_users():
    arch = 1 if request.args.get('archived') == '1' else 0
    rows = db().execute('SELECT username, role, name, details, email, archived_at FROM users WHERE archived=? ORDER BY id',
                        (arch,)).fetchall()
    log('Viewed the ' + ('archived ' if arch else '') + 'user accounts')
    db().commit()
    return jsonify(users=[{**dict(r), 'details': json.loads(r['details'] or '{}')} for r in rows])


ROLES = ('admin', 'teacher', 'staff', 'student')
USERNAME = re.compile(r'^[a-z0-9._-]{3,30}$')
EXTRA = {'admin': [], 'student': ['program'], 'teacher': ['dept'], 'staff': ['post', 'spot']}  # details asked per role


def end_sessions(username):
    """Log an account out everywhere (used when it is archived)."""
    db().execute('DELETE FROM sessions WHERE username=?', (username,))


@app.post('/api/users')
@auth('admin')
def add_user():
    d = body()
    role = d.get('role')
    username = (d.get('username') or '').strip().lower()
    name = (d.get('name') or '').strip()
    pw = d.get('password') or ''
    if role not in ROLES:
        return jsonify(success=False, message='Choose a role.'), 400
    problem = password_problem(pw, username)
    if problem:
        return jsonify(success=False, message=problem), 400
    if not name or len(name) > 100:
        return jsonify(success=False, message='Enter a name (max 100 characters).'), 400
    if not USERNAME.match(username):
        return jsonify(success=False, message='Username: 3-30 letters, numbers, dot, dash or underscore.'), 400
    if not 8 <= len(pw) <= 64:
        return jsonify(success=False, message='Password must be 8 to 64 characters.'), 400
    details = {}
    for k in EXTRA[role]:
        try:
            v = plain_text(d.get(k))
        except ValueError:
            return jsonify(success=False, message=f'Enter the {k} as plain text.'), 400
        if not v or len(v) > 40:
            return jsonify(success=False, message=f'Enter the {k} (max 40 characters).'), 400
        details[k] = v
    if db().execute('SELECT 1 FROM users WHERE username=?', (username,)).fetchone():
        return jsonify(success=False, message='That username is already taken.'), 409
    try:
        if role == 'student':  # a student account also gets a student record
            details['id'] = next_student_id()
            db().execute('INSERT INTO students (student_id, name, program, status) VALUES (?,?,?,?)',
                         (details['id'], name, details['program'], 'Enrolled'))
        db().execute('INSERT INTO users (username, password, role, name, details, notif_seen) VALUES (?,?,?,?,?,?)',
                     (username, generate_password_hash(pw, method=HASH), role, name, json.dumps(details),
                      latest_notification()))                 # new accounts start with no unread items
    except IntegrityError:
        db().conn.rollback()
        return jsonify(success=False, message='That username is already taken.'), 409
    log(f'Account created: {username} ({role})')
    db().commit()
    return jsonify(success=True, user={'username': username, 'role': role, 'name': name, 'details': details})


@app.post('/api/users/<username>/archive')
@auth('admin')
def archive_user(username):
    """Accounts are archived, never deleted. An archived account cannot log in until it is restored."""
    username = username.strip().lower()
    row = db().execute('SELECT role FROM users WHERE username=? AND archived=0', (username,)).fetchone()
    if not row:
        return jsonify(success=False, message='Account not found.'), 404
    if username == g.user['username']:
        return jsonify(success=False, message='You cannot archive your own account.'), 400
    if row['role'] == 'admin':
        return jsonify(success=False, message='Admin accounts cannot be archived.'), 403
    db().execute("UPDATE users SET archived=1, archived_at=? WHERE username=?", (now(), username))
    end_sessions(username)
    log(f"Account archived: {username} ({row['role']})")
    db().commit()
    return jsonify(success=True)


@app.post('/api/users/<username>/restore')
@auth('admin')
def restore_user(username):
    username = username.strip().lower()
    cur = db().execute("UPDATE users SET archived=0, archived_at=NULL WHERE username=? AND archived=1", (username,))
    if cur.rowcount == 0:
        return jsonify(success=False, message='Archived account not found.'), 404
    log('Account restored: ' + username)
    db().commit()
    return jsonify(success=True)


# Notifications: written whenever an event or announcement is added; each user remembers what they have seen
def notify(kind, text, link, ref_id=0):
    db().execute('INSERT INTO notifications (kind, text, link, at, ref_id) VALUES (?,?,?,?,?)', (kind, text[:255], link, now(), ref_id))


def drop_notifications(kind, ref_id):
    """Remove the notification of a record that was deleted."""
    db().execute('DELETE FROM notifications WHERE kind=? AND ref_id=?', (kind, ref_id))


def latest_notification():
    return db().execute('SELECT COALESCE(MAX(id),0) FROM notifications').fetchone()[0]


def seen_notification():
    if g.user['role'] == 'guest':          # guests have no row in users
        return g.user.get('notif_seen', 0)
    r = db().execute('SELECT notif_seen FROM users WHERE username=?', (g.user['username'],)).fetchone()
    return r[0] if r else 0


@app.get('/api/notifications')
@auth()
def get_notifications():
    seen = seen_notification()
    limit = 500 if request.args.get('all') == '1' else 10          # bell shows the latest 10, "View all" shows everything
    rows = db().execute('SELECT id, kind, text, link, at FROM notifications ORDER BY id DESC LIMIT ?', (limit,)).fetchall()
    unread = db().execute('SELECT COUNT(*) FROM notifications WHERE id > ?', (seen,)).fetchone()[0]
    return jsonify(items=[{**dict(r), 'unread': r['id'] > seen} for r in rows], unread=unread)


@app.post('/api/notifications/read')
@auth()
def read_notifications():
    top = latest_notification()
    if g.user['role'] == 'guest':
        g.user['notif_seen'] = top
        session_save(token(), g.user)
        db().commit()
    else:
        db().execute('UPDATE users SET notif_seen=? WHERE username=?', (top, g.user['username']))
        db().commit()
    return jsonify(success=True)


@app.post('/api/profile/password')
@auth('admin', 'teacher', 'staff', 'student')
def change_password():
    d = body()
    current, new = str(d.get('current') or '')[:200], str(d.get('new') or '')
    ip, who = client_ip(), g.user['username']
    key = 'pw:' + who                                        # counted separately, so guessing here can never lock the owner out of logging in
    if login_blocked(ip, key):
        return jsonify(success=False, message='Too many wrong passwords. Please wait 15 minutes and try again.'), 429
    row = db().execute('SELECT password FROM users WHERE username=? AND archived=0', (who,)).fetchone()
    if not row or not check_password_hash(row['password'], current):
        login_failed(ip, key)
        log('Password change refused (wrong current password)')
        db().commit()
        return jsonify(success=False, message='Your current password is not correct.'), 403
    problem = password_problem(new, g.user['username'])
    if problem:
        return jsonify(success=False, message=problem), 400
    if new == current:
        return jsonify(success=False, message='Choose a password different from the current one.'), 400
    db().execute('UPDATE users SET password=? WHERE username=?', (generate_password_hash(new, method=HASH), g.user['username']))
    db().execute('DELETE FROM sessions WHERE username=? AND token<>?', (g.user['username'], token()))   # every other login ends
    log('Password changed')
    db().commit()
    return jsonify(success=True)


# Tamper-evident system log
def chain_status():
    prev, last_id, hashed, legacy, broken = None, 0, 0, 0, None
    while broken is None:
        rows = db().execute('SELECT id, msg, actor, role, at, ip, sref, prev_hash, hash FROM activity WHERE id > ? ORDER BY id LIMIT 2000',
                            (last_id,)).fetchall()
        if not rows:
            break
        for r in rows:
            last_id = r['id']
            if not r['hash']:
                legacy += 1                                   # written before the chain existed
                continue
            expect = audit_hash(r['prev_hash'], r['at'], r['actor'], r['role'], r['ip'], r['sref'], r['msg'])
            if expect != r['hash'] or (prev is not None and r['prev_hash'] != prev):
                broken = r['id']
                break
            prev = r['hash']
            hashed += 1
    head = db().execute("SELECT v FROM meta WHERE k='audit_head'").fetchone()
    if broken is None and prev is not None and head and head[0] != prev:
        broken = last_id                                      # the newest entries were removed
    return {'ok': broken is None, 'verified': hashed, 'legacy': legacy, 'broken_at': broken}


@app.get('/api/audit/verify')
@auth('admin')
def audit_verify():
    st = chain_status()
    log('Verified the system log: ' + ('intact' if st['ok'] else f"BROKEN at entry {st['broken_at']}"))
    db().commit()
    return jsonify(**st)


# Evidence for the study: measured by the admin "System Evaluation" page (nothing it does is kept)
@app.post('/api/evaluation/retrieval')
@auth('admin')
def evaluation_retrieval():
    """One test per student mock account (up to 100): the student's record is retrieved by its ID and must be identical to the
    account, valid, present in the student list, and survive a write-and-read-back. The writes are rolled back."""
    names = ['student%03d' % i for i in range(1, 101)]                       # the study's mock accounts: student001 ... student100
    found_accts = {r['username']: r for r in db().execute(
        "SELECT username, name, details FROM users WHERE role='student' AND archived=0 AND username IN (%s)" % ','.join('?' * len(names)), names).fetchall()}
    accounts = [found_accts.get(n) or {'username': n, 'name': '', 'details': None, 'missing': True} for n in names]
    listing = {r['id']: r for r in student_rows(0)}
    steps = {'found': 0, 'identical': 0, 'valid': 0, 'listed': 0, 'write_read': 0}
    passed, fails, rows = 0, [], []
    cols = ('id', 'name', 'program', 'year_level', 'guardian', 'contact', 'status')
    t0 = time.perf_counter()
    try:
        for i, acc in enumerate(accounts):
            det = json.loads(acc['details'] or '{}')
            sid = None if acc.get('missing') else det.get('id')
            rec = db().execute('SELECT student_id AS id, name, program, year_level, guardian, contact, status FROM students '
                               'WHERE student_id=? AND archived=0', (sid,)).fetchone() if sid else None
            found = rec is not None
            identical = found and rec['id'] == sid and rec['name'] == acc['name'] and rec['program'] == det.get('program')
            valid = found and bool(rec['name'].strip()) and rec['status'] in STATUS and (not rec['contact'] or bool(PHONE.match(rec['contact'])))
            listed = found and sid in listing and all(listing[sid][k] == rec[k] for k in cols)
            wrote = False
            if found:
                db().execute(STUDENT_UPDATE['guardian'], (f'Evaluation {i}', sid))
                db().execute(STUDENT_UPDATE['contact'], ('0917 000 %04d' % i, sid))
                back = db().execute('SELECT guardian, contact, name FROM students WHERE student_id=?', (sid,)).fetchone()
                wrote = back['guardian'] == f'Evaluation {i}' and back['contact'] == '0917 000 %04d' % i and back['name'] == rec['name']
            for k, v in (('found', found), ('identical', identical), ('valid', valid), ('listed', listed), ('write_read', wrote)):
                steps[k] += bool(v)
            ok = bool(found and identical and valid and listed and wrote)
            rows.append({'username': acc['username'], 'id': sid, 'name': acc['name'], 'found': bool(found), 'identical': bool(identical),
                         'valid': bool(valid), 'listed': bool(listed), 'write_read': bool(wrote), 'passed': ok})
            if ok:
                passed += 1
            elif len(fails) < 10:
                fails.append(f"{acc['username']} ({sid}): " + ('account does not exist' if acc.get('missing') else 'no student record' if not found else 'record differs from the account' if not identical
                             else 'record invalid' if not valid else 'not in the student list' if not listed else 'write / read-back mismatch'))
    finally:
        db().conn.rollback()
    n = len(accounts)
    ms = (time.perf_counter() - t0) * 1000
    log(f'Ran the student-records evaluation ({n} mock accounts)')
    db().commit()
    return jsonify(tests=n, passed=passed, accuracy=(passed / n) if n else 0, steps=steps, failures=fails, rows=rows, ms=round(ms, 1))


PROBE = {}


@app.post('/api/evaluation/login-probe')
@auth('admin')
def evaluation_login_probe():
    """One real sign-in check (account lookup, password verification, session creation) against a temporary account, rolled back -
    so the log-in speed can be timed without creating accounts, sessions or log entries."""
    if 'hash' not in PROBE:
        PROBE['pw'] = secrets.token_urlsafe(12)
        PROBE['hash'] = generate_password_hash(PROBE['pw'], method=HASH)
    name = 'evprobe-' + secrets.token_hex(4)
    db().execute('INSERT INTO users (username, password, role, name, details, notif_seen) VALUES (?,?,?,?,?,?)',
                 (name, PROBE['hash'], 'student', 'Probe', '{}', 0))
    row, problem = verify_member(name, 'student', PROBE['pw'])
    if row is not None and problem is None:
        session_save(secrets.token_urlsafe(32), {'username': name, 'role': 'student', 'name': 'Probe', 'details': {}})
    db().conn.rollback()
    return jsonify(success=problem is None)


@app.post('/api/evaluation/update-probe')
@auth('admin')
def evaluation_update_probe():
    """One real UPDATE on a real row, rolled back - so the update speed can be measured without changing any data."""
    r = db().execute('SELECT student_id FROM students ORDER BY student_id LIMIT 1').fetchone()
    if r:
        db().execute(STUDENT_UPDATE['guardian'], ('timing probe', r['student_id']))
    db().conn.rollback()
    return jsonify(success=True)


def _version(pkg, floor):
    try:
        have = importlib_metadata.version(pkg)
    except importlib_metadata.PackageNotFoundError:
        return False, f'{pkg} is not installed'
    num = lambda v: tuple(int(x) for x in re.findall(r'\d+', v)[:3])
    return num(have) >= num(floor), f'{pkg} {have} (minimum {floor})'


@app.get('/api/evaluation/security')
@auth('admin')
def evaluation_security():
    """The security controls of this server, grouped by ISO/IEC 25010 security characteristic. Each line is either a built-in
    control (true because of how the code works) or MEASURED here and now from the database."""
    q1 = lambda sql, p=(): db().execute(sql, p).fetchone()[0]
    weak = q1('SELECT COUNT(*) FROM users WHERE password NOT LIKE ?', (HASH + '$%',))
    triggers = q1("SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME LIKE 'activity_no_%'")
    chain = chain_status()
    recent = db().execute("SELECT actor, role, at, msg, ip FROM activity WHERE hash <> '' ORDER BY id DESC LIMIT 500").fetchall()
    complete = sum(1 for r in recent if r['actor'] and r['at'] and r['msg'] and r['ip'] and r['role'])
    tracked = q1("SELECT COUNT(*) FROM activity WHERE hash <> '' AND msg NOT LIKE 'Failed login%' AND msg NOT LIKE 'Login blocked%'")
    bound = q1("SELECT COUNT(*) FROM activity WHERE hash <> '' AND sref <> '' AND msg NOT LIKE 'Failed login%' AND msg NOT LIKE 'Login blocked%'")
    students = db().execute("SELECT details FROM users WHERE role='student' AND archived=0").fetchall()
    linked = sum(1 for u in students if q1('SELECT COUNT(*) FROM students WHERE student_id=?', (json.loads(u['details'] or '{}').get('id'),)))
    bad_status = q1('SELECT COUNT(*) FROM students WHERE status NOT IN (?,?,?)', STATUS)
    pct = lambda a, b: f'{100 * a / b:.1f}%' if b else 'no entries yet'
    c = lambda name, ok, detail, kind='control': {'name': name, 'ok': bool(ok), 'detail': detail, 'kind': kind}
    deps = [_version('Flask', '3.1.1'), _version('Werkzeug', '3.1.4'), _version('PyMySQL', '1.1.1'), _version('waitress', '3.0.1')]
    groups = [
        {'key': 'confidentiality', 'title': 'Confidentiality', 'meaning': 'Data can only be read by the people who are allowed to.',
         'scored_with': 'Qualys SSL Labs + OWASP ZAP (access control / forced browse)', 'checks': [
            c('Encrypted connection (HTTPS)', is_https(), 'This page arrived over https.' if is_https() else 'This page arrived over plain http: publish behind https (DEPLOY.md).', 'measured'),
            c('HSTS sent to browsers', is_https(), 'Browsers are told to use https only, for two years.' if is_https() else 'Only sent on https.', 'measured'),
            c('Roles enforced on the server', True, 'Every page and data call checks the login and the role on the server; students and staff cannot reach records or accounts.'),
            c('Personal data is never cached by the browser', True, 'Student, account, schedule, notification and log answers are sent with Cache-Control: no-store.'),
            c('Passwords stored only as salted PBKDF2 hashes', weak == 0, 'All %d accounts use the current hash.' % q1('SELECT COUNT(*) FROM users') if weak == 0 else f'{weak} accounts still use an older hash (upgraded at their next login).', 'measured'),
            c('Only the website files can be downloaded', True, 'Code, settings, the database schema and demo files answer 404 (checked live below).'),
            c('Errors never reveal internals', not config.DEBUG, 'Visitors only see a short message; details stay in the server log.', 'measured'),
            c('Libraries are served from this server', vendored(), 'No outside website sees your visitors.' if vendored() else 'Run python tools/vendor.py (until then a CDN is used).', 'measured'),
        ]},
        {'key': 'integrity', 'title': 'Integrity', 'meaning': 'Data cannot be changed by unauthorised people or by bad input.',
         'scored_with': 'OWASP ZAP (active SQL injection / XSS scan) + Bandit / SonarQube (static analysis)', 'checks': [
            c('Every database call is parameterised', True, 'No SQL is built from user text, so SQL injection has no entry point.'),
            c('Every write is validated', True, 'Lengths, formats, dates, IDs, roles and file types are checked before anything is stored.'),
            c('Strict Content-Security-Policy', True, 'No inline scripts or styles are allowed, which blocks injected script (XSS).'),
            c('Requests from other websites are refused', True, 'State-changing calls must come from this site (Origin / Fetch-Metadata check and SameSite=Strict cookie).'),
            c('Uploaded pictures are verified', True, 'JPEG / PNG / WebP signature, size and encoding are checked, not just the label.'),
            c('Database user is not root', config.DB_USER != 'root', f'Connected as "{config.DB_USER}".', 'measured'),
            c('Every student account is linked to a student record', linked == len(students), f'{linked} of {len(students)} accounts.', 'measured'),
            c('Every student record has a valid status', bad_status == 0, 'No record has an invalid status.' if bad_status == 0 else f'{bad_status} records have an invalid status.', 'measured'),
        ]},
        {'key': 'non-repudiation', 'title': 'Non-repudiation', 'meaning': 'A person cannot deny an action they performed.',
         'scored_with': 'Database / log integrity verification script (session binding, append-only audit trail, hashes)', 'checks': [
            c('System log hash chain verifies', chain['ok'], f"{chain['verified']} entries are chained and unaltered." if chain['ok'] else f"The chain breaks at entry {chain['broken_at']}.", 'measured'),
            c('Actions are bound to a login session', tracked == 0 or bound == tracked, f'{bound} of {tracked} logged actions carry a session fingerprint ({pct(bound, tracked)}).', 'measured'),
            c('The database refuses to edit or delete the log', triggers >= 2, 'MySQL triggers block UPDATE and DELETE on the log.' if triggers >= 2 else 'Triggers not installed: the database user needs the TRIGGER privilege.', 'measured'),
            c('Every change is recorded automatically', True, 'Any successful change is logged even if its own code did not (only marking notifications as read is exempt).'),
        ]},
        {'key': 'accountability', 'title': 'Accountability', 'meaning': 'Every action can be traced to the person who did it.',
         'scored_with': 'Automated log verification script (user ID, timestamp, action)', 'checks': [
            c('Log entries are complete', complete == len(recent), f'{complete} of the last {len(recent)} entries have user, role, time, action and address ({pct(complete, len(recent))}).', 'measured'),
            c('Viewing personal data is logged', True, 'Opening the student records or the account list writes who looked, and when.'),
            c('Refused access is logged', True, 'A role trying something it may not do is recorded with the account name.'),
            c('Failed logins are logged', True, 'With the account name tried and the address.'),
            c('Everyone has an individual identity', not GUEST_PASSWORD, 'Guest login is off, so every action belongs to a named account.' if not GUEST_PASSWORD else 'Guest login is ON: all guests share one identity (turn it off by leaving NAVILINK_GUEST_PASSWORD empty).', 'measured'),
        ]},
        {'key': 'authenticity', 'title': 'Authenticity', 'meaning': 'Users and sessions are who they claim to be.',
         'scored_with': 'OWASP ZAP (authentication and session management scan)', 'checks': [
            c('Login cookie is HttpOnly and SameSite=Strict', True, 'Page scripts cannot read it and other websites cannot send it.'),
            c('Login cookie is Secure (travels only over https)', is_https(), 'The Secure flag is set.' if is_https() else 'Not yet: the Secure flag is added automatically once the site is served over https.', 'measured'),
            c('Session tokens are strong and short-lived', True, '256 random bits, renewed at every login, destroyed at logout, valid %d h, ending after %d idle minutes.' % (SESSION_HOURS, config.IDLE_MINUTES)),
            c('Password rules', True, '8-64 characters with a letter and a number; common passwords are refused.'),
            c('Brute-force lockout', True, f'{LOGIN_MAX_PER_ACCOUNT} wrong passwords per account and address, {LOGIN_MAX_PER_NAME} per account overall, then 15 minutes (HTTP 429).'),
            c('Changing a password needs the current one', True, 'It has its own lockout and signs out every other login.'),
            c('Unknown usernames cannot be told apart', True, 'The same answer and the same waiting time as a wrong password.'),
            c('Guest login', not GUEST_PASSWORD, 'Switched off.' if not GUEST_PASSWORD else 'Switched on with a password.', 'measured'),
        ]},
        {'key': 'resistance', 'title': 'Resistance', 'meaning': 'The system keeps working while under attack.',
         'scored_with': 'OWASP ZAP (full active scan) + pip-audit / npm audit + k6 (burst and rate-limit test)', 'checks': [
            c('Request rate limiting', True, f'{config.RATE_LIMIT} requests a minute per login ({4 * config.RATE_LIMIT} per address); the rest get HTTP 429, never an error.'),
            c('Request size limit', True, 'Anything over 12 MB is refused (HTTP 413).'),
            c('Hostile or malformed input is answered with 400, not 500', True, 'Wrong types, oversized values and broken JSON never crash a request (tested live below).'),
            c('Security headers on every answer', True, 'nosniff, frame denial, referrer policy, permissions policy, COOP / CORP / COEP (checked live below).'),
        ] + [c('Dependency: ' + d, ok, 'Meets the minimum version in requirements.txt; still run pip-audit for new advisories.' if ok else ('Install it with: pip install -r requirements.txt' if 'not installed' in d else 'Below the safe minimum: upgrade.'), 'measured') for ok, d in deps]},
    ]
    metrics = {'https': bool(is_https()), 'chain_ok': chain['ok'], 'chain_verified': chain['verified'], 'tracked': tracked, 'bound': bound,
               'bound_pct': (100 * bound / tracked) if tracked else None, 'recent': len(recent), 'complete': complete,
               'complete_pct': (100 * complete / len(recent)) if recent else None, 'append_only': triggers >= 2,
               'idle_minutes': config.IDLE_MINUTES, 'guest_on': bool(GUEST_PASSWORD)}
    return jsonify(groups=groups, metrics=metrics)


# Profile (own account): details + picture
EMAIL = re.compile(r'^[^@\s]+@[^@\s]+\.[^@\s]+$')


def profile_row(username):
    r = db().execute('SELECT username, role, name, details, email, phone, address, avatar FROM users '
                     'WHERE username=? AND archived=0', (username,)).fetchone()
    return {**dict(r), 'details': json.loads(r['details'] or '{}')} if r else None


@app.get('/api/me')
@auth()
def api_me():
    if g.user['role'] == 'guest':
        return jsonify(user=g.user)
    u = profile_row(g.user['username'])
    if not u:
        return jsonify(success=False, message='Please log in again.'), 401
    return jsonify(user=u)


@app.patch('/api/profile')
@auth('admin', 'teacher', 'staff', 'student')
def update_profile():
    d = body()
    name = str(d.get('name') or '').strip()
    email, phone, address = (str(d.get(k) or '').strip() for k in ('email', 'phone', 'address'))
    if not name or len(name) > 100:
        return jsonify(success=False, message='Enter your full name (max 100 characters).'), 400
    if email and (len(email) > 120 or not EMAIL.match(email)):
        return jsonify(success=False, message='Enter a valid email address.'), 400
    if phone and not PHONE.match(phone):
        return jsonify(success=False, message='Phone can only use digits, spaces, +, - and parentheses.'), 400
    if len(address) > 160:
        return jsonify(success=False, message='Address is too long (max 160 characters).'), 400
    db().execute('UPDATE users SET name=?, email=?, phone=?, address=? WHERE username=?',
                 (name, email, phone, address, g.user['username']))
    sid = g.user.get('details', {}).get('id')
    if g.user['role'] == 'student' and sid:
        db().execute('UPDATE students SET name=? WHERE student_id=?', (name, sid))
    g.user['name'] = name
    session_save(token(), g.user)
    log('Profile updated')
    db().commit()
    return jsonify(success=True, user=profile_row(g.user['username']))


@app.post('/api/profile/avatar')
@auth('admin', 'teacher', 'staff', 'student')
def set_avatar():
    img = str(body().get('image') or '')
    if image_problem(img, 400_000):
        return jsonify(success=False, message=image_problem(img, 400_000)), 400
    db().execute('UPDATE users SET avatar=? WHERE username=?', (img, g.user['username']))
    log('Profile picture changed')
    db().commit()
    return jsonify(success=True, avatar=img)


DAY_NAMES = ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun')


def schedule_counts():
    """(entries per weekday, total entries, number of people with a schedule) over every saved schedule."""
    per_day, total, owners = {d: 0 for d in DAY_NAMES}, 0, 0
    for (data,) in db().execute('SELECT data FROM schedules'):
        try:
            rows = json.loads(data or '[]')
        except ValueError:
            rows = []
        owners += 1 if rows else 0
        for r in rows:
            if r and r[0] in per_day:
                per_day[r[0]] += 1
                total += 1
    return per_day, total, owners


@app.get('/api/stats')
@auth('admin')
@ttl_cache(15)
def stats():
    one = lambda q: db().execute(q).fetchone()[0]
    return jsonify(users=one('SELECT COUNT(*) FROM users WHERE archived=0'),
                   students=one('SELECT COUNT(*) FROM students WHERE archived=0'),
                   schedules=schedule_counts()[1],
                   events=db().execute('SELECT COUNT(*) FROM events WHERE ts >= ?', (today(),)).fetchone()[0],
                   routes=one('SELECT COUNT(*) FROM routes'),
                   announcements=one('SELECT COUNT(*) FROM announcements'))


@app.get('/api/charts')
@auth('admin')
@ttl_cache(15)
def charts():
    q = lambda sql: [list(r) for r in db().execute(sql).fetchall()]
    per_day, total, owners = schedule_counts()
    year = int(today()[:4])
    months = {f'{year}-{m:02d}': 0 for m in range(1, 13)}
    for (ts,) in db().execute('SELECT ts FROM events'):
        if ts[:7] in months:
            months[ts[:7]] += 1
    return jsonify(
        users_by_role=q('SELECT role, COUNT(*) FROM users WHERE archived=0 GROUP BY role ORDER BY COUNT(*) DESC'),
        students_by_status=q('SELECT status, COUNT(*) FROM students WHERE archived=0 GROUP BY status ORDER BY COUNT(*) DESC'),
        students_by_program=q('SELECT program, COUNT(*) FROM students WHERE archived=0 GROUP BY program '
                              'ORDER BY program LIMIT 12'),
        schedules_by_day=[[d, n] for d, n in per_day.items()],
        schedule_owners=owners,
        events_by_month=[[calendar.month_abbr[int(k[5:])], n] for k, n in months.items()],
        routes_by_algo=q("SELECT COALESCE(NULLIF(algo,''),'other') AS a, COUNT(*) AS n FROM routes GROUP BY a ORDER BY n DESC"),
        year=year)


@app.get('/api/activity')
@auth('admin')
def activity():
    limit = max(1, min(int(request.args.get('limit', 50)), 500))
    rows = db().execute('SELECT msg, actor, role, at, ip FROM activity ORDER BY id DESC LIMIT ?', (limit,)).fetchall()
    return jsonify(activity=[dict(r) for r in rows])


@app.post('/api/routes')
@auth()
def log_route():
    d = body()
    m = d.get('meters')
    m = float(m) if isinstance(m, (int, float)) and not isinstance(m, bool) and math.isfinite(m) else None
    db().execute('INSERT INTO routes (username, src, dst, algo, meters, at) VALUES (?,?,?,?,?,?)',
                 (g.user['username'][:30], str(d.get('src') or '')[:120], str(d.get('dst') or '')[:120],
                  str(d.get('algo') or '')[:30], m, now()))
    log(f"Route searched: {str(d.get('src'))[:60]} to {str(d.get('dst'))[:60]} ({str(d.get('algo'))[:20]})")
    db().commit()
    return jsonify(success=True)


@app.get('/api/schedule')
@auth(*MEMBERS)
def get_schedule():
    row = db().execute('SELECT data FROM schedules WHERE username=?', (g.user['username'],)).fetchone()
    return jsonify(rows=json.loads(row['data']) if row else [])


@app.put('/api/schedule')
@auth(*MEMBERS)
def put_schedule():
    rows = body().get('rows', [])
    if not isinstance(rows, list) or len(rows) > 300 or not all(
            isinstance(r, list) and len(r) <= 6 and all(isinstance(x, (str, int, float)) and len(str(x)) <= 200 for x in r) for r in rows):
        return jsonify(success=False, message='That schedule is not valid.'), 400
    db().execute('REPLACE INTO schedules (username, data) VALUES (?,?)', (g.user['username'], json.dumps(rows)))
    log('Schedule saved')
    db().commit()
    return jsonify(success=True)


# Encrypted schedule image
@app.post('/api/vault/save')
@auth(*MEMBERS)
def save_vault():
    d = body()
    c, salt, iv = d.get('c'), d.get('salt'), d.get('iv')
    if not (c and salt and iv):
        return jsonify(success=False, message='Missing data'), 400
    u = g.user['username']
    if not all(isinstance(x, str) for x in (c, salt, iv)) or len(salt) > 255 or len(iv) > 255:
        return jsonify(success=False, message='That data is not valid.'), 400
    db().execute('DELETE FROM encrypted_vault WHERE username=?', (u,))
    db().execute('INSERT INTO encrypted_vault (username, ciphertext, salt, iv, updated_at) VALUES (?,?,?,?,?)', (u, c, salt, iv, now()))
    log('Encrypted schedule image saved')
    db().commit()
    return jsonify(success=True, message='Encrypted data stored safely on server.')


@app.get('/api/vault/load')
@auth(*MEMBERS)
def load_vault():
    row = db().execute('SELECT ciphertext, salt, iv FROM encrypted_vault WHERE username=? ORDER BY id DESC',
                       (g.user['username'],)).fetchone()
    return jsonify(success=True, vault={'c': row['ciphertext'], 'salt': row['salt'], 'iv': row['iv']} if row else None)


@app.delete('/api/vault')
@auth(*MEMBERS)
def delete_vault():
    db().execute('DELETE FROM encrypted_vault WHERE username=?', (g.user['username'],))
    log('Encrypted schedule image deleted')
    db().commit()
    return jsonify(success=True)


# BCIHS map from OpenStreetMap 
OSM_WAY = 351870185
OVERPASS_HOST, OVERPASS_PATH = 'overpass-api.de', '/api/interpreter'
CAMPUS_FILE = os.path.join(BASE, 'campus.json')     # first-time map (the live copy lives in the database, so every server shares it)
WALK = {'footway', 'path', 'pedestrian', 'service', 'steps', 'living_street', 'residential',
        'track', 'unclassified', 'corridor', 'tertiary', 'secondary', 'primary',
        'cycleway', 'bridleway', 'platform', 'crossing'}
FOOT_OK = ('yes', 'designated', 'permissive')  # any highway explicitly open to pedestrians counts as walkable


def haversine(a, b):
    """Great-circle distance in metres between two (lat, lng) pairs."""
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(b[1] - a[1]) / 2) ** 2
    return 2 * 6371008.8 * math.asin(min(1.0, math.sqrt(h)))


def to_latlng(campus):
    """Upgrade an old campus.json (metre offsets from an origin) to [lat, lng] with 10 decimals."""
    if campus.get('format') == 'latlng' or 'origin' not in campus:
        return campus
    olat, olng = campus['origin']['lat'], campus['origin']['lng']
    kx = 111320 * math.cos(math.radians(olat))
    campus['nodes'] = {k: [round(olat - y / 110540, 10), round(olng + x / kx, 10)] for k, (x, y) in campus['nodes'].items()}
    campus.pop('origin', None)
    campus['format'] = 'latlng'
    return campus


def build_campus():
    q = (f'[out:json][timeout:60];way({OSM_WAY})->.s;.s map_to_area->.a;'
         '(.s;way(area.a)[highway];way(area.a)[building];node(area.a)[entrance];'
         'node(area.a)[barrier=gate];node(area.a)[amenity];);out body;>;out skel qt;')
    conn = http.client.HTTPSConnection(OVERPASS_HOST, timeout=70, context=ssl.create_default_context())
    try:
        conn.request('POST', OVERPASS_PATH, body=urllib.parse.urlencode({'data': q}),
                     headers={'User-Agent': 'NAVILINK/1.0', 'Content-Type': 'application/x-www-form-urlencoded'})
        reply = conn.getresponse()
        if reply.status != 200:
            raise ValueError(f'map service answered {reply.status}')
        els = json.loads(reply.read())['elements']
    finally:
        conn.close()
    nodes = {}
    for e in els:  
        if e['type'] == 'node' and not (e['id'] in nodes and 'tags' in nodes[e['id']]):
            nodes[e['id']] = e
    ways = [e for e in els if e['type'] == 'way']
    school = next((w for w in ways if w['id'] == OSM_WAY), None)
    if not school:
        raise ValueError('school outline not found')
    sp = [nodes[i] for i in school['nodes'] if i in nodes]
    m = 0.0004  
    lat0, lat1 = min(n['lat'] for n in sp) - m, max(n['lat'] for n in sp) + m
    lon0, lon1 = min(n['lon'] for n in sp) - m, max(n['lon'] for n in sp) + m
    inside = lambda n: lat0 <= n['lat'] <= lat1 and lon0 <= n['lon'] <= lon1
    proj = lambda n: (n['lat'], n['lon'])  # everything stays latitude/longitude (decimal degrees)

    verts, edges = {}, set()
    for w in ways:
        t = w.get('tags', {})
        if (t.get('highway') in WALK or (t.get('highway') and t.get('foot') in FOOT_OK)) and t.get('foot') != 'no':
            ids = [i for i in w['nodes'] if i in nodes]
            for a, b in zip(ids, ids[1:]):
                if inside(nodes[a]) and inside(nodes[b]):
                    verts[str(a)], verts[str(b)] = proj(nodes[a]), proj(nodes[b])
                    edges.add((str(a), str(b)))

    raw = []  # (kind, name, x, y)
    for w in ways:
        t = w.get('tags', {})
        if 'building' in t and w['id'] != OSM_WAY:
            pts = [proj(nodes[i]) for i in w['nodes'] if i in nodes]
            if pts:
                raw.append(('building', t.get('name') or t.get('ref') or '',
                            sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)))  # (lat, lng)
    for n in nodes.values():
        t = n.get('tags', {})
        if inside(n) and (t.get('entrance') or t.get('barrier') == 'gate'):
            raw.append(('gate', t.get('name', ''), *proj(n)))
        elif inside(n) and t.get('amenity') and t.get('name'):
            raw.append(('poi', t['name'], *proj(n)))
    raw.sort(key=lambda r: (r[0] != 'gate', r[1] == ''))
    counts, places = {}, []
    for kind, name, x, y in raw[:60]:  # x = latitude, y = longitude
        if not name:
            counts[kind] = counts.get(kind, 0) + 1
            name = ('Gate ' if kind == 'gate' else 'Building ') + str(counts[kind])
        places.append((name, x, y))
    if not places and not verts:
        raise ValueError('no paths or buildings are mapped for this school')

    estimated = len(edges) == 0
    out_places = []
    if estimated:  # no mapped walkways: link each place to its 3 nearest neighbours
        for i, (name, x, y) in enumerate(places):
            verts[f'p{i}'] = (x, y)
            out_places.append({'name': name, 'node': f'p{i}'})
        for i, (_, x, y) in enumerate(places):
            near = sorted((j for j in range(len(places)) if j != i),
                          key=lambda j: haversine((places[j][1], places[j][2]), (x, y)))[:3]
            edges.update((f'p{min(i, j)}', f'p{max(i, j)}') for j in near)
    else:
        for name, x, y in places:
            node = min(verts, key=lambda k: haversine(verts[k], (x, y)))
            out_places.append({'name': name, 'node': node})
    return {'format': 'latlng', 'estimated': estimated,
            'nodes': {k: [round(v[0], 10), round(v[1], 10)] for k, v in verts.items()},
            'edges': [list(e) for e in sorted(edges)], 'places': out_places}


def load_campus():
    """The saved campus map: from the database, or (first run) from campus.json."""
    r = db().execute("SELECT v FROM meta WHERE k='campus'").fetchone()
    if r and r[0]:
        return json.loads(r[0])
    if os.path.exists(CAMPUS_FILE):
        with open(CAMPUS_FILE, encoding='utf-8') as f:
            return json.load(f)
    return None


def store_campus(campus):
    data = json.dumps(campus)
    cur = db().execute("UPDATE meta SET v=? WHERE k='campus'", (data,))
    if cur.rowcount == 0:
        db().execute("INSERT INTO meta (k, n, v) VALUES ('campus', 0, ?)", (data,))


def merge_walkways(campus, old):
    """Keep the walkways an admin drew by hand when the map is rebuilt from OpenStreetMap."""
    walks = (old or {}).get('walkways') or []
    for w in walks:
        campus['nodes'].update(w.get('nodes', {}))
        have = {tuple(sorted(e)) for e in campus['edges']}
        for a, b in w.get('edges', []):
            if a in campus['nodes'] and b in campus['nodes'] and tuple(sorted((a, b))) not in have:
                campus['edges'].append([a, b])
                have.add(tuple(sorted((a, b))))
    if walks:
        campus['walkways'] = walks
    return apply_renames(campus, (old or {}).get('renames') or [])


def apply_renames(campus, renames):
    """Admin-chosen place names survive a rebuild from OpenStreetMap: a rename is remembered as (node, original name) -> new name."""
    kept = []
    for r in renames:
        if not (isinstance(r, dict) and all(isinstance(r.get(k), str) for k in ('node', 'orig', 'name'))):
            continue
        for p in campus.get('places') or []:
            if p.get('node') == r['node'] and p.get('orig', p.get('name')) == r['orig']:
                p['orig'], p['name'] = r['orig'], r['name']
                kept.append(r)
                break
    if kept:
        campus['renames'] = kept
    return campus


@app.post('/api/campus')
@auth('admin')
def save_campus():
    """Admin saved a map with hand-drawn walkways."""
    c = body().get('campus')
    ok = isinstance(c, dict) and isinstance(c.get('nodes'), dict) and c['nodes'] and isinstance(c.get('edges'), list)
    if ok:
        ok = all(isinstance(v, list) and len(v) == 2 and all(isinstance(x, (int, float)) for x in v) for v in c['nodes'].values())
    if ok:
        ok = all(isinstance(e, list) and len(e) == 2 and e[0] in c['nodes'] and e[1] in c['nodes'] for e in c['edges'])
    if ok and 'places' in c:
        ok = isinstance(c['places'], list) and all(isinstance(p, dict) and p.get('node') in c['nodes'] and isinstance(p.get('name'), str)
                                                    and 0 < len(p['name']) <= 60 for p in c['places'])
    if not ok:
        return jsonify(success=False, message='That campus map is not valid.'), 400
    keep = {k: c[k] for k in ('format', 'estimated', 'nodes', 'edges', 'places', 'walkways') if k in c}
    keep['format'] = 'latlng'
    saved = load_campus() or {}
    keep = apply_renames(keep, saved.get('renames') or [])       # names are managed by the rename tool, never overwritten by a stale copy
    store_campus(keep)
    log('Campus walkways updated')
    db().commit()
    return jsonify(success=True)


@app.patch('/api/campus/places')
@auth('admin')
def rename_place():
    """Admin renames a place (a labelled landmark) on the GPS map. Everyone sees the new name; it survives map refreshes."""
    d = body()
    node, old = str(d.get('node') or ''), str(d.get('name') or '')
    new = ' '.join(str(d.get('new_name') or '').split())          # trim and collapse repeated spaces
    if not new or len(new) > 60 or any(ord(ch) < 32 for ch in new):
        return jsonify(success=False, message='Type a name of 1 to 60 characters.'), 400
    campus = load_campus()
    places = (campus or {}).get('places') or []
    target = next((p for p in places if p.get('node') == node and p.get('name') == old), None)
    if not target:
        return jsonify(success=False, message='That place was not found. Reload the map and try again.'), 404
    if new == old:
        return jsonify(success=True, name=old)
    if any(p is not target and str(p.get('name', '')).casefold() == new.casefold() for p in places):
        return jsonify(success=False, message='Another place already has that name.'), 409
    orig = target.get('orig') or old                                # the name OpenStreetMap gave it
    renames = [r for r in campus.get('renames', []) if not (r.get('node') == node and r.get('orig') == orig)]
    if new != orig:
        renames.append({'node': node, 'orig': orig, 'name': new})
    target['orig'], target['name'] = orig, new
    campus['renames'] = renames
    store_campus(campus)
    log(f'Renamed map place "{old}" to "{new}"')
    db().commit()
    return jsonify(success=True, name=new)


@app.get('/api/campus')
@auth()
def get_campus():
    refresh = request.args.get('refresh') == '1' and g.user['role'] == 'admin'
    saved = load_campus()
    if not refresh and saved:
        return jsonify(campus=to_latlng(saved))
    try:
        campus = build_campus()
        if saved:
            campus = merge_walkways(campus, saved)

    except Exception as e:
        # Fallback pag nahulog if offline
        fallback = to_latlng({
            'origin': {'lat': 13.7553417, 'lng': 121.0545275},
            'estimated': True,
            'nodes': {
                'gate': [0.0, 42.0],
                'admin_bldg': [-18.0, 12.0],
                'main_bldg': [15.0, -5.0],
                'quadrangle': [0.0, -18.0],
                'library': [-28.0, -25.0],
                'canteen': [30.0, 18.0],
                'gym': [25.0, -35.0]
            },
            'edges': [
                ['gate', 'admin_bldg'], ['gate', 'canteen'], ['gate', 'main_bldg'],
                ['admin_bldg', 'quadrangle'], ['admin_bldg', 'library'],
                ['main_bldg', 'quadrangle'], ['main_bldg', 'canteen'],
                ['quadrangle', 'library'], ['quadrangle', 'gym'], ['main_bldg', 'gym']
            ],
            'places': [
                {'name': 'Main Gate', 'node': 'gate'},
                {'name': 'Admin Building', 'node': 'admin_bldg'},
                {'name': 'Main Academic Building', 'node': 'main_bldg'},
                {'name': 'Campus Quadrangle', 'node': 'quadrangle'},
                {'name': 'School Library', 'node': 'library'},
                {'name': 'School Canteen', 'node': 'canteen'},
                {'name': 'Covered Court / Gymnasium', 'node': 'gym'}
            ]
        })
        return jsonify(campus=fallback)

    store_campus(campus)
    log('Campus map refreshed')
    db().commit()
    return jsonify(campus=campus)


init_db()

if config.GUEST_PASSWORD and len(config.GUEST_PASSWORD) < 8:
    logging.warning('NAVILINK_GUEST_PASSWORD is short; use at least 8 characters (or leave it empty to switch guest login off).')


if __name__ == '__main__':
    # Development only. For the real website run:  python serve.py   (see DEPLOY.md)
    print(f'Starting NAVILINK (development server) on http://127.0.0.1:{PORT}  ({INSTANCE})')
    app.run(debug=False, host=config.HOST, port=PORT, threaded=True)
