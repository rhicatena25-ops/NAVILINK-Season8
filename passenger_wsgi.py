"""For cPanel & WHM "Application Manager" (Phusion Passenger), and for CloudLinux "Setup Python App".

Register the app folder in Application Manager; Passenger looks for this file and for the name `application`.
The Python packages live in the folder's own virtual environment (venv/, made with:  python3 -m venv venv && venv/bin/pip install -r requirements.txt).
cPanel's Application Manager does not switch to a virtual environment by itself, so this file does it:
it restarts itself once with venv/bin/python. Set NAVILINK_VENV to use another folder.
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)
if HERE not in sys.path:
    sys.path.insert(0, HERE)

_venv = os.environ.get('NAVILINK_VENV') or os.path.join(HERE, 'venv')
_python = os.path.join(_venv, 'bin', 'python')
if os.path.isfile(_python) and os.path.realpath(sys.prefix) != os.path.realpath(_venv) and not os.environ.get('NAVILINK_REEXEC'):
    os.environ['NAVILINK_REEXEC'] = '1'                  # guard: never restart more than once
    os.execl(_python, _python, *sys.argv)

from wsgi import app as application  # noqa: E402,F401
