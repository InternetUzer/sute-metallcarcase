"""Authenticated recovery enrollment and retrieval; all accounts/storage are disposable."""
import json
from pathlib import Path
import sqlite3
import uuid

import pytest
from werkzeug.security import generate_password_hash

from app import create_app
from prorab_economy_recovery import PRIVATE_FILES, PREFIX, backup_recovery

PASSWORD = 'synthetic-admin-password-123'


@pytest.fixture
def site(tmp_path):
    app = create_app({'TESTING': True, 'SECRET_KEY': 'test-only-secret', 'DATA_DIR': str(tmp_path), 'SITE_URL': 'https://example.com'})
    with sqlite3.connect(app.config['DATABASE']) as db:
        for n, role in [(1, 'admin'), (2, 'client'), (3, 'admin')]:
            db.execute('INSERT INTO users(email,name,password,role) VALUES(?,?,?,?)',
                       (f'user{n}@example.com', f'User {n}', generate_password_hash(PASSWORD), role))
    client = app.test_client()
    with client.session_transaction() as s:
        s.update(user_id=1, user_version=1, csrf='test-csrf')
    form = dict(password=PASSWORD, account='test-yandex-uid', id=str(uuid.uuid4()), csrf_token='test-csrf')
    return app, client, form, tmp_path


def send(site, action='enroll', **changes):
    _, client, form, _ = site
    return client.post(PREFIX + '/' + action, data={**form, **changes})


def test_enroll_persists_encrypted_secret_and_recovers_idempotently(site):
    _, _, _, root = site
    response = send(site)
    assert response.status_code == 200
    assert response.json['ok'] is True and len(response.json['secret']) == 43
    assert 'no-store' in response.headers['Cache-Control']
    assert send(site).json == response.json
    assert send(site, 'recover').json == response.json
    for name in PRIVATE_FILES:
        content = (root / name).read_bytes()
        assert PASSWORD.encode() not in content
        assert response.json['secret'].encode() not in content
        assert (root / name).stat().st_mode & 0o777 == 0o600


@pytest.mark.parametrize('kind', ['password', 'csrf', 'anonymous', 'client', 'expired'])
def test_missing_authority_never_enrolls_or_retrieves(site, kind):
    _, client, _, root = site
    changes = {}
    if kind == 'password':
        changes['password'] = 'incorrect-password'
    elif kind == 'csrf':
        changes['csrf_token'] = 'incorrect-csrf'
    else:
        with client.session_transaction() as s:
            if kind == 'anonymous':
                s.pop('user_id')
            elif kind == 'client':
                s['user_id'] = 2
            else:
                s['user_version'] = 999
    for action in ('enroll', 'recover'):
        response = send(site, action, **changes)
        assert response.status_code in (302, 400, 403)
        assert not response.is_json or 'secret' not in response.json
    assert not any((root / name).exists() for name in PRIVATE_FILES)


def test_owner_account_and_identifier_binding(site):
    _, client, _, root = site
    original = send(site).json
    before = (root / PRIVATE_FILES[1]).read_bytes()
    assert send(site, 'recover', account='another-account').status_code == 404
    assert send(site, account='another-account').status_code == 409
    assert send(site, 'recover', id=str(uuid.uuid4())).status_code == 404
    with client.session_transaction() as s:
        s['user_id'] = 3
    assert send(site, 'recover').status_code == 404
    assert send(site).status_code == 409
    assert (root / PRIVATE_FILES[1]).read_bytes() == before
    with client.session_transaction() as s:
        s['user_id'] = 1
    assert send(site, 'recover').json == original


def test_current_admin_password_after_normal_password_change(site):
    app, _, _, _ = site
    original = send(site).json
    with sqlite3.connect(app.config['DATABASE']) as db:
        db.execute('UPDATE users SET password=? WHERE id=1', (generate_password_hash('new-admin-password-123'),))
    assert send(site, 'recover').status_code == 403
    assert send(site, 'recover', password='new-admin-password-123').json == original


@pytest.mark.parametrize('damage', ['missing-key', 'invalid-key', 'invalid-record'])
def test_missing_or_unreadable_storage_fails_without_replacing_it(site, damage):
    _, _, _, root = site
    send(site)
    key, dbpath = (root / name for name in PRIVATE_FILES)
    if damage == 'missing-key':
        key.unlink()
    elif damage == 'invalid-key':
        key.write_bytes(b'invalid-file')
    else:
        with sqlite3.connect(dbpath) as db:
            db.execute('UPDATE recovery SET token=?', (b'invalid-record',))
    before = dbpath.read_bytes()
    assert send(site, 'recover').status_code == 503
    assert send(site).status_code == 503
    assert dbpath.read_bytes() == before
    if damage == 'missing-key':
        assert not key.exists()


def test_throttle_covers_same_owner_across_ips(site):
    _, client, form, _ = site
    for n in range(8):
        response = client.post(PREFIX + '/enroll', data={**form, 'password': 'wrong'}, environ_overrides={'REMOTE_ADDR': f'192.0.2.{n+1}'})
        assert response.status_code == 403
    assert send(site).status_code == 429


def test_backup_pair_restores_recovery_after_server_storage_loss(site, tmp_path):
    app, _, _, root = site
    original = send(site).json
    destination = tmp_path / 'private-backup'
    result = app.test_cli_runner().invoke(args=['backup-economy-recovery', str(destination)])
    assert result.exit_code == 0, result.output
    assert destination.stat().st_mode & 0o777 == 0o700
    assert not backup_recovery(tmp_path / 'unused', tmp_path / 'empty-backup')
    for name in PRIVATE_FILES:
        assert (destination / name).stat().st_mode & 0o777 == 0o600
        (root / name).unlink()
    assert send(site, 'recover').status_code == 503
    for name in PRIVATE_FILES:
        (root / name).write_bytes((destination / name).read_bytes())
    assert send(site, 'recover').json == original
    with pytest.raises(FileExistsError):
        backup_recovery(root, destination)


def test_invalid_identifier_and_payload_are_rejected(site):
    assert send(site, id='invalid').status_code == 400
    assert send(site, account='../another-account').status_code == 400
    assert send(site, password='x' * 5000).status_code == 413
