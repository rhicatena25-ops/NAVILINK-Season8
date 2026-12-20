# NAVILINK on a cPanel & WHM server

Follows the *Website Deployment Checklist: cPanel & WHM Server Setup*. Sections 1-6 prepare the **server** (nothing in NAVILINK changes);
sections 7-8 are where NAVILINK comes in. NAVILINK runs under cPanel's **Application Manager** (Phusion Passenger), behind Apache, so you do
**not** use `deploy/nginx.conf`, `certbot`, `deploy/navilink.service` or `docker-compose.yml` on a cPanel server.

## What NAVILINK needs from each checklist item

| Checklist item | What it means for NAVILINK |
|---|---|
| 1. Server: AlmaLinux 8/9/10, Rocky 8/9, CloudLinux or Ubuntu 24.04; 2 GB RAM / 20 GB disk minimum (4 GB / 40 GB recommended) | The size is set by cPanel itself; NAVILINK adds one small Python process and a small MySQL database. Ubuntu 22.04 and CentOS 7 are not supported by cPanel. |
| 2. Domain, hostname `server.yourdomain.com`, A records, optional nameservers, PTR | Hostname = the **server**. The site gets its own domain (or a subdomain such as `navilink.yourdomain.com`) with A records (`@`, `www`) to the server IP. `python manage.py preflight --domain yourdomain.com` checks the A record against this server and shows the PTR. |
| 3. cPanel ID and e-mail, 15-day trial | Server licence only. NAVILINK sends **no e-mail**, so SPF/DKIM/DMARC and the mail ports are not needed. |
| 4. Ports 22, 2087, 2083, 80, 443 (53 only if you host DNS) | That is all NAVILINK needs. Keep 21 (FTP) and the mail ports closed. The app never listens on a public port: Passenger talks to it internally. |
| 5. Update, hostname, `screen`/`tmux`, installer | Server steps, before anything below. |
| 6. WHM login, trial licence, Setup Wizard | Server steps. |
| 7. Hosting package + cPanel account, DNS, upload files, database, AutoSSL | Steps B-H below. |
| 8. SSH keys, cPHulk, CSF/Imunify, backups off the server | Step I below; `deploy/cpanel/backup.sh` does the database backup. |

Order from the checklist: rent server, buy domain, hostname A record, open ports, **snapshot**, cPanel ID, install. Take the snapshot *before* the cPanel installer, and a second one before the first NAVILINK upload.

## A. Server and WHM (root)
Do checklist sections 1-6 first. Then confirm the server is healthy: WHM opens at `https://SERVER-IP:2087`, hostname is fully qualified, and **WHM » Manage AutoSSL** is on.

## B. Turn on Application Manager (root, once per server)
cPanel's own documentation requires all of this to be done by the provider (you, as root):
1. **WHM » Packages » Feature Manager**: tick **Application Manager** in the feature list your hosting package uses.
2. Install Passenger and the environment module: `dnf install ea-apache24-mod-passenger ea-apache24-mod_env` (AlmaLinux 9 / Rocky 9 / Ubuntu 24.04).
   On AlmaLinux/Rocky **8** the Passenger package is `ea-ruby27-mod_passenger`.
3. Python must be **3.9 or newer** (Flask 3.1). AlmaLinux/Rocky 9 already has 3.9 at `/usr/bin/python3`. On version 8 run `dnf install python3.11` and build the app's venv with `python3.11` (step F).
   If Application Manager reports an invalid Python path, set it: `echo -n /usr/bin/python3 > /etc/cpanel/ea4/passenger.python`.

## C. cPanel account and domain (root, then the account)
1. WHM » **Create a New Account** (hosting package with *Application Manager* enabled), domain `yourdomain.com`.
2. DNS: A records for `@` and `www` to the server IP (or switch nameservers if you run your own).
3. Wait until `yourdomain.com` resolves, then **WHM » Manage AutoSSL » Run for All Users**. When the padlock works, in cPanel » **Domains** switch on **Force HTTPS Redirect**. (NAVILINK does not redirect http to https by itself; Apache does.)

## D. Database (cPanel » Database Wizard)
Create the database and a user. cPanel adds the account name in front, for example `CPUSER_navilink`. Give the user **ALL PRIVILEGES** (that includes `TRIGGER`, which makes the system log append-only).

## E. Upload the site (not into `public_html`)
Put the whole folder at `/home/CPUSER/navilink` (Git, FTP/SFTP, or File Manager). Skip `.env`, `node_modules`, `logs/*.log`. The minified `css/` and `js/` are already built, so Node.js is not needed on the server.

## F. Python packages (cPanel » Terminal, or SSH as the account user)
```
cd ~/navilink
python3 -m venv venv            # use python3.11 -m venv venv on AlmaLinux 8
venv/bin/pip install -r requirements.txt
cp .env.cpanel.example .env && nano .env && chmod 600 .env
venv/bin/python manage.py create-admin        # or: tools/migrate_sqlite_to_mysql.py to bring old data
venv/bin/python manage.py preflight --domain yourdomain.com
```
`passenger_wsgi.py` switches to `venv/` by itself, so Application Manager needs no extra Python setting.
`preflight` must end with *everything required is in place* before you go on.

## G. Register the app (cPanel » Application Manager)
**Register Application**: name `NAVILINK`, domain `yourdomain.com`, path `navilink` (the folder from step E), environment **Production**, then **Deploy**.
Settings come from `.env`, so the Environment Variables box can stay empty (it needs `ea-apache24-mod_env` anyway).
After changing code or `.env`: `mkdir -p ~/navilink/tmp && touch ~/navilink/tmp/restart.txt`.
Errors appear in `~/navilink/stderr.log` (cPanel's Python log location) and, with `NAVILINK_LOG_FILE=1`, in `logs/navilink.log`.

## H. Check it
- `https://yourdomain.com/api/health` shows `"status": "ok"`, and `http://yourdomain.com` redirects to https.
- Log in as admin and open **System Evaluation**: HTTPS, Secure cookie and append-only log should all pass.
- Delete the `demo/` folder, make sure `NAVILINK_SEED_DEMO` is not set, and keep `NAVILINK_GUEST_PASSWORD` empty unless you want guests.

## I. Hardening and backups (checklist section 8)
- SSH keys, then disable root password login; turn on **cPHulk** (WHM » Security Center) and install **CSF** or **ImunifyAV**; keep automatic updates on.
- **WHM » Backup » Backup Configuration**: schedule backups and send them to a remote destination.
- Extra database backup: cPanel » **Cron Jobs**, `30 2 * * * /home/CPUSER/navilink/deploy/cpanel/backup.sh`. It keeps 14 days in `~/backups`; add `NAVILINK_BACKUP_RSYNC=user@other-host:/backups/` to `.env` to copy each file off the server.

## Troubleshooting
| Problem | Fix |
|---|---|
| No *Application Manager* in cPanel | Step B1: enable the feature for that account's package. |
| `Access denied` / unknown database | Use the full prefixed names (`CPUSER_navilink`) in `.env`, and add the user to the database with privileges. |
| `No module named flask` | `venv/` is missing or has no packages: step F. |
| Warning *Could not make the activity log append-only* | The user lacks `TRIGGER`. If it has all privileges and the warning stays, binary logging is on: ask the server admin to set `log_bin_trust_function_creators=1`. |
| Everyone shows the same IP / rate limit hits too early | Keep `NAVILINK_PROXY=0` under Passenger (see `.env.cpanel.example`). |
| `Invalid configuration for the parameter "python"` | Set `/etc/cpanel/ea4/passenger.python` as in step B3. |
| Map refresh fails | The server must reach the internet on port 443 (outbound); check CSF outbound rules. |
