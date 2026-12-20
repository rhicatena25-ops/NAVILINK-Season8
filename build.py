"""Build the fast, minified files:   python build.py

  src/js/*.js       ->  js/NAME.min.js       (minified JavaScript)
  src/css/style.css ->  css/style.min.css    (minified CSS)
  *.html            ->  script/link tags get a ?v=HASH so browsers / the CDN cache them for a year
                        and download them again only when the file really changed.

Edit the files in src/, then run this again. Minifying uses esbuild when Node.js is installed
(npx esbuild - downloaded on first use); without Node the files are only copied, so the app still works.
"""
import glob
import hashlib
import os
import re
import shutil
import subprocess  # nosec B404 - only runs the developer's own esbuild

HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)


def esbuild():
    for cmd in (['esbuild'], ['npx', '--yes', 'esbuild']):
        if shutil.which(cmd[0]):
            try:
                subprocess.run(cmd + ['--version'], check=True, capture_output=True)  # nosec B603 B607
                return cmd
            except (subprocess.CalledProcessError, OSError):
                continue
    return None


def minify(cmd, src, dst, loader):
    if cmd:
        out = subprocess.run(cmd + [src, '--minify', '--target=es2019', '--legal-comments=none', f'--loader:.{loader}={loader}'],  # nosec B603 B607
                             check=True, capture_output=True, text=True).stdout
    else:
        with open(src, encoding='utf-8') as f:
            out = f.read()
    with open(dst, 'w', encoding='utf-8') as f:
        f.write(out)


def main():
    cmd = esbuild()
    if not cmd:
        print('Node.js / esbuild not found - copying files without minifying (install Node.js from nodejs.org for the full effect).')
    os.makedirs('js', exist_ok=True)
    os.makedirs('css', exist_ok=True)
    hashes, before, after = {}, 0, 0
    jobs = [(p, f'js/{os.path.basename(p)[:-3]}.min.js', 'js') for p in sorted(glob.glob('src/js/*.js'))]
    jobs.append(('src/css/style.css', 'css/style.min.css', 'css'))
    for src, dst, kind in jobs:
        minify(cmd, src, dst, kind)
        with open(dst, 'rb') as f:
            hashes[dst] = hashlib.sha256(f.read()).hexdigest()[:10]
        before += os.path.getsize(src)
        after += os.path.getsize(dst)
    pat = re.compile(r'((?:js|css)/[\w-]+\.min\.(?:js|css))(\?v=[0-9a-f]+)?')
    for page in glob.glob('*.html'):
        with open(page, encoding='utf-8') as f:
            html = f.read()
        new = pat.sub(lambda m: f'{m.group(1)}?v={hashes.get(m.group(1), "0")}', html)
        if new != html:
            with open(page, 'w', encoding='utf-8') as f:
                f.write(new)
    print(f'Built {len(jobs)} files: {before // 1024} KB -> {after // 1024} KB')


if __name__ == '__main__':
    main()
