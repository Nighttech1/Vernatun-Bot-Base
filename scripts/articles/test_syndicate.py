import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from syndicate import BASE, prepare


class ExportTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name) / 'V-202612-ART-1401'
        self.folder.mkdir()
        sha = 'a' * 64
        draft = dict(id=self.folder.name, revision=1, title='Чай <script>', slug='tea',
                     description='Обзор', status='review', reviewedByEditor=True,
                     blocks=[dict(type='p', text='Первый'),
                             dict(type='image', file='media/1.jpg', sha256=sha, alt='&', rights='Клуб'),
                             dict(type='p', text='Второй')],
                     sources=[dict(title='Источник', url='https://example.org/study')])
        raw = json.dumps(draft).encode()
        (self.folder / 'article.json').write_bytes(raw)
        self.stamp = dict(id=self.folder.name, revision=1, hash=hashlib.sha256(raw).hexdigest())
        self.record('decision', action='approve')
        self.record('site', url=BASE + 'tea', images=[BASE + 'photo-' + sha + '.jpg'])
        self.record('telegram', url='https://t.me/mosarmclub/17', messageId=17)

    def record(self, key, **fields):
        (self.folder / f'{key}-1.json').write_text(json.dumps({**self.stamp, **fields}))

    def test_export(self):
        meta = prepare(self.folder)
        path = self.folder / meta['vc']['file']
        data = path.read_text()
        self.assertNotIn('<script>', data)
        self.assertLess(data.index('Первый'), data.index('<img '))
        self.assertLess(data.index('<img '), data.index('Второй'))
        self.assertIn(BASE + 'photo-', data)
        self.assertEqual(meta['dzen']['state'], 'rss_only')
        self.assertFalse((self.folder / 'dzen-1.json').exists())
        self.assertFalse((self.folder / 'vc-1.json').exists())
        inode = path.stat().st_ino
        self.assertEqual(prepare(self.folder), meta)
        self.assertEqual(path.stat().st_ino, inode)

    def test_modified_photo(self):
        self.record('site', url=BASE + 'tea', images=['https://example.org/substitution.jpg'])
        with self.assertRaises(ValueError):
            prepare(self.folder)

    def test_changed_article(self):
        article = self.folder / 'article.json'
        article.write_bytes(article.read_bytes() + b' ')
        with self.assertRaises(ValueError):
            prepare(self.folder)

    def test_unapproved(self):
        self.record('decision', action='changes')
        with self.assertRaises(ValueError):
            prepare(self.folder)

    def test_missing_receipt(self):
        (self.folder / 'telegram-1.json').unlink()
        with self.assertRaises(FileNotFoundError):
            prepare(self.folder)

    def test_mismatched_hash(self):
        self.record('telegram', messageId=17, url='https://t.me/mosarmclub/17', hash='a' * 64)
        with self.assertRaises(ValueError):
            prepare(self.folder)


if __name__ == '__main__':
    unittest.main()
