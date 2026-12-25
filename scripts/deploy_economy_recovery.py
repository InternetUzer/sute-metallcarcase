"""Scoped REG.RU recovery-code update. Dry run by default; preserves public-site edits."""
import argparse
import ast
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import tempfile
import time
import urllib.request


BASE = {
    'app.js': '43b20d80813560973bae5599807bcc1c97200407b1b347939b567d35069da6a0',
    'economy-store.js': 'fb74e39a6eb3d501df652efb69a6441a9f3e8bf04354a140d5fcd1f5505fc116',
}
RELEASE = {
    'app.js': 'b8e24be18c9a4938458d165691e4566a1dac89fbd72d0297217d5e3cf5cd86d3',
    'economy-store.js': 'c38bc1b5001aa6caa71e04e194dd600ae7ea50dee5bb0a152872d6a24bd5d075',
}
VAULT = '8df32ad30c851ffd510545efc1e0a06299f7615c8a811700d6d46a8dbaf7c097'
DOMAIN = 'https://metalcarcase.ru'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def safe_path(root, relative):
    path = root / relative
    if any(p.is_symlink() for p in (path, *path.parents) if p.is_relative_to(root)):
        raise RuntimeError('Symbolic link in deployment target: ' + str(path))
    return path


def replace(path, data, mode):
    fd, temporary = tempfile.mkstemp(prefix='.economy-recovery-', dir=path.parent)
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
        ('/static/prorab/' + name, sha) for name, sha in RELEASE.items()
    ]:
        request = urllib.request.Request(DOMAIN + path + '?recovery_deploy=' + nonce,
                                         headers={'Cache-Control': 'no-cache', 'User-Agent': 'Metalcarcase-deploy-check'})
        with urllib.request.urlopen(request, timeout=10) as response:
            content = response.read()
            if response.status != 200 or (expected and digest(content) != expected):
                raise RuntimeError('Live check failed: ' + path)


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
        content = (source / 'static/prorab' / name).read_bytes()
        if digest(content) != sha:
            raise RuntimeError('Release checksum mismatch: ' + name)
        for root in (production, webroot):
            path = safe_path(root, 'static/prorab/' + name)
            before = path.read_bytes()
            if digest(before) not in (BASE[name], sha):
                raise RuntimeError('Current file differs from reviewed base; nothing changed: ' + str(path))
            targets.append((path, before, content, stat.S_IMODE(path.stat().st_mode)))
    for root in (production, webroot):
        if digest(safe_path(root, 'static/prorab/vault.js').read_bytes()) != VAULT:
            raise RuntimeError('Vault implementation differs from the tested release; nothing changed.')
    app = safe_path(production, 'app.py')
    original = app.read_bytes()
    old_line, new_line = b"PRORAB_VERSION = '24'", b"PRORAB_VERSION = '25'"
    matches = re.findall(rb'^PRORAB_VERSION = [^\r\n]+', original, re.MULTILINE)
    if matches not in ([old_line], [new_line]):
        raise RuntimeError('Unexpected PRORAB_VERSION; review the installed application before updating.')
    updated = re.sub(rb'^PRORAB_VERSION = [^\r\n]+', new_line, original, count=1, flags=re.MULTILINE)
    ast.parse(updated)
    targets.append((app, original, updated, stat.S_IMODE(app.stat().st_mode)))
    if all(before == after for _, before, after, _ in targets):
        print('ALREADY_INSTALLED: economy recovery v25')
        verify_live()
        print('LIVE_OK: public pages and both recovery assets verified')
        return None
    if not apply:
        print('CHECK_OK: 2 browser files in application/webroot + version line only; public-site edits and database retained')
        return None
    # Keep snapshots outside webroot. The database is opened read-only and never migrated.
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    backup = Path(tempfile.mkdtemp(prefix='economy-recovery-' + stamp + '-', dir=production.parent))
    backup.chmod(0o700)
    with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as db, sqlite3.connect(backup / 'site.sqlite3') as copy:
        db.backup(copy)
    records = []
    for i, (path, before, after, mode) in enumerate(targets):
        saved = backup / ('file-' + str(i))
        saved.write_bytes(before)
        records.append({'target': str(path), 'saved': str(saved), 'mode': mode, 'before_sha256': digest(before), 'after_sha256': digest(after)})
    (backup / 'restore-map.json').write_text(json.dumps(records, ensure_ascii=False, indent=2))
    print('BACKUP: ' + str(backup), flush=True)
    for path, before, _, _ in targets:
        if path.read_bytes() != before:
            raise RuntimeError('File changed during preparation; nothing installed: ' + str(path))
    written = []
    try:
        for path, before, after, mode in targets:
            if before != after:
                replace(path, after, mode)
                written.append((path, before, mode))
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
            replace(path, before, mode)
        restart(webroot)
        print('ROLLED_BACK: original files restored; backup: ' + str(backup), flush=True)
        raise
    print('APPLIED: economy recovery v25; LIVE_OK: public pages and both browser files verified')
    print('Database, uploads, public-site changes and Yandex Disk data were not modified.')
    return backup


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--production', type=Path, required=True)
    parser.add_argument('--webroot', type=Path, required=True)
    parser.add_argument('--apply', action='store_true')
    options = parser.parse_args()
    deploy(Path(__file__).resolve().parents[1], options.production, options.webroot, options.apply)
