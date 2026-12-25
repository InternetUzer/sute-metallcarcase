"""Scoped REG.RU cursor update from deployed v27 or v28. Dry run by default; preserves public-site edits."""
import argparse
import ast
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import tempfile
import time
import urllib.request


BASE = {'static/prorab/cursor.js': (None, '88bece101b3463d1aa333a8f5369767c9c7c8aa2005ce139478693efc430d777'), 'static/prorab/cursor.css': (None, '96af131356fdf939b45f8017d8744a34dc6b59c6a251144f41c89f2a004a949b'), 'static/prorab/cursor-cat.js': (None,), 'static/prorab/cursor-cat.LICENSE.txt': (None,), 'templates/prorab.html': ('048f231a181d260fd047d6ed1d9c6ecb53a2fdcfb242774fa782d40bcdfbdbdd', '8c970c937a98dfc9b19976e06577d56b515732f95bae6636d14750a17a4f71a5')}
RELEASE = {'static/prorab/cursor.js': '32c1becb72d8fa70885f929f0ab653892c5cd793240727cee37f937bcefe7ab3', 'static/prorab/cursor.css': '9fa58d68164d4dde22169689140cbc30be88518c0107af5fa2aad777302f3e4c', 'static/prorab/cursor-cat.js': '6c738489df35eb5308ec4c016dc62f5a221e6dc6bb76161f06ee2151d81e0b50', 'static/prorab/cursor-cat.LICENSE.txt': '229fc5df67862c6ab8a0324d857ead82095b01d633ee8854c586c3dff7e178f9', 'templates/prorab.html': '384f8cb7a848536c93d8a071e64a6271a394b0fe2d92fc6e855966c32bf8bb5a'}
DOMAIN = 'https://metalcarcase.ru'


def digest(data):
    return hashlib.sha256(data).hexdigest() if data is not None else None


def safe_path(root, relative):
    path = root / relative
    if any(p.is_symlink() for p in (path, *path.parents) if p.is_relative_to(root)):
        raise RuntimeError('Symbolic link in deployment target: ' + str(path))
    return path


def replace(path, data, mode):
    fd, temporary = tempfile.mkstemp(prefix='.prorab-cursor-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def restart(webroot):
    directory = safe_path(webroot, 'tmp')
    directory.mkdir(exist_ok=True)
    safe_path(webroot, 'tmp/restart.txt').touch()


def verify_live():
    nonce = str(time.time_ns())
    for path, expected in [('/', None), ('/prorab', None)] + [
        ('/' + name, sha) for name, sha in RELEASE.items() if name.startswith('static/')
    ]:
        request = urllib.request.Request(DOMAIN + path + '?cursor_deploy=' + nonce,
                                         headers={'Cache-Control': 'no-cache', 'User-Agent': 'Metalcarcase-deploy-check'})
        with urllib.request.urlopen(request, timeout=10) as response:
            content = response.read()
            if response.status != 200 or (expected and digest(content) != expected):
                raise RuntimeError('Live check failed: ' + path)
            if path == '/prorab' and (b'data-version="29"' not in content or b'id="pp-cursor-highlight"' not in content):
                raise RuntimeError('The live cursor controls/version are missing.')
            if path == '/' and b'/static/prorab/cursor.' in content:
                raise RuntimeError('Cursor assets unexpectedly loaded on the public homepage.')


def deploy(source, production, webroot, apply=False):
    source, production, webroot = (Path(p).resolve() for p in (source, production, webroot))
    if source == production or not safe_path(webroot, 'passenger_wsgi.py').is_file():
        raise RuntimeError('Expected a separate release and existing Passenger site.')
    config = json.loads(safe_path(production, 'instance/hosting.json').read_text())
    if config.get('SITE_URL', '').rstrip('/') != DOMAIN:
        raise RuntimeError('This installer is only for the existing metalcarcase.ru production site.')
    database = safe_path(production, 'instance/site.sqlite3')
    if Path(config.get('DATA_DIR', database.parent)).resolve() != database.parent or not database.is_file():
        raise RuntimeError('Unexpected database location.')
    # Validate restart paths before making any changes.
    safe_path(webroot, 'tmp/restart.txt')
    targets = []
    for name, sha in RELEASE.items():
        content = (source / name).read_bytes()
        if digest(content) != sha:
            raise RuntimeError('Release checksum mismatch: ' + name)
        for root in ((production, webroot) if name.startswith('static/') else (production,)):
            path = safe_path(root, name)
            before = path.read_bytes() if path.exists() else None
            if digest(before) not in (*BASE[name], sha):
                raise RuntimeError('Current file differs from reviewed base; nothing changed: ' + str(path))
            targets.append((path, before, content, stat.S_IMODE(path.stat().st_mode) if path.exists() else 0o644))
    app = safe_path(production, 'app.py')
    original = app.read_bytes()
    old_lines = (b"PRORAB_VERSION = '27'", b"PRORAB_VERSION = '28'")
    new_line = b"PRORAB_VERSION = '29'"
    matches = re.findall(rb'^PRORAB_VERSION = [^\r\n]+', original, re.MULTILINE)
    if len(matches) != 1 or matches[0] not in (*old_lines, new_line):
        raise RuntimeError('Unexpected PRORAB_VERSION; review the installed application before updating.')
    updated = re.sub(rb'^PRORAB_VERSION = [^\r\n]+', new_line, original, count=1, flags=re.MULTILINE)
    ast.parse(updated)
    targets.append((app, original, updated, stat.S_IMODE(app.stat().st_mode)))
    if all(before == after for _, before, after, _ in targets):
        print('ALREADY_INSTALLED: Prorab cat cursor v29')
        verify_live()
        print('LIVE_OK: public pages, cursor controls and all cursor assets verified')
        return None
    if not apply:
        print('CHECK_OK: 4 cursor assets (including license) + Prorab template + version line only; public-site edits and database retained')
        return None
    # Keep snapshots outside webroot. The database is opened read-only and never migrated.
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    backup = Path(tempfile.mkdtemp(prefix='prorab-cursor-' + stamp + '-', dir=production.parent))
    backup.chmod(0o700)
    with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as db, sqlite3.connect(backup / 'site.sqlite3') as copy:
        db.backup(copy)
    records = []
    for i, (path, before, after, mode) in enumerate(targets):
        saved = backup / ('file-' + str(i))
        if before is not None:
            saved.write_bytes(before)
        records.append({'target': str(path), 'saved': str(saved) if before is not None else None, 'mode': mode, 'before_sha256': digest(before), 'after_sha256': digest(after)})
    (backup / 'restore-map.json').write_text(json.dumps(records, ensure_ascii=False, indent=2))
    print('BACKUP: ' + str(backup), flush=True)
    for path, before, _, _ in targets:
        if (path.read_bytes() if path.exists() else None) != before:
            raise RuntimeError('File changed during preparation; nothing installed: ' + str(path))
    written = []
    try:
        for path, before, after, mode in targets:
            if before != after:
                written.append((path, before, mode))
                replace(path, after, mode)
            if path.read_bytes() != after:
                raise RuntimeError('Installed checksum mismatch: ' + str(path))
        restart(webroot)
        for attempt in range(5):
            try:
                verify_live()
                break
            except Exception:
                if attempt == 4:
                    raise
                time.sleep(1)
    except Exception:
        for path, before, mode in reversed(written):
            if before is None:
                path.unlink(missing_ok=True)
            else:
                replace(path, before, mode)
        restart(webroot)
        print('ROLLED_BACK: original files restored; backup: ' + str(backup), flush=True)
        raise
    print('APPLIED: Prorab cat cursor v29; LIVE_OK: public pages, cursor controls and all cursor files verified')
    print('Database, uploads, economy recovery and public-site changes retained. No Yandex Disk operations or external cursor dependencies.')
    return backup


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--production', type=Path, required=True)
    parser.add_argument('--webroot', type=Path, required=True)
    parser.add_argument('--apply', action='store_true')
    options = parser.parse_args()
    deploy(Path(__file__).resolve().parents[1], options.production, options.webroot, options.apply)
