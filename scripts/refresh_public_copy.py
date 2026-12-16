"""One-time December 2026 copy update for an existing database.

From the release root: python -m scripts.refresh_public_copy PATH_TO_DATABASE
Review the proposed changes, then repeat with --apply. Keep the database and
its automatically created backup outside the web root.
"""
import argparse
from contextlib import closing
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3

from content import HOME_INTRO, SERVICE_QUESTIONS

OLD_INTRO = ('Изготовление, монтаж и строительные работы. Возьмём на себя весь объект '
             'или отдельный этап по вашему проекту.')


def encode(data):
    return json.dumps(data, ensure_ascii=False)


def update(db):
    """Run within a transaction. Preserve owner changes and never publish a draft."""
    changed = []
    home = db.execute("SELECT draft, published FROM owner_sections WHERE key='home'").fetchone()
    if home:
        draft, published = map(json.loads, home)
        if published.get('intro') == OLD_INTRO:
            published['intro'] = HOME_INTRO
            draft_text = home[0]
            if draft.get('intro') == OLD_INTRO:
                draft['intro'] = HOME_INTRO
                draft_text = encode(draft)
            db.execute("""UPDATE owner_sections SET draft=?, published=?,
                          revision=revision+1, updated_at=CURRENT_TIMESTAMP WHERE key='home'""",
                       (draft_text, encode(published)))
            changed.append('/')

    for slug, (question, answer) in SERVICE_QUESTIONS.items():
        row = db.execute('SELECT content FROM service_pages WHERE slug=? AND published=1',
                         (slug,)).fetchone()
        if not row:
            continue
        data = json.loads(row[0])
        pairs = data.setdefault('faq', [])
        if any(q.strip().casefold() == question.casefold() for q, _ in pairs):
            continue
        if len(pairs) >= 12:
            raise ValueError(f'/{slug}: достигнут лимит вопросов. Проверьте раздел в редакторе.')
        pairs.append([question, answer])
        db.execute("""UPDATE service_pages SET content=?, revision=revision+1,
                      updated_at=CURRENT_TIMESTAMP WHERE slug=? AND published=1""",
                   (encode(data), slug))
        changed.append('/' + slug)
    return changed


def refresh(path, apply=False):
    uri = path.resolve(strict=True).as_uri()
    with closing(sqlite3.connect(uri + '?mode=rw', uri=True, timeout=10)) as db, db:
        db.execute('BEGIN IMMEDIATE' if apply else 'BEGIN')
        changes = update(db)
        if not apply or not changes:
            db.rollback()
            return changes, None
        # The second connection reads the pre-update snapshot while writes are locked.
        timestamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
        backup = path.with_name(f'{path.name}.before-copy-{timestamp}.bak')
        backup.touch(mode=0o600, exist_ok=False)
        with closing(sqlite3.connect(uri + '?mode=ro', uri=True)) as src, \
                closing(sqlite3.connect(backup)) as dst:
            src.backup(dst)
            if dst.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
                raise RuntimeError('Backup integrity check failed')
        return changes, backup


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('database', type=Path)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    pages, saved = refresh(args.database, args.apply)
    print('Applied' if args.apply else 'Preview', pages)
    if saved:
        print('Backup', saved.name)
