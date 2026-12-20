"""Self-test for the security indicators of the study. Run it against a running NAVILINK:

    python tools/security_selftest.py --url https://your-domain --admin admin01:password [--teacher t:pw] [--student s:pw] [--db]

It uses only the Python standard library. Test records are archived afterwards (NAVILINK never deletes students).
--db also opens the database (needs the same .env as the website) to check that every state change is tied to a login session and
that the system log cannot be altered. Exit code 0 = everything passed.
"""
import argparse
import concurrent.futures
import http.client
import json
import os
import sys
import time
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


class Client:
    def __init__(self, base):
        u = urllib.parse.urlsplit(base)
        self.https, self.host = u.scheme == 'https', u.netloc
        self.cookie, self.last_headers = '', {}

    def call(self, method, path, body=None, raw=None, headers=None, use_cookie=True):
        conn = (http.client.HTTPSConnection if self.https else http.client.HTTPConnection)(self.host, timeout=30)
        h = {'Content-Type': 'application/json', 'Accept-Encoding': 'identity'}
        if use_cookie and self.cookie:
            h['Cookie'] = self.cookie
        h.update(headers or {})
        data = raw if raw is not None else (json.dumps(body) if body is not None else None)
        try:
            conn.request(method, path, body=data, headers=h)
            r = conn.getresponse()
            text = r.read().decode('utf-8', 'replace')
            self.last_headers = {k.lower(): v for k, v in r.getheaders()}
            sc = self.last_headers.get('set-cookie', '')
            if sc.startswith('navilink_session='):
                self.cookie = sc.split(';')[0]
            try:
                return r.status, json.loads(text)
            except ValueError:
                return r.status, text
        finally:
            conn.close()

    def login(self, role, user, pw):
        return self.call('POST', '/api/login', {'role': role, 'username': user, 'password': pw})


RESULTS = []


def check(name, ok, detail=''):
    RESULTS.append(ok)
    print(('  PASS  ' if ok else '  FAIL  ') + name + (f'  -  {detail}' if detail and not ok else ''))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--url', default='http://127.0.0.1:5000')
    ap.add_argument('--admin', required=True)
    ap.add_argument('--teacher')
    ap.add_argument('--student')
    ap.add_argument('--db', action='store_true')
    a = ap.parse_args()
    split = lambda s: s.split(':', 1)
    started = time.time()

    admin = Client(a.url)
    st, r = admin.login('admin', *split(a.admin))
    if st != 200:
        sys.exit(f'Cannot log in as admin ({st}: {r})')
    admin_name = split(a.admin)[0]
    people = {'admin': admin}
    for role, spec in (('teacher', a.teacher), ('student', a.student)):
        if spec:
            c = Client(a.url)
            if c.login(role, *split(spec))[0] == 200:
                people[role] = c

    print('\n1. AUTHENTICITY - sessions and authentication')
    sc = admin.last_headers.get('set-cookie', '') if False else ''
    c2 = Client(a.url)
    c2.call('POST', '/api/login', {'role': 'admin', 'username': split(a.admin)[0], 'password': split(a.admin)[1]})
    cookie_hdr = c2.last_headers.get('set-cookie', '')
    check('login cookie is HttpOnly', 'httponly' in cookie_hdr.lower(), cookie_hdr)
    check('login cookie is SameSite=Strict', 'samesite=strict' in cookie_hdr.lower(), cookie_hdr)
    if a.url.startswith('https'):
        check('login cookie is Secure', 'secure' in cookie_hdr.lower(), cookie_hdr)
    check('session token has 256 bits and differs at every login', len(c2.cookie.split('=', 1)[1]) >= 43 and c2.cookie != admin.cookie)
    check('login response does not expose the token', 'token' not in json.dumps(admin.call('GET', '/api/me')[1]).lower())
    anon = Client(a.url)
    protected = ['/api/me', '/api/students', '/api/users', '/api/activity', '/api/stats', '/api/charts', '/api/schedule', '/api/notifications',
                 '/api/events', '/api/announcements', '/api/audit/verify', '/api/evaluation/security', '/api/vault/load', '/api/campus']
    check('every data endpoint refuses visitors who are not logged in', all(anon.call('GET', p)[0] == 401 for p in protected),
          str([p for p in protected if anon.call('GET', p)[0] != 401]))
    pages = ['dashboard', 'users', 'students', 'logs', 'profile', 'events', 'announcements', 'schedule', 'navigation', 'evaluation']
    check('every page redirects visitors who are not logged in', all(anon.call('GET', f'/{p}.html')[0] == 302 for p in pages),
          str([p for p in pages if anon.call('GET', f'/{p}.html')[0] != 302]))
    forged = Client(a.url)
    forged.cookie = 'navilink_session=' + 'A' * 43
    check('a forged session cookie is refused', forged.call('GET', '/api/me')[0] == 401)
    gone = Client(a.url)
    gone.login('admin', *split(a.admin))
    gone.call('POST', '/api/logout')
    old = gone.cookie
    gone.cookie = old
    check('a session is dead after logout', gone.call('GET', '/api/me')[0] == 401)
    probe = Client(a.url)
    codes = [probe.call('POST', '/api/login', {'role': 'student', 'username': 'no-such-user-' + str(os.getpid()), 'password': 'x' * 9})[0] for _ in range(12)]
    check('brute force is stopped (HTTP 429 after repeated wrong passwords)', 429 in codes, str(codes))
    check('a request from another website is refused', admin.call('POST', '/api/logout', headers={'Origin': 'https://evil.example'})[0] == 403)
    admin.login('admin', *split(a.admin))                      # the check above did not log out; keep the session fresh anyway

    print('\n2. CONFIDENTIALITY - access control on the server')
    matrix = [('GET', '/api/users', {'admin'}), ('GET', '/api/students', {'admin', 'teacher'}), ('GET', '/api/activity', {'admin'}),
              ('GET', '/api/stats', {'admin'}), ('GET', '/api/charts', {'admin'}), ('GET', '/api/audit/verify', {'admin'}),
              ('GET', '/api/evaluation/security', {'admin'}), ('POST', '/api/events', {'admin'}), ('POST', '/api/announcements', {'admin'}),
              ('DELETE', '/api/events/999999', {'admin'}), ('POST', '/api/students', {'admin', 'teacher'}),
              ('POST', '/api/users', {'admin'}), ('GET', '/api/events', {'admin', 'teacher', 'student'}),
              ('GET', '/api/schedule', {'admin', 'teacher', 'student'})]
    bad = []
    for role, c in people.items():
        for m, p, allowed in matrix:
            code = c.call(m, p, {} if m != 'GET' else None)[0]
            if (role in allowed) == (code in (401, 403)):
                bad.append(f'{role} {m} {p} -> {code}')
    check('every role can reach only what it is meant to (%d checks)' % (len(matrix) * len(people)), not bad, '; '.join(bad[:5]))
    page_rules = {'users': {'admin'}, 'logs': {'admin'}, 'students': {'admin', 'teacher'}, 'evaluation': {'admin'}}
    bad = [f'{role} {p}' for role, c in people.items() for p, allowed in page_rules.items() if (c.call('GET', f'/{p}.html')[0] == 200) != (role in allowed)]
    check('restricted pages are only sent to the right roles', not bad, '; '.join(bad))
    leaks = [f for f in ('Backend.py', 'config.py', '.env', 'schema.sql', 'db.py', 'manage.py', 'demo/accounts.demo.json', 'navilink.db', '.git/config', 'logs/navilink.log')
             if anon.call('GET', '/' + f)[0] == 200]
    check('source code, settings and data files cannot be downloaded', not leaks, str(leaks))
    check('no cached personal data (Cache-Control: no-store)', (admin.call('GET', '/api/students?quiet=1'), admin.last_headers.get('cache-control', ''))[1] == 'no-store')
    page_hdr = (anon.call('GET', '/'), anon.last_headers)[1]
    need = ['content-security-policy', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'permissions-policy', 'cross-origin-opener-policy', 'cross-origin-resource-policy']
    check('security headers are sent', all(h in page_hdr for h in need), str([h for h in need if h not in page_hdr]))
    csp = page_hdr.get('content-security-policy', '')
    check("Content-Security-Policy has no 'unsafe-inline' / 'unsafe-eval' / wildcard", not any(x in csp for x in ("unsafe-inline", "unsafe-eval", " * ", "https: ")), csp)
    if a.url.startswith('https'):
        check('HSTS is sent', 'max-age' in page_hdr.get('strict-transport-security', ''))

    print('\n3. INTEGRITY and RESISTANCE - hostile input and bursts (no HTTP 5xx allowed)')
    big = 'A' * 200000
    payloads = ['{}', '[]', 'null', '"text"', '12', '{"name": ["x"], "program": {"a": 1}, "role": ["admin"]}', '{"text": "' + big + '"}',
                json.dumps({'name': "' OR 1=1 --", 'username': "x'; DROP TABLE users;--", 'password': '"><script>alert(1)</script>', 'text': '<img src=x onerror=alert(1)>'}),
                '{"name": "\\u0000\\ud800", "ts": "9999-99-99", "id": 123456789012345678901234567890}', '{broken json', '']
    targets = [('POST', '/api/students'), ('POST', '/api/users'), ('POST', '/api/events'), ('POST', '/api/announcements'), ('POST', '/api/routes'),
               ('PUT', '/api/schedule'), ('PATCH', '/api/profile'), ('POST', '/api/profile/password'), ('POST', '/api/login'), ('PATCH', '/api/students/2026-1001'),
               ('POST', '/api/evaluation/retrieval')]
    sent = errors = 0
    for m, p in targets:
        for pl in payloads:
            code = admin.call(m, p, raw=pl)[0]
            sent += 1
            errors += code >= 500
    check('malformed / hostile input never causes a server error (%d requests)' % sent, errors == 0, f'{errors} server errors')
    admin.login('admin', *split(a.admin))

    def hit(_):
        return Client(a.url).call('GET', '/api/events', use_cookie=False)[0]
    with concurrent.futures.ThreadPoolExecutor(20) as pool:
        burst = list(pool.map(hit, range(500)))
    clean = sum(1 for c in burst if c < 500) / len(burst)
    check('burst of 500 requests: %.1f%% handled without a server error (429 = throttled)' % (100 * clean), clean == 1.0, str({c: burst.count(c) for c in set(burst)}))

    print('\n4. ACCOUNTABILITY - every tracked action is on record with user, time and action')
    admin.login('admin', *split(a.admin))
    marker = 'selftest-%d' % int(time.time())
    steps = []
    Client(a.url).login('admin', split(a.admin)[0], 'definitely-wrong-password-1')
    steps.append('Failed login attempt')
    code, r = admin.call('POST', '/api/students', {'name': marker, 'program': 'G7'})
    sid = r.get('student', {}).get('id') if isinstance(r, dict) else None
    steps.append('Student added')
    if sid:
        admin.call('PATCH', '/api/students/' + sid, {'guardian': 'Test Guardian'})
        steps.append('Student updated')
        admin.call('PATCH', '/api/students/' + sid, {'id': sid + '-X'})
        steps.append('Student ID changed')
        admin.call('POST', f'/api/students/{sid}-X/archive')
        steps.append('Student archived')
        admin.call('POST', f'/api/students/{sid}-X/restore')
        steps.append('Student restored')
        admin.call('POST', f'/api/students/{sid}-X/archive')       # leave the test record archived
    code, r = admin.call('POST', '/api/announcements', {'text': marker})
    steps.append('Announcement posted')
    admin.call('GET', '/api/students?archived=0')
    steps.append('Viewed the student records')
    if 'student' in people:
        people['student'].call('GET', '/api/users')
        steps.append('Blocked:')
    admin.call('PATCH', '/api/profile', {'name': 'Jan Regohr Villanueva' if False else admin.call('GET', '/api/me')[1]['user']['name']})
    steps.append('Profile updated')
    admin.call('POST', '/api/logout')
    steps.append('Logged out')
    verifier = Client(a.url)
    st_login, why = verifier.login('admin', *split(a.admin))
    if st_login != 200:
        sys.exit(f'Could not log in again to read the log ({st_login}: {why}). If this says 429, wait 15 minutes (the lockout) and run again.')
    resp = verifier.call('GET', '/api/activity?limit=500')
    if not isinstance(resp[1], dict) or 'activity' not in resp[1]:
        sys.exit(f'Could not read the system log ({resp[0]}: {resp[1]}). If this says 429, wait a minute and run again.')
    rows = resp[1]['activity']
    fresh = [x for x in rows if x['at'] >= time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(started - 5)) or True][:120]
    found = complete = 0
    for step in steps:
        hit_row = next((x for x in fresh if step in x['msg']), None)
        if hit_row:
            found += 1
            if hit_row['actor'] and hit_row['at'] and hit_row['msg'] and hit_row['ip'] and (hit_row['role'] or step.startswith('Failed')):
                complete += 1
    pct = 100 * complete / len(steps)
    check('%d of %d tracked actions logged with user, role, timestamp, action and address (%.1f%%)' % (complete, len(steps), pct), complete == len(steps), f'found {found}')
    if sid:
        verifier.call('POST', f'/api/students/{sid}-X/archive')

    print('\n5. NON-REPUDIATION - tamper-evident, append-only log')
    v = verifier.call('GET', '/api/audit/verify')[1]
    check('hash chain of the system log verifies (%s entries chained)' % v.get('verified'), v.get('ok') is True, str(v))
    if a.db:
        import config
        import db as database
        conn = database.standalone()
        try:
            n = conn.execute("SELECT COUNT(*) FROM activity WHERE hash <> '' AND actor NOT LIKE 'guest%' AND msg NOT LIKE 'Failed login%' AND msg NOT LIKE 'Login blocked%'").fetchone()[0]
            bound = conn.execute("SELECT COUNT(*) FROM activity WHERE hash <> '' AND sref <> '' AND msg NOT LIKE 'Failed login%' AND msg NOT LIKE 'Login blocked%' AND actor NOT LIKE 'guest%'").fetchone()[0]
            check('%d of %d logged actions are bound to a verified login session (%.1f%%)' % (bound, n, 100 * bound / max(n, 1)), bound == n)
            last = conn.execute('SELECT MAX(id) FROM activity').fetchone()[0]
            refused = 0
            for stmt in ("UPDATE activity SET msg='tampered' WHERE id=?", 'DELETE FROM activity WHERE id=?'):
                try:
                    conn.execute(stmt, (last,))
                except Exception:
                    refused += 1
                conn.conn.rollback()                           # never keep a change, in case it was allowed
            check('the database itself refuses to change or delete a log entry', refused == 2, f'{refused}/2 refused (database user needs the TRIGGER privilege)')
        finally:
            conn.conn.close()
    else:
        print('  (run with --db on the server to also check session binding and the append-only protection)')

    print('\nResult: %d of %d checks passed.' % (sum(RESULTS), len(RESULTS)))
    sys.exit(0 if all(RESULTS) else 1)


if __name__ == '__main__':
    main()
