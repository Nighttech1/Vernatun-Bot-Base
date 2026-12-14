"""Prepare a portable article for vc.ru after release. No account or network access."""
import hashlib
import html
import json
import os
import re
import stat
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

BASE = 'https://vernatunspeakclub.com/articles/'


def check(ok):
    if not ok:
        raise ValueError('Invalid article or mismatched release evidence')


def read(file):
    with os.fdopen(os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as f:
        check(stat.S_ISREG(os.fstat(f.fileno()).st_mode))
        data = f.read(1024 * 1024 + 1)
        check(0 < len(data) <= 1024 * 1024)
        return data


def write(file, data):
    if file.exists() and read(file) == data:
        return
    with tempfile.NamedTemporaryFile(dir=file.parent, delete=False) as out:
        tmp = Path(out.name)
        try:
            out.write(data)
            out.flush()
            os.fchmod(out.fileno(), 0o640)
            os.fsync(out.fileno())
            os.replace(tmp, file)
        finally:
            tmp.unlink(missing_ok=True)


def escaped_link(value):
    url = urlsplit(value)
    check(url.scheme == 'https' and url.hostname and not url.username and not url.password)
    check('\\' not in value and not any(x.isspace() or ord(x) < 32 for x in value))
    return html.escape(value)


def render(article, site):
    e = html.escape
    title = e(article['title'])
    lines = [
        '<!doctype html><html lang="ru"><head><meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width,initial-scale=1">',
        '<meta name="referrer" content="no-referrer">',
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src https:; style-src \'unsafe-inline\'">',
        f'<title>{title}</title>',
        '<style>body{max-width:700px;margin:3rem auto;padding:0 5%;font:19px/1.55 Georgia,serif;color:#242229}'
        'h1,h2,h3{font-family:system-ui;line-height:1.18}figure{margin:2rem 0}img{width:100%;height:auto}'
        'figcaption{font-size:15px;color:#666}a{color:#9a3b0e}</style></head><body><article>',
        f'<h1>{title}</h1><p>{e(article["description"])}</p>',
    ]
    photos = site['images']
    check(isinstance(photos, list) and photos)
    count = 0
    for block in article['blocks']:
        kind = block['type']
        if kind in ('p', 'h2', 'h3'):
            lines.append(f'<{kind}>{e(block["text"])}</{kind}>')
            continue
        check(kind == 'image' and count < len(photos))
        src = block.get('file') or block['url']
        if src.startswith('media/'):
            digest = block['sha256']
            suffix = Path(src).suffix.lower()
            check(re.fullmatch('[0-9a-f]{64}', digest) and suffix in ('.png', '.jpg', '.jpeg', '.webp'))
            src = f'{BASE}photo-{digest}{suffix}'
        check(src == photos[count])
        lines.append(f'<figure><img src="{escaped_link(src)}" alt="{e(block["alt"])}">'
                     f'<figcaption>{e(block["rights"])}</figcaption></figure>')
        count += 1
    check(count == len(photos))
    lines.append('<h2>Источники</h2><ul>')
    for source in article['sources']:
        lines.append(f'<li><a href="{escaped_link(source["url"])}">{e(source["title"])}</a></li>')
    lines.append(f'</ul><p><a href="{escaped_link(site["url"])}">Оригинал статьи на сайте «Вернатуна»</a></p></article></body></html>')
    return '\n'.join(lines).encode()


def prepare(directory):
    directory = Path(directory)
    check(re.fullmatch(r'V-\d{6}-ART-\d+', directory.name))
    check(stat.S_ISDIR(directory.lstat().st_mode))
    raw = read(directory / 'article.json')
    article = json.loads(raw)
    digest = hashlib.sha256(raw).hexdigest()
    rev = article['revision']
    check(type(rev) is int and rev > 0 and directory.name == article['id'])
    check(article.get('reviewedByEditor') is True and article['status'] in ('review', 'approved'))
    check(re.fullmatch('[a-z0-9]+(?:-[a-z0-9]+)*', article['slug']))

    def receipt(kind):
        item = json.loads(read(directory / f'{kind}-{rev}.json'))
        check(item['id'] == directory.name and item['revision'] == rev and item['hash'] == digest)
        return item

    check(receipt('decision')['action'] == 'approve')
    site = receipt('site')
    check(site['url'].rstrip('/') == BASE + article['slug'])
    telegram = receipt('telegram')
    check(type(telegram['messageId']) is int and telegram['messageId'] > 0)
    check(telegram['url'] == 'https://t.me/mosarmclub/' + str(telegram['messageId']))
    data = render(article, site)
    package = f'vc-{rev}.html'
    metadata = {
        'id': directory.name, 'revision': rev, 'hash': digest,
        'vc': {'state': 'ready_for_import', 'file': package, 'sha256': hashlib.sha256(data).hexdigest()},
        'dzen': {'state': 'rss_only', 'feed': BASE + 'rss.xml'},
    }
    check(read(directory / 'article.json') == raw)
    write(directory / package, data)
    write(directory / f'syndication-{rev}.json', json.dumps(metadata, sort_keys=True).encode())
    return metadata


if __name__ == '__main__':
    try:
        prepare(sys.argv[1])
    except FileNotFoundError:
        print('Waiting for the current review, site or Telegram receipt.')
    except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError):
        sys.exit('Blocked export: invalid article, media, release receipt or storage.')
