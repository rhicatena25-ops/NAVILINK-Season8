"""Small admin tool.   python manage.py <command>

  init-db                 create the database and tables (the app also does this by itself on start)
  create-admin [name]     add an administrator (asks for the password)
  reset-password <name>   set a new password for any account
  check                   test the database connection and show how many accounts exist
  preflight [--domain d]  check the server settings before going live (python, .env, database, https, demo data, DNS)
"""
import getpass
import json
import os
import re
import socket
import stat
import sys

from werkzeug.security import generate_password_hash

import config
import db as database
from policy import password_problem


def connect():
    database.ensure_database()
    conn = database.standalone()
    database.create_schema(conn)
    return conn


def ask_password(username=''):
    while True:
        pw = getpass.getpass('Password (8-64 characters, a letter and a number): ')
        problem = password_problem(pw, username)
        if problem:
            print('  ' + problem)
            continue
        if pw != getpass.getpass('Repeat password: '):
            print('  They do not match, try again.')
            continue
        return pw


def create_admin(username=None):
    username = (username or input('Username (3-30 letters, numbers . _ -): ')).strip().lower()
    if not re.match(r'^[a-z0-9._-]{3,30}$', username):
        sys.exit('That username is not allowed.')
    name = input('Full name: ').strip()[:100] or username
    conn = connect()
    if conn.execute('SELECT 1 FROM users WHERE username=?', (username,)).fetchone():
        sys.exit('That username already exists. Use reset-password instead.')
    conn.execute('INSERT INTO users (username, password, role, name, details) VALUES (?,?,?,?,?)',
                 (username, generate_password_hash(ask_password(username), method=config.PASSWORD_HASH), 'admin', name, json.dumps({})))
    conn.commit()
    print(f'Administrator "{username}" created. Log in as Admin.')


def reset_password(username):
    username = username.strip().lower()
    conn = connect()
    if not conn.execute('SELECT 1 FROM users WHERE username=?', (username,)).fetchone():
        sys.exit('No such account.')
    conn.execute('UPDATE users SET password=? WHERE username=?', (generate_password_hash(ask_password(username), method=config.PASSWORD_HASH), username))
    conn.execute('DELETE FROM sessions WHERE username=?', (username,))
    conn.commit()
    print('Password changed. That account was logged out everywhere.')


def check():
    conn = connect()
    n = conn.execute('SELECT COUNT(*) FROM users').fetchone()[0]
    a = conn.execute("SELECT COUNT(*) FROM users WHERE role='admin' AND archived=0").fetchone()[0]
    print(f'Connected to {config.DB_USER}@{config.DB_HOST}:{config.DB_PORT}/{config.DB_NAME}: {n} accounts, {a} active admin(s).')
    if not a:
        print('No administrator yet - run:  python manage.py create-admin')


def preflight(domain=''):
    """Checks the things DEPLOY_CPANEL.md asks for. Prints OK / WARN / FAIL lines; exit code 1 if anything FAILs."""
    bad = [0]

    def line(level, text):
        if level == 'FAIL':
            bad[0] += 1
        print(f'  [{level:<4}] {text}')

    print('Python and packages')
    if sys.version_info >= (3, 9):
        line('OK', f'Python {sys.version.split()[0]}')
    else:
        line('FAIL', f'Python {sys.version.split()[0]} is too old (Flask 3.1 needs 3.9+). On AlmaLinux 8 install python3.11 and make the venv with it.')
    for mod in ('flask', 'werkzeug', 'pymysql', 'cryptography'):
        try:
            __import__(mod)
            line('OK', f'package {mod}')
        except ImportError:
            line('FAIL', f'package {mod} is missing: venv/bin/pip install -r requirements.txt')

    print('Settings (.env)')
    env_path = os.path.join(config.BASE, '.env')
    if not os.path.isfile(env_path):
        line('WARN', '.env not found (settings then come from the environment only)')
    elif os.name == 'posix' and os.stat(env_path).st_mode & (stat.S_IRWXG | stat.S_IRWXO):
        line('FAIL', '.env can be read by other users: chmod 600 .env')
    else:
        line('OK', '.env is private')
    if f'{os.sep}public_html{os.sep}' in os.path.realpath(config.BASE) + os.sep:
        line('FAIL', 'the app folder is inside public_html: move it next to it (for example /home/USER/navilink)')
    if config.DB_USER == 'root':
        line('FAIL', 'NAVILINK_DB_USER is root: use the dedicated cPanel database user (CPUSER_navilink)')
    if config.DB_PASSWORD in ('', 'change-this-password'):
        line('FAIL', 'NAVILINK_DB_PASSWORD is empty or still the example value')
    if config.HTTPS:
        line('OK', 'NAVILINK_HTTPS=1 (HSTS + Secure cookie)')
    else:
        line('FAIL', 'NAVILINK_HTTPS=0: set it to 1 once AutoSSL is active')
    if config.BEHIND_PROXY:
        line('WARN', 'NAVILINK_PROXY=1: correct only if a proxy in front sets X-Forwarded-For/Proto. Under cPanel Application Manager use 0.')
    if config.GUEST_PASSWORD and len(config.GUEST_PASSWORD) < 8:
        line('FAIL', 'NAVILINK_GUEST_PASSWORD is shorter than 8 characters (or leave it empty = guest login off)')
    elif not config.GUEST_PASSWORD:
        line('OK', 'guest login is off')
    if config.SEED_DEMO:
        line('FAIL', 'NAVILINK_SEED_DEMO is on: remove it, the real site must not have sample accounts')
    if os.path.isdir(os.path.join(config.BASE, 'demo')):
        line('WARN', 'the demo/ folder is still on the server: delete it after the first start')
    if config.flag('NAVILINK_LOG_FILE'):
        logs = os.path.join(config.BASE, 'logs')
        os.makedirs(logs, exist_ok=True)
        line('OK' if os.access(logs, os.W_OK) else 'FAIL', 'logs/ folder is writable' if os.access(logs, os.W_OK) else 'logs/ is not writable by this account')

    print('Database')
    try:
        conn = connect()
        n = conn.execute('SELECT COUNT(*) FROM users').fetchone()[0]
        a = conn.execute("SELECT COUNT(*) FROM users WHERE role='admin' AND archived=0").fetchone()[0]
        line('OK', f'connected as {config.DB_USER}@{config.DB_HOST}:{config.DB_PORT}/{config.DB_NAME} ({n} accounts)')
        line('OK' if a else 'FAIL', f'{a} active administrator(s)' if a else 'no administrator yet: python manage.py create-admin')
        t = conn.execute("SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME LIKE 'activity_no_%'").fetchone()[0]
        line('OK' if t >= 2 else 'WARN', 'the system log is append-only (triggers installed)' if t >= 2 else
             'log triggers missing: give the database user ALL PRIVILEGES (includes TRIGGER) in cPanel » MySQL Databases; with binary logging on, MySQL may also need log_bin_trust_function_creators=1')
    except Exception as e:
        line('FAIL', f'cannot use the database: {e}')

    if domain:
        print(f'DNS for {domain}')
        try:
            ips = sorted({i[4][0] for i in socket.getaddrinfo(domain, None, socket.AF_INET)})
            line('OK', f'A record: {", ".join(ips)}')
            try:
                import urllib.request
                mine = urllib.request.urlopen('https://ifconfig.me/ip', timeout=6).read().decode().strip()    # same as: curl -4 ifconfig.me
                line('OK' if mine in ips else 'FAIL', f'matches this server ({mine})' if mine in ips else f'points to {", ".join(ips)} but this server is {mine}: fix the A record')
                try:
                    ptr = socket.gethostbyaddr(mine)[0]
                    line('OK', f'reverse DNS (PTR): {ptr}')
                except OSError:
                    line('WARN', 'no reverse DNS (PTR) for this IP: set it in the provider panel (matters mainly for email)')
            except Exception:
                line('WARN', 'could not look up this server\'s public IP (no internet from here?); compare the A record yourself')
        except OSError:
            line('FAIL', 'the domain does not resolve yet: add the A record (and www) at your DNS provider')
        fq = socket.getfqdn()
        line('OK' if fq.count('.') >= 2 else 'WARN', f'server hostname: {fq}' if fq.count('.') >= 2 else f'server hostname "{fq}" is not fully qualified (use hostnamectl set-hostname server.yourdomain.com)')

    print('Result: ' + ('everything required is in place.' if not bad[0] else f'{bad[0]} problem(s) to fix before going live.'))
    sys.exit(1 if bad[0] else 0)


if __name__ == '__main__':
    cmd, args = (sys.argv[1] if len(sys.argv) > 1 else ''), sys.argv[2:]
    if cmd == 'init-db':
        connect()
        print('Database is ready.')
    elif cmd == 'create-admin':
        create_admin(args[0] if args else None)
    elif cmd == 'reset-password' and args:
        reset_password(args[0])
    elif cmd == 'check':
        check()
    elif cmd == 'preflight':
        preflight(args[1] if len(args) > 1 and args[0] == '--domain' else '')
    else:
        print(__doc__)
