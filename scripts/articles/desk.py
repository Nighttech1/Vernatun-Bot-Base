"""Shared article contract. Only the bot service owns article/decision storage."""
import contextvars, stat, unicodedata, csv, hashlib, io, json, os, re, subprocess, tempfile, time
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit, unquote
from zoneinfo import ZoneInfo

ROOT = Path('/var/lib/vernatun-articles')
JOBS = Path('/var/lib/vernatun-article-jobs')
TAGS = ['Жизнь диаспоры','Технологии','Армянский язык','Путешествия по Армении','Культура и традиции','Образование','Афиша','Бытовые лайфхаки']
ID = re.compile(r'V-(\d{6})-ART-(\d{2})0([1-8])')
MEETING_ID = re.compile(r'V-(\d{6})-ART-(\d{6})')
HEADING = '7 вопросов для обсуждения'
def sha(b): return hashlib.sha256(b).hexdigest()
def today(): return datetime.now(ZoneInfo('Europe/Moscow')).date()
def require(cond, msg='invalid'):
    if not cond: raise ValueError(msg)
def atomic(path, data):
    if not isinstance(data,bytes): data=json.dumps(data,ensure_ascii=False,indent=2).encode()
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
        f.write(data)
        if ROOT in path.parents and os.fstat(f.fileno()).st_gid!=ROOT.stat().st_gid:
            os.fchown(f.fileno(),-1,ROOT.stat().st_gid)
        os.fchmod(f.fileno(),0o640)
    os.replace(f.name,path)
def read(path):
    if not path.exists(): return {}
    require(not path.is_symlink() and path.is_file() and path.stat().st_size < 300000)
    return json.loads(path.read_bytes())
def dirs(root=ROOT):
    return sorted(d for d in root.iterdir() if (ID.fullmatch(d.name) or MEETING_ID.fullmatch(d.name)) and not d.is_symlink() and d.is_dir())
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
WORDS_PER_MINUTE = 180
MAX_WORDS = 4 * WORDS_PER_MINUTE

def word_count(article):
    # Match articleRich.ts. Count displayed text, including Armenian, credits and the seven questions.
    parts=[article['title'],'Источники']
    blocks=article['blocks']
    if not blocks or blocks[0].get('text')!=article['description']: parts.append(article['description'])
    parts.extend(s['title'] for s in article['sources'])
    for b in blocks:
        if b['type']=='image' and 'caption' in b: parts.append(b['caption'] or b['alt'])
        else: parts.extend([b.get('alt',''),b.get('rights','')] if b['type']=='image' else [b['text']])
    return len(re.findall(r'[^\W_]+',' '.join(parts)))

def shorten(count):
    return f'Сейчас {count} слов. Сократи до 550–630 слов целиком. Сохрани смысл, пять слов и семь пар вопросов.'

IMAGE_ONLY='[illustrations-only] '
def image_feedback(comment):
    return comment.startswith(IMAGE_ONLY) or bool(re.search(r'(?iu)иллюстр|картин|изображ|фот[ок]|сним[ок]|кадр|портрет|визуал|подпис[ьи]|афиш|пейзаж|рисунк|рисунок',comment))

def image_only(comment):
    if comment.startswith(IMAGE_ONLY): return True
    if not image_feedback(comment): return False
    # Removing photo credits is a presentation change, not an edit to sources.
    comment=re.sub(r'(?iu)\bссылк\w*\s+(?:на|к)\s+(?:(?:отдельн|сам|эти|все|кажд)\w*\s+){0,3}(?:картин|изображ|фото|иллюстр|сним|кадр)\w*','',comment)
    # A compliment about the text does not request a rewrite.
    return not bool(re.search(r'(?iu)(?:исправ|замени|добав|перепиш|сократ|поменя|измени|убери|обнов|поправ|передела)\w*\s+(?:ещ[её]\s+|также\s+|сам\w*\s+)?(?:текст|заголов|названи|абзац|начало|вступлен|лид\b|финал|вопрос|слов[ао]|перевод|формулировк|источник|ссылк)|(?:текст|абзац|вопрос|заголовок)\s+(?:нужно\s+)?(?:исправ|поменя|измени|сократ|перепиш)|(?:ошибк|опечатк)\w*\s+в\s+(?:стать|текст|вопрос|блок)',comment))

def text_payload(a):
    return [a[k] for k in ('title','description','tag','slug','sources')]+[[b for b in a['blocks'] if b['type']!='image']]

def media_keys(a):
    return {v for b in a.get('blocks',[]) if b['type']=='image'
            for v in (b.get('sha256'),b.get('origin',{}).get('source')) if v}

def fresh_number(d,base,vote,digest):
    n=1 if vote.get('scope')=='fresh' else 0
    while True:
        record=read(d/f'article-fresh-{base}-{n+1}.json')
        if not record: return n
        require(record.get('action')=='changes' and record.get('scope')=='fresh' and
                record.get('id')==d.name and record.get('revision')==base and record.get('hash')==digest,'invalid_restart')
        n+=1

def generation(job):
    return (job[3] or 0) if len(job)>3 else 0

def job_dir(jobs,d,rev,n):
    return jobs/(f'{d.name}-{rev}'+(f'-fresh-{n}' if n else ''))

# The clock is tied to an immutable bot receipt, not a service invocation.
WINDOW=600
expires=contextvars.ContextVar('article_expires',default=None)
class WindowClosed(Exception): pass

def allowance(limit):
    end=expires.get()
    if end is None: return limit
    seconds=end-time.monotonic()
    if seconds<0.05: raise WindowClosed()
    return min(limit,seconds)

def window(d,rev,n):
    base=rev-1
    vote=read(d/f'decision-{base}.json') if base else {}
    marker=d/('article-request.json' if not vote else f'decision-{base}.json')
    if n and not (n==1 and vote.get('scope')=='fresh'):
        marker=d/f'article-fresh-{base}-{n}.json'
    cycle=0
    suffix=f'-fresh-{n}' if n else ''
    while True:
        f=d/f'article-retry-{rev}-{cycle}{suffix}.json'
        retry=read(f)
        if (retry.get('id'),retry.get('revision'),retry.get('cycle'),retry.get('generation',n))!=(d.name,rev,cycle,n): break
        cycle+=1
        marker=f
    stamp=read(marker).get('at')
    if isinstance(stamp,str):
        stamp=datetime.fromisoformat(stamp.replace('Z','+00:00')).timestamp()*1000
    start=stamp/1000 if isinstance(stamp,(int,float)) and stamp>0 else marker.stat().st_mtime if marker.is_file() else None
    return cycle,start

def overdue(d,job):
    _,start=window(d,job[0],generation(job))
    return start is not None and time.time()>=start+WINDOW

def check_new_copy(a,previous):
    if not previous: return
    def paragraphs(article):
        blocks=article['blocks']
        if article.get('format')==FORMAT: blocks=blocks[:-21]
        return re.findall(r'\w+', ' '.join(b['text'] for b in blocks if b['type']=='p').casefold())
    # Ignore punctuation, headings, photos and lesson changes when comparing stories.
    old,new=paragraphs(previous),paragraphs(a)
    def phrases(words): return set(zip(*(words[i:] for i in range(5))))
    before,after=phrases(old),phrases(new)
    require(old!=new and (not after or len(before & after)<0.8*len(after)),'repeated_copy')

GENRES=('feature','info','guide','list','case')

def job_genre(job):
    return job[6] if len(job)>6 else None

def requested(d):
    job=pending_job(d)
    if not job: return None
    base=job[0]-1
    n=generation(job)
    if n:
        vote=read(d/f'decision-{base}.json')
        record=vote if n==1 and vote.get('scope')=='fresh' else read(d/f'article-fresh-{base}-{n}.json')
    else:
        record=job[1] if base else read(d/'article-request.json')
    genre=record.get('genre')
    if genre is None: return job  # legacy jobs keep their exact cache contract
    require(genre in GENRES,'invalid_genre')
    return (*job,*([None]*(6-len(job))),genre)

def pending_job(d):
    a=read(d/'article.json')
    request=read(d/'article-request.json')
    launched=(request.get('id')==d.name and request.get('format')==FORMAT and
              (request.get('mode')=='manual' or (request.get('mode')=='auto' and 0<request.get('due',0)<=time.time()*1000)))
    if not a:
        if MEETING_ID.fullmatch(d.name) and not launched: return None
        if launched:
            n=fresh_number(d,0,{},'')
            if n: return 1,{},'',n
        return 1,{},''
    rev=a['revision']
    vote=read(d/f'decision-{rev}.json')
    if (vote.get('action')=='changes' and vote.get('id')==d.name and vote.get('revision')==rev
        and vote.get('hash')==sha((d/'article.json').read_bytes())):
        if any((d/f'{key}-{rev}.json').exists() for key in ('site','telegram','telegram-sending')): return None
        n=fresh_number(d,rev,vote,vote['hash'])
        if n: return rev+1,a,'',n
        if a.get('ownerChoice') and vote.get('scope')=='editor':
            notes=d/f'notes-{rev}.json'
            require(not notes.is_symlink() and notes.stat().st_size<=40000 and sha(notes.read_bytes())==a['notesHash'])
            return rev+1,a,'',0,'editor',read(notes)
        if a.get('ownerChoice') and vote.get('scope')=='owner' and vote.get('comment','').strip():
            return rev+1,a,vote['comment'][:4000],0,'owner'
        if vote.get('comment','').strip():
            return rev+1,a,(IMAGE_ONLY if vote.get('scope')=='images' else '')+vote['comment'][:4000]
    if a.get('ownerChoice'): return None
    if (not vote and MEETING_ID.fullmatch(d.name) and a.get('status')=='review'
        and not any((d/f'{key}-{rev}.json').exists() for key in ('site','telegram','telegram-sending'))):
        # Honor a pending image-only correction even if the preceding service
        # delivered a rewritten draft while this release was being installed.
        if launched and a.get('format')==FORMAT and not a.get('illustrationsChecked') and rev>1:
            prior=read(d/f'decision-{rev-1}.json')
            archive=d/f'article-{rev-1}.json'
            if prior.get('action')=='changes' and prior.get('id')==d.name and prior.get('revision')==rev-1 and image_only(prior.get('comment','')):
                source=read(archive)
                if source.get('format')==FORMAT and sha(archive.read_bytes())==prior.get('hash'):
                    return rev+1,source,IMAGE_ONLY+prior['comment'][:4000]
        if launched and a.get('format')!=FORMAT:
            return rev+1,a,'Сохрани тему и удачные места текста, обнови иллюстрации и языковые блоки.'
        if word_count(a)>MAX_WORDS: return rev+1,a,shorten(word_count(a))
        if launched and a.get('topicChecked') is not True and upcoming(read(d/'meta.json')):
            return rev+1,a,'Напиши заново по текущему пояснению встречи. Выбери новый армянский пример, который лучше всего раскрывает смысл темы.'
    return None
def upcoming(meta):
    match=MEETING_ID.fullmatch(meta.get('id',''))
    if not match or meta.get('kind')!='meeting' or not meta.get('title','').strip(): return False
    start=datetime.strptime(match[1]+match[2],'%Y%m%d%H%M').replace(tzinfo=ZoneInfo('Europe/Moscow')).timestamp()
    return meta.get('start')==int(start*1000) and time.time()<start and bool(meta.get('publishedAt'))

# The author reads the same row again on every revision. E is the payment/venue footer.
AGENDA='https://docs.google.com/spreadsheets/d/1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls/'
def focus_from_csv(data,meta):
    rows=csv.reader(io.StringIO(data, newline=''),strict=True)
    header=next(rows,[])
    require(len(header)>=7 and [header[i] for i in (0,1,3,6)]==['Дата','Время','Тема','Примечание к вопросам'],'agenda_schema')
    start=datetime.fromtimestamp(meta['start']/1000,ZoneInfo('Europe/Moscow'))
    normalize=lambda s: ' '.join(unicodedata.normalize('NFC',s).casefold().split())
    hits=[]
    for row in rows:
        if len(row)<4 or normalize(row[3])!=normalize(meta['title']): continue
        for form in ('%d.%m.%y','%d.%m.%Y','%Y-%m-%d'):
            try:
                date=datetime.strptime(row[0].strip(),form).date()
                break
            except ValueError: pass
        else: continue
        clock=re.fullmatch(r'(\d{1,2})[:-](\d\d)(?::00)?',row[1].strip())
        if date!=start.date() or not clock or tuple(map(int,clock.groups()))!=(start.hour,start.minute): continue
        require(len(row)>=7,'agenda_missing_column')
        hits.append(row[6].strip())
    require(len(hits)==1 and len(hits[0])<=4000,'agenda_ambiguous')
    return hits[0]

def focus_signature(meta,note):
    return sha(json.dumps(['meeting-focus-v1',meta['id'],meta['title'],note],ensure_ascii=False).encode())

def live_focus(meta):
    for endpoint in ('export?format=csv&gid=0&range=A2:G1999','gviz/tq?tqx=out:csv&gid=0&range=A2:G1999&headers=1'):
        try:
            timeout=allowance(18)
            raw=subprocess.check_output(['curl','-4fsSL','--proto','=https','--proto-redir','=https','--max-time',str(timeout),
                '--max-filesize','6000000','-H','Cache-Control: no-cache',AGENDA+endpoint],stderr=subprocess.DEVNULL,timeout=timeout)
            data=raw.decode('utf-8-sig')
        except (UnicodeError,subprocess.SubprocessError): continue
        if not data.lstrip().startswith('<'):
            try: return focus_from_csv(data,meta)
            except csv.Error as e: raise ValueError('agenda_invalid') from e
    raise ValueError('agenda_unavailable')

# Only a culinary topic can relax the default. A toast, a table or a passing reference
# to a drink in the host notes does not turn a social topic into a food feature.
CUISINE=r'(?:ед[аые]|едой|еду(?=\s+(?:национальную|на\s+стол))|пищ[ауые]|блюд\w*|кухн\w*|застоль\w*|кулинар\w*|гастроном\w*|угощени\w*|рецепт(?:ы|ов|а|ом|у|е)?|долм[аыуеой]+|толм[аыуеой]+|лаваш\w*|шашлык\w*|хоровац\w*|хлеб\w*|выпечк\w*|кофе\w*|чай|чая|чаем|напитк\w*|вино|винодел\w*|обед[ауые]?|ужин[ауые]?|завтрак\w*|сладост\w*|десерт\w*|пирог\w*|ресторан\w*|кафе|food|cuisine|recipe[s]?|խոհանոց\w*|ուտելիք\w*)'
CULINARY=re.compile(r'\b'+CUISINE+r'\b',re.I)
FOOD_SCENE=re.compile(r'\b(?:'+CUISINE+r'|угоща\w*|трапез\w*|накрыт\w* стол\w*|чайник\w*|сыр[ауы]?|тарелк\w*|бокал\w*|чашк\w*|кофейн\w*|выпить|кастрюл\w*|лепёшк\w*|суп[ауы]?|բաղադրատոմս\w*|սնունդ\w*|հաց\w*|foodie|dishes|dish|feast|dining|dinner|meal[s]?|picnic|kitchen|restaurant|breakfast|lunch|bread|lavash|dolma|khorovats|cooking|coffee|café|cafe|tea|wine|bakery|banquet|tableware|սուրճ\w*|լավաշ\w*|սեղան\w*)\b',re.I)
def culinary_topic(meta):
    title=meta['title']
    focus=meta.get('focus','')
    if re.search(r'\b(?:без|кроме|не|никакой|исключить|убрать)\s+(?:(?:о|об|про|темы|упоминания|упоминаний|армянской)\s+){0,2}'+CUISINE+r'\b',title+' '+focus,re.I):
        return False
    return bool(CULINARY.search(title) or re.search(
        r'(?:^(?!(?:за|после|на|перед|во время|с)\s)|\b(?:обсудим|обсуждаем|поговорим о|поговорим про|посвящена|тема|фокус|в центре)\s*[:—-]?\s+)(?:[а-яё]+\s+){0,3}'+CUISINE+r'\b',focus,re.I))

def food_drift(a,meta):
    if culinary_topic(meta): return False
    parts=[a['title'],a['description']]
    for block in a['blocks']:
        parts.extend(block.get(k,'') for k in ('text','alt','query','visual'))
    return any(FOOD_SCENE.search(part) for part in parts)


def sources(raw,*,preserve=False):
    require(isinstance(raw,list) and 2<=len(raw)<=3)
    result=[]
    for item in raw:
        url=item['url'].strip()
        u=urlsplit(url)
        require(u.scheme=='https' and u.hostname and '.' in u.hostname and not u.username and not u.password
                and not u.port and len(url)<1200 and not re.search(r'[\s\\<>]',url))
        # Bibliography is for research only. Media provenance lives in origin.
        path=unquote(u.path).rstrip('/')
        require(preserve or (u.hostname not in ('upload.wikimedia.org','images.metmuseum.org','live.staticflickr.com','openverse.org')
                and not re.search(r'(?i)(?:\.(?:jpe?g|png|gif|webp|tiff?|avif|svg)|/(?:File|Файл|Պատկեր):[^/]*)$',path)
                and not (u.hostname=='commons.wikimedia.org' and re.search(r'(?i)\bfile:',unquote(u.query)))),'image_source')
        require(url not in [x['url'] for x in result])
        result.append(dict(title=u.hostname,url=url))
    return result

VOCAB='5 слов к встрече'
FORMAT='meeting-hy-ru-v1'
WORD=re.compile(r"([Ա-Ֆա-և]+(?:[-֊][Ա-Ֆա-և]+)*) \[([а-яёА-ЯЁ́ʼ’' -]{1,80})\] — ([А-ЯЁа-яё][^\n]{0,99})")
# Guard against known beginner examples in the five glosses only. The editor
# assesses the sense and conversational difficulty of each remaining lemma.
BEGINNER_WORDS=frozenset("տուն ընկեր սեր ժպիտ հանդիպում հուշ մարդ օր մայր հայր ընտանիք դպրոց ջուր գիրք անուն բարև լավ վատ մեծ փոքր գալ գնալ լինել ունենալ տեսնել սիրել".split())
def clean_word(item):
    require(isinstance(item,dict) and all(isinstance(item.get(k),str) for k in ('hy','pron','ru')),'word')
    pron=unicodedata.normalize('NFC',item['pron']).strip()
    if pron.startswith('[') and pron.endswith(']'): pron=pron[1:-1].strip()
    pron=re.sub('[‐‑–—]','-',pron).replace('’',"'").replace('ʹ',"'")
    return dict(hy=item['hy'].strip(),pron=pron,ru=item['ru'].strip())

def word_line(item):
    word=clean_word(item)
    return f"{word['hy']} [{word['pron']}] — {word['ru']}"

def word_key(text):
    m=WORD.fullmatch(text)
    require(m and re.search('[а-яё]',m[2],re.I) and not re.search('[Ա-և]|[?՞]',m[3]),'word')
    lemma=unicodedata.normalize('NFKC',m[1]).casefold()
    require(lemma not in BEGINNER_WORDS,'beginner_word')
    return lemma

def question_blocks(questions):
    require(isinstance(questions,list) and len(questions)==7,'lesson_size')
    tail=[]
    for i,pair in enumerate(questions,1):
        require(isinstance(pair,dict) and all(isinstance(pair.get(k),str) for k in ('hy','ru')),'question_order')
        tail.extend([dict(type='p',text=f"{i}. {pair['hy'].strip()}"),dict(type='p',text=pair['ru'].strip())])
    return tail

def lesson(words,questions):
    require(isinstance(words,list) and len(words)==5 and isinstance(questions,list) and len(questions)==7,'lesson_size')
    tail=[dict(type='h2',text=VOCAB)]
    for item in words:
        tail.append(dict(type='p',text=word_line(item)))
    tail.append(dict(type='h2',text=HEADING))
    tail.extend(question_blocks(questions))
    check_lesson(tail)
    return tail

def check_lesson(blocks):
    require(len(blocks)>=21 and blocks[-21]==dict(type='h2',text=VOCAB) and blocks[-15]==dict(type='h2',text=HEADING),'sections')
    require(not any(b.get('text') in (VOCAB,HEADING) for b in blocks[:-21]))
    words=set()
    for b in blocks[-20:-15]:
        require(b['type']=='p','word')
        words.add(word_key(b['text']))
    require(len(words)==5,'duplicate_word')
    seen=set()
    for i in range(7):
        hy,ru=blocks[-14+2*i],blocks[-13+2*i]
        prefix=f'{i+1}. '
        require(hy['type']==ru['type']=='p' and hy['text'].startswith(prefix),'question_order')
        a=hy['text'][len(prefix):]; b=ru['text']
        require('՞' in a and a.endswith('։') and re.search('[Ա-Ֆա-և]',a) and not re.search('[а-яё?]',a,re.I),'hy')
        require(b.endswith('?') and b.count('?')==1 and re.search('[а-яё]',b,re.I) and not re.search(r'^[0-9]+[.)]|[Ա-և]',b),'ru')
        for q in (a,b):
            require(5<=len(q)<=260 and not re.search(r'[\r\n]',q))
            key=re.sub(r'[^\w]','',q.casefold().replace('ё','е'))
            require(key and key not in seen,'repeat')
            seen.add(key)

# Only concrete names and distinctive details qualify. Generic terms cannot
# establish a match even when the same word appears in the text and catalog.
GENERIC=re.compile(r'(?iu)(?:file|image|photo|portrait|unknown|picture|people|men|women|woman|man|young|old|group|girls?|boys?|famil\w*|together|friends?\w*|reunion|meet\w*|convers\w*|discussion|talk\w*|hug\w*|embrac\w*|armenia\w*|with|and|the|jpg|jpeg|png|люд\w*|женщин\w*|мужчин\w*|человек\w*|девуш\w*|друз\w*|друг\w*|друж\w*|вместе|знаком\w*|общени\w*|разговор\w*|бесед\w*|встреч\w*|объя\w*|обним\w*|близк\w*|семь\w*|памят\w*|воспомин\w*|портрет\w*|фото\w*|армени\w*|армян\w*)')

def details(value):
    return [t for t in re.findall(r'[^\W\d_]{3,}',value) if not GENERIC.fullmatch(t)]

def excerpt(fragment,text):
    return (isinstance(fragment,str) and 3<=len(fragment.strip())<=150 and
            bool(re.search(r'(?<!\w)'+re.escape(fragment.strip())+r'(?!\w)',text.replace('_',' '),re.I)))

# Compare names across the three scripts used in the article and catalogs.
# This is a rejection filter, never a substitute for looking at the image.
ROMAN=dict(zip('абвгдеёжзийклмнопрстуфхцчшщъыьэюя',
               'a b v g d e e zh z i i k l m n o p r s t u f kh ts ch sh shch . y . e yu ya'.split()))
ROMAN.update(zip('աբգդեզէըթժիլխծկհձղճմյնշոչպջռսվտրցւփքօֆ',
                 'a b g d e z e e t zh i l kh ts k h dz gh ch m y n sh o ch p j r s v t r ts v p k o f'.split()))
def name_key(word):
    word=word.casefold().replace('ու','u')
    if word in ('республики','հանրապետության'): return 'republic'
    if word in ('площадь','հրապարակ'): return 'square'
    roman=''.join(ROMAN.get(c,c) for c in word).replace('.','')
    return roman.replace('ian','yan').replace('ye','e').replace('kh','h')

def place_keys(key):
    # Armenian ղ is rendered as gh, г or х. Russian may drop initial հ.
    keys={key,key.replace('gh','g'),key.replace('gh','h')}
    return keys|{v[1:] for v in keys if v.startswith('h') and len(v)>4}

def illustrated(info,digest):
    return (info.get('synthetic') is True and info.get('generator')=='image_generation'
            and info.get('kind')=='illustration' and info.get('digest')==digest
            and bool(re.fullmatch('[a-f0-9]{64}',digest))
            and not any(info.get(k) for k in ('source','license','identity','year','collection','artist')))

def check_subject(info,paragraph):
    anchor=info.get('anchor','')
    identity=info.get('identity','')
    require(excerpt(anchor,paragraph) and anchor in paragraph,'paragraph_anchor')
    if info.get('synthetic') is True:
        # Captions describe the actual scene. They need not quote the paragraph.
        require(len(anchor.strip())>=4 or details(anchor),'paragraph_anchor')
        return
    require(details(anchor),'paragraph_anchor')
    require(excerpt(identity,info.get('title','')) and details(identity),'catalog_subject')
    # A name should survive Russian case endings in the caption. Translation
    # of the original catalog title is checked separately by the visual editor.
    keys=[w.casefold() for w in details(anchor)]
    caption=[w.casefold() for w in details(info['name'])]
    names=[name_key(w) for w in details(anchor) if w[0].isupper()]
    if not names:
        require(any(x==y or (len(x)>=5 and len(y)>=5 and x[:5]==y[:5])
                    for x in keys for y in caption),'caption_subject')
    if info['kind']=='portrait':
        require(names,'portrait_name')
        names=names[-1:]  # a shared given name alone cannot attest a surname
    if names:
        documented=[name_key(w) for w in details(identity)]
        caption_keys={name_key(w) for w in caption}
        if info['kind']=='place':
            caption_keys={form for key in caption_keys for form in place_keys(key)}
            documented={form for key in documented for form in place_keys(key)}
            names=[form for key in names for form in place_keys(key)]
        def matches(n,d):
            return n==d or (len(d)>=4 and n.startswith(d) and n[len(d):] in ('a','u','om','e','i','y','ya','ov','am','ah'))
        require(any(any(matches(n,d) for d in documented) and
                    any(matches(n,c) or matches(c,n) for c in caption_keys)
                    for n in names),'wrong_subject')
    if info['kind']=='scene':
        require(len(set(keys))>=2 or any(w[0].isupper() for w in details(anchor)),'generic_scene')

def valid_media(b):
    info=b['origin']
    if info.get('synthetic') is True:
        require(illustrated(info,b.get('sha256','')) and b.get('file','').endswith('.png'),'illustration_origin')
        require(b.get('rights')==b['caption'],'illustration_credit')
        require(not re.search(r'(?iu)\b(?:ИИ|нейросет\w*|сгенерир\w*|генераци\w*|AI|архивн\w*\s+(?:фото|фотография|снимок)|фото\s+из\s+архива)\b',b['caption']),'illustration_caption')
    else:
        url=urlsplit(info['source'])
        require(url.scheme=='https' and url.netloc in ('commons.wikimedia.org','www.artic.edu','www.metmuseum.org','www.loc.gov','openverse.org') and not url.username)
        require(info['license'] in ('Public domain','CC0') and not info.get('synthetic'))
    cap=b['caption']
    require(isinstance(cap,str) and 3<=len(cap)<=220 and not re.search(r'[\n\r<>]|https?://|иллюстрация вернатуна|фото вернатуна|с помощью ии',cap,re.I),'caption')
    require((info.get('synthetic') is True or info['kind'] in ('place','portrait','object','art','scene')) and info['name'].strip(),'caption')
    require(cap==make_caption(info),'caption')
    require(12<=len(info.get('fit','').strip())<=650,'image_fit')
    if info['kind']=='portrait':
        # An identity must be documented by the catalog title, never inferred from a face.
        evidence=info.get('identity','').strip().casefold()
        require(len(evidence)>=3 and evidence in info.get('title','').replace('_',' ').casefold()
            and not re.fullmatch('man|woman|portrait|people|мужчина|женщина|портрет|unknown',evidence),'portrait')

def make_caption(info):
    name=info['name'].strip()
    require(name and not re.search(r'(?<!\d)(?:1[0-9]{3}|20\d\d)(?!\d)',name),'invented_year')
    year=info.get('year','')
    require(not year or re.fullmatch(r'[12]\d{3}',year))
    return name+(', '+year if year else '')

def discussion(blocks):
    require(len(blocks)>=16 and blocks[-8]==dict(type='h2',text=HEADING))
    require(all(b.get('text')!=HEADING for b in blocks[:-8]))
    seen=set()
    for i,b in enumerate(blocks[-7:],1):
        prefix=f'{i}. '
        line=b['text']
        require(b['type']=='p' and line.startswith(prefix) and line.endswith('?') and line.count('?')==1
                and 12<=len(line)<=240 and not re.search(r'[\r\n]',line))
        key=re.sub(r'[^\w]','',line[len(prefix):].casefold().replace('ё','е'))
        require(key and key not in seen)
        seen.add(key)

def validate(a,meta,rev,*,choice=False):
    require(a['id']==meta['id'] and a['revision']==rev and a['tag']==meta['tag'])
    require(a['status']=='review' and (choice or a['reviewedByEditor'] is True))
    if choice:
        require(MEETING_ID.fullmatch(meta['id']) and a.get('format')==FORMAT and a.get('ownerChoice') is True
                and a.get('editorAccepted') is False and re.fullmatch('[0-9a-f]{64}',a.get('notesHash','')))
    else: require('ownerChoice' not in a and a.get('editorAccepted') is not False)
    require(re.fullmatch('[a-z0-9]+(?:-[a-z0-9]+)*',a['slug']) and len(a['slug'])<130)
    require(8<=len(a['title'])<=180 and 25<=len(a['description'])<=420)
    if MEETING_ID.fullmatch(meta['id']):
        require(meta['kind']=='meeting' and sources(a['sources'],preserve=a.get('imageOnly') is True)==a['sources'])
        require((choice or a.get('topicChecked') is True) and re.fullmatch('[0-9a-f]{64}',a.get('briefVersion','')),'topic_review')
        if a.get('format')==FORMAT:
            check_lesson(a['blocks'])
            require(choice or a.get('languageChecked') is True)
        else: discussion(a['blocks'])
        require(word_count(a)<=MAX_WORDS,'reading_time')
    else: require([s['url'] for s in a['sources']]==[s['url'] for s in meta['sources']])
    blocks=a['blocks']
    require(8<=len(blocks)<=50 and blocks[0]['type']=='p' and blocks[-1]['type']=='p')
    photos=[]
    for i,b in enumerate(blocks):
        if b['type']=='image':
            require(blocks[i-1]['type']=='p' and b['alt'].strip() and b['rights'].strip())
            require(re.fullmatch(r'media/v'+str(rev)+r'-[0-9a-f]{64}\.(jpg|png)',b['file']) and b['file']==b['url'])
            require(b['sha256'] in b['file'])
            if a.get('format')==FORMAT:
                valid_media(b)
                check_subject(b['origin'],blocks[i-1]['text'])
                require(a.get('imageOnly') is True or all(s['url'].split('#')[0]!=b['origin'].get('source','').split('#')[0] for s in a['sources']),'image_source')
            photos.append(b)
        else: require(b['type'] in ('p','h2') and 2<=len(b['text'].strip())<=1000)
    require((0 if choice else 1)<=len(photos)<=4 and len({b['file'] for b in photos})==len(photos))
    require(1100<=sum(len(b.get('text','')) for b in blocks)<=14500)
    return photos
PHOTO_POLICY='illustrations-v6'

def checked_gallery(a):
    return a.get('illustrationsChecked') is True and a.get('photoPolicy')==PHOTO_POLICY

def question_job(job):
    # Only an unambiguous replacement. Never discard additional requests or
    # reinterpret a full restart, an illustration edit or editor feedback.
    if generation(job) or job[1].get('format')!=FORMAT: return False
    text=' '.join(job[2].lower().replace('ё','е').split()).strip(' .,!?')
    return bool(re.fullmatch(
        r'(?:пожалуйста[, ]+)?(?:(?:обнови|замени|смени|поменяй|перепиши|переделай|перегенерируй|сделай|дай|придумай)(?:те)? )?'
        r'(?:(?:только|лишь|просто|все|новые|другие|семь|7|блок) ){0,5}вопрос(?:ы|ов)'
        r'(?: для обсуждения)?(?:[, ]+пожалуйста)?',text))

def question_source(old):
    return sha(json.dumps(old,ensure_ascii=False,sort_keys=True).encode())

def replace_questions(old,rev,pairs):
    # Construct from the owner's original. The model never owns any other field.
    require(old['revision']+1==rev and old['format']==FORMAT)
    tail=question_blocks(pairs)
    def key(b):
        return re.sub(r'[\W_]+','',re.sub(r'^\d+[.)]\s*','',b['text']).casefold().replace('ё','е'))
    before={key(b) for b in old['blocks'][-14:]}
    require(not any(key(b) in before or re.search(r'[<>]|https?://',b['text']) for b in tail),'repeat')
    blocks=[dict(b) for b in old['blocks'][:-14]]+tail
    check_lesson(blocks)
    for b in blocks:
        if b['type']=='image':
            prefix=f"media/v{old['revision']}-"
            require(b['file']==b['url'] and b['file'].startswith(prefix))
            b['url']=b['file']=f'media/v{rev}-'+b['file'][len(prefix):]
    result=dict(old,revision=rev,blocks=blocks)
    require(word_count(result)<=MAX_WORDS,'reading_time')
    return result

def import_ready(d,jobs=JOBS):
    job=requested(d)
    if not job: return
    rev=job[0]
    src=job_dir(jobs,d,rev,generation(job))
    if not src.is_dir() or src.is_symlink(): return
    meta=read(d/'meta.json')
    only_questions=question_job(job)
    if only_questions:
        cycle,_=window(d,rev,0)
        patch=read(src/f'questions-{cycle}.json')
        if not patch or patch.get('source')!=question_source(job[1]): return
        a=replace_questions(job[1],rev,patch['questions'])
        choice=a.get('ownerChoice') is True
        if choice:
            previous=d/f'notes-{rev-1}.json'
            require(not previous.is_symlink() and previous.stat().st_size<=40000)
            notes=previous.read_bytes()
            require(sha(notes)==a['notesHash'])
    else:
        a=read(src/'ready.json')
        choice=not a
    if choice and not only_questions:
        if not MEETING_ID.fullmatch(d.name): return
        cycle,start=window(d,rev,generation(job))
        state=read(src/'state.json')
        # Reserve one 35 s import tick and one 20 s Telegram poll.
        stopped=state.get('cycle')==cycle and state.get('stage') in ('paused','choice')
        if not stopped and (not start or time.time()<start+WINDOW-60): return
        offer=read(src/'offer.json')
        if not offer and stopped:
            from produce import recover_offer
            offer=recover_offer(meta,job,src)
        if not offer or offer.get('invalid') or offer.get('cycle',0)!=cycle: return
        a=offer['article']
        notes=json.dumps(offer['notes'],ensure_ascii=False).encode()
        require(sha(notes)==a['notesHash'] and len(notes)<=40000)
    elif not only_questions and MEETING_ID.fullmatch(d.name):
        if not checked_gallery(a): return
        require(a.get('format')==FORMAT)
    require(a.get('genre')==job_genre(job),'genre_mismatch')
    images=validate(a,meta,rev,choice=choice)
    if MEETING_ID.fullmatch(d.name):
        if a.get('imageOnly'): require(job[1].get('format')==FORMAT,'missing_original')
        if not only_questions and job[1].get('format')==FORMAT and (image_only(job[2]) or a.get('imageOnly')):
            require(text_payload(a)==text_payload(job[1]),'copy_changed')
        if generation(job):
            require(not a.get('imageOnly'),'invalid_restart')
            check_new_copy(a,job[1])
        if job[1] and (generation(job) or image_feedback(job[2])):
            require(not media_keys(a).intersection(media_keys(job[1])),'photo_repeated')
    (d/'media').mkdir(mode=0o750,exist_ok=True)
    if ROOT in d.parents:
        require(not (d/'media').is_symlink())
        if (d/'media').stat().st_gid!=ROOT.stat().st_gid:
            os.chown(d/'media',-1,ROOT.stat().st_gid,follow_symlinks=False)
    for b in images:
        f=src/Path(b['file']).name
        if only_questions:
            require(not (d/'media').is_symlink())
            f=d/'media'/Path(b['file']).name.replace(f'v{rev}-',f'v{rev-1}-',1)
        require(not f.is_symlink() and f.is_file() and 5000<f.stat().st_size<9900000)
        data=f.read_bytes()
        require(sha(data)==b['sha256'] and data.startswith((b'\xff\xd8\xff',b'\x89PNG\r\n\x1a\n')))
        atomic(d/b['file'],data)
    # The single importer announces its commit before rechecking the job.
    # A concurrent owner restart either wins this check or sees the new base.
    marker=d/'.article-importing'
    atomic(marker,dict(at=int(time.time()*1000)))
    try:
        if requested(d)!=job: return
        if (choice or only_questions) and window(d,rev,generation(job))[0]!=cycle: return
        if choice:
            if not only_questions and (src/'ready.json').exists(): return
            atomic(d/f'notes-{rev}.json',notes)
        if rev>1: atomic(d/f'article-{rev-1}.json',(d/'article.json').read_bytes())
        atomic(d/'article.json',a)
    finally:
        marker.unlink(missing_ok=True)
    print('REVIEW_READY',d.name,rev)
def ensure_group(d,root=ROOT):
    # Only the owner-side importer has the supplementary group. Preserve setgid on
    # new directories and recover meeting metadata written before that fix.
    if not MEETING_ID.fullmatch(d.name) or d.parent!=root: return
    group=root.stat().st_gid
    for path,directory in [(d,True),(d/'meta.json',False)]:
        if not path.exists(): return
        flags=os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK
        if directory: flags|=os.O_DIRECTORY
        fd=os.open(path,flags)
        try:
            st=os.fstat(fd)
            require(st.st_uid==os.geteuid() and (directory or (stat.S_ISREG(st.st_mode) and st.st_nlink==1)))
            if st.st_gid!=group: os.fchown(fd,-1,group)
            # The unit restricts explicit setgid. New children normally inherit it.
            mode=0o750 if directory else 0o640
            if st.st_mode&0o777!=mode: os.fchmod(fd,mode)
        finally: os.close(fd)

# Only the importer can read the private workspace and write to the bot spool.
# The public status never contains model messages, owner comments or draft text.
STAGES={'questions','illustrating','planning','writing','photos','polishing','checking','repair','retry','paused','ready','agenda'}
ISSUES=('genreFit','angleFit','facts','images','captions','layout','copy','meeting','armenian','focusUsed','noFoodDrift','questions','translations','vocabulary','feedbackApplied')
CAUSES={'questions','deadline','illustrating','sources','photos','language','review','agenda','service','timeout','format'}
def sync_status(d,jobs=JOBS):
    job=requested(d)
    if not job: return
    rev=job[0]
    work=job_dir(jobs,d,rev,generation(job))
    if work.is_symlink() or not work.is_dir(): return
    state=read(work/'state.json')
    if state.get('stage') not in STAGES: return
    out=dict(revision=rev,generation=generation(job),stage=state['stage'],reason=state.get('reason') if state.get('reason') in CAUSES else '',
             cycle=int(state.get('cycle',0)),at=int(state['at']),attempt=int(state.get('attempt',1)))
    if isinstance(state.get('issues'),list): out['issues']=[key for key in ISSUES if key in state['issues']]
    if state.get('last') in STAGES: out['last']=state['last']
    if read(d/'article-status.json')!=out: atomic(d/'article-status.json',out)

def collect():
    for d in dirs():
        try:
            if upcoming(read(d/'meta.json')):
                ensure_group(d)
                import_ready(d)
                sync_status(d)
            a=read(d/'article.json')
            if not a: continue
            rev=a['revision']
            if (d/f'telegram-{rev}.json').exists() and (d/f'site-{rev}.json').exists() and not (d/f'syndication-{rev}.json').exists():
                subprocess.run(['python3',str(Path(__file__).with_name('syndicate.py')),str(d)],timeout=15,check=True)
        except Exception as e: print('ARTICLE_ERROR',d.name,type(e).__name__)
if __name__=='__main__':
    os.umask(0o027)
    collect()
