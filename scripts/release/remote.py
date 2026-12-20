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

def question_preview():
    for name in ['manual-meeting-questions','meeting-discussions']:
        folder=BOT/'data'/name
        if folder.resolve()!=folder: continue
        for p in sorted(folder.glob('*.json'),key=lambda p:p.stat().st_mtime,reverse=True)[:4]:
            if p.is_symlink() or p.stat().st_size>150000: continue
            data=json.loads(p.read_bytes())
            labels=['sent','failed','failed_no_retry','pending','generating','claimed','sending','delivery','generation','sheet','candidate','review','repair-1','repair-2','review-after-repair-1','review-after-repair-2','discussion_timeout','discussion_unavailable','worker_unavailable','queue_full','cancelled','caller_timeout','invalid_result','generation_unavailable','sheet_unavailable','delivery_failed']
            report('check',name,*[x if x in labels else '-' for x in [data.get(k) for k in ['status','failurePhase','errorCode','stage']]],'has_draft',bool(data.get('discussion')))
    jobs=QUEUE/'workspaces/jobs'
    if jobs.resolve()!=jobs: return
    for p in sorted(jobs.glob('*/discussion-stage-timings.json'),key=lambda p:p.stat().st_mtime,reverse=True)[:6]:
        if p.resolve()!=p or p.stat().st_size>20000: continue
        report('discussion timings',[(x['stage'],int(x['durationMs']),x.get('status')=='completed') for x in json.loads(p.read_bytes())['timings'] if re.fullmatch('candidate|review|repair-[12]|review-after-repair-[12]',x.get('stage',''))])

        if p.parent.name.isascii() and re.fullmatch('[a-f0-9-]{36}',p.parent.name):
            f=p.parent/'discussion-candidate.jsonl'
            if f.resolve()!=f or not f.is_file() or f.stat().st_size>2000000: continue
            try:
                events=[json.loads(x) for x in f.read_text().splitlines() if x.strip()]
                messages=[str(x['item']['text']) for x in events if x.get('type')=='item.completed' and x.get('item',{}).get('type')=='agent_message']
                if not messages:
                    report('candidate no final',any(x.get('type') in ['error','turn.failed'] for x in events))
                    continue
                data=json.loads(messages[-1].strip().removeprefix('```json').removesuffix('```'))
                pairs=data['questions']
                report('candidate size',len(pairs),'checks',all(data['checks'].values()))
                for lang,letters,marks in [('hy','[Ա-Ֆա-և]','[՞?？]'),('ru','[А-Яа-яёЁ]','[?？]$')]:
                    rows=[q[lang].strip() for q in pairs]
                    report('validation',lang,'short',sum(len(x)<20 for x in rows),'letters',sum(len(re.findall(letters,x))<15 for x in rows),'no question mark',sum(not re.search(marks,x) for x in rows),'repeated',len(set(rows))<len(rows))
            except Exception: report('candidate malformed')
    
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
    result=command('sudo','-n','-u','vernatun-bot','node','--input-type=module',cwd=BOT,timeout=360,input="""
import sharp from 'sharp';
import dotenv from 'dotenv';
dotenv.config({path:'../.env'});
process.env.VERNATUN_POSTER_NATIVE='1';
const {renderAiAnnouncePhoto}=await import('./dist/modules/preflightPoster/renderAiAnnouncePhoto.js');
const {fetchAnnouncementFromSheet}=await import('./dist/modules/preflightPoster/fetchAnnouncementSheet.js');
const {readTopicContext}=await import('./dist/modules/preflightPoster/topicPlanner.js');
const {env}=await import('./dist/env.js');
const res=await fetchAnnouncementFromSheet(env.announceSheetWebAppUrl,{readContext:()=>readTopicContext(),maxAttempts:2});
if(!res.ok && res.reason!=='not_found') { console.log('AGENDA_'+res.reason); process.exit(0); }
const e=res.event;
const photo=await sharp({create:{width:1080,height:1350,channels:3,background:'#453b32'}}).png().toBuffer();
const r=await renderAiAnnouncePhoto(photo,{title:e?.topic||'Проверка афиши',subtitle:'',date:e?.date||'',time:e?.time||'',location:e?.place||''});
if(!r.ok) { console.log('RENDER_FAILED'); process.exit(0); }
const m=await sharp(r.png).metadata();
if(m.width!==1080||m.height!==1350||m.format!=='png') throw Error('dimensions');
console.log('POSTER_OK');
""")
    for kind in ['AGENDA_'+x for x in ['missing_fields','network_error','http_error','access_denied','stale_event','parse_error']]+['RENDER_FAILED']:
        if kind in result: report('probe status',kind)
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
            for key,p in self.targets.items(): require(digest(p)==digest(directory/key),'live drift '+key)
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
            self.s['history'].append(rev)
            self.s['history']=self.s['history'][-32:]
            self.save()
            self.pointers()
            self.tx.unlink()
        except BaseException:
            self.s=json.loads(self.state.read_text())
            self.recover()
            raise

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
                if not self.mini and BOT==Path("/opt/vernatun-bot/bot"): question_preview()
                if not self.s['history']:
                    report('live baseline', (APP/'current').resolve().name if self.mini else (BOT/'.deployed-revision').read_text().strip())
                else: self.check(self.s['history'][-1],True)
                require(not self.tx.exists(),'interrupted transaction, recover in apply')
                self.rotate(True)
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
                self.pointers()
                self.rotate()
                self.show()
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
