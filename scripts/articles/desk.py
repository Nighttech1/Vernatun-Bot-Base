"""Shared article contract. Only the bot service owns article/decision storage."""
import csv, hashlib, io, json, os, re, subprocess, tempfile, time
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

ROOT = Path('/var/lib/vernatun-articles')
JOBS = Path('/var/lib/vernatun-article-jobs')
TAGS = ['Жизнь диаспоры','Технологии','Армянский язык','Путешествия по Армении','Культура и традиции','Образование','Афиша','Бытовые лайфхаки']
ID = re.compile(r'V-(\d{6})-ART-(\d{2})0([1-8])')
SHEET = 'https://docs.google.com/spreadsheets/d/1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls/export?format=csv&gid=1168447911'
def sha(b): return hashlib.sha256(b).hexdigest()
def today(): return datetime.now(ZoneInfo('Europe/Moscow')).date()
def require(cond, msg='invalid'):
    if not cond: raise ValueError(msg)
def atomic(path, data):
    if not isinstance(data,bytes): data=json.dumps(data,ensure_ascii=False,indent=2).encode()
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
        f.write(data)
        os.fchmod(f.fileno(),0o640)
    os.replace(f.name,path)
def read(path):
    if not path.exists(): return {}
    require(not path.is_symlink() and path.is_file() and path.stat().st_size < 300000)
    return json.loads(path.read_bytes())
def dirs(root=ROOT):
    return sorted(d for d in root.iterdir() if ID.fullmatch(d.name) and not d.is_symlink() and d.is_dir())
def topics(data,now):
    rows=csv.reader(io.StringIO(data))
    head=next(rows)
    require(head[0]=='ID' and head[6]=='Тема статьи')
    seen=set()
    for row in rows:
        if len(row)<22: continue
        m=ID.fullmatch(row[0])
        if not m or row[13] not in ('В очереди','Готовится'): continue
        try:
            day=datetime.strptime(m[1]+m[2],'%Y%m%d').date()
            if not now-timedelta(days=6)<=day<=now or day.weekday() not in (0,3): continue
            require(row[4]==TAGS[int(m[3])-1] and row[0] not in seen)
            require(10<=len(row[6])<=200 and len(row[8])<1800 and len(row[21])<1500)
            urls=list(dict.fromkeys(row[10].split()))
            require(2<=len(urls)<=5)
            sources=[]
            for url in urls:
                u=urlsplit(url)
                require(u.scheme=='https' and u.hostname and not u.username and not u.port and len(url)<1200)
                sources.append(dict(title=u.hostname,url=url))
            seen.add(row[0])
            yield dict(id=row[0],tag=row[4],title=row[6],description=row[8],reason=row[21].partition('\n')[0],
                question=row[21].splitlines()[-1],sources=sources,status='planned',date=day.isoformat())
        except (ValueError,IndexError): continue
def requested(d):
    a=read(d/'article.json')
    if not a: return 1,{},''
    rev=a['revision']
    vote=read(d/f'decision-{rev}.json')
    if vote.get('action')=='changes' and vote.get('id')==d.name and vote.get('revision')==rev and vote.get('hash')==sha((d/'article.json').read_bytes()) and vote.get('comment','').strip():
        return rev+1,a,vote['comment'][:4000]
    return None
def validate(a,meta,rev):
    require(a['id']==meta['id'] and a['revision']==rev and a['tag']==meta['tag'])
    require(a['status']=='review' and a['reviewedByEditor'] is True)
    require(re.fullmatch('[a-z0-9]+(?:-[a-z0-9]+)*',a['slug']) and len(a['slug'])<130)
    require(8<=len(a['title'])<=180 and 25<=len(a['description'])<=420)
    require([s['url'] for s in a['sources']]==[s['url'] for s in meta['sources']])
    blocks=a['blocks']
    require(8<=len(blocks)<=40 and blocks[0]['type']=='p' and blocks[-1]['type']=='p')
    photos=[]
    for i,b in enumerate(blocks):
        if b['type']=='image':
            require(blocks[i-1]['type']=='p' and b['alt'].strip() and b['rights'].strip())
            require(re.fullmatch(r'media/v'+str(rev)+r'-[0-9a-f]{64}\.(jpg|png)',b['file']) and b['file']==b['url'])
            require(b['sha256'] in b['file'])
            photos.append(b)
        else: require(b['type'] in ('p','h2') and 2<=len(b['text'].strip())<=1000)
    require(2<=len(photos)<=4 and len({b['file'] for b in photos})==len(photos))
    require(1100<=sum(len(b.get('text','')) for b in blocks)<=14500)
    return photos
def import_ready(d,jobs=JOBS):
    job=requested(d)
    if not job: return
    rev=job[0]
    src=jobs/(d.name+'-'+str(rev))
    if not src.is_dir() or src.is_symlink() or not (src/'ready.json').is_file(): return
    a=read(src/'ready.json')
    images=validate(a,read(d/'meta.json'),rev)
    (d/'media').mkdir(mode=0o750,exist_ok=True)
    for b in images:
        f=src/Path(b['file']).name
        require(not f.is_symlink() and f.is_file() and 5000<f.stat().st_size<9900000)
        data=f.read_bytes()
        require(sha(data)==b['sha256'] and data.startswith((b'\xff\xd8\xff',b'\x89PNG\r\n\x1a\n')))
        atomic(d/b['file'],data)
    if requested(d)!=job: return
    if rev>1: atomic(d/f'article-{rev-1}.json',(d/'article.json').read_bytes())
    atomic(d/'article.json',a)
    print('REVIEW_READY',d.name,rev)
def collect():
    pulse=ROOT/'.sheet-checked'
    if not pulse.exists() or time.time()-pulse.stat().st_mtime>900:
        try:
            data=subprocess.check_output(['curl','-4fsSL','--proto','=https','--max-time','25','--max-filesize','6000000',SHEET+'&t='+str(int(time.time()//900))])
            items=list(topics(data.decode('utf-8-sig'),today()))
            for meta in items:
                d=ROOT/meta['id']
                d.mkdir(mode=0o750,exist_ok=True)
                if not (d/'meta.json').exists(): atomic(d/'meta.json',meta)
            atomic(pulse,{'imported':len(items)})
            print('SHEET_OK',len(items))
        except Exception as e: print('SHEET_FAILED',type(e).__name__)
    for d in dirs():
        try:
            import_ready(d)
            a=read(d/'article.json')
            if not a: continue
            rev=a['revision']
            if (d/f'telegram-{rev}.json').exists() and (d/f'site-{rev}.json').exists() and not (d/f'syndication-{rev}.json').exists():
                subprocess.run(['python3',str(Path(__file__).with_name('syndicate.py')),str(d)],timeout=15,check=True)
        except Exception as e: print('ARTICLE_ERROR',d.name,type(e).__name__)
if __name__=='__main__':
    os.umask(0o027)
    collect()
