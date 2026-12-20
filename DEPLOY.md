# NAVILINK – MySQL version and publishing guide

NAVILINK now stores everything in **MySQL / MariaDB** (XAMPP's database works). Only Python and MySQL are needed.

## 1. Run it on your own computer (XAMPP)

1. Start **MySQL** in the XAMPP control panel.
2. Install the Python packages (once):
   ```
   pip install -r requirements.txt
   ```
3. Copy `.env.example` to `.env` and set the database lines. For a default XAMPP install:
   ```
   NAVILINK_DB_USER=root
   NAVILINK_DB_PASSWORD=
   NAVILINK_DB_NAME=navilink
   NAVILINK_PROXY=0
   NAVILINK_HTTPS=0
   NAVILINK_PORT=5000
   ```
   The database and all tables are created automatically the first time the app starts (`schema.sql`).
4. **Bring your old data over** (accounts, students, events, announcements, schedules, logs, campus map):
   ```
   python tools/migrate_sqlite_to_mysql.py path\to\old\navilink.db path\to\old\campus.json
   ```
   Passwords keep working. Run it again any time – it never deletes anything.
   *Starting fresh instead?* Run `python manage.py create-admin` and log in as that admin.
5. Start the site: `python serve.py` → open http://127.0.0.1:5000

Useful commands: `python manage.py check` (tests the database connection), `python manage.py reset-password <username>`.

## 2. Publish it on the internet

Before you go public, in `.env`: use a **dedicated MySQL user** (not root) with a strong password, set `NAVILINK_GUEST_PASSWORD` to something private, and set `NAVILINK_PROXY=1` and `NAVILINK_HTTPS=1`. Never upload `.env`.

### Option A – a plain VPS (Ubuntu, **no cPanel**) with a domain name
> Do not use this on a cPanel & WHM server: cPanel runs its own Apache and AutoSSL, so nginx, certbot and `deploy/navilink.service` would clash with it. Use Option D.
```
sudo apt install python3-venv nginx mysql-server certbot python3-certbot-nginx
sudo mysql -e "CREATE DATABASE navilink CHARACTER SET utf8mb4; CREATE USER 'navilink'@'localhost' IDENTIFIED BY 'a-strong-password'; GRANT ALL ON navilink.* TO 'navilink'@'localhost';"
# copy the NAVILINK folder to /var/www/navilink, then:
cd /var/www/navilink && mkdir -p logs && python3 -m venv venv && venv/bin/pip install -r requirements.txt
cp .env.example .env && nano .env              # fill it in
venv/bin/python tools/migrate_sqlite_to_mysql.py /path/to/old/navilink.db    # or: venv/bin/python manage.py create-admin
sudo cp deploy/navilink.service /etc/systemd/system/ && sudo systemctl enable --now navilink
sudo cp deploy/nginx.conf /etc/nginx/sites-available/navilink      # edit your-domain.example inside
sudo ln -s /etc/nginx/sites-available/navilink /etc/nginx/sites-enabled/ && sudo certbot --nginx -d your-domain.example
```
Point your domain's DNS **A record** at the server first. Certbot gives you free https and renews it by itself.

### Option B – Docker
Create a `.env` with `NAVILINK_DB_ROOT_PASSWORD`, `NAVILINK_DB_PASSWORD` and `NAVILINK_GUEST_PASSWORD`, then `docker compose up -d --build`.
The app listens on 127.0.0.1:8000; put nginx (`deploy/nginx.conf`) in front for https. Then run
`docker compose exec app python manage.py create-admin`.

### Option C – shared hosting with CloudLinux "Setup Python App"
Create a MySQL database + user in cPanel, upload the folder, set the startup file to `passenger_wsgi.py` and the entry point to `application`, set the variables from `.env.cpanel.example` in the app's environment settings, run `pip install -r requirements.txt` from the app page, then `python manage.py create-admin` in its terminal. (This feature exists only on CloudLinux hosts; a plain cPanel & WHM server uses Option D.)

### Option D – your own cPanel & WHM server (AlmaLinux / Rocky / CloudLinux / Ubuntu 24.04)  **← follow `DEPLOY_CPANEL.md`**
Application Manager (Passenger) runs the app, Apache serves it, AutoSSL gives https. It covers the server checklist (OS and size, hostname, DNS/PTR, ports, snapshot, licence), the account, database, `.env`, backups and hardening. Check your settings any time with `python manage.py preflight --domain your-domain.example`.

## 2b. Security hardening that is already built in (and what you do once)
- Run `python tools/vendor.py` once (needs internet): it stores Leaflet and SweetAlert on your server, so the site loads **nothing from outside** and the Content-Security-Policy becomes strictly "this site only".
- Logins are an **HttpOnly cookie** (scripts cannot read it); there is no token in the browser storage. Everything now needs the site to be opened through the same address (no separate front-end host).
- The guest login is **off** unless you set `NAVILINK_GUEST_PASSWORD`.
- Use a MySQL user with the `TRIGGER` privilege so the system log can be made append-only. `python manage.py check` and the *System Evaluation* page show what is active.
- `SECURITY_TESTING.md` explains how to measure confidentiality, integrity, authenticity, accountability, non-repudiation and resistance with SSL Labs, OWASP ZAP, Bandit, pip-audit, npm audit and k6.

## 3. Checklist before you share the link
- [ ] (cPanel & WHM) `python manage.py preflight --domain your-domain.example` ends with *everything required is in place*; a snapshot was taken before installing; ports 22, 2087, 2083, 80, 443 are open and nothing else you do not use
- [ ] `https://` works and `http://` redirects to it
- [ ] `.env` has real passwords; `NAVILINK_SEED_DEMO` is **not** set; the `demo/` folder is deleted from the server
- [ ] every demo/default account password was changed (`python manage.py reset-password <name>`) and guest login is off or has a private password
- [ ] `https://your-domain/api/health` says `"status": "ok"`
- [ ] a nightly backup is scheduled: `mysqldump -u navilink -p navilink | gzip > navilink-$(date +%F).sql.gz`

## 4. How it is built (for your defense / documentation)
- **Database:** MySQL via PyMySQL with a connection pool (`db.py`); schema in `schema.sql`; indexes on every column the pages filter by.
- **Logins and data live in MySQL**, so you can run several copies of the app behind nginx (`upstream` in `deploy/nginx.conf` is the load balancer) and nobody gets logged out.
- **Safety:** login lockout after repeated wrong passwords, passwords hashed (PBKDF2, upgraded automatically), security headers + Content-Security-Policy, only whitelisted files are served, errors never show internal details.
- **Speed:** minified JS/CSS cached for a year, gzip, ETags, short server-side cache for the dashboard totals (fresh again after any change).
- After editing files in `src/`, run `python build.py` (needs Node.js for the minifying) to rebuild `js/` and `css/`.
