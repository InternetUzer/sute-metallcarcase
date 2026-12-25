"""Run the scoped installer against disposable hosting directories, never a live server."""
import importlib.util
import json
from pathlib import Path
import sqlite3
import subprocess

import pytest

ROOT = Path(__file__).resolve().parents[1]
BASE = '3ddb097aa310364703da821152c6086483ffc5c7'
spec = importlib.util.spec_from_file_location('recovery_deploy', ROOT / 'scripts/deploy_economy_recovery.py')
D = importlib.util.module_from_spec(spec)
spec.loader.exec_module(D)


SOURCE = None


@pytest.fixture(autouse=True)
def pinned_v25_source(tmp_path, monkeypatch):
    release = tmp_path / 'v25-source'
    assets = release / 'static/prorab'
    assets.mkdir(parents=True)
    for name in D.RELEASE:
        (assets / name).write_bytes(subprocess.check_output(['git', 'show', '0fcf6914746defb60d717f93e2a9ab8592364649:static/prorab/' + name], cwd=ROOT))
    monkeypatch.setitem(globals(), 'SOURCE', release)


@pytest.fixture
def hosting(tmp_path, monkeypatch):
    prod = tmp_path / 'metalcarcase-production'
    web = tmp_path / 'www/metalcarcase.ru'
    for root in (prod, web):
        (root / 'static/prorab').mkdir(parents=True)
        for name in [*D.BASE, 'vault.js']:
            (root / 'static/prorab' / name).write_bytes(subprocess.check_output(['git', 'show', BASE + ':static/prorab/' + name], cwd=ROOT))
    (web / 'passenger_wsgi.py').write_text('# existing Passenger configuration')
    (web / 'static/unrelated.txt').write_text('keep public assets')
    (prod / 'instance/files').mkdir(parents=True)
    (prod / 'instance/files/upload.bin').write_bytes(b'keep uploads')
    (prod / 'instance/hosting.json').write_text(json.dumps({'SITE_URL': D.DOMAIN, 'DATA_DIR': str(prod / 'instance')}))
    with sqlite3.connect(prod / 'instance/site.sqlite3') as db:
        db.execute('CREATE TABLE kept (id INTEGER PRIMARY KEY, message TEXT)')
        db.execute('INSERT INTO kept(message) VALUES(?)', ('keep existing data',))
    # Production contains later public-site changes that must survive this update.
    (prod / 'app.py').write_text("PRORAB_VERSION = '24'\nPUBLIC_SITE_MARKER = 'MK32 must survive'\n")
    monkeypatch.setattr(D, 'verify_live', lambda: None)
    monkeypatch.setattr(D.time, 'sleep', lambda _: None)
    return prod, web


def snapshot(prod, web):
    return {p: p.read_bytes() for root in (prod, web) for p in root.rglob('*') if p.is_file() and p.name != 'restart.txt'}


def test_scoped_deploy_backup_and_idempotence_keep_public_changes_and_data(hosting):
    prod, web = hosting
    before = snapshot(prod, web)
    assert D.deploy(SOURCE, prod, web) is None
    assert snapshot(prod, web) == before
    backup = D.deploy(SOURCE, prod, web, apply=True)
    assert backup.stat().st_mode & 0o777 == 0o700
    assert (prod / 'app.py').read_text() == "PRORAB_VERSION = '25'\nPUBLIC_SITE_MARKER = 'MK32 must survive'\n"
    for root in (prod, web):
        for name, sha in D.RELEASE.items():
            assert D.digest((root / 'static/prorab' / name).read_bytes()) == sha
    records = json.loads((backup / 'restore-map.json').read_text())
    for record in records:
        assert Path(record['saved']).read_bytes() == before[Path(record['target'])]
    for path, data in before.items():
        if path.name not in ('app.py', 'app.js', 'economy-store.js'):
            assert path.read_bytes() == data
    with sqlite3.connect(backup / 'site.sqlite3') as db:
        assert db.execute('SELECT message FROM kept').fetchone()[0] == 'keep existing data'
    assert (web / 'tmp/restart.txt').exists()
    assert D.deploy(SOURCE, prod, web, apply=True) is None


@pytest.mark.parametrize('modified', ['static/prorab/app.js', 'static/prorab/vault.js', 'app.py'])
def test_unknown_version_is_refused_before_any_mutation(hosting, modified):
    prod, web = hosting
    (prod / modified).write_text('Unexpected deployment')
    before = snapshot(prod, web)
    with pytest.raises(RuntimeError):
        D.deploy(SOURCE, prod, web, apply=True)
    assert snapshot(prod, web) == before
    assert not list(prod.parent.glob('economy-recovery-*'))


def test_live_check_failure_rolls_back_every_modified_file(hosting, monkeypatch):
    prod, web = hosting
    before = snapshot(prod, web)
    def failed():
        raise RuntimeError('live check unavailable')
    monkeypatch.setattr(D, 'verify_live', failed)
    with pytest.raises(RuntimeError, match='live check unavailable'):
        D.deploy(SOURCE, prod, web, apply=True)
    assert snapshot(prod, web) == before
    assert (web / 'tmp/restart.txt').exists()


def test_partial_file_write_failure_rolls_back(hosting, monkeypatch):
    prod, web = hosting
    before = snapshot(prod, web)
    real_replace = D.replace
    calls = 0
    def failed(path, data, mode):
        nonlocal calls
        calls += 1
        if calls == 3:
            raise OSError('simulated disk full')
        return real_replace(path, data, mode)
    monkeypatch.setattr(D, 'replace', failed)
    with pytest.raises(OSError, match='disk full'):
        D.deploy(SOURCE, prod, web, apply=True)
    assert snapshot(prod, web) == before


def test_symlink_to_other_target_is_refused(hosting, tmp_path):
    prod, web = hosting
    path = web / 'static/prorab/app.js'
    other = tmp_path / 'other-app.js'
    other.write_bytes(path.read_bytes())
    path.unlink()
    path.symlink_to(other)
    before = other.read_bytes()
    with pytest.raises(RuntimeError, match='Symbolic link'):
        D.deploy(SOURCE, prod, web, apply=True)
    assert other.read_bytes() == before
