"""Exercise cursor deployment/rollback on disposable hosting directories."""
import importlib.util
import json
from pathlib import Path
import sqlite3
import subprocess

import pytest

ROOT = Path(__file__).resolve().parents[1]
BASE = '40697b3cb8d66b0761da30ada4d84be4442f4fdc'
spec = importlib.util.spec_from_file_location('cursor_deploy', ROOT / 'scripts/deploy_prorab_cursor.py')
D = importlib.util.module_from_spec(spec)
spec.loader.exec_module(D)


@pytest.fixture(params=[27, 28])
def hosting(tmp_path, monkeypatch, request):
    version = request.param
    base = BASE if version == 27 else 'ed4834dda3e536628bd1600ee689567d3dbb89e0'
    prod, web = tmp_path / 'production', tmp_path / 'webroot'
    for root in (prod, web):
        (root / 'static/prorab').mkdir(parents=True)
        (root / 'static/prorab/app.js').write_bytes(b'existing economy and application remain unchanged')
    (prod / 'templates').mkdir()
    (prod / 'templates/prorab.html').write_bytes(subprocess.check_output(['git', 'show', base + ':templates/prorab.html'], cwd=ROOT))
    if version == 28:
        for root in (prod, web):
            for name in ('cursor.js', 'cursor.css'):
                (root / 'static/prorab' / name).write_bytes(subprocess.check_output(['git', 'show', base + ':static/prorab/' + name], cwd=ROOT))
    (prod / 'instance').mkdir()
    (prod / 'instance/hosting.json').write_text(json.dumps({'SITE_URL': D.DOMAIN}))
    with sqlite3.connect(prod / 'instance/site.sqlite3') as db:
        db.execute('CREATE TABLE kept (value TEXT)')
        db.execute('INSERT INTO kept VALUES(?)', ('existing production data',))
    (web / 'passenger_wsgi.py').write_text('# existing passenger')
    (prod / 'app.py').write_text(f"PRORAB_VERSION = '{version}'\nPUBLIC_SITE_MARKER = 'keep MK32 and Kontur'\n")
    monkeypatch.setattr(D, 'verify_live', lambda: None)
    monkeypatch.setattr(D.time, 'sleep', lambda _: None)
    return prod, web


def snapshot(prod, web):
    return {p: p.read_bytes() for root in (prod, web) for p in root.rglob('*') if p.is_file() and p.name != 'restart.txt'}


def test_cursor_deploy_is_scoped_backed_up_and_repeatable(hosting):
    prod, web = hosting
    before = snapshot(prod, web)
    assert D.deploy(ROOT, prod, web) is None
    assert snapshot(prod, web) == before
    backup = D.deploy(ROOT, prod, web, apply=True)
    assert backup.stat().st_mode & 0o777 == 0o700
    for path, digest in D.RELEASE.items():
        assert D.digest((prod / path).read_bytes()) == digest
        if path.startswith('static/'):
            assert (prod / path).read_bytes() == (web / path).read_bytes()
    assert (prod / 'app.py').read_text() == "PRORAB_VERSION = '29'\nPUBLIC_SITE_MARKER = 'keep MK32 and Kontur'\n"
    for p, contents in before.items():
        if p.name not in ('app.py', 'prorab.html', 'cursor.js', 'cursor.css'):
            assert p.read_bytes() == contents
    assert (backup / 'site.sqlite3').is_file()
    assert any(r['saved'] is None for r in json.loads((backup / 'restore-map.json').read_text()))
    assert D.deploy(ROOT, prod, web, apply=True) is None


@pytest.mark.parametrize('modified', ['templates/prorab.html', 'static/prorab/cursor.js', 'app.py'])
def test_unknown_version_is_refused_without_changes(hosting, modified):
    prod, web = hosting
    (prod / modified).write_text('unexpected version')
    before = snapshot(prod, web)
    with pytest.raises(RuntimeError):
        D.deploy(ROOT, prod, web, apply=True)
    assert snapshot(prod, web) == before


@pytest.mark.parametrize('failure', ['write', 'live'])
def test_failed_install_restores_template_version_and_removes_new_assets(hosting, monkeypatch, failure):
    prod, web = hosting
    before = snapshot(prod, web)
    if failure == 'write':
        real_replace = D.replace
        def fail(path, content, mode):
            if path.name == 'app.py' and b"VERSION = '29'" in content:
                raise OSError('simulated write error')
            real_replace(path, content, mode)
        monkeypatch.setattr(D, 'replace', fail)
    else:
        def fail():
            raise RuntimeError('simulated live check failure')
        monkeypatch.setattr(D, 'verify_live', fail)
    with pytest.raises((RuntimeError, OSError)):
        D.deploy(ROOT, prod, web, apply=True)
    assert snapshot(prod, web) == before
    assert not (web / 'static/prorab/cursor-cat.js').exists()
