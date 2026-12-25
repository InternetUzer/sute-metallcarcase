"""Scoped v26 update from deployed v25; dry run first, preserving live public-site edits."""
import argparse
import ast
from datetime import datetime, timezone
import importlib.metadata
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.deploy_economy_recovery import digest, replace, safe_path, restart, DOMAIN

BASE = {
    'app.js': 'b8e24be18c9a4938458d165691e4566a1dac89fbd72d0297217d5e3cf5cd86d3',
    'economy-store.js': 'c38bc1b5001aa6caa71e04e194dd600ae7ea50dee5bb0a152872d6a24bd5d075',
    'vault.js': '8df32ad30c851ffd510545efc1e0a06299f7615c8a811700d6d46a8dbaf7c097',
}
RELEASE = {'app.js': '356b1a98930bdbbecd6066148f704b9e847b20727c08e5acd5898b60be67d8bb', 'economy-store.js': '78c2da4a1adde8d7ab31fb0cc769b8fae0934028330adf6f7529a4f9cecb9696', 'vault.js': 'e0f1140482fd6855aac0a2129fe9e05cd8bd52839b91a72a54dd78cf42e72803'}
MODULE_SHA = 'a088863a8bb45fcb72138523ed0d20775ba95c4e712db1845f94b8d41ed800b2'
MODULE = 'prorab_economy_recovery.py'
DEPENDENCY = 'cryptography==51.0.1'
IMPORT = b'from prorab_economy_recovery import register_economy_recovery'
REGISTER = b'    register_economy_recovery(app, protected, limited, db)'


def patch_app(original):
    matches = re.findall(rb'^PRORAB_VERSION = [^\r\n]+', original, re.MULTILINE)
    if matches not in ([b"PRORAB_VERSION = '25'"], [b"PRORAB_VERSION = '26'"]):
        raise RuntimeError('Unexpected Prorab version; nothing changed.')
    updated = re.sub(rb'^PRORAB_VERSION = [^\r\n]+', b"PRORAB_VERSION = '26'", original, count=1, flags=re.MULTILINE)
    for anchor, line in [(b'from prorab_anchor import APP_PATHS as ANCHOR_APP_PATHS, register_anchor', IMPORT),
                         (b'    register_anchor(app, limited)', REGISTER)]:
        if updated.splitlines().count(anchor) != 1:
            raise RuntimeError('Unexpected application hook; nothing changed.')
        if line not in updated.splitlines():
            updated = updated.replace(anchor + b'\n', anchor + b'\n' + line + b'\n', 1)
        if updated.splitlines().count(line) != 1 or anchor + b'\n' + line not in updated:
            raise RuntimeError('Unexpected recovery registration; nothing changed.')
    ast.parse(updated)
    return updated


def patch_requirements(original):
    lines = original.decode().splitlines()
    existing = [line for line in lines if line.lower().startswith('cryptography')]
    if existing and existing != [DEPENDENCY]:
        raise RuntimeError('Review the existing cryptography dependency first.')
    return original if existing else original.rstrip(b'\n') + b'\n' + DEPENDENCY.encode() + b'\n'


def check_dependency():
    if importlib.metadata.version('cryptography') != DEPENDENCY.split('==')[1]:
        raise RuntimeError('Install the reviewed dependency first: ' + DEPENDENCY)
    from cryptography.fernet import Fernet
    key = Fernet.generate_key()
    cipher = Fernet(key)
    if cipher.decrypt(cipher.encrypt(b'functional-check')) != b'functional-check':
        raise RuntimeError('Recovery dependency check failed')


def copy_validation_packages(production, check, updated):
    """Include host-only local packages without importing them from the live tree."""
    imports = set()
    for node in ast.walk(ast.parse(updated)):
        if isinstance(node, ast.Import):
            imports.update(alias.name.split('.')[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            imports.add(node.module.split('.')[0])
    ignored = shutil.ignore_patterns('__pycache__', '*.pyc', '.git', '.venv', 'node_modules', 'instance')

    def omit_generated(directory, names):
        omitted = ignored(directory, names)
        for name in set(names) - set(omitted):
            if (Path(directory) / name).is_symlink():
                raise RuntimeError('Symbolic link in local validation package; nothing installed: ' + str(Path(directory) / name))
        return omitted

    copied = []
    for package in sorted(production.iterdir()):
        if not package.name.isidentifier() or not package.is_dir() or package.name in ('instance', 'static', 'templates', 'content', '__pycache__', 'node_modules'):
            continue
        regular = (package / '__init__.py').is_file()
        namespace = package.name in imports and not (production / (package.name + '.py')).is_file()
        if regular or namespace:
            safe_path(production, package.name)
            shutil.copytree(package, check / package.name, ignore=omit_generated)
            copied.append(package.name)
    return copied


def validate_application(source, production, database, updated):
    """Run the patched live application against a temporary database, never live data."""
    with tempfile.TemporaryDirectory(prefix='economy-v26-validation-') as name:
        check = Path(name)
        for path in production.glob('*.py'):
            shutil.copy2(path, check / path.name)
        packages = copy_validation_packages(production, check, updated)
        if packages:
            print('CHECK_CONTEXT: local packages copied: ' + ', '.join(packages), flush=True)
        shutil.copytree(production / 'templates', check / 'templates')
        shutil.copytree(production / 'content', check / 'content')
        (check / 'static').mkdir()
        for path in (production / 'static').glob('*'):
            if path.is_file():
                shutil.copy2(path, check / 'static' / path.name)
        (check / MODULE).write_bytes((source / MODULE).read_bytes())
        (check / 'app.py').write_bytes(updated)
        private = check / 'instance'
        private.mkdir(mode=0o700)
        with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as db, sqlite3.connect(private / 'site.sqlite3') as copy:
            db.backup(copy)
        code = '''
import sqlite3, uuid
from werkzeug.security import generate_password_hash
from app import create_app
app=create_app({'TESTING': True, 'SECRET_KEY':'isolated-validation-only', 'DATA_DIR':'instance', 'SITE_URL':'https://metalcarcase.ru'})
c=app.test_client()
for path in ['/', '/uslugi', '/request', '/produkciya', '/prorab']:
    assert c.get(path).status_code==200, path
with sqlite3.connect(app.config['DATABASE']) as db:
    assert db.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
    owner=db.execute("INSERT INTO users(email,name,password,role) VALUES(?,?,?,'admin')", (str(uuid.uuid4())+'@example.invalid','Temporary test account',generate_password_hash('validation-only-password'))).lastrowid
with c.session_transaction() as s:
    s.update(user_id=owner,user_version=1,csrf='validation-only-csrf')
assert c.get('/admin/prorab').status_code==200
form=dict(password='validation-only-password',csrf_token='validation-only-csrf',account='validation-only-account',id=str(uuid.uuid4()))
r=c.post('/admin/prorab/economy-recovery/enroll',data=form)
assert r.status_code==200
assert c.post('/admin/prorab/economy-recovery/recover',data=form).json==r.json
form['password']='incorrect-password'
assert c.post('/admin/prorab/economy-recovery/recover',data=form).status_code==403
'''
        env = {k: v for k, v in os.environ.items() if not k.startswith(('SMTP_', 'PRORAB_', 'YANDEX_')) and k not in ('APP_ENV', 'DATA_DIR', 'SECRET_KEY', 'SITE_URL', 'TRUSTED_HOSTS', 'TRUST_PROXY', 'PYTHONPATH')}
        env['PYTHONDONTWRITEBYTECODE'] = '1'
        result = subprocess.run([sys.executable, '-c', code], cwd=check, env=env, capture_output=True, text=True, timeout=60)
        if result.returncode:
            raise RuntimeError('Isolated application check failed; nothing installed. ' + result.stderr[-2500:])


def verify_live():
    nonce = str(time.time_ns())
    for path, expected in [('/', None), ('/prorab', None)] + [('/static/prorab/' + name, sha) for name, sha in RELEASE.items()]:
        request = urllib.request.Request(DOMAIN + path + '?economy_admin_deploy=' + nonce, headers={'Cache-Control': 'no-cache', 'User-Agent': 'Metalcarcase-deploy-check'})
        with urllib.request.urlopen(request, timeout=10) as response:
            content = response.read()
            if response.status != 200 or (expected and digest(content) != expected):
                raise RuntimeError('Live check failed: ' + path)
    # GET has no side effects; 405 confirms this POST-only route was registered.
    from urllib.error import HTTPError
    try:
        urllib.request.urlopen(DOMAIN + '/admin/prorab/economy-recovery/recover', timeout=10).close()
    except HTTPError as error:
        if error.code == 405:
            return
        raise
    raise RuntimeError('Recovery route did not return the expected method restriction')


def deploy(source, production, webroot, apply=False):
    source, production, webroot = (Path(p).resolve() for p in (source, production, webroot))
    check_dependency()
    if source == production or not safe_path(webroot, 'passenger_wsgi.py').is_file():
        raise RuntimeError('Expected a separate release and existing Passenger site.')
    config = json.loads(safe_path(production, 'instance/hosting.json').read_text())
    database = safe_path(production, 'instance/site.sqlite3')
    if config.get('SITE_URL', '').rstrip('/') != DOMAIN or Path(config.get('DATA_DIR', database.parent)).resolve() != database.parent or not database.is_file():
        raise RuntimeError('Unexpected site or database location.')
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
    path = safe_path(production, MODULE)
    content = (source / MODULE).read_bytes()
    if digest(content) != MODULE_SHA or (path.exists() and path.read_bytes() != content):
        raise RuntimeError('Unexpected recovery server module; nothing changed.')
    ast.parse(content)
    targets.append((path, path.read_bytes() if path.exists() else None, content, 0o644))
    app = safe_path(production, 'app.py')
    updated = patch_app(app.read_bytes())
    for path, after in [(app, updated), (safe_path(production, 'requirements.txt'), patch_requirements(safe_path(production, 'requirements.txt').read_bytes()))]:
        targets.append((path, path.read_bytes(), after, stat.S_IMODE(path.stat().st_mode)))
    if all(before == after for _, before, after, _ in targets):
        verify_live()
        print('ALREADY_INSTALLED: economy admin recovery v26; LIVE_OK')
        return None
    validate_application(source, production, database, updated)
    if not apply:
        print('CHECK_OK: scoped v26 patch, isolated public/admin routes and authenticated recovery passed')
        return None
    from prorab_economy_recovery import backup_recovery
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    backup = Path(tempfile.mkdtemp(prefix='economy-admin-recovery-' + stamp + '-', dir=production.parent))
    backup.chmod(0o700)
    backup_recovery(database.parent, backup / 'recovery-private')
    with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as db, sqlite3.connect(backup / 'site.sqlite3') as copy:
        db.backup(copy)
    records = []
    for i, (path, before, after, mode) in enumerate(targets):
        saved = backup / ('file-' + str(i))
        if before is not None:
            saved.write_bytes(before)
        records.append(dict(target=str(path), saved=str(saved) if before is not None else None, mode=mode, before_sha256=digest(before) if before is not None else None, after_sha256=digest(after)))
    (backup / 'restore-map.json').write_text(json.dumps(records, ensure_ascii=False, indent=2))
    print('BACKUP: ' + str(backup), flush=True)
    for path, before, _, _ in targets:
        if (path.read_bytes() if path.exists() else None) != before:
            raise RuntimeError('File changed during preparation; nothing installed: ' + str(path))
    written = []
    try:
        # Publish dependency module before registering it in app.py.
        ordered = sorted(targets, key=lambda x: (x[0].name == 'app.py', x[0].name != MODULE))
        for path, before, after, mode in ordered:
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
            if before is None:
                path.unlink(missing_ok=True)
            else:
                replace(path, before, mode)
        restart(webroot)
        print('ROLLED_BACK: original files restored; backup: ' + str(backup), flush=True)
        raise
    print('APPLIED: economy admin recovery v26; LIVE_OK: public pages, all three browser files and recovery route verified')
    print('Existing database, public-site edits, uploads and Yandex Disk files were retained. No recovery access was enrolled by deployment.')
    return backup


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--production', type=Path, required=True)
    parser.add_argument('--webroot', type=Path, required=True)
    parser.add_argument('--apply', action='store_true')
    options = parser.parse_args()
    deploy(Path(__file__).resolve().parents[1], options.production, options.webroot, options.apply)
