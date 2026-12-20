"""Settings for NAVILINK, read from environment variables (or from a .env file next to this file).

Copy .env.example to .env and fill it in. Real environment variables always win over the .env file.
"""
import os

BASE = os.path.dirname(os.path.abspath(__file__))


def _load_env_file():
    path = os.path.join(BASE, '.env')
    if not os.path.isfile(path):
        return
    with open(path, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            key, _, value = line.partition('=')
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in '"\'':
                value = value[1:-1]
            else:
                value = '' if value.startswith('#') else value.split(' #')[0].strip()     # a comment after the value (  KEY=value   # note  )
            os.environ.setdefault(key.strip(), value)


_load_env_file()


def env(name, default=''):
    return os.environ.get(name, default)


def flag(name, default=False):
    return env(name, '1' if default else '0').strip().lower() in ('1', 'true', 'yes', 'on')


# ── Database (MySQL / MariaDB) ──
DB_HOST = env('NAVILINK_DB_HOST', '127.0.0.1')
DB_PORT = int(env('NAVILINK_DB_PORT', '3306'))
DB_USER = env('NAVILINK_DB_USER', 'root')
DB_PASSWORD = env('NAVILINK_DB_PASSWORD', '')
DB_NAME = env('NAVILINK_DB_NAME', 'navilink')
DB_POOL = int(env('NAVILINK_DB_POOL', '10'))            # connections kept open per server process
DB_SSL_CA = env('NAVILINK_DB_SSL_CA', '')               # path to a CA file when the host requires TLS (most cloud MySQL services)
DB_AUTOCREATE = flag('NAVILINK_DB_AUTOCREATE', True)    # CREATE DATABASE IF NOT EXISTS (needs permission; harmless if it fails)

# ── Website ──
HOST = env('NAVILINK_HOST', '127.0.0.1')
PORT = int(env('NAVILINK_PORT', '5000'))
THREADS = int(env('NAVILINK_THREADS', '8'))
BEHIND_PROXY = flag('NAVILINK_PROXY')                    # 1 when nginx / a host's load balancer sits in front (trusts X-Forwarded-*)
HTTPS = flag('NAVILINK_HTTPS')                           # 1 once the site is served over https (turns on HSTS)
CDN = env('NAVILINK_CDN').rstrip('/')                    # optional: serve css/ and js/ from a CDN
TIMEZONE = env('NAVILINK_TZ', 'Asia/Manila')             # times shown in logs, notifications, archive pages
GUEST_PASSWORD = env('NAVILINK_GUEST_PASSWORD', '')              # empty = guest login is switched off
SESSION_HOURS = int(env('NAVILINK_SESSION_HOURS', '12'))
SEED_DEMO = flag('NAVILINK_SEED_DEMO')                   # 1 = load demo accounts from NAVILINK_DEMO_ACCOUNTS on first start
DEMO_ACCOUNTS = env('NAVILINK_DEMO_ACCOUNTS', os.path.join(BASE, 'demo', 'accounts.demo.json'))
INSTANCE = env('NAVILINK_INSTANCE')
DEBUG = flag('FLASK_DEBUG')
PASSWORD_HASH = env('NAVILINK_PASSWORD_HASH', 'pbkdf2:sha256:600000')    # new passwords; older hashes keep working and are upgraded at next login
IDLE_MINUTES = int(env('NAVILINK_IDLE_MINUTES', '30'))        # a login with no activity for this long ends
RATE_LIMIT = int(env('NAVILINK_RATE_LIMIT', '300'))           # API requests per minute from one address (per server process)
COOKIE_NAME = 'navilink_session'
