"""Store Leaflet (the street map) and SweetAlert2 (the pop-ups) on YOUR server, once:   python tools/vendor.py

After this the website needs nothing from any outside address: the Content-Security-Policy becomes strictly "this site only",
scanners such as OWASP ZAP have no third-party files to complain about, and the pages keep working without internet access to a CDN.
Run it on a computer with internet, then deploy the new vendor/ folder with the rest. It also writes vendor/INTEGRITY.txt (SHA-384 of each file).
"""
import base64
import hashlib
import http.client
import os
import ssl
import sys

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'vendor')
LEAFLET_VERSION = '1.9.4'
SWAL_VERSION = '11'
FILES = [
    ('cdnjs.cloudflare.com', f'/ajax/libs/leaflet/{LEAFLET_VERSION}/leaflet.js', 'leaflet/leaflet.js'),
    ('cdnjs.cloudflare.com', f'/ajax/libs/leaflet/{LEAFLET_VERSION}/leaflet.css', 'leaflet/leaflet.css'),
    ('cdnjs.cloudflare.com', f'/ajax/libs/leaflet/{LEAFLET_VERSION}/images/layers.png', 'leaflet/images/layers.png'),
    ('cdnjs.cloudflare.com', f'/ajax/libs/leaflet/{LEAFLET_VERSION}/images/layers-2x.png', 'leaflet/images/layers-2x.png'),
    ('cdnjs.cloudflare.com', f'/ajax/libs/leaflet/{LEAFLET_VERSION}/images/marker-icon.png', 'leaflet/images/marker-icon.png'),
    ('cdnjs.cloudflare.com', f'/ajax/libs/leaflet/{LEAFLET_VERSION}/images/marker-icon-2x.png', 'leaflet/images/marker-icon-2x.png'),
    ('cdnjs.cloudflare.com', f'/ajax/libs/leaflet/{LEAFLET_VERSION}/images/marker-shadow.png', 'leaflet/images/marker-shadow.png'),
    ('cdn.jsdelivr.net', f'/npm/sweetalert2@{SWAL_VERSION}/dist/sweetalert2.min.js', 'sweetalert2/sweetalert2.min.js'),
    ('cdn.jsdelivr.net', f'/npm/sweetalert2@{SWAL_VERSION}/dist/sweetalert2.min.css', 'sweetalert2/sweetalert2.min.css'),
]


def fetch(host, path):
    conn = http.client.HTTPSConnection(host, timeout=30, context=ssl.create_default_context())
    try:
        conn.request('GET', path, headers={'User-Agent': 'navilink-vendor/1.0'})
        r = conn.getresponse()
        if r.status != 200:
            raise OSError(f'https://{host}{path} answered {r.status}')
        return r.read()
    finally:
        conn.close()


def main():
    lines = []
    for host, path, dest in FILES:
        try:
            data = fetch(host, path)
        except OSError as e:
            sys.exit(f'Could not download: {e}')
        target = os.path.join(ROOT, dest)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, 'wb') as f:
            f.write(data)
        sri = 'sha384-' + base64.b64encode(hashlib.sha384(data).digest()).decode()
        lines.append(f'{dest}  {sri}')
        print('saved', dest)
    with open(os.path.join(ROOT, 'INTEGRITY.txt'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')
    print('Done. Restart the website; /api/public-config now reports "vendor": true and the CDN fallback is switched off.')


if __name__ == '__main__':
    main()
