"""Opt-in recovery escrow for an already unlocked (or newly created) economy.

Only a signed-in owner who re-enters their current admin password can enroll or
retrieve their account-bound recovery secret. No financial data is sent here.
"""
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import time

import click
from cryptography.fernet import Fernet, InvalidToken
from flask import abort, current_app, g, jsonify, request
from werkzeug.security import check_password_hash

PREFIX = '/admin/prorab/economy-recovery'
PRIVATE_FILES = ('prorab-economy-recovery.key', 'prorab-economy-recovery.sqlite3')
UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
ACCOUNT = re.compile(r'[A-Za-z0-9_-]{1,128}')


@contextmanager
def registry(root=None):
    root = Path(root or current_app.config['DATA_DIR'])
    key_path, db_path = (root / name for name in PRIVATE_FILES)
    lock_path = root / 'prorab-economy-recovery.lock'
    if any(p.is_symlink() for p in (key_path, db_path, lock_path)):
        raise RuntimeError('Unexpected recovery storage link')
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    with os.fdopen(fd, 'a+b') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not db_path.exists():
            os.close(os.open(db_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        db = sqlite3.connect(db_path, timeout=10)
        try:
            db.execute('PRAGMA synchronous=FULL')
            db.execute('CREATE TABLE IF NOT EXISTS recovery (id TEXT PRIMARY KEY, owner INTEGER NOT NULL, account TEXT NOT NULL, token BLOB NOT NULL, created INTEGER NOT NULL)')
            db.commit()
            if not key_path.exists():
                if db.execute('SELECT 1 FROM recovery LIMIT 1').fetchone():
                    raise RuntimeError('Recovery key missing; restore its backup')
                with os.fdopen(os.open(key_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as stream:
                    stream.write(Fernet.generate_key())
                    stream.flush()
                    os.fsync(stream.fileno())
            cipher = Fernet(key_path.read_bytes().strip())
            yield db, cipher
        finally:
            db.close()


def reveal(cipher, row, owner, account, identifier):
    value = json.loads(cipher.decrypt(row[0]))
    if (value.get('version'), value.get('owner'), value.get('account'), value.get('id')) != (1, owner, account, identifier):
        raise ValueError('Recovery binding mismatch')
    secret = value.get('secret', '')
    if not re.fullmatch(r'[A-Za-z0-9_-]{43}', secret):
        raise ValueError('Invalid recovery record')
    return secret


def backup_recovery(root, destination):
    """Consistent private copy of the key and registry, without creating an escrow."""
    root, destination = Path(root), Path(destination)
    existing = [(root / name).is_file() for name in PRIVATE_FILES]
    if not any(existing):
        return False
    if not all(existing):
        raise RuntimeError('Incomplete recovery storage; restore the missing file from backup')
    destination.mkdir(mode=0o700, parents=False, exist_ok=False)
    try:
        with registry(root) as (db, cipher):
            for identifier, owner, account, token in db.execute('SELECT id,owner,account,token FROM recovery'):
                reveal(cipher, (token,), owner, account, identifier)
            key = destination / PRIVATE_FILES[0]
            with key.open('xb') as stream:
                stream.write((root / PRIVATE_FILES[0]).read_bytes())
                stream.flush()
                os.fsync(stream.fileno())
            key.chmod(0o600)
            target = destination / PRIVATE_FILES[1]
            os.close(os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
            with sqlite3.connect(target) as copy:
                db.backup(copy)
                if copy.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                    raise RuntimeError('Recovery backup verification failed')
                if copy.execute('SELECT * FROM recovery ORDER BY id').fetchall() != db.execute('SELECT * FROM recovery ORDER BY id').fetchall():
                    raise RuntimeError('Recovery backup does not match registry')
        return True
    except Exception:
        for name in PRIVATE_FILES:
            (destination / name).unlink(missing_ok=True)
        destination.rmdir()
        raise


def register_economy_recovery(app, protected, limited, site_db):
    @app.cli.command('backup-economy-recovery')
    @click.argument('destination', type=click.Path())
    def backup_command(destination):
        try:
            copied = backup_recovery(app.config['DATA_DIR'], destination)
        except (OSError, sqlite3.Error, RuntimeError, ValueError, InvalidToken) as error:
            raise click.ClickException('Не удалось создать копию запасного доступа. Проверьте путь, ключ и реестр.') from error
        click.echo('Ключ и реестр скопированы и проверены. Перенесите копию в защищённое хранилище вне хостинга.' if copied else 'Запасной доступ ещё не настроен; копировать нечего.')

    def authorize():
        if (request.content_length or 0) > 4096:
            abort(413)
        limited('economy-recovery-ip', 12, 300)
        # Account-wide throttle also covers requests from different IP addresses.
        key, now = 'economy-recovery-owner:' + str(g.user['id']), int(time.time())
        db = site_db()
        db.execute('DELETE FROM rate_limits WHERE key=? AND expires<?', (key, now))
        db.execute('INSERT INTO rate_limits(key,count,expires) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1', (key, now + 300))
        count = db.execute('SELECT count FROM rate_limits WHERE key=?', (key,)).fetchone()[0]
        db.commit()
        if count > 8:
            abort(429, 'Слишком много попыток. Повторите через 5 минут.')
        password = request.form.get('password', '')
        if not password or len(password) > 200 or not check_password_hash(g.user['password'], password):
            return None
        account = request.form.get('account', '')
        identifier = request.form.get('id', '')
        if not ACCOUNT.fullmatch(account) or not UUID.fullmatch(identifier):
            abort(400, 'Не удалось определить аккаунт Диска или файл экономики.')
        return int(g.user['id']), account, identifier

    def result(secret, identifier):
        response = jsonify(ok=True, id=identifier, secret=secret)
        response.headers['Cache-Control'] = 'no-store'
        response.headers['Pragma'] = 'no-cache'
        return response

    def unavailable():
        return jsonify(error='Запасной доступ недоступен. Сохраните файлы экономики; проверьте резервную копию ключа и реестра на хостинге.'), 503

    @app.post(PREFIX + '/enroll')
    @protected(admin=True)
    def economy_recovery_enroll():
        identity = authorize()
        if identity is None:
            return jsonify(error='Неверный пароль администратора.'), 403
        owner, account, identifier = identity
        try:
            with registry() as (db, cipher):
                # Retries return the same secret; another account may not replace it.
                row = db.execute('SELECT token FROM recovery WHERE id=? AND owner=? AND account=?', (identifier, owner, account)).fetchone()
                if row:
                    return result(reveal(cipher, row, owner, account, identifier), identifier)
                if db.execute('SELECT 1 FROM recovery WHERE id=?', (identifier,)).fetchone():
                    return jsonify(error='Не удалось создать запасной доступ. Повторите настройку.'), 409
                secret = secrets.token_urlsafe(32)
                value = dict(version=1, owner=owner, account=account, id=identifier, secret=secret)
                token = cipher.encrypt(json.dumps(value, separators=(',', ':')).encode())
                db.execute('INSERT INTO recovery VALUES(?,?,?,?,?)', (identifier, owner, account, token, int(time.time())))
                db.commit()
                row = db.execute('SELECT token FROM recovery WHERE id=? AND owner=? AND account=?', (identifier, owner, account)).fetchone()
                if not secrets.compare_digest(reveal(cipher, row, owner, account, identifier), secret):
                    raise ValueError('Recovery write not confirmed')
                return result(secret, identifier)
        except (OSError, sqlite3.Error, RuntimeError, ValueError, InvalidToken):
            return unavailable()

    @app.post(PREFIX + '/recover')
    @protected(admin=True)
    def economy_recovery_recover():
        identity = authorize()
        if identity is None:
            return jsonify(error='Неверный пароль администратора.'), 403
        owner, account, identifier = identity
        root = Path(current_app.config['DATA_DIR'])
        if not all((root / name).is_file() for name in PRIVATE_FILES):
            return unavailable()
        try:
            with registry() as (db, cipher):
                row = db.execute('SELECT token FROM recovery WHERE id=? AND owner=? AND account=?', (identifier, owner, account)).fetchone()
                if not row:
                    return jsonify(error='Для этого файла и аккаунта запасной доступ не настроен.'), 404
                return result(reveal(cipher, row, owner, account, identifier), identifier)
        except (OSError, sqlite3.Error, RuntimeError, ValueError, InvalidToken):
            return unavailable()
