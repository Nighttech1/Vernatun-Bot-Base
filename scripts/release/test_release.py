import tempfile,unittest
from pathlib import Path
from unittest.mock import patch
import remote as r

class Tests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base=Path(tmp.name).resolve()
        self.root=self.base/'bot'
        for k,v in dict(EXTRA={},BOT=self.root,WORKER=self.base/'worker.mjs',APP=self.base/'app').items():
            ctx=patch.object(r,k,v)
            ctx.start()
            self.addCleanup(ctx.stop)
        for path in [r.WORKER,self.root/'src/modules/preflightPoster/registerPreflightPoster.ts',
                *[self.root/('dist/modules/preflightPoster/registerPreflightPoster.'+ext) for ext in ['js','js.map','d.ts','d.ts.map']]]:
            path.parent.mkdir(parents=True,exist_ok=True)
            path.write_text('initial')
        self.a,self.b,self.c=['abcd'[i]*40 for i in range(3)]
        (self.root/'.deployed-revision').write_text(self.a)
        self.d=r.Delivery('bot')
        for p in [self.d.root,self.d.releases,self.d.bin,self.d.pending]: p.mkdir()
        self.d.initialize()
        for rev in [self.b,self.c]:
            p=self.d.release(rev)
            p.mkdir()
            (p/'worker.mjs').write_text(rev)
            self.d.s['objects'][rev]=r.index(p)
        self.d.save()
        self.changes=[]
        def install(rev,rollback=False):
            self.changes.append(rev)
            r.WORKER.write_text('initial' if rev==self.a else rev)
        self.d.install=install
    def test_delayed_login_is_not_an_active_job(self):
        for key in ['queue','running']: (self.base/key).mkdir()
        with patch('remote.QUEUE',self.base):
            status=self.base/'worker-status.json'
            data=dict(version=1,busy=False,ready=False,updatedAt=int(r.time.time()*1000))
            r.write(status,data)
            self.assertTrue(r.fresh(True))
            self.assertFalse(r.fresh())
            for key in ['queue','running']:
                job=self.base/key/'job.json'
                job.touch()
                self.assertFalse(r.fresh(True))
                job.unlink()
            for flag in [dict(busy=True),dict(updatedAt=0)]:
                r.write(status,{**data,**flag})
                self.assertFalse(r.fresh(True))

    def test_no_space_before_switch(self):
        with patch('remote.shutil.disk_usage',return_value=type('D',(),dict(total=60*r.GIB,free=8*r.GIB,used=52*r.GIB))()):
            with self.assertRaisesRegex(RuntimeError,'threshold'): self.d.execute(self.b,'apply',12,12,'')
        self.assertEqual(self.changes,[])
        with self.assertRaises(RuntimeError): r.space(100*r.GIB,10*r.GIB,90*r.GIB,0,0,1)
    def test_failed_health(self):
        with patch('remote.probe',side_effect=[RuntimeError('health'),None]):
            with self.assertRaisesRegex(RuntimeError,'health'): self.d.switch(self.b)
        self.assertEqual(self.changes,[self.b,self.a])
        self.assertEqual(self.d.s['history'],[self.a])
        self.assertFalse(self.d.tx.exists())
    def test_rotation_and_interrupt(self):
        r.WORKER.write_text('interrupted')
        r.write(self.d.tx,dict(old=self.a,new=self.b))
        with patch('remote.probe'):
            self.d.recover()
            self.d.recover()
            self.assertEqual(self.changes,[self.a])
            self.d.switch(self.b)
            self.d.switch(self.c)
        with patch('remote.references',side_effect=[False,True]):
            self.d.rotate()
        self.assertTrue(self.d.release(self.a).exists())
        self.d.release(self.a).rename(self.d.bin/self.a)
        with patch('remote.references',return_value=False):
            self.d.rotate()
            self.d.rotate()
        self.assertEqual({p.name for p in self.d.releases.iterdir()},{self.b,self.c})
        self.assertEqual((self.d.root/'previous').resolve(),self.d.release(self.b))
    def test_foreign_and_modified(self):
        with self.assertRaises(RuntimeError): self.d.retire('../other')
        other=self.base/'other'
        other.mkdir()
        (other/'db').write_text('safe')
        escape=self.d.releases/('d'*40)
        escape.symlink_to(other)
        with self.assertRaises(RuntimeError): self.d.retire(escape.name)
        (self.d.release(self.b)/'unexpected').write_text('data')
        with patch('remote.references',return_value=False): self.d.retire(self.b)
        self.assertTrue((self.d.release(self.b)/'unexpected').exists())
        self.assertEqual((other/'db').read_text(),'safe')
if __name__=='__main__': unittest.main()
