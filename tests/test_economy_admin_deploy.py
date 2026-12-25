"""The v26 installer is exercised on disposable hosting directories."""
import importlib.util
from contextlib import closing
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess

import pytest

ROOT = Path(__file__).resolve().parents[1]
BASE = '0fcf6914746defb60d717f93e2a9ab8592364649'
spec = importlib.util.spec_from_file_location('admin_recovery_deploy', ROOT / 'scripts/deploy_economy_admin_recovery.py')
D = importlib.util.module_from_spec(spec)
spec.loader.exec_module(D)


SOURCE = None


@pytest.fixture(autouse=True)
def pinned_v26_source(tmp_path, monkeypatch):
    release = tmp_path / 'v26-source'
    assets = release / 'static/prorab'
    assets.mkdir(parents=True)
    for name in D.RELEASE:
        (assets / name).write_bytes(subprocess.check_output(['git', 'show', '05485a0520d511a5b95f094c536a1808e355d0f4:static/prorab/' + name], cwd=ROOT))
    (release / D.MODULE).write_bytes(subprocess.check_output(['git', 'show', '05485a0520d511a5b95f094c536a1808e355d0f4:' + D.MODULE], cwd=ROOT))
    monkeypatch.setitem(globals(), 'SOURCE', release)


@pytest.fixture
def hosting(tmp_path, monkeypatch):
    prod = tmp_path / 'metalcarcase-production'
    web = tmp_path / 'www/metalcarcase.ru'
    for root in (prod, web):
        (root / 'static/prorab').mkdir(parents=True)
        for name in D.BASE:
            (root / 'static/prorab' / name).write_bytes(subprocess.check_output(['git', 'show', BASE + ':static/prorab/' + name], cwd=ROOT))
    (web / 'passenger_wsgi.py').write_text('# existing Passenger configuration')
    (web / 'static/unrelated.txt').write_text('keep public assets')
    (prod / 'instance/files').mkdir(parents=True)
    (prod / 'instance/files/upload.bin').write_bytes(b'keep uploads')
    (prod / 'instance/hosting.json').write_text(json.dumps({'SITE_URL': D.DOMAIN, 'DATA_DIR': str(prod / 'instance')}))
    with sqlite3.connect(prod / 'instance/site.sqlite3') as db:
        db.execute('CREATE TABLE kept (id INTEGER PRIMARY KEY, message TEXT)')
        db.execute('INSERT INTO kept(message) VALUES(?)', ('keep existing data',))
    (prod / 'app.py').write_text("from prorab_anchor import APP_PATHS as ANCHOR_APP_PATHS, register_anchor\nPRORAB_VERSION = '25'\nPUBLIC_SITE_MARKER = 'MK32 must survive'\ndef create_app():\n    register_anchor(app, limited)\n")
    (prod / 'requirements.txt').write_text('Flask==3.1.3\n# retain live dependencies\n')
    monkeypatch.setattr(D, 'verify_live', lambda: None)
    monkeypatch.setattr(D, 'validate_application', lambda *args: None)
    monkeypatch.setattr(D.time, 'sleep', lambda _: None)
    return prod, web


def snapshot(prod, web):
    return {p: p.read_bytes() for root in (prod, web) for p in root.rglob('*') if p.is_file() and p.name != 'restart.txt'}


def test_v26_deploy_backup_and_idempotence_keep_live_changes(hosting):
    prod, web = hosting
    before = snapshot(prod, web)
    assert D.deploy(SOURCE, prod, web) is None
    assert snapshot(prod, web) == before
    backup = D.deploy(SOURCE, prod, web, apply=True)
    assert backup.stat().st_mode & 0o777 == 0o700
    assert (prod / 'app.py').read_bytes() == D.patch_app(before[prod / 'app.py'])
    assert 'MK32 must survive' in (prod / 'app.py').read_text()
    assert '# retain live dependencies' in (prod / 'requirements.txt').read_text()
    assert (prod / D.MODULE).read_bytes() == (ROOT / D.MODULE).read_bytes()
    assert not list((prod / 'instance').glob('prorab-economy-recovery*'))
    records = json.loads((backup / 'restore-map.json').read_text())
    for record in records:
        if record['saved']:
            assert Path(record['saved']).read_bytes() == before[Path(record['target'])]
    for path, data in before.items():
        if path.name not in (*D.RELEASE, 'app.py', 'requirements.txt'):
            assert path.read_bytes() == data
    with sqlite3.connect(backup / 'site.sqlite3') as db:
        assert db.execute('SELECT message FROM kept').fetchone()[0] == 'keep existing data'
    assert D.deploy(SOURCE, prod, web, apply=True) is None


@pytest.mark.parametrize('modified', ['static/prorab/app.js', 'static/prorab/vault.js', 'app.py', 'prorab_economy_recovery.py'])
def test_unknown_version_is_refused_without_mutation(hosting, modified):
    prod, web = hosting
    (prod / modified).write_text('unexpected version')
    before = snapshot(prod, web)
    with pytest.raises(RuntimeError):
        D.deploy(SOURCE, prod, web, apply=True)
    assert snapshot(prod, web) == before
    assert not list(prod.parent.glob('economy-admin-recovery-*'))


@pytest.mark.parametrize('kind', ['live', 'write', 'isolated'])
def test_failed_checks_or_partial_install_restore_originals_and_remove_new_module(hosting, monkeypatch, kind):
    prod, web = hosting
    before = snapshot(prod, web)
    def failed(*args):
        raise RuntimeError('simulated failure')
    if kind == 'write':
        original, calls = D.replace, []
        def partial(*args):
            calls.append(args[0])
            if len(calls) == 4:
                failed()
            return original(*args)
        monkeypatch.setattr(D, 'replace', partial)
    else:
        monkeypatch.setattr(D, 'verify_live' if kind == 'live' else 'validate_application', failed)
    with pytest.raises(RuntimeError, match='simulated failure'):
        D.deploy(SOURCE, prod, web, apply=True)
    assert snapshot(prod, web) == before
    assert not (prod / D.MODULE).exists()


def test_dependency_failure_does_not_change_live_files(hosting, monkeypatch):
    prod, web = hosting
    before = snapshot(prod, web)
    monkeypatch.setattr(D.importlib.metadata, 'version', lambda _: 'unreviewed-version')
    with pytest.raises(RuntimeError, match='dependency'):
        D.deploy(SOURCE, prod, web, apply=True)
    assert snapshot(prod, web) == before


@pytest.mark.parametrize('package_kind', [None, 'regular', 'namespace'])
def test_isolated_application_validation_uses_disposable_database(tmp_path, package_kind):
    from app import create_app
    production = tmp_path / 'production'
    production.mkdir()
    for path in ROOT.glob('*.py'):
        shutil.copy2(path, production / path.name)
    shutil.copytree(ROOT / 'templates', production / 'templates')
    shutil.copytree(ROOT / 'content', production / 'content')
    (production / 'static').mkdir()
    app = create_app({'TESTING': True, 'SECRET_KEY': 'test-only-secret', 'DATA_DIR': str(production / 'instance')})
    database = Path(app.config['DATABASE'])
    updated = (ROOT / 'app.py').read_bytes()
    if package_kind:
        # Reproduce the deployed site's local package hook, nested relative import,
        # packaged assets and DATA_DIR writes. Nothing may fall back to live code/data.
        package = production / 'kontur'
        (package / 'static').mkdir(parents=True)
        if package_kind == 'regular':
            (package / '__init__.py').write_text('')
        (package / 'static/marker.txt').write_text('local package asset')
        (package / 'store.py').write_text('''from pathlib import Path
def initialize(app):
    assert Path(app.config['DATA_DIR']).resolve().parent == Path(__file__).resolve().parents[1]
    assert (Path(__file__).parent / 'static/marker.txt').read_text() == 'local package asset'
    target = Path(app.config['DATA_DIR']) / 'kontur'
    target.mkdir(exist_ok=True)
    (target / 'isolated-test-write.txt').write_text('temporary data only')
''')
        (package / 'flask_adapter.py').write_text('from .store import initialize\ndef register(app, csrf_token):\n    initialize(app)\n')
        private = production / 'instance/kontur'
        private.mkdir()
        (private / 'keep.txt').write_text('existing kontur data')
        hook = b'    from kontur.flask_adapter import register as register_kontur\n    register_kontur(app, csrf_token)\n\n'
        updated = updated.replace(b'    return app\n', hook + b'    return app\n')
        (production / 'app.py').write_bytes(updated)
    def database_contents():
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as connection:
            return '\n'.join(connection.iterdump())
    def durable_files():
        # A read-only WAL reader can create/update SQLite lock sidecars. Verify
        # persistent files AND logical DB contents, not those transient locks.
        return {p: data for p, data in snapshot(production, production).items()
                if not p.name.endswith(('.sqlite3-wal', '.sqlite3-shm'))}
    before_data = database_contents()
    before = durable_files()
    D.validate_application(ROOT, production, database, updated)
    assert durable_files() == before
    assert database_contents() == before_data
    assert not list(database.parent.glob('prorab-economy-recovery*'))
