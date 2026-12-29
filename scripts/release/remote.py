"""Streamed by send.py while holding vernatun-bot-deploy.lock. No migrations or data archives."""
import hashlib, json, os, re, shutil, signal, stat, subprocess, sys, tarfile, time
from pathlib import Path

BOT=Path('/opt/vernatun-bot/bot')
APP=Path('/opt/vernatun-miniapp')
WORKER=Path('/opt/vernatun-announce/worker.mjs')
QUEUE=Path('/var/lib/vernatun-announce')
ID=re.compile('[0-9a-f]{40}')
GIB=1024**3

def require(ok, msg):
    if not ok: raise RuntimeError(msg)

def report(*args): print('REPORT',*args,flush=True)

def digest(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        while block:=f.read(262144): h.update(block)
    return h.hexdigest()

def write(path,data):
    temp=path.with_name('.'+path.name+'.new')
    require(not temp.is_symlink(),'unsafe metadata path')
    with temp.open('w') as out:
        json.dump(data,out,sort_keys=True)
        out.flush()
        os.fsync(out.fileno())
    os.replace(temp,path)

def link(path,target):
    temp=path.with_name('.'+path.name+'.pending')
    require((not path.exists() or path.is_symlink()) and (not temp.exists() or temp.is_symlink()),'invalid release pointer')
    temp.unlink(missing_ok=True)
    temp.symlink_to(target)
    os.replace(temp,path)

def space(total,free,used,packed,expanded,baseline):
    need=packed+2*expanded+baseline+256*1024**2
    report('peak_extra_bytes',need,'forecast_free_bytes',free-need,'forecast_used_percent',round(100*(used+need)/total,2))
    require(free-need>=8*GIB and 10*(used+need)<9*total,'disk threshold')
    return need

def inside(p,root):
    require(root.resolve()==root and p.parent==root and not p.is_symlink() and p.resolve()==p,'path outside product')
    return p

def index(folder):
    result={}
    for base,dirs,files in os.walk(folder,onerror=lambda e:(_ for _ in ()).throw(e)):
        for name in dirs+files:
            path=Path(base)/name
            require(not path.is_symlink() and not path.is_mount() and name not in ('.env','.env.local','.env.production','.git'),'unsafe payload')
            key=str(path.relative_to(folder))
            if path.is_dir(): result[key]='/'
            else:
                require(path.is_file() and path.stat().st_nlink==1,'invalid build object')
                result[key]=digest(path)
    return result

def command(*args,timeout=180,input=None,cwd=None):
    return subprocess.run(args,input=input,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                          cwd=cwd,timeout=timeout,check=True).stdout.strip()

def references(path,old):
    names=(str(path),str(old))
    def hit(s): return any(n in s for n in names)
    if any(hit(line) for line in Path('/proc/self/mountinfo').read_text().splitlines()): return True
    for pid in Path('/proc').glob('[0-9]*'):
        try:
            if hit((pid/'cmdline').read_bytes().decode(errors='ignore')) or hit((pid/'maps').read_text(errors='ignore')): return True
            for fd in [pid/'exe',pid/'cwd',pid/'root',*(pid/'fd').iterdir()]:
                try:
                    if hit(os.readlink(fd)): return True
                except FileNotFoundError: pass
        except (FileNotFoundError,ProcessLookupError): pass
    for d in ['/etc/systemd/system','/run/systemd/system','/etc/cron.d','/var/spool/cron','/etc/nginx/sites-enabled']:
        for f in Path(d).rglob('*'):
            if f.is_symlink():
                if hit(os.readlink(f)): return True
                continue
            if f.is_file() and hit(f.read_text(errors='ignore')): return True
    for f in [Path('/etc/crontab'),Path('/etc/rc.local')]:
        if f.is_file() and hit(f.read_text(errors='ignore')): return True
    return False

def fresh(idle=False):
    s=json.loads((QUEUE/'worker-status.json').read_text())
    if s.get('version')!=1 or abs(time.time()*1000-s['updatedAt'])>=45000: return False
    if idle:
        # A failed login probe is itself a reason to replace the worker.
        # Require fresh heartbeat, no active task and no waiting job.
        return s.get('busy') is False and not any(any((QUEUE/k).glob('*.json')) for k in ['running','queue'])
    return s.get('ready') is True

def wait_ready(idle=False):
    for _ in range(180):
        if fresh(idle): return
        time.sleep(2)
    raise RuntimeError('worker not ready or still processing jobs')

# New files join the inventory only if their exact live baseline matches.
OLD_BOT='7df149907d1230ce6f862cb724c77832ad52a2a5'
BASELINE='3c81fa6035ab963c19e9a2339d726f4a2055bf33'
EXTRA={
    "src/organizer/creatorConversation.ts": "cbf7f6bb14aa84927885afbd9834e59ea41e0c1028a1bdfc80d7861153a0af4c",
    "dist/organizer/creatorConversation.js": "d6991c2b5f74e37a73059eed26711d8eab8c9ac8c63f4e85af5e19fa72b57b96",
    "dist/organizer/creatorConversation.js.map": "ed2d152f1f700bb79f83e6175ddbc2ff22f5fa3338fd25b0584ddbb44400a329",
    "dist/organizer/creatorConversation.d.ts": "f17b6410f7199bf8ecc5da3f6b6aed45018b1ded3c107268786d62d60653f614",
    "dist/organizer/creatorConversation.d.ts.map": "b3b993d7ab0a58611a2ed1e97faf28d69055cc02d841a5ae995bf65d90a41fc6",
    "src/modules/preflightPoster/registerMeetingQuestions.ts": "e96ed3d6e6cb6af08e346c3e4fbbadd5b3989449653769f8bd0af23c9e81b774",
    "dist/modules/preflightPoster/registerMeetingQuestions.js": "bdc3aad59a1674412fcb34e2c53fdad0705a433e1c681a29bd14f1741b5ab882",
    "dist/modules/preflightPoster/registerMeetingQuestions.js.map": "87eb36942ba16dfceee8b2edde4824c5a233f10a382b0b2664c687c6f61c741b",
    "dist/modules/preflightPoster/registerMeetingQuestions.d.ts": "cf18d9adb0e294fb6a1ac972b8795bf70626c8c8586ef99490fae05262ea9328",
    "dist/modules/preflightPoster/registerMeetingQuestions.d.ts.map": "1937346af17c622ec197e3759e73430a41671959f4614ce6e45ecc6efc65daaa",
    "src/modules/preflightPoster/meetingDiscussion.ts": "35dd1098d483657cf4b0d2a3ff78d740ab7e33aded56f4b1fc60a7bbe398d601",
    "dist/modules/preflightPoster/meetingDiscussion.js": "e59f4d0cc4328b63b0b32dac620213a9ec4437a2d596c3d5cbea4bd4ead09e40",
    "dist/modules/preflightPoster/meetingDiscussion.js.map": "e777e4171244175e0051a5e334bfb278f12001e37efc1b15c1a33afea9edc3db",
    "dist/modules/preflightPoster/meetingDiscussion.d.ts": "0de5bb32cf5d687ad69aa5466f38b46eb97323a78dae5544329f4bd547d505b1",
    "dist/modules/preflightPoster/meetingDiscussion.d.ts.map": "e049577f6a080b0ba977445622b045702754e0d1e67b3180e95bd22e8c6369c6"
}

EXTRA.update({
    "editorial/desk.py": "5f69477ad090cbc037aefb99be2fcf15c8b635006fa72239e145a619eb2142b4",
    "editorial/produce.py": "f11c18bcd4ec19262f7cf647bc8f1648d1a8b76018174e4e31984c6b9c7a7e2b",
    "src/content/articleDesk.ts": "02fa2c0d0e55ab791d4f2a68a3c520fb19da3cc682798badc8e772b121499f45",
    "dist/content/articleDesk.js": "e607c553975aaa2329d2b3a97db3244bb828e696a9f79465f52d59f1817e021f",
    "dist/content/articleDesk.js.map": "2bcb10749b256ac79f61e39fed90182be3ad86ba810b90f58cdd767642329af5",
    "dist/content/articleDesk.d.ts": "e6eda1c153beb8ca06eb7bf03e0b70ea7e77894663a36ba4d46fa538b1b6a349",
    "dist/content/articleDesk.d.ts.map": "28d57cc68e995aefdad2cb05d237535153558f94f465325c69b3fd718ee19765",
    "src/content/articleRich.ts": "382da926dfaaba8b20a34f07d5737aef97ba57b4d7e4557e11374600830c9054",
    "dist/content/articleRich.js": "786a5f4692d9a69e91d1762a2aac76268b01ec12ba6eaaae41dc0ddbe787a968",
    "dist/content/articleRich.js.map": "aa813312588590ed2a027080f7b110e73b4f297b5dde4e8dd9be29ff4dc0ce9f",
    "dist/content/articleRich.d.ts": "2c94a0bb01ed627a8bc5e41a0f9d26c9b0f14e145092b7eb9db13daf3575d803",
    "dist/content/articleRich.d.ts.map": "ffa1b5cf337c65cbe6c11ef2d2f3cfa3561856f45026e3a8fb8bc86bc9043c87",
    "src/modules/vocabRenderer/registerVocabRenderer.ts": "7fb0811b49c64dc02d5798280da8538760352b2e10ec96b3b409149b68e7d635",
    "dist/modules/vocabRenderer/registerVocabRenderer.js": "6487d2d985c6a27f4faea114dfb0945cef09c93512ba2c6fc293528cb37613ad",
    "dist/modules/vocabRenderer/registerVocabRenderer.js.map": "f84ea23efe8e2a3b8384c2d695f10efae9831c936caac5f51a2affa26fb02c76",
    "dist/modules/vocabRenderer/registerVocabRenderer.d.ts": "59010e72f894682570a9707d597a51ea623e8de588c818cd6ff8a4c3d5ea6011",
    "dist/modules/vocabRenderer/registerVocabRenderer.d.ts.map": "b57498c484ec8a536198a5807bb5743c5625b8b3cd4830de19f74df6e48eeb46"
})
EXTRA.update({
    "src/content/articleAnnouncements.ts": "077717ea8f76af65dad45459f2b821c62e0d6f2f27bb7e84cbfcf670a752d41e",
    "dist/content/articleAnnouncements.js": "e5d398a5cf2e257f52d1ad5827be7313ef73dedee6a28b22ca2d1c69b0ffdba0",
    "dist/content/articleAnnouncements.js.map": "87f41c6ebc3df776c8cdc1a7c2f352e0ec34bc87c8830895bf8874a33e9ef192",
    "dist/content/articleAnnouncements.d.ts": "3e0f71df603c98353f8977a0ff8bb4b0ebdf5b6165e448feca2837fc652ce4c5",
    "dist/content/articleAnnouncements.d.ts.map": "5517426ea18873e3a7a27e5b8def7090c0f0a60d1b44db948e84da83f070b588"
})
EXTRA.update({
    "src/modules/broadcaster/lastMeetingAnnounce.ts": "08f22bd1151f28c9153e2034f6f9034e2dab2a22f21672619f47cd099944ae36",
    "dist/modules/broadcaster/lastMeetingAnnounce.js": "0fa0c10c7c902e1a6e85abc7c0189f3022e1ca92183441ef02aa2f5ad6d06dd5",
    "dist/modules/broadcaster/lastMeetingAnnounce.js.map": "c2281dc89be914211c6c01b6f7fb89070098fbb1aacb06a20e398adb7b5f594b",
    "dist/modules/broadcaster/lastMeetingAnnounce.d.ts": "4f3bc64f549ef122e0e41e0761c73cfa5561222b329866fa1d65255591886517",
    "dist/modules/broadcaster/lastMeetingAnnounce.d.ts.map": "1a5c435abf19df7e90a3dd70f9a99b5b019955d50e7970aed1adddf3cb9807e7",
    "src/modules/preflightPoster/publishApproved.ts": "dcb30aa600020c287c2e095fa7de93f7078e2cf1dcd43971dd5e7b088b256ae0",
    "dist/modules/preflightPoster/publishApproved.js": "c7051524865088d8bc144a56b6604a401e85b930348110a168cf5e3c929cb431",
    "dist/modules/preflightPoster/publishApproved.js.map": "6733a86502b0a64aa0af149b2ecbd0d268a67f5f0480c8df3b71e0dd5619a0d8",
    "dist/modules/preflightPoster/publishApproved.d.ts": "62e2f9f8c368952cb342022bf14b39f4f783c51c1ff8117933c913f99665790b",
    "dist/modules/preflightPoster/publishApproved.d.ts.map": "b89e269757a981c69fb90f6efe5e5d1a54df46e5f924ae2283018ad3417a82c2",
    "src/help/familyMenu.ts": "733f244c322550776eeb465be7ff631020cefbda74b5968c6c05b2349e203412",
    "dist/help/familyMenu.js": "c5fdde51dbd5d3d4e58fe0e3e098ab33015b3d95a6992f31339ea11109863898",
    "dist/help/familyMenu.js.map": "5aa359f20674ac6f9d10a877540ac0e1c7c8215e81989b6b628aa5d6153ebaae",
    "dist/help/familyMenu.d.ts": "b94989ea61eb6dd0161e9a9b72f71ba18bb88b3ae7b4fd240fdbaf81766eddb4",
    "dist/help/familyMenu.d.ts.map": "349991ae9dd46382929d8735616dfece7a9b894a742cf57a7763a670d1eb2b28"
})
EDITORIAL=Path('/opt/vernatun-editorial/current')
TIMERS=['vernatun-article-import.timer','vernatun-article-author.timer']
def verify_catalogs():
    # Read-only smoke test, without model calls, publication or saving any media.
    try:
        result=command('sudo','-n','-u','vernatun-announce','-g','vernatun-articles','python3','-B','-',cwd=EDITORIAL,timeout=110,input='''
import produce
if hasattr(produce,'web_photos'):
    items=produce.reserve(dict(paragraph='Туманян'),[])[:2] if hasattr(produce,'reserve') else produce.web_photos(['Yerevan','Armenia'],set(),True)
    print(len(items))
''').strip()
        report('EDITORIAL catalog sample',result if result in ('0','1','2') else 'unavailable')
    except Exception: report('EDITORIAL catalog sample unavailable')
def verify_first_illustration():
    # One migration check, after activation. Run as the normal unprivileged
    # author in private temporary storage, outside all publication queues.
    if not fresh(True) or any(command('systemctl','show',s,'-p','ActiveState','--value')!='inactive'
                              for s in ('vernatun-article-author.service','vernatun-article-import.service')):
        report('EDITORIAL drawing check deferred')
        return
    started=time.monotonic()
    try:
        result=command('systemd-run','--quiet','--wait','--collect','--pipe',
          '-p','User=vernatun-announce','-p','SupplementaryGroups=vernatun-articles vernatun-editorial',
          '-p',f'WorkingDirectory={EDITORIAL}','-p',f'EnvironmentFile={EDITORIAL}/env',
          '-p','PrivateTmp=yes','-p','PrivateDevices=yes','-p','NoNewPrivileges=yes',
          '-p','ProtectSystem=strict','-p','ProtectHome=yes','-p','UMask=0077',
          '-p','ReadWritePaths=/var/lib/vernatun-announce/codex-home',
          '-p','MemoryMax=768M','-p','RuntimeMaxSec=500',
          '/usr/bin/python3','-Bu','-',timeout=520,input=r"""
import tempfile,time
from pathlib import Path
import produce as p
import desk
paragraph='В старом дворе соседи оставляют синюю калитку приоткрытой. На пороге догорает вечерний свет.'
draft=dict(title='Тихий двор',description=paragraph,blocks=[
    dict(type='p',text=paragraph),dict(type='image',subject='Синяя калитка',
    illustration='Нарисуй приоткрытую синюю калитку в каменной ограде, тёплый вечерний свет на пороге, без людей. В anchor укажи «синюю калитку» без кавычек.'),
    dict(type='p',text='На ступенях уже слышны шаги.')])
phase='draw'
try:
    with tempfile.TemporaryDirectory() as tmp:
        start=time.monotonic()
        gallery,picks,artist=p.illustrate(draft,Path(tmp),1,set(),[])
        duration=int(time.monotonic()-start)
        phase='caption'
        item=gallery[0]
        b=p.choose(draft,picks)['blocks'][1]
        info=dict(item['origin'],name=b['name'].strip(),fit=b['fit'],anchor=b['anchor'])
        desk.check_subject(info,paragraph)
        image=dict(type='image',file='media/'+item['file'],sha256=item['sha256'],origin=info,
                   caption=info['name'],rights=info['name'],alt=b['alt'])
        desk.valid_media(image)
        phase='review'
        article=dict(draft,blocks=[draft['blocks'][0],image,draft['blocks'][2]])
        verdict,reviewer=p.run(p.VISUAL_EDITOR,dict(article=p.review_copy(article),culinary=False,ownerFeedback=''),
                              [Path(tmp)/item['file']])
        approved=(artist!=reviewer and p.review_images(verdict,article) and verdict.get('remarks')==[]
                  and all(verdict.get(k) is True for k in ('images','captions','layout')))
        print('verified' if approved else 'needs_review',duration)
except Exception as exc:
    print(phase,type(exc).__name__)
""")
        if not re.fullmatch(r'(?:verified|needs_review) [0-9]{1,3}|(?:draw|caption|review) [A-Za-z]{1,36}',result):
            result='no status'
        report('EDITORIAL drawing check',result,'total seconds',int(time.monotonic()-started))
    except Exception:
        report('EDITORIAL isolated drawing check unavailable')


def article_probe():
    # Only counters and pass/fail flags. Render locally with the installed
    # formatter, never import the bot entry point or invoke Telegram.
    mem={k:int(v.split()[0])//1024 for k,v in
         (line.split(':',1) for line in Path('/proc/meminfo').read_text().splitlines())
         if k in ('MemAvailable','SwapFree')}
    report('EDITORIAL resources MiB',mem['MemAvailable'],mem['SwapFree'],'load',round(os.getloadavg()[0],2),
           'worker idle',fresh(True))
    try:
        result=command('sudo','-n','-u','vernatun-bot','node','--input-type=module',cwd=BOT,timeout=35,input=r"""
import {readdir} from 'node:fs/promises';
import {articleId, loadVersion, renderArticle} from './dist/content/articleRich.js';
const root='/var/lib/vernatun-articles';
const ids=(await readdir(root)).filter(id=>articleId.test(id)).sort().reverse();
for(const id of ids.slice(0,2)){
  const v=await loadVersion(root,id).catch(()=>null);
  if(!v || v.article.status!=='review') continue;
  const {html}=await renderArticle(v);
  const photos=v.article.blocks.filter(b=>b.type==='image');
  const bibliography=html.split('<h3>Источники</h3>')[1]?.split('<h2>')[0]??'';
  const original=photos.some(b=>b.origin?.source && bibliography.includes(b.origin.source.replaceAll('&','&amp;')));
  const links=(bibliography.match(/<a href=/g)||[]).length;
  const captions=(html.match(/<figcaption>/g)||[]).length;
  const stock=photos.some(b=>/Young_people_in_conversation|Friends_circle|Friends_talk_on_a_blanket|OLD_FRIENDS_EMBRACE_AT_LINN_CREEK/i.test(b.origin?.source??''));
  console.log([v.article.revision,photos.length,captions,links,Number(original),Number(stock),Number(html.startsWith('<h1>'))].join(' '));
  break;
}
""")
        if re.fullmatch(r'[0-9]{1,9}( [0-9]{1,3}){5} [01]',result):
            report('EDITORIAL render revision photos captions links photoLinks stock titleFirst',result)
        else: report('EDITORIAL no review available')
    except Exception: report('EDITORIAL read-only render unavailable')

def inspect_editorial():
    for unit in TIMERS: command('systemctl','is-active','--quiet',unit)
    root=Path('/var/lib/vernatun-articles')
    require(root.is_dir() and root.resolve()==root and root.stat().st_mode&stat.S_ISGID,'article spool')
    report('EDITORIAL timers ready')
    for unit in TIMERS:
        try:
            timing=command('systemctl','show',unit,'-p','TimersMonotonic','--value')
            report('EDITORIAL interval',unit,*re.findall(r'OnUnit(?:In)?ActiveUSec=([0-9.]+(?:ms|s|min))',timing,re.I))
        except Exception: report('EDITORIAL interval unavailable')
    article_probe()
    for service in ['vernatun-article-import','vernatun-article-author']:
        state=command('systemctl','show',service,'-p','Result','-p','ActiveState','--value').splitlines()
        report('EDITORIAL service',service,*[v for v in state if re.fullmatch('[a-z-]{1,24}',v)])
    for entry in sorted(root.glob('V-??????-ART-??????'),reverse=True)[:2]:
        if entry.is_symlink() or not entry.is_dir(): continue
        meta=entry/'meta.json'
        if not meta.is_file() or meta.is_symlink(): continue
        report('EDITORIAL access',[(oct(f.stat().st_mode&0o7777),f.stat().st_gid==root.stat().st_gid,f.stat().st_uid==root.stat().st_uid) for f in (entry,meta)])
        report('EDITORIAL job', 'readable' if subprocess.run(['sudo','-n','-u','vernatun-announce','-g','vernatun-articles','test','-r',str(meta)]).returncode==0 else 'check permissions',
            'brief present' if json.loads(meta.read_bytes()).get('focus') else 'title only',
            'draft ready' if (entry/'article.json').exists() else 'pending', 'preview sent' if (entry/'preview-1.json').exists() else 'no preview')
        revision=1
        if (entry/'article.json').is_file() and not (entry/'article.json').is_symlink():
            article=json.loads((entry/'article.json').read_bytes())
            blocks=article.get('blocks',[])
            parts=[article['title'],'Источники']
            if not blocks or blocks[0].get('text')!=article['description']: parts.append(article['description'])
            parts.extend(s['title'] for s in article['sources'])
            for b in blocks:
                parts.extend([b['caption'] or b['alt']] if 'caption' in b else [b.get('text',''),b.get('alt',''),b.get('rights','')])
            count=len(re.findall(r'[^\W_]+',' '.join(parts)))
            revision=article['revision']
            food=re.compile(r'(?iu)\b(?:ед[ауыеой]|пищ\w*|блюд\w*|кухн\w*|застоль\w*|угоща\w*|долм\w*|толм\w*|лаваш\w*|шашлык\w*|рецепт\w*|кофе\w*|пирог\w*|выпечк\w*|хлеб\w*|суп[ауы]?|сыр[ауы]?|ресторан\w*|кафе|обед\w*|ужин\w*|готовить|чай|чая|чаем|чашк\w*|хоровац\w*|абрикос\w*|гранат\w*)\b')
            photos=[b for b in blocks if b.get('type')=='image']
            report('EDITORIAL illustrations',len(photos),'captioned',sum(bool(b.get('caption','').strip()) for b in photos),'matched',sum(bool(b.get('origin',{}).get('fit')) for b in photos),'visual only',article.get('imageOnly') is True)
            def same_text(a,b):
                return all(a.get(k)==b.get(k) for k in ('title','description','tag','slug','sources')) and [x for x in a['blocks'] if x['type']!='image']==[x for x in b['blocks'] if x['type']!='image']
            for r in (revision-1,revision):
                v=entry/f'decision-{r}.json'
                older=entry/f'article-{r}.json'
                if older.exists() and not older.is_symlink():
                    old=json.loads(older.read_bytes())
                    digests={b.get('sha256') for b in old['blocks'] if b.get('type')=='image'}
                    report('EDITORIAL illustrations vs revision',r,'same copy',same_text(old,article),'repeated',sum(b.get('sha256') in digests for b in photos))
                if v.is_file() and not v.is_symlink():
                    vote=json.loads(v.read_bytes())
                    if vote.get('genre') in ('feature','info','guide','list','case'):
                        report('EDITORIAL genre request',r,vote['genre'],'age seconds',round(time.time()-v.stat().st_mtime))
                    report('EDITORIAL photo feedback',r,vote.get('action')=='changes',bool(re.search('иллюстр|картин|изображ|фот[ок]|сним[ок]|кадр|портрет|визуал|подпис',str(vote.get('comment','')),re.I)))
            if article.get('genre') in ('feature','info','guide','list','case'):
                report('EDITORIAL genre',article['genre'],'quantitative paragraphs',sum(bool(re.search(r'\d',b.get('text',''))) for b in blocks[:-21] if b.get('type')=='p'))
                start=entry/f'decision-{revision-1}.json'
                restarts=[f for f in entry.glob(f'article-fresh-{revision-1}-*.json')
                          if not f.is_symlink() and re.fullmatch(r'[1-9][0-9]*',f.stem.split('-')[-1])]
                if restarts: start=max(restarts,key=lambda f:int(f.stem.split('-')[-1]))
                receipt=entry/f'preview-{revision}.json'
                if start.is_file() and receipt.is_file() and not start.is_symlink() and not receipt.is_symlink():
                    report('EDITORIAL delivery seconds',round(receipt.stat().st_mtime-start.stat().st_mtime))
            report('EDITORIAL revision',revision,'food markers',sum(len(food.findall(x)) for x in parts),'body blocks',sum(bool(food.search(b.get('text',''))) for b in blocks[:-8]),'preview', (entry/f'preview-{revision}.json').is_file())
            if revision in (16,17):
                vote=entry/'decision-16.json'
                state=entry/'article-status.json'
                retry=entry/'article-retry-17-1.json'
                if vote.is_file() and not vote.is_symlink():
                    request=json.loads(vote.read_bytes())
                    report('EDITORIAL question request',request.get('scope')=='owner' and str(request.get('comment','')).strip().lower()=='обнови только вопросы')
                if revision==16 and state.is_file() and not state.is_symlink():
                    st=json.loads(state.read_bytes())
                    report('EDITORIAL question paused',st.get('stage')=='paused','format',st.get('reason')=='format',
                           'cycle',st.get('cycle') if type(st.get('cycle')) is int else -1,'retry',retry.is_file())
                prior=entry/'article-16.json'
                if revision==17 and prior.is_file() and not prior.is_symlink():
                    old=json.loads(prior.read_bytes())
                    def fixed(a):
                        return [a.get(k) for k in ('title','description','tag','genre','slug','sources')]+[
                            {k:v for k,v in b.items() if k not in ('file','url')} for b in a['blocks'][:-14]]
                    report('EDITORIAL question result','fixed',fixed(old)==fixed(article),
                           'changed pairs',sum(all(x!=y for x,y in zip(old['blocks'][-14+i:][:2],blocks[-14+i:][:2])) for i in range(0,14,2)))
                    receipt=entry/'preview-17.json'
                    if retry.is_file() and receipt.is_file():
                        report('EDITORIAL question retry seconds',round(receipt.stat().st_mtime-retry.stat().st_mtime))
            if article.get('ownerChoice') is True:
                report('EDITORIAL owner choice','notes', (entry/f'notes-{revision}.json').is_file(), 'images',len(photos))
            report('EDITORIAL reading',count,'words', (count+179)//180,'min','published' if (entry/f'telegram-{revision}.json').is_file() else 'not published', 'decided' if (entry/f'decision-{revision}.json').is_file() else 'undecided')
            report('EDITORIAL review',article.get('reviewedByEditor') is True,'questions',sum(1 for b in blocks[-14:] if b.get('text','').endswith('?')) if article.get('languageChecked') else sum(1 for b in blocks[-7:] if b.get('text','').endswith('?')), 'bilingual',article.get('languageChecked') is True)
        jobs=Path('/var/lib/vernatun-article-jobs')
        job=jobs/(entry.name+'-'+str(revision))
        if (jobs/(entry.name+'-'+str(revision+1))).is_dir(): job=jobs/(entry.name+'-'+str(revision+1))
        for rev in (revision+1,revision):
            candidates=[p for p in jobs.glob(f'{entry.name}-{rev}-fresh-*')
                        if not p.is_symlink() and p.is_dir() and re.fullmatch(r'[0-9]{1,9}',p.name.split('-')[-1])]
            if candidates:
                job=max(candidates,key=lambda p:int(p.name.split('-')[-1]))
                report('EDITORIAL fresh generation',int(job.name.split('-')[-1]))
                break
            if (jobs/f'{entry.name}-{rev}').is_dir(): break
        if (EDITORIAL/'desk.py').is_file():
            try:
                result=command('sudo','-n','-u','vernatun-announce','-g','vernatun-articles','python3','-B','-',str(meta),cwd=EDITORIAL,timeout=42,input='''
import sys,desk
m=desk.read(desk.Path(sys.argv[1]))
if desk.upcoming(m):
    if hasattr(desk,'live_focus'):
        note=desk.live_focus(m)
        article=desk.read(desk.Path(sys.argv[1]).parent/'article.json')
        if article.get('topicChecked') and article.get('briefVersion')==desk.focus_signature(m,note):
            print('verified-brief' if note else 'verified-title')
        else: print('current' if note and note==m.get('focus') else 'refreshed' if note else 'empty')
    else:
        csv=desk.subprocess.check_output(['curl','-4fsSL','--max-time','18','--max-filesize','6000000','https://docs.google.com/spreadsheets/d/1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls/export?format=csv&gid=0&range=A2:G1999'])
        print('reachable' if 'Примечание к вопросам' in csv.decode('utf-8-sig') else 'schema')
''')
                if result in ['current','refreshed','empty','reachable','schema','verified-brief','verified-title']: report('EDITORIAL author sheet',result)
            except Exception: report('EDITORIAL author sheet unavailable')
        if job.is_dir() and not job.is_symlink():
            try:
                # Log stage timings and classifications only. No text or input data.
                def status_file(p):
                    if not p.is_file() or p.is_symlink() or p.stat().st_size>300000: return {}
                    return json.loads(p.read_bytes())
                request=entry/'article-request.json'
                now=time.time()
                if request.is_file(): report('EDITORIAL request age seconds',int(now-request.stat().st_mtime))
                for code in ('copy','photo','review','edit','ready','collected','state','progress'):
                    files=[p for p in job.glob(code+'*.json') if not p.is_symlink()]
                    if not files: continue
                    report('EDITORIAL stage',code,len(files),'age seconds',int(now-max(p.stat().st_mtime for p in files)))
                why=str(status_file(job/'edit.json').get('remarks',[])).casefold()
                flags={'photos':'фото|кадр|галере|изображ|сним|иллюстр|photo|image','access':'не вижу|не прилож|недоступ|не откры|не получ|невозможно|отсутств','format':'формат|структур','research':'источник|ссылк|проверить|доказ|факт','words':'лекси|словар|слов|b1|b2','translation':'перевод|армянск'}
                report('EDITORIAL revision feedback',*[k for k,v in flags.items() if re.search(v,why)])
                st=status_file(job/'state.json')
                if st and st.get('stage') in ('questions','planning','writing','photos','illustrating','polishing','checking','repair','retry','paused','ready','agenda','choice'):
                    report('EDITORIAL live stage',st['stage'])
                p=status_file(job/'progress.json')
                cache=status_file(job/'resume.json')
                if type(st.get('cycle')) is int:
                    budget=status_file(job/('editor-budget-'+str(st['cycle'])+'.json'))
                    if budget:
                        report('EDITORIAL budget','writer',budget.get('author')==1,'return',budget.get('return')==1,
                               'reviews',budget.get('reviews') if budget.get('reviews') in (1,2) else 0,
                               'technical retries',sum(budget[k] for k in ('technicalRetries','repairRetries','checkRetries')
                                                       if type(budget.get(k)) is int and 0<=budget[k]<=2),
                               'language check',cache.get('proofed') is True,'format repair',budget.get('lessonFormat')==1)
                # Only emit fixed check names and intervals, never free-form remarks or paths.
                keys='genreFit angleFit facts images captions layout copy meeting armenian focusUsed noFoodDrift questions translations vocabulary feedbackApplied'.split()
                checks=sorted((f for f in job.glob('review-*.json') if not f.is_symlink() and f.is_file()),key=lambda f:f.stat().st_mtime)
                for index,f in enumerate(checks[-6:],1):
                    data=status_file(f)
                    report('EDITORIAL corrections',index,'applied',data.get('fixesApplied') is True,'lesson only',data.get('lessonOnly') is True,'flow break',data.get('flowBreak') is True)
                    report('EDITORIAL pass',index,'age seconds',int(now-f.stat().st_mtime),
                           'remarks',bool(data.get('remarks')),'failed',*[k for k in keys if data.get(k) is False],
                           'missing',*[k for k in keys if k not in data])
                if cache.get('hint') in ('word','duplicate_word','beginner_word','hy','ru','repeat','lesson_size','food'):
                    report('EDITORIAL validation',cache['hint'])
                fields=cache.get('fields') or cache.get('initial') or []
                report('EDITORIAL pending',*[k for k in ('title','description','blocks','sources','words','questions') if k in fields],
                       'local validation',bool(cache.get('hint')),'draw',bool(cache.get('draw')))
                planned=[b for b in cache.get('draft',{}).get('blocks',[]) if b.get('type')=='image']
                if cache.get('locked') and planned and st.get('stage')!='ready':
                    # Report only availability and broad categories, never user text.
                    cue=str([(b.get('subject',''),b.get('queries',[])) for b in planned]).casefold()
                    groups={'archive':'archiv|old|истори|стар|памят|воспомин|memory|memor|album','screen':'cinema|film|кино|фильм|мульт|театр|theat','written':'letter|postcard|book|writing|note|pen|пис|почт|книг|открытк|слово|блокнот|язык','music':'music|song|песн|музык|гитар|инструмент','art':'худож|картин|искусств|painting|sculpt|painter|arts|museum','city':'street|city|building|courtyard|yard|yerevan|город|улиц|двор|ереван|дом|окн|здан|балкон','indoor':'комнат|интерьер|помещ|стул|стол|зал|interior|indoor|chairs|room|hall|table','place':'армени|armenia|гора|пейзаж|деревн|village|mountain|москв|moscow','family':'родн|близк|family|семейн|семь|дет|children|мам|бабуш|поколен','group':'together|group|people|audience|crowd|person|man|люд|человек|компани|вместе|групп|мужчи|женщи','detail':'рук|детал|hand|detail|close.up|телефон|phone|ключ|key|предмет|вещ','travel':'поезд|аэропорт|вокзал|дорог|автобус|вагон|движен|travel|train|road|bus|airport'}
                    report('EDITORIAL photo requirements',*[k for k,pat in groups.items() if re.search(pat,cue)])
                    try:
                        probe=command('sudo','-n','-u','vernatun-announce','-g','vernatun-articles','python3','-B','-',cwd=EDITORIAL,timeout=55,input="""
import produce as p,concurrent.futures as f
def check(site):
    try:
        if site=='commons':
            r=p.catalog('https://commons.wikimedia.org/w/api.php',action='query',format='json',generator='search',gsrnamespace=6,gsrsearch='Yerevan filetype:bitmap',gsrlimit=10,prop='imageinfo',iiprop='url|size|extmetadata',iiurlwidth=1280)
            print(site,'error' if r.get('error') else 'found',len(r.get('query',{}).get('pages',{})))
        elif site=='page':
            r=p.download('https://commons.wikimedia.org/wiki/File:Small_talk.jpg')
            print(site,len(r),int(b'licensetpl_short' in r),int(b'upload.wikimedia.org' in r))
        else:
            print(site,len(list(getattr(p,site)('Yerevan'))))
    except Exception as e: print(site,type(e).__name__)
with f.ThreadPoolExecutor(max_workers=2) as pool: list(pool.map(check,['commons','page','openverse','museum']))
""")
                        for line in probe.splitlines():
                            if re.fullmatch('[a-zA-Z0-9 ]{1,52}',line): report('EDITORIAL photo provider',line)
                    except Exception: report('EDITORIAL photo catalog probe timeout')
                report('EDITORIAL photo plan','copy locked',cache.get('locked') is True,'slots',len(planned),'suggestions',sum(len(b.get('options',[])) for b in planned),'replanned',bool(cache.get('planner')))
                report('EDITORIAL recovered material',bool(cache.get('draft')),'gallery',len(cache.get('gallery',[])),'selected',bool(cache.get('selected')),'pending fields',len(cache.get('fields',[])))
                report('EDITORIAL reviewed vocabulary',status_file(job/'state.json').get('stage')=='ready' and article.get('languageChecked') is True if (entry/'article.json').is_file() else False)
                if p and st.get('stage') in ['retry','paused']: report('EDITORIAL retry seconds',max(0,int(p.get('retry',0)-now)))
            except Exception: report('EDITORIAL timings unavailable')
            checks=sorted(job.glob('review-*.json'),key=lambda p:p.stat().st_mtime)
            if checks and not checks[-1].is_symlink():
                last=json.loads(checks[-1].read_bytes())
                reasons={'unseen':'не (?:вижу|видн|получ|прилож|удалос|доступ|откры)|недоступ|невозможно|отсутств','caption':'подпис|описан|сцен|соответств|несовпад|совпад','document':'документ|вымыш|историч|искусств|выда[её]т','composition':'артефакт|пальц|пальц|кист|анатом|надпис|букв|искаж|лиц[оа]|рук|кадр','source':'источник|ссылк|факт|подтвержд','translate':'перевод|армянск|значени|язык','food':'застоль|кухн|угощен|еда|пищ|напитк|кофе|чашк|столом'}
                for check in checks[-3:]:
                    if check.is_symlink(): continue
                    v=json.loads(check.read_bytes())
                    comments=str(v.get('remarks',[])).casefold()
                    report('EDITORIAL reasons',*[tag for tag,rex in reasons.items() if re.search(rex,comments)])
                report('EDITORIAL generated images',sum(b.get('origin',{}).get('synthetic') is True for b in photos) if (entry/'article.json').is_file() else 0)
                report('EDITORIAL photo fits',sum(x is True for x in (last.get('imageFit') or [])[:4]))
                report('EDITORIAL word levels',sum(x in ('B1','B2') for x in (last.get('wordLevels') or [])[:5]))
                report('EDITORIAL checks',*[k for k in ['feedbackApplied','focusUsed','noFoodDrift','meeting','images','questions','copy','armenian','facts','layout','translations','captions','vocabulary'] if last.get(k) is True])
            progress=job/'progress.json'
            if progress.is_file() and not progress.is_symlink() and (not (job/'state.json').exists() or progress.stat().st_mtime >= (job/'state.json').stat().st_mtime-1):
                reason=json.loads(progress.read_bytes()).get('reason','')
                if re.fullmatch('[a-zA-Z_0-9]{1,40}',reason) and not (job/'collected.json').exists(): report('EDITORIAL hold',reason,int(json.loads(progress.read_bytes()).get('attempts',0)))
            report('EDITORIAL progress',[(name,len(list(job.glob(name+'*.json')))) for name in ['copy-','photo-','review-','ready','progress']])

def verify_discussions():
    # Never return questions, source files, IDs, private messages or Telegram API responses.
    result=command('sudo','-n','-u','vernatun-bot','node','--input-type=module',cwd=BOT,timeout=155,input="""
import dotenv from 'dotenv';
dotenv.config({path:'../.env'});
const {env}=await import('./dist/env.js');
const {createTelegramProxyAgent}=await import('./dist/telegram/proxy.js');
const {Telegram}=await import('telegraf');
const {QUESTIONS_ADMIN_CHAT_ID:id}=await import('./dist/modules/preflightPoster/meetingDiscussion.js');
const {DATA_DIR}=await import('./dist/modules/shared/paths.js');
const {parseMeetingDiscussion}=await import('./dist/modules/preflightPoster/meetingDiscussion.js');
const fs=await import('node:fs');
// Only report whether today's slot already has a Telegram receipt.
try {
  const today=new Date(Date.now()+10800000).toISOString().slice(0,10);
  const state=DATA_DIR+'/club-ideas-v1.json';
  if(fs.lstatSync(state).isFile() && fs.statSync(state).size<5000000){
    const item=JSON.parse(fs.readFileSync(state,'utf8')).find(x=>x.day===today);
    if(item?.root)console.log('DAILY_RECEIPT '+today);
  }
} catch {}
// Exercise the installed scheduler without the real chat, history or LLM.
{
  const {clubIdeas}=await import('./dist/organizer/creatorConversation.js');
  const {tmpdir}=await import('node:os');
  const temp=fs.mkdtempSync(tmpdir()+'/vernatun-ideas-');
  try {
    let now=Date.parse('2026-12-29T06:00:00Z');
    const posts=[];
    const mock={telegram:{sendMessage:async(chat,text)=>{
      if(chat!==id)throw Error('wrong destination');
      posts.push(text);
      return {message_id:posts.length};
    }}};
    const good='Снимем рилс для тех, кто боится говорить по-армянски, и покажем запись в клуб. Посчитаем, сколько новичков пришло по ролику.';
    const game='На встрече предложим игру в парах и потом выпустим пост. Посчитаем, сколько новичков пришло по ссылке.';
    const start=()=>clubIdeas(mock,{},async()=>({ok:true,content:posts.length?game:good}),temp,()=>now);
    await start().tick();
    await start().tick();
    now+=86400000;
    await start().tick();
    const ok=posts.length===2 && posts[0].endsWith(good) && !posts[1].includes(game) && /запис|визит/iu.test(posts[1]);
    console.log(ok?'DAILY_ACQUISITION_OK':'DAILY_ACQUISITION_UNVERIFIED');
  } catch {console.log('DAILY_ACQUISITION_UNVERIFIED');}
  finally {fs.rmSync(temp,{recursive:true,force:true});}
}
for(const dir of ['meeting-discussions','manual-meeting-questions']){
  try {
    const root=DATA_DIR+'/'+dir;
    const latest=fs.readdirSync(root).filter(n=>/^[0-9a-f]{64}[.]json$/.test(n))
      .map(n=>root+'/'+n).filter(f=>fs.lstatSync(f).isFile() && fs.statSync(f).mtimeMs>Date.now()-86400000)
      .sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs).slice(0,3);
    for(const file of latest){
      const v=JSON.parse(fs.readFileSync(file));
      const ok=!!parseMeetingDiscussion(v.discussion,v.topic);
      console.log('PACKET',dir,v.status,v.stage??'none',v.errorCode??'none',ok?'reviewed':'unverified',v.deliveredParts,Math.round((v.updatedAt-v.createdAt)/1000));
    }
  } catch {}
}
try {
  const {transcribeScheduleVoice}=await import('./dist/modules/schedule/voice.js');
  if(typeof transcribeScheduleVoice==='function' && (env.polzaApiKey||env.openaiApiKey)) console.log('VOICE_READY');
} catch {}
try {
  const {readQuestionFocus}=await import('./dist/modules/preflightPoster/registerMeetingQuestions.js');
  if(readQuestionFocus){
    const {fetchClubMeeting}=await import('./dist/modules/preflightPoster/registerMeetingQuestions.js');
    const active=await fetchClubMeeting(env.announceSheetWebAppUrl);
    if(active.ok){
      const note=await readQuestionFocus(active.event.topic,active.event.date,active.event.time);
      console.log(note?'FOCUS_PRESENT':'FOCUS_EMPTY');
      const {loadNextPublishedAnnounce}=await import('./dist/modules/broadcaster/lastMeetingAnnounce.js');
      const a=await loadNextPublishedAnnounce();
      if(a && note){
        const t=new Date(a.meetingStart+10800000).toISOString().slice(0,16).replace(/[^0-9]/g,'');
        const stored=JSON.parse(fs.readFileSync('/var/lib/vernatun-articles/V-'+t.slice(0,6)+'-ART-'+t.slice(6)+'/meta.json','utf8'));
        console.log(stored.focus===note?'EDITORIAL NOTE_MATCH':'EDITORIAL NOTE_CHANGED');
      }
      if(a) console.log('ANNOUNCEMENT_FOUND',a.topicTitle===active.event.topic?'MATCH':'OTHER',new Date(a.meetingStart+10800000).toISOString().slice(0,16));
    }
  }else{
    const raw=await fetch('https://docs.google.com/spreadsheets/d/1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls/export?format=csv&gid=0&range=A2:G999',{signal:AbortSignal.timeout(12000)});
    if(raw.ok && (await raw.text()).includes('Примечание к вопросам')) console.log('FOCUS_HEADER');
  }
} catch {}
// Probe the real installed handler and read-only sources without delivering
// anything, passing owner identifiers, or invoking an external model.
try {
  const {registerCreatorConversation}=await import('./dist/organizer/creatorConversation.js');
  let handler,answer="",checks=[];
  const complete=async(_,opts)=>{
    const data=opts.messages[1].content;
    for(const name of ['growth','instagram','meetings','studio','references','drafts']){
      if(data.includes(String.fromCharCode(10)+name+' {'))checks.push(name);
    }
    return {ok:true,provider:'openai',content:'OK'};
  };
  registerCreatorConversation({use:fn=>{handler=fn;}},{botCreatorTelegramUserId:1},{},'private',{complete});
  const run=async(i,text)=>handler({update:{update_id:i},chat:{id:1,type:'private'},from:{id:1},
    message:{text,message_id:i},reply:async t=>{answer=t;return {message_id:i+100};}},async()=>{});
  await run(1,'Какие у нас рилсы сегодня надо снять?');
  if(answer.includes('https://content.vernatunspeakclub.com/plan')&&!answer.includes('недоступен')){
    console.log('SECRETARY plan OK');
    // Exercise a synthetic owner mention without polling, sending or logging the board.
    let groupHandler,groupAnswer="",modelCalled=false;
    registerCreatorConversation({use:fn=>{groupHandler=fn;}},{botCreatorTelegramUserId:1},{},'group',{
      complete:async()=>{modelCalled=true;throw Error("unexpected model");}
    });
    const prompt='что там еще сегодня по плану рилсов? @vernatunbot';
    await groupHandler({update:{update_id:3},chat:{id,type:'supergroup'},from:{id:1},botInfo:{id:2,username:'vernatunbot'},
      message:{message_id:3,text:prompt,entities:[{type:'mention',offset:prompt.indexOf('@'),length:12}]},
      reply:async t=>{groupAnswer=t;return {message_id:103};}},async()=>{});
    console.log('SECRETARY agenda '+(!modelCalled && groupAnswer===answer?'OK':'unavailable'));
    await run(2,'Сводка Ситцентра, регистрации на встречи, черновики и прототипы Студии');
    for(const key of checks)console.log('SECRETARY '+key+' OK');
  }else console.log('SECRETARY plan unavailable');
} catch { console.log('SECRETARY probe unavailable'); }
const agent=createTelegramProxyAgent(env.telegramProxyUrl);
const api=new Telegram(env.botToken,agent ? {agent} : {});
try {
  const me=await api.getMe();
  const member=await api.getChatMember(id,me.id);
  const info=await api.getChat(id);
  if(info.type==='supergroup' && ['administrator','creator'].includes(member.status)) console.log('ADMIN_POST_OK');
  else if(info.type==='supergroup' && member.status==='member' && info.permissions?.can_send_messages) console.log('ADMIN_POST_OK');
} catch {}
process.exit(0);
""")
    for line in result.splitlines():
        if re.fullmatch(r'PACKET (?:meeting-discussions|manual-meeting-questions) [a-z_]{1,25} [a-z0-9-]{1,25} [a-z_]{1,35} (?:reviewed|unverified) [0-9] [0-9]{1,6}',line): report(line)
    for item in result.splitlines():
        if re.fullmatch(r'SECRETARY (plan|agenda|growth|instagram|meetings|studio|references|drafts|probe) (OK|unavailable)',item): report(item)
        if item in ('EDITORIAL NOTE_MATCH','EDITORIAL NOTE_CHANGED'): report(item)
        if re.fullmatch(r'ANNOUNCEMENT_FOUND (MATCH|OTHER) [0-9T:-]+',item): report(item)
    report('GUIDANCE','voice_ready' if 'VOICE_READY' in result else 'voice_unavailable',next((k for k in ('FOCUS_PRESENT','FOCUS_EMPTY','FOCUS_HEADER') if k in result),'sheet_unavailable'))
    report('admin destination verified','ADMIN_POST_OK' in result)
    report('daily acquisition verified','DAILY_ACQUISITION_OK' in result)
    for line in result.splitlines():
        if re.fullmatch('DAILY_RECEIPT [0-9]{4}-[0-9]{2}-[0-9]{2}',line): report('daily post confirmed',line.split()[-1])
    # Only reparse a previous failed candidate in place, without a model call.
    try:
        user=command('systemctl','show','vernatun-announce','--property=User','--value')
        require(user=='vernatun-announce','unknown service user')
        summary=command('sudo','-n','-u',user,'node','--input-type=module',cwd=WORKER.parent,timeout=25,input=r"""
import fs from 'node:fs';
import {parseDiscussionResponse,parseDiscussionReview} from './worker.mjs';
const root='/var/lib/vernatun-announce/workspaces';
const ids=fs.readdirSync(root+'/jobs').filter(x=>/^[a-f0-9-]{36}$/.test(x));
const jobs=ids.map(id=>({id,file:root+'/jobs/'+id+'/discussion-stage-timings.json'}))
  .filter(x=>fs.existsSync(x.file)).sort((a,b)=>fs.statSync(b.file).mtimeMs-fs.statSync(a.file).mtimeMs);
for(const {id,file} of jobs.slice(0,5)){
  try{
    const {timings}=JSON.parse(fs.readFileSync(file));
    if(fs.statSync(file).mtimeMs<Date.now()-86400000)continue;
    const {topic,privateHostDraft}=JSON.parse(fs.readFileSync(root+'/completed/'+id+'.json'));
    let discussion,review;
    for(const t of timings){
      if(!/^(candidate|review|repair-[12]|review-after-repair-[12])$/.test(t.stage))continue;
      let detail='invalid';
      try{
        const raw=fs.readFileSync(root+'/jobs/'+id+'/discussion-'+t.stage+'.jsonl','utf8');
        if(t.stage.startsWith('review')){
          review=parseDiscussionReview(raw,discussion);
          detail=review.verdict==='pass'?'pass':review.conflicts.length?'overlap':review.qualityIssues.length?'quality':'missing_targets';
        }else{
          const next=parseDiscussionResponse(raw,topic);
          detail='valid';
          if(review){
            const flagged=new Set([...review.conflicts.flatMap(c=>c.replaceIndexes),...review.qualityIssues.map(i=>i.index)]);
            next.questions.forEach((q,i)=>{
              const same=JSON.stringify(discussion.questions[i])===JSON.stringify(q);
              if(flagged.has(i+1)===same)detail=same?'missed_edit':'extra_edit';
            });
          }
          discussion=next;
        }
      }catch{}
      console.log('STAGE',privateHostDraft?'private':'auto',t.stage,t.status,Math.round(t.durationMs/1000),detail);
    }
  }catch{}
}
for(const {id,file} of jobs.slice(0,6)){
  const {timings}=JSON.parse(fs.readFileSync(file));
  if(timings[0]?.stage!=='candidate'||timings[0]?.status!=='failed')continue;
  const {topic}=JSON.parse(fs.readFileSync(root+'/completed/'+id+'.json'));
  const raw=fs.readFileSync(root+'/jobs/'+id+'/discussion-candidate.jsonl','utf8');
  try{if(parseDiscussionResponse(raw,topic).questions.length===20)console.log('RECOVERED_20');}catch{}
  break;
}
""")
        for line in summary.splitlines():
            if re.fullmatch(r'STAGE (private|auto) [a-z0-9-]{1,25} (failed|completed) [0-9]{1,5} [a-z_]{1,25}',line): report(line)
        report('previous candidate accepted', 'RECOVERED_20' in summary)
    except Exception: report('previous candidate unavailable')


def probe():
    services=['vernatun-bot','vernatun-announce','vernatun-miniapp']
    def status():
        result=[]
        for s in services:
            command('systemctl','is-active','--quiet',s)
            result.append(command('systemctl','show',s,'-p','MainPID','-p','NRestarts'))
        return result
    before=status()
    wait_ready()
    report('worker ready')
    for s,v in zip(services,before): report(s,v.replace(' ','').replace(chr(10),' '))
    url='https://vernatunspeakclub.com'
    def get(path):
        return command('curl','--fail','--retry','3','--retry-connrefused','--max-time','20','-LsS',url+path,timeout=120)
    report('checking public URLs')
    require(get('/'),'club home unavailable')
    require(json.loads(get('/club-app/api/health'))['ok'] is True,'calendar health')
    css=re.search(r'href="(/club-app/_next/[^"]+\.css[^"]*)"',get('/club-app/'))
    require(css and get(css[1]),'calendar styles')
    for path in ['calendar','family-invites']:
        code=command('curl','--max-time','20','-sS','-o','/dev/null','-w','%{http_code}',url+'/club-app/api/'+path)
        require(code=='401','calendar auth check')
    report('club home, agenda, CSS, authenticated routes OK')
    result=command('sudo','-n','-u','vernatun-bot','node','--input-type=module',cwd=BOT,timeout=360,input=r"""
import sharp from 'sharp';
import dotenv from 'dotenv';
dotenv.config({path:'../.env'});
process.env.VERNATUN_POSTER_NATIVE='1';
const {renderAiAnnouncePhoto}=await import('./dist/modules/preflightPoster/renderAiAnnouncePhoto.js');
const {fetchAnnouncementFromSheet,evaluateSheetAnnouncementTime,selectFutureSheetAnnouncement,DEFAULT_ANNOUNCE_SHEET_WEB_APP_URL}=await import('./dist/modules/preflightPoster/fetchAnnouncementSheet.js');
const {readTopicContext}=await import('./dist/modules/preflightPoster/topicPlanner.js');
const {env}=await import('./dist/env.js');
// Before the first upgrade, check the new read-only source against the old
// selector. After activation exercise the installed implementation itself.
const {readMeetingRows,fetchClubMeeting}=await import('./dist/modules/preflightPoster/registerMeetingQuestions.js');

// A manually entered status can block the spill formula, breaking both the
// selected-event endpoint and signed header validation. Read only A:E of the
// same club tab, never trust the stale flag and never alter the spreadsheet.
function parseMeetingRows(csv) {
  if (!csv || csv.length > 2_000_000) throw Error("invalid agenda size");
  const rows = [];
  let row = [], cell = "", quoted = false;
  csv = csv.replace(/^\uFEFF/, "");
  for (let i=0; i<csv.length; i++) {
    const c=csv[i];
    if (c === '"') {
      if (quoted && csv[i+1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && c === ",") { row.push(cell); cell = ""; }
    else if (!quoted && (c === "\n" || c === "\r")) {
      if (c === "\r" && csv[i+1] === "\n") i++;
      rows.push([...row, cell]); row=[]; cell="";
    } else cell+=c;
  }
  if (quoted) throw Error("truncated agenda");
  if (cell || row.length) rows.push([...row,cell]);
  if (rows.shift()?.slice(0,5).join("|") !== "Дата|Время|Место|Тема|Примечание" ||
      !rows.length || rows.length>1998) throw Error("agenda schema");
  return rows.flatMap((cells, i) => {
    if (!cells.some(x=>x.trim())) return [];
    if (cells.length !== 5) throw Error("invalid agenda row");
    const [date,time,place,topic,note]=cells;
    if (!topic.trim()) return [];
    const event={rowNumber:i+3,date:date.trim(),time:time.trim().replace(/^(\d{1,2})-(\d\d)$/, "$1:$2"),place:place.trim(),topic:topic.trim(),note};
    if (event.topic.length>1000 || note.length>8000 || event.place.length>1000 ||
        evaluateSheetAnnouncementTime(event,new Date())==="unknown") throw Error("invalid agenda fields");
    return [event];
  });
}

async function preUpgradeRows() {
  try { return await readTopicContext(); } catch {
    const root = "https://docs.google.com/spreadsheets/d/1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls/";
    for (const suffix of ["export?format=csv&gid=0&range=A2:E1999","gviz/tq?tqx=out:csv&gid=0&range=A2:E1999&headers=1"]) {
      try {
        const response = await fetch(root+suffix,{headers:{"Cache-Control":"no-cache"},signal:AbortSignal.timeout(12000)});
        if (!response.ok) continue;
        const rows = parseMeetingRows(await response.text());
        if (rows.length) return rows;
      } catch { /* Try only the same spreadsheet, without logging its contents. */ }
    }
    throw Error("agenda unavailable");
  }
}

let res=fetchClubMeeting ? await fetchClubMeeting(env.announceSheetWebAppUrl) : await fetchAnnouncementFromSheet(env.announceSheetWebAppUrl,{readContext:preUpgradeRows,maxAttempts:2});
if (!fetchClubMeeting && !res.ok && res.reason==='network_error' && env.announceSheetWebAppUrl===DEFAULT_ANNOUNCE_SHEET_WEB_APP_URL) {
  try { res=selectFutureSheetAnnouncement(await preUpgradeRows(),new Date()); } catch {}
}
if(!res.ok && res.reason!=='not_found') { console.log('AGENDA_'+res.reason); process.exit(0); }
const e=res.event;
if(e && evaluateSheetAnnouncementTime(e,new Date())!=='future') throw Error('old agenda');
if(e) console.log(readMeetingRows ? 'LIVE_FUTURE_EVENT' : 'PREVIEW_FUTURE_EVENT');
const photo=await sharp({create:{width:1080,height:1350,channels:3,background:'#453b32'}}).png().toBuffer();
const r=await renderAiAnnouncePhoto(photo,{title:e?.topic||'Проверка афиши',subtitle:'',date:e?.date||'',time:e?.time||'',location:e?.place||''});
if(!r.ok) { console.log('RENDER_FAILED'); process.exit(0); }
const m=await sharp(r.png).metadata();
if(m.width!==1080||m.height!==1350||m.format!=='png') throw Error('dimensions');
console.log('POSTER_OK');
""")
    for kind in ['AGENDA_'+x for x in ['missing_fields','network_error','http_error','access_denied','stale_event','parse_error']]+['RENDER_FAILED']:
        if kind in result: report('probe status',kind)
    for marker in ('LIVE_FUTURE_EVENT','PREVIEW_FUTURE_EVENT'):
        if marker in result: report('probe status',marker)
    require('POSTER_OK' in result and status()==before,'poster or process stability')
    report('schedule and non-publishing poster 1080x1350 OK, stable processes')

class Delivery:
    def __init__(self,job):
        require(job in ['bot','miniapp'],'component')
        self.mini=job=='miniapp'
        self.base=APP if self.mini else BOT.parent
        self.root=self.base/'.delivery'
        self.releases=self.root/'releases'
        self.bin=self.root/'quarantine'
        self.state=self.root/'state.json'
        self.tx=self.root/'transaction.json'
        self.pending=self.root/'incoming'
        self.targets={}
        if not self.mini: self.targets['worker.mjs']=WORKER
        module='modules/calendar/service' if self.mini else 'modules/preflightPoster/registerPreflightPoster'
        for part in ['src/'+module+'.ts']+['dist/'+module+'.'+e for e in ['js','js.map','d.ts','d.ts.map']]:
            self.targets[part]=BOT/part

        if not self.mini:
            self.targets.update({key: BOT/key for key in EXTRA})
            if BOT==Path('/opt/vernatun-bot/bot'):
                base=EDITORIAL.resolve(strict=True)
                require(EDITORIAL.is_symlink() and base.parent==EDITORIAL.parent and base.stat().st_uid==0 and
                        not base.stat().st_mode&0o022,'untrusted editorial path')
                for file in ['desk.py','produce.py']:
                    self.targets['editorial/'+file]=base/file
        for p in [self.base,self.root,self.releases,self.bin,self.pending,self.state,self.tx]:
            require(p.resolve()==p,'unexpected path alias')
        self.s=json.loads(self.state.read_text()) if self.state.exists() else {'history':[],'objects':{}}
        for key,p in self.targets.items():
            require(p.resolve()==p and p.is_file() and p.stat().st_nlink==1,'missing live module '+key)
        if self.mini:
            require((APP/'current').is_symlink(),'missing app link')
            path=(APP/'current').resolve(strict=True)
            require(path.is_relative_to(self.releases) or path.parent==APP/'releases','foreign miniapp')

    def release(self,rev):
        require(ID.fullmatch(rev),'invalid release ID')
        return inside(self.releases/rev,self.releases)

    def save(self): write(self.state,self.s)

    def show(self):
        report('current / previous',*(self.s['history'][-2:][::-1] or ['untracked baseline']))
        report('Docker: no product images, systemd; no database migrations or backup deletion')
        for d,pattern in [(BOT.parent,'.rollback-*'),(BOT.parent,'.deploy-*'),(APP/'releases','*'),(self.releases,'*')]:
            for p in d.glob(pattern):
                if d==self.releases and p.name in self.s['objects']: continue
                if re.fullmatch(r'[.a-zA-Z0-9_-]+',p.name): report('skip unmanaged',p)
        report('skip /var/backups, databases, media, worker results and state')

    def app(self,rev):
        if rev==self.s.get('baseline') and self.mini:
            legacy=Path(self.s['legacy'])
            require(legacy.parent==APP/'releases' and legacy.resolve()==legacy,'legacy app path')
            return legacy
        return self.release(rev)/'app'

    def pointers(self):
        for key,rev in zip(['current','previous'],reversed(self.s['history'][-2:])):
            link(self.root/key,self.release(rev))
            if self.mini: link(APP/key,self.app(rev))

    def check(self,rev,live=False):
        directory=self.release(rev)
        require(index(directory)==self.s['objects'][rev],'changed release contents')
        if live:
            for key,p in self.targets.items():
                if not self.mini and rev==OLD_BOT and key in EXTRA and not (directory/key).exists():
                    require(digest(p)==EXTRA[key],'unreviewed module '+key)
                else:
                    require(digest(p)==digest(directory/key),'live drift '+key)
            if self.mini: require((APP/'current').resolve()==self.app(rev),'miniapp drift')

    def protected(self,rev):
        keep=set(self.s['history'][-2:])
        for key,id in zip(['current','previous'],reversed(self.s['history'][-2:])):
            require((self.root/key).resolve()==self.release(id),'release link drift')
            if self.mini: require((APP/key).resolve()==self.app(id),'app link drift')
        for key in ['current','previous']:
            for linkpath in [self.root/key,self.base/key]:
                if linkpath.is_symlink() and linkpath.resolve().is_relative_to(self.release(rev)): return True
        return rev in keep

    def retire(self,rev,dry=False):
        orig=self.release(rev)
        q=inside(self.bin/rev,self.bin)
        if self.protected(rev): return
        require(rev in self.s['objects'],'missing inventory')
        if q.exists() and orig.exists(): raise RuntimeError('quarantine collision')
        def safe(path):
            return (not self.protected(rev) and not references(q,orig) and
                    index(path)==self.s['objects'][rev])
        if q.exists():
            if dry: report('skip pending recovery',rev); return
            q.rename(orig)
        if not orig.exists():
            if not dry: del self.s['objects'][rev]; self.save()
            return
        if not safe(orig): report('skip referenced or changed',rev); return
        if dry: report('would retire',rev); return
        orig.rename(q)
        try:
            if not safe(q):
                q.rename(orig)
                report('restored referenced or changed',rev)
                return
            shutil.rmtree(q)
        except BaseException:
            if q.exists(): q.rename(orig)
            raise
        del self.s['objects'][rev]
        self.save()
        report('removed',rev)

    def rotate(self,dry=False):
        for rev in list(self.s['objects']):
            if rev not in self.s['history'][-2:]: self.retire(rev,dry)

    def clean_stage(self):
        stage=inside(self.pending,self.root)
        if not stage.exists(): return
        q=inside(self.bin/'incoming',self.bin)
        require(not q.exists(),'pending cleanup')
        if not stage.is_dir() or stage.stat().st_uid!=os.getuid() or stage.is_mount(): raise RuntimeError('foreign staging path')
        if not (stage/'.owned').is_file():
            if not any(stage.iterdir()): stage.rmdir(); return
            raise RuntimeError('unmarked temporary folder')
        require((stage/'.owned').read_text()=='vernatun-ci-v1','unknown stage')
        require(not references(q,stage),'active staging path')
        index(stage)
        stage.rename(q)
        try:
            require(not references(q,stage),'busy temporary folder')
            index(q)
            shutil.rmtree(q)
        except BaseException:
            if q.exists(): q.rename(stage)
            raise
        report('removed checked incoming directory')

    def install(self,rev,rollback=False):
        self.check(rev)
        source=self.release(rev)
        report('activating',rev,'rollback',rollback)
        if not rollback: wait_ready(True)
        command('systemctl','stop','vernatun-bot',timeout=160)
        if not rollback and not fresh(True):
            command('systemctl','start','vernatun-bot')
            raise RuntimeError('queue changed during switch')
        if not self.mini: command('systemctl','stop','vernatun-announce',timeout=210)
        editorial=not self.mini and BOT==Path('/opt/vernatun-bot/bot')
        try:
            if editorial: command('systemctl','stop',*TIMERS)
            self.copy_modules(source)
        finally:
            if editorial: command('systemctl','start',*TIMERS)
        if self.mini:
            link(APP/'current',self.app(rev))
            command('systemctl','restart','vernatun-miniapp')
        else:
            meta=BOT/'.deployed-revision'
            require(meta.is_file() and not meta.is_symlink(),'bot metadata')
            meta.write_text(rev+'\n')
            command('systemctl','start','vernatun-announce')
        command('systemctl','start','vernatun-bot')
        time.sleep(10)
        self.check(rev,True)

    def copy_modules(self,source):
        for key,p in self.targets.items():
            src=source/key
            info=p.stat()
            temp=p.with_name('.'+p.name+'.vernatun-new')
            require(not temp.is_symlink(),'unsafe install target')
            with temp.open('wb') as out,src.open('rb') as data:
                shutil.copyfileobj(data,out)
                os.fchmod(out.fileno(),stat.S_IMODE(info.st_mode))
                os.fchown(out.fileno(),info.st_uid,info.st_gid)
                os.fsync(out.fileno())
            os.replace(temp,p)

    def recover(self):
        if not self.tx.exists(): return
        x=json.loads(self.tx.read_text())
        if self.s['history'][-1]!=x['new']:
            report('rollback',x['old'])
            unchanged=all(digest(p)==digest(self.release(x['old'])/key) for key,p in self.targets.items())
            if unchanged and (not self.mini or (APP/'current').resolve()==self.app(x['old'])):
                command('systemctl','start','vernatun-announce','vernatun-bot','vernatun-miniapp')
            else: self.install(x['old'],rollback=True)
            probe()
            report('rollback OK')
        self.pointers()
        self.tx.unlink()

    def switch(self,rev):
        old=self.s['history'][-1]
        write(self.tx,{'old':old,'new':rev})
        try:
            self.install(rev)
            probe()
            if not self.mini and BOT==Path('/opt/vernatun-bot/bot'): inspect_editorial()
            self.s['history'].append(rev)
            self.s['history']=self.s['history'][-32:]
            self.save()
            self.pointers()
            self.tx.unlink()
        except BaseException:
            self.s=json.loads(self.state.read_text())
            self.recover()
            raise

    def expand_baseline(self):
        if self.mini or self.s['history'][-1]!=OLD_BOT: return
        self.check(OLD_BOT,True)
        # Snapshot the same live version with the additional verified modules.
        dest=self.release(BASELINE)
        snapshot=self.pending/'expanded'
        snapshot.mkdir()
        for key,p in self.targets.items():
            (snapshot/key).parent.mkdir(parents=True,exist_ok=True)
            shutil.copy2(p,snapshot/key)
        manifest=index(snapshot)
        self.check(OLD_BOT,True)
        if dest.exists():
            require(index(dest)==manifest==self.s['objects'].get(BASELINE),'baseline collision')
        else:
            self.s['objects'][BASELINE]=manifest
            self.save()
            snapshot.rename(dest)
        self.check(BASELINE,True)
        self.s['history'].append(BASELINE)
        self.save()
        self.pointers()
        report('verified expanded rollback baseline',BASELINE)

    def initialize(self):
        if self.s['history']: return
        rev=(APP/'current').resolve().name if self.mini else (BOT/'.deployed-revision').read_text().strip()
        initial={'dist/modules/calendar/service.js':'70bf85963c79736ee412a47856e19858e850e320f998279bc341d1feef1c6d0a'} if self.mini else {
            'worker.mjs':'fdd30c9dfa4c3529c23b3ef57a5deb658e11d793715f65f962b38b26aa666252',
            'dist/modules/preflightPoster/registerPreflightPoster.js':'8b45425af89b67092e3e23429ee6f441b2f95cec0e55fd11e77dc595bd5e8d3e'}
        if BOT==Path('/opt/vernatun-bot/bot'):
            for key,expected in initial.items(): require(digest(self.targets[key])==expected,'unreviewed live code '+key)
        directory=self.release(rev)
        require(not directory.exists(),'unmanaged release collision')
        snapshot=self.pending/'baseline'
        snapshot.mkdir()
        for key,p in self.targets.items():
            (snapshot/key).parent.mkdir(parents=True,exist_ok=True)
            shutil.copy2(p,snapshot/key)
        self.s.update(baseline=rev,history=[rev],legacy=str((APP/'current').resolve()) if self.mini else '')
        self.s['objects'][rev]=index(snapshot)
        snapshot.rename(directory)
        self.save()
        self.pointers()

    def stage(self,rev,packed,expanded,sha):
        path=self.pending/'payload.tgz'
        report('preflight passed, receiving CI artifact')
        print('READY_FOR_ARCHIVE',flush=True)
        with path.open('xb') as out:
            left=packed
            while left:
                block=sys.stdin.buffer.read(min(262144,left))
                require(block,'incomplete transfer')
                out.write(block)
                left-=len(block)
        require(digest(path)==sha,'transfer checksum')
        report('artifact checksum OK')
        new=self.pending/'candidate'
        new.mkdir()
        with tarfile.open(path) as t:
            remaining=expanded
            for item in t:
                key=Path(item.name)
                remaining-=((item.size+4095)//4096+2)*4096
                require(remaining>=0 and not key.is_absolute() and '..' not in key.parts and
                        (item.isdir() or item.isfile()),'unsafe archive entry')
                if item.isdir(): continue
                require(str(key) in self.targets or str(key)=='lock.sha256' or
                        (self.mini and key.parts[:2]==('app','miniapp')),'unexpected file')
                dest=new/key
                dest.parent.mkdir(parents=True,exist_ok=True)
                with dest.open('xb') as out: shutil.copyfileobj(t.extractfile(item),out)
                dest.chmod(0o755 if item.mode&0o111 else 0o644)
        require((new/'lock.sha256').read_text().strip()==digest(BOT/'package-lock.json'),'dependency drift')
        for key in self.targets:
            require((new/key).stat().st_size,'missing candidate file')
            if key.endswith(('.js','.mjs')): command('node','--input-type=module','--check',input=(new/key).read_text(),cwd=BOT)
        if self.mini:
            require((new/'app/miniapp/server.js').is_file() and (new/'app/miniapp/.next/static').is_dir(),'miniapp build')
            for root,dirs,_ in os.walk(new): Path(root).chmod(0o755)
        return new

    def execute(self,rev,mode,packed,expanded,sha):
        dry=mode=='preview'
        require(mode in ['preview','apply'] and ID.fullmatch(rev),'invalid mode/revision')
        size=sum(p.stat().st_size for p in self.targets.values())
        disk=shutil.disk_usage(self.base)
        report('free_before_bytes',disk.free,'used_before_bytes',disk.used,'target',rev)
        try:
            space(disk.total,disk.free,disk.used,packed,expanded,size)
            self.show()
            if dry:
                if not self.s['history']:
                    report('live baseline', (APP/'current').resolve().name if self.mini else (BOT/'.deployed-revision').read_text().strip())
                else: self.check(self.s['history'][-1],True)
                require(not self.tx.exists(),'interrupted transaction, recover in apply')
                self.rotate(True)
                if not self.mini and BOT==Path("/opt/vernatun-bot/bot"): inspect_editorial(); verify_discussions()
                probe()
                report('preview OK, uploaded 0 bytes of release data, removed none')
                return
            for d in [self.root,self.releases,self.bin]:
                d.mkdir(exist_ok=True,mode=0o755 if self.mini and d!=self.bin else 0o700)
                require(d.stat().st_uid==os.getuid() and not d.stat().st_mode & 0o022,'untrusted delivery directory')
                if self.mini and d!=self.bin: d.chmod(0o755)
            self.recover()
            if (self.bin/'incoming').exists():
                require(not self.pending.exists(),'staging collision')
                inside(self.bin/'incoming',self.bin).rename(self.pending)
            self.clean_stage()
            self.pending.mkdir(mode=0o700)
            (self.pending/'.owned').write_text('vernatun-ci-v1')
            try:
                candidate=self.stage(rev,packed,expanded,sha)
                if self.mini or fresh():
                    probe()
                else:
                    # Only a pinned baseline or an exact prior manifest may be replaced.
                    wait_ready(True)
                    for service in ['vernatun-bot','vernatun-announce','vernatun-miniapp']:
                        command('systemctl','is-active','--quiet',service)
                    report('pre-switch: idle worker with delayed login, required full post-switch check')
                self.initialize()
                self.expand_baseline()
                self.check(self.s['history'][-1],True)
                if self.s['history'][-1]==rev:
                    probe()
                    report('already deployed')
                else:
                    before=shutil.disk_usage(self.base)
                    space(before.total,before.free,before.used,0,0,size)
                    directory=self.release(rev)
                    if directory.exists():
                        self.check(rev)
                        require(index(candidate)==self.s['objects'][rev],'different build for existing revision')
                    else:
                        self.s['objects'][rev]=index(candidate)
                        self.save()
                        candidate.rename(directory)
                    self.switch(rev)
                    if (not self.mini and BOT==Path('/opt/vernatun-bot/bot') and
                            self.s['history'][-2]=='8f27c9ed21eddda946f5e838f0f5e163054cd0be'):
                        try: verify_first_illustration()
                        except Exception: report('EDITORIAL drawing check unavailable')
                self.pointers()
                self.rotate()
                self.show()
                if not self.mini and BOT==Path("/opt/vernatun-bot/bot"):
                    try: verify_discussions(); inspect_editorial(); verify_catalogs()
                    except Exception: report('supplementary read-only checks unavailable')
                report('release health OK')
            finally:
                self.clean_stage()
        finally:
            end=shutil.disk_usage(self.base)
            report('free_after_bytes',end.free,'used_after_bytes',end.used,'change_bytes',end.used-disk.used)

if __name__=='__main__':
    os.umask(0o077)
    signal.signal(signal.SIGTERM,lambda *_:sys.exit(143))
    try:
        job,mode,revision,packed,expanded,sha=sys.argv[1:]
        Delivery(job).execute(revision,mode,int(packed),int(expanded),sha)
    except BaseException as exc:
        report('FAILED',type(exc).__name__,str(exc)[:180] if isinstance(exc,RuntimeError) else
               exc.cmd[0] if isinstance(exc,subprocess.SubprocessError) and hasattr(exc,'cmd') else '')
        sys.exit(1)
