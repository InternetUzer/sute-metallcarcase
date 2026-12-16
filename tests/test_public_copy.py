import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from app import create_app
from content import HOME_INTRO, SERVICE_QUESTIONS
from scripts.refresh_public_copy import OLD_INTRO, refresh


class PublicCopyTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.app = create_app({'DATA_DIR': directory.name, 'TESTING': True,
                               'SITE_URL': 'https://metalcarcase.ru', 'SITE_INDEXABLE': True})
        self.path = Path(self.app.config['DATABASE'])
        self.client = self.app.test_client()

    def test_public_pages_and_forms(self):
        home = self.client.get('/').text
        self.assertIn(HOME_INTRO, home)
        self.assertIn('Ангары, склады и производственные здания', home)
        self.assertIn('Можно обратиться без чертежей.', home)
        self.assertIn('Что нужно для предварительного расчёта?', home)
        for slug in ('angary', 'sklady', *SERVICE_QUESTIONS):
            with self.subTest(slug=slug):
                response = self.client.get('/' + slug)
                self.assertEqual(response.status_code, 200)
                page = response.text
                self.assertEqual(page.count('Обсудить выезд'), 1)
                self.assertEqual(page.count('itemprop="areaServed"'), 6)
                self.assertIn('Ростове-на-Дону и Ростовской области.', page)
                service = slug if slug in SERVICE_QUESTIONS else 'building'
                url = '/request?services=' + service
                self.assertIn('href="' + url + '">Обсудить выезд', page)
                self.assertIn('value="' + service + '" checked', self.client.get(url).text)
                if service == 'building':
                    self.assertNotIn('Что нужно для предварительного расчёта?', page)
                    self.assertIn('Как описать ангар' if slug == 'angary' else 'Какие данные нужны для склада', page)
                else:
                    for part in SERVICE_QUESTIONS[slug]:
                        self.assertEqual(page.count(part), 1)

    def test_existing_site_and_draft(self):
        draft = json.dumps({'intro': 'Черновик', 'caption': 'Пока не публиковать'})
        public = json.dumps({'intro': OLD_INTRO, 'caption': 'Подпись владельца'})
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("INSERT INTO owner_sections(key,draft,published) VALUES('home',?,?)", (draft, public))
            db.execute("UPDATE service_pages SET content=? WHERE slug='betonnye-raboty'",
                       (json.dumps({'faq': [['Вопрос', 'Ответ']], 'intro': 'Наши работы'}),))
            db.execute("UPDATE service_pages SET published=0, content='{}' WHERE slug='krovelnye-raboty'")
        expected = ['/', '/betonnye-raboty']
        self.assertEqual(refresh(self.path), (expected, None))
        changed, backup = refresh(self.path, apply=True)
        self.assertEqual(changed, expected)
        with closing(sqlite3.connect(backup)) as db:
            self.assertEqual(db.execute("SELECT published FROM owner_sections WHERE key='home'").fetchone()[0], public)
        self.assertEqual(refresh(self.path, apply=True), ([], None))
        with closing(sqlite3.connect(self.path)) as db:
            row = db.execute("SELECT draft,published,revision FROM owner_sections WHERE key='home'").fetchone()
            self.assertEqual(row[0], draft)
            self.assertEqual(json.loads(row[1]), {'intro': HOME_INTRO, 'caption': 'Подпись владельца'})
            self.assertEqual(row[2], 1)
            data = json.loads(db.execute("SELECT content FROM service_pages WHERE slug='betonnye-raboty'").fetchone()[0])
            self.assertEqual(data['intro'], 'Наши работы')
            self.assertEqual(data['faq'], [['Вопрос', 'Ответ'], list(SERVICE_QUESTIONS['betonnye-raboty'])])
            self.assertEqual(db.execute("SELECT content FROM service_pages WHERE slug='krovelnye-raboty'").fetchone()[0], '{}')

    def test_over_limit_rolls_back(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("UPDATE service_pages SET content='{}' WHERE slug='montaj-konstruktsii'")
            db.execute("UPDATE service_pages SET content=? WHERE slug='krovelnye-raboty'",
                       (json.dumps({'faq': [['Q', 'A']] * 12}),))
        with self.assertRaises(ValueError):
            refresh(self.path, apply=True)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT content FROM service_pages WHERE slug='montaj-konstruktsii'").fetchone()[0], '{}')
