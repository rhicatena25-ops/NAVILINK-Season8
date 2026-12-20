"""Run the website for real:   python serve.py     (waitress: a production-grade server that also works on Windows)

Behind nginx / a host's load balancer set NAVILINK_PROXY=1. Several copies can run side by side (different NAVILINK_PORT):
logins and data live in MySQL, so they share everything.
"""
import logging
import sys

import config

try:
    from waitress import serve
except ImportError:
    sys.exit('waitress is not installed.  Run:  pip install -r requirements.txt')

from Backend import app

if __name__ == '__main__':
    logging.getLogger('waitress').setLevel(logging.INFO)
    print(f'NAVILINK is running on http://{config.HOST}:{config.PORT}  ({config.THREADS} threads)  - press Ctrl+C to stop')
    serve(app, host=config.HOST, port=config.PORT, threads=config.THREADS, ident='navilink', connection_limit=500,
          channel_timeout=60, max_request_body_size=12 * 1024 * 1024)
