"""Run the actual tar staging and switch transaction against temporary fake services."""
import hashlib,io,os,shutil,sys,tarfile,tempfile
from pathlib import Path
from unittest.mock import patch
import remote as r

def exercise(base,job):
    bot=base/'bot'
    app=base/'app'
    worker=base/'worker.mjs'
    bot.mkdir()
    legacy=app/'releases'/('a'*40)
    legacy.mkdir(parents=True)
    (legacy/'legacy').write_text('unmanaged')
    (app/'current').symlink_to(legacy)
    (bot/'.deployed-revision').write_text('a'*40)
    (bot/'package-lock.json').write_text('lock')
    (bot/'data').mkdir()
    (bot/'data/users.csv').write_text('protected')
    payload=base/'bundle'
    payload.mkdir()
    module='modules/calendar/service' if job=='miniapp' else 'modules/preflightPoster/registerPreflightPoster'
    for rel in ['src/'+module+'.ts',*['dist/'+module+'.'+ext for ext in ['js','js.map','d.ts','d.ts.map']]]:
        for directory in [bot,payload]:
            f=directory/rel
            f.parent.mkdir(parents=True,exist_ok=True)
            f.write_text('const initial=true;')
    if job=='bot':
        for rel in r.EXTRA:
            for directory in [bot,payload]:
                f=directory/rel
                f.parent.mkdir(parents=True,exist_ok=True)
                f.write_text('const initial=true;')
    worker.write_text('old')
    if job=='bot': (payload/'worker.mjs').write_text('const current=true;')
    else:
        (payload/'app/miniapp/.next/static').mkdir(parents=True)
        (payload/"app/miniapp/.next/static/site.css").write_text("body{}")
        (payload/'app/miniapp/server.js').write_text('module.exports={};')
    (payload/'lock.sha256').write_text(r.digest(bot/'package-lock.json'))
    contents=io.BytesIO()
    with tarfile.open(fileobj=contents,mode='w:gz') as t: t.add(payload,arcname='.')
    data=contents.getvalue()
    with patch.multiple(r,BOT=bot,APP=app,WORKER=worker,probe=lambda:None,wait_ready=lambda *a:None,
            fresh=lambda *_:True,command=lambda *a,**kw:'',references=lambda *args:False),patch('remote.time.sleep'),patch('remote.shutil.disk_usage',return_value=type('Disk',(),dict(total=60*r.GIB,free=22*r.GIB,used=38*r.GIB))()):
        for key,mode in [('b','preview'),('b','apply'),('b','apply'),('c','apply'),('d','apply')]:
            sys.stdin=type('Input',(),{'buffer':io.BytesIO(data)})()
            d=r.Delivery(job)
            d.execute(key*40,mode,len(data),1024*1024,hashlib.sha256(data).hexdigest())
            if mode=='preview': assert not d.root.exists()
        assert len(list(d.releases.iterdir()))==2
        assert (d.root/'current').resolve().name=='d'*40 and (d.root/'previous').resolve().name=='c'*40
        assert not d.pending.exists() and not list(d.bin.iterdir())
        assert (bot/'data/users.csv').read_text()=='protected' and (legacy/'legacy').is_file()
        if job=='miniapp': assert (app/'current/miniapp/server.js').is_file()
        else: assert worker.read_text()=='const current=true;'

for job in ('bot','miniapp'):
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp).resolve(),job)
        print('FULL ROTATION TEST OK',job)

# Upgrade the exact previous manifest and check recovery after a failed probe.
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp).resolve()
    bot=root/'bot'
    bot.mkdir()
    worker=root/'worker.mjs'
    worker.write_text('initial')
    (bot/'.deployed-revision').write_text(r.OLD_BOT)
    for rel in ['src/modules/preflightPoster/registerPreflightPoster.ts',*['dist/modules/preflightPoster/registerPreflightPoster.'+ext for ext in ['js','js.map','d.ts','d.ts.map']]]:
        p=bot/rel
        p.parent.mkdir(parents=True,exist_ok=True)
        p.write_text('initial')
    with patch.multiple(r,BOT=bot,APP=root/'miniapp',WORKER=worker,command=lambda *a,**kw:'',fresh=lambda *_:True,wait_ready=lambda *_:None),patch('remote.time.sleep'):
        with patch('remote.EXTRA',{}):
            d=r.Delivery('bot')
            d.pending.mkdir(parents=True)
            d.releases.mkdir()
            d.initialize()
        extra=bot/'src/check.ts'
        extra.write_text('initial')
        with patch('remote.EXTRA',{'src/check.ts':r.digest(extra)}):
            d=r.Delivery('bot')
            extra.write_text('unverified')
            try: d.expand_baseline()
            except RuntimeError: pass
            else: raise AssertionError('accepted drift')
            extra.write_text('initial')
            d.expand_baseline()
            d.expand_baseline()
            new='e'*40
            shutil.copytree(d.release(r.BASELINE),d.release(new))
            (d.release(new)/'src/check.ts').write_text('new')
            d.s['objects'][new]=r.index(d.release(new))
            d.save()
            with patch('remote.probe',side_effect=[RuntimeError('health'),None]):
                try: d.switch(new)
                except RuntimeError as e: assert str(e)=='health'
                else: raise AssertionError('expected failed probe')
            assert extra.read_text()=='initial' and d.s['history'][-1]==r.BASELINE
            d.check(r.BASELINE,True)
            print('OK expanded bot baseline, drift rejection, verified rollback')
