# NAVILINK – how to measure every hypothesis (and what the system does for each)

NAVILINK was hardened against exactly the tools and scoring rules in your study. **The scores themselves come from running those tools on your published site** – nobody can promise a number in advance, and you must report what the tools really print. This guide tells you what to run, what the system already does, and what you must do on your side (a real server with https is required for the SSL Labs and cookie results).

Run `python tools/vendor.py` once and `python build.py` before testing (see DEPLOY.md). Always test the **published https site**, not localhost.

## Quick map

| Hypothesis | Measured by | Run it | What NAVILINK provides |
|---|---|---|---|
| 1 Routing failures < 5% | System Evaluation page | log in as admin → *System Evaluation* → **Run all tests** | 100 routes: 50 building → building and 50 gate → building, each checked edge by edge (the full list is shown and downloadable); exact binomial test |
| 2 Retrieval accuracy > 95% | System Evaluation page | same button | 100 tests, one per student mock account: record retrieved by ID and compared with the account, checked for validity and presence in the student list, plus a write-and-read-back (rolled back) |
| 3 Confidentiality | SSL Labs + ZAP forced browse | §1 below | TLS config, HSTS, server-side page and API access control, no cached personal data |
| 4 Integrity | ZAP active scan + Bandit | §2 | parameterised SQL only, input validation, strict CSP, CSRF defence |
| 5 Accountability | `tools/security_selftest.py` | §3 | every action logged with user, role, time, address, login session |
| 6 Authenticity | ZAP authentication/session scan | §4 | HttpOnly+Secure+SameSite cookie, 256-bit tokens, lockout, password policy, idle timeout |
| 7 Non-repudiation | `tools/security_selftest.py --db` | §3 | hash-chained log bound to login sessions + database triggers that forbid edits/deletes |
| 8 Resistance | ZAP full scan + pip-audit + npm audit + k6 | §5 | rate limiting, no HTTP 500 on bad input, patched dependency floors |
| 9 Log-in authentication time < 0.8 s | System Evaluation page | same button | 100 timed sign-in checks (account lookup, password verification, session creation) against a temporary account that is rolled back; one-sample t-test |
| 10–11 Retrieval / update time < 0.8 s | System Evaluation page | same button | 100 timed measurements each (student list as the Student Records page loads it; one real database update, rolled back); one-sample t-test |

> The **System Evaluation** page measures from your browser to the server you are using. Run it from the machine and network that matches your study (e.g. a school computer against the published site). Numbers measured on a developer laptop are not valid evidence for a deployed system.

## 1. Confidentiality – Qualys SSL Labs + OWASP ZAP (forced browse)
* **SSL Labs:** open https://www.ssllabs.com/ssltest/ and enter your domain. Use `deploy/nginx.conf` (TLS 1.2/1.3 only, AEAD ciphers, OCSP stapling, HSTS 2 years). Add a DNS **CAA** record for your certificate authority for extra points. Expect A or A+ with a normal Let's Encrypt certificate. Redirect http → https is already in the config.
* **ZAP forced browse / access control:**
  ```
  docker run --rm -v $(pwd):/zap/wrk:rw -t ghcr.io/zaproxy/zaproxy:stable zap-baseline.py -t https://your-domain -r zap-baseline.html
  ```
  then in the ZAP desktop app: *Forced Browse* on `https://your-domain/` with a login context (see §4), and the *Access Control Testing* add-on with the roles `student` and `teacher`. Pages and APIs answer **302 / 401 / 403** to anyone who may not see them; `/Backend.py`, `/.env`, `/schema.sql`, `/demo/…` answer 404 (the self-test checks this).
* Count the “unauthorized access” alerts ZAP shows; the expected number is 0.

## 2. Integrity – ZAP active scan (SQLi/XSS) + Bandit (SAST)
```
pip install bandit
bandit -r . -x ./node_modules,./vendor,./js,./css --severity-level medium
```
Findings that were removed on purpose: SQL is never built from strings (one fixed statement per column), MD5 is not used, no `shell=True`, no outbound `urlopen` (a fixed HTTPS connection is used), no hard-coded passwords (the guest login is off unless you set a password), debug mode is never on.
ZAP: *Active Scan* with the policy “SQL Injection”, “Cross Site Scripting (Reflected/Persistent)”, “Path Traversal” on a logged-in context. The API only returns JSON (`nosniff`), the pages forbid inline scripts and inline styles (`Content-Security-Policy`), and state-changing calls from other sites are refused.
Also run SonarQube/SonarCloud if your rubric needs it; the remaining Sonar “hotspots” are `innerHTML` uses where every value goes through `esc()`.

## 3. Accountability and Non-repudiation – the log scripts
On the server (same `.env` as the website), with demo-free test accounts:
```
python tools/security_selftest.py --url https://your-domain --admin ADMIN:PASSWORD --teacher T:PW --student S:PW --db
```
* *Accountability* – performs 11 tracked actions (login, failed login, add/edit/ID-change/archive/restore student, announcement, view of personal data, blocked access, profile change, logout) and reports how many were logged with **user ID, role, timestamp, action and address** (target 100%).
* *Non-repudiation* – (a) verifies the SHA-256 hash chain of the whole system log (also available as **System Logs → Verify log integrity**), (b) with `--db` reports the % of logged actions bound to a login-session fingerprint, (c) proves that MySQL itself refuses `UPDATE`/`DELETE` on the log (triggers). The database user needs the `TRIGGER` privilege once; `python serve.py` prints a warning if it could not install them.

## 4. Authenticity – ZAP authentication & session management
Create a ZAP context with form-based JSON login: `POST /api/login` body `{"role":"admin","username":"…","password":"…"}`; the session is the `navilink_session` cookie. Expected: the cookie is **HttpOnly, SameSite=Strict, Secure (on https)**; token = 256 random bits and renewed at every login; logout destroys it; 8 wrong passwords lock the account/address for 15 minutes (HTTP 429); sessions end after 12 h or 30 idle minutes; new passwords need 8–64 characters with a letter and a number and cannot be common words; changing a password logs out every other session. The self-test checks all of these.

## 5. Resistance – ZAP full scan + pip-audit + npm audit + k6
```
pip install pip-audit && pip-audit -r requirements.txt
npm audit            # package.json only lists the build tool (esbuild)
k6 run -e URL=https://your-domain tools/k6_burst.js      # 200 requests/s for 30 s, incl. malformed logins
```
The server answers a flood with HTTP **429** (clean, counted as handled), never 500; malformed or hostile input answers 400. The dependency floors in `requirements.txt` exclude the known vulnerable releases at the time of writing – **always run `pip-audit` on the versions pip actually installed** and upgrade if it reports anything newer.
Behind nginx, add `limit_req_zone` if your k6 test uses many source addresses; the app's own limit is per address and per server process.

## What is deliberately NOT claimed
* Scores for hypotheses 3–8 depend on what the tools find on your server at test time (certificate chain, DNS, versions installed, hosting provider headers). If a tool reports something, fix it and re-run – the self-test and the System Evaluation page are for your own checking, they do not replace the official tools.
* The response-time hypotheses are only meaningful when measured on the deployed system with the real MySQL server.


## The security list on the System Evaluation page
The page groups every protection under the ISO/IEC 25010 category it belongs to (Confidentiality, Integrity, Non-repudiation, Accountability, Authenticity, Resistance) and marks each line **measured** (tested right now: the database, or probes sent from your browser such as forced browsing without a login, security headers and malformed requests) or **built-in** (a protection that exists in the code and is exercised by `tools/security_selftest.py`). A failing line is a real finding on *your* server (for example plain http, the root database user, guest login switched on, or libraries not yet stored with `python tools/vendor.py`).

## Grading (1–5) and the weighted mean
The *System Evaluation* page has a **Security grading and weighted mean** card that applies your rubric to each category:

| Category | Graded from |
|---|---|
| Confidentiality | SSL Labs grade (you enter it) + unauthorized-access alerts (ZAP count you enter, plus this page's own forced-browse test); plain http is automatically 1 |
| Integrity | ZAP active-scan and Bandit / SonarQube High / Medium / Low counts (you enter them) |
| Accountability | % of recent log entries with user, role, time, action and address (measured), or the % from `tools/security_selftest.py` if you enter it |
| Authenticity | ZAP authentication / session scan counts (you enter them); a missing Secure cookie flag on http and any forced-browse failure are added automatically |
| Non-repudiation | measured: % of logged actions bound to a login session, with the hash chain verified (a broken chain is grade 1) |
| Resistance | ZAP full scan, pip-audit / npm audit and k6 results (you enter them); the page's own malformed-request test is used if you leave the k6 % blank |

* A category stays **not graded** until its tool results are entered, so the page never invents a score.
* **Weighted mean = Σ(weight × grade) ÷ Σ(weights of graded categories).** All weights start at 1 (equal); change them if your study uses other weights. Interpretation scale: 4.21–5.00 Very High, 3.41–4.20 High, 2.61–3.40 Moderate, 1.81–2.60 Low, 1.00–1.80 Very Low; 3.40 is the study's "High Security" threshold.
* Where the rubric does not define a case (3 or more Low alerts with no Medium) the page grades it 3 and says so.
* **Save this run** stores the six grades in the browser; after two or more runs the page shows each category's mean and a one-sample t-test against 3.40 (H₁: μ > 3.40).
