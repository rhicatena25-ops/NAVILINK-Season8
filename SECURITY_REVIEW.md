# Code review: bugs and security issues found and fixed

Every item below was found by reading the code, scanning it, or running every role through every page, and was then fixed and re-tested (see "How it was checked").

## Security issues fixed
| # | Issue | Fix |
|---|---|---|
| 1 | **Guests shared one schedule and one encrypted vault** (their account name is always `guest`), so one guest could read or overwrite another's. | Schedule and vault endpoints are now for admin / teacher / staff / student only. |
| 2 | **Account existence could be guessed from response time** (an unknown username skipped the slow password check). | A dummy password check runs for unknown usernames, so both cases take the same time. |
| 3 | **Password guessing through "Change password"** had no limit. | It now has its own lockout counter (429 after repeated wrong passwords) that cannot lock the owner out of logging in. |
| 4 | **A spread-out guessing attack** (many addresses, one account) was not slowed. | An extra per-account limit (30 wrong passwords in 15 min from any address). |
| 5 | **Fake pictures were accepted**: any text labelled `data:image/jpeg` was stored. | The first bytes of every uploaded picture are checked (JPEG / PNG / WebP signatures). |
| 6 | **Map labels were inserted as HTML** (Leaflet tooltips), so a place name containing HTML could inject markup. The strict Content-Security-Policy already stopped scripts, but the data was still unsafe. | Place names are escaped before they reach the map. |
| 7 | **Saved campus map was trusted**: place entries were not validated. | Places must be objects with a known node and a 1-60 character name. |
| 8 | **Schedule rows were unchecked** (any shape, any size). | Maximum 300 rows of up to 6 short text/number cells. |
| 9 | **The server named its instance** (`X-Served-By`, `/api/health`). | Only sent if you set `NAVILINK_INSTANCE` yourself. |
| 10 | **Pages stayed in the browser cache**, so the Back button could show a page after logout. | Protected pages are sent with `Cache-Control: no-store`. |
| 11 | **HSTS `preload`** was sent by default, which is very hard to undo if the site ever has to drop https. | Removed (HSTS itself stays on for 2 years). |
| 12 | systemd service ran with full rights. | `NoNewPrivileges`, `ProtectSystem=strict`, private tmp, read-write only to `logs/`. |
| 13 | Demo accounts, source and tools could end up inside the Docker image. | `.dockerignore` excludes `demo/`, `src/`, `tools/`, `.env`. |
| 14 | A SQL string built with an f-string in the migration tool (static-analysis finding). | Fixed list of read statements. |

## Bugs fixed
| # | Bug | Fix |
|---|---|---|
| 1 | **Quick access buttons did nothing** for teachers, staff, students and guests: they used inline `onclick`, which the strict Content-Security-Policy refuses. | Buttons use a normal event listener. (Found only by running every role in a browser.) |
| 2 | `GET /api/activity?limit=-5` caused a server error (HTTP 500). | The limit is clamped to 1-500. |
| 3 | Events could be saved with any year (MySQL rejects very old dates, giving a server error). | Year must be 2000-2100. |
| 4 | **One whole school shared one rate limit**: every computer behind the school's single internet address counted together, so a classroom could lock itself out. | Limits are now per login (300/min) plus a generous per-address limit (4x). One noisy login no longer blocks the others. |
| 5 | The login lockout per address (40) was too low for a school sharing one address. | Raised to 100; the per-account limit still stops guessing. |
| 6 | A mistake in the integrity audit could treat an ordinary student ID as a test record (`_` wildcard). | Exact `EV-` / `EW-` prefixes. |
| 7 | `.env` values followed by a `# comment` were read together with the comment (e.g. an empty guest password became the comment text). | The loader strips trailing comments. |
| 8 | The 304 "not modified" answer replaced a page's security policy with the default one (blank page after revisiting). | The 304 repeats the page's own policy. |

## How it was checked
* All 13 pages x 5 roles (admin, teacher, staff, student, guest) in a browser: pages open or redirect as intended, no JavaScript errors, no Content-Security-Policy violations.
* Teacher, staff, student and guest flows: add / edit / archive a student, schedule, profile picture, password change, route summary.
* `tools/security_selftest.py`: 22 of 22. Fix tests (`19 of 19`), session-expiry and log-tamper tests (`7 of 7`).
* All front-end scripts type-checked for undefined names.
* The statistics on the System Evaluation page were compared with SciPy (they agree to 6 digits).

## Known limits (not bugs, but be aware)
* The rate limits live in each server process; with several copies behind nginx add `limit_req` in nginx as well.
* If your database user cannot create triggers, the log is still hash-chained (tampering is detected) but MySQL does not refuse the edit. `System Evaluation` shows which case you are in.
* NAVILINK has never been run against a real MySQL server by the author of this review; run `python manage.py check` and the self-test on your own server.
