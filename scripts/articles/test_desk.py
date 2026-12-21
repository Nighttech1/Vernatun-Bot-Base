import unittest,tempfile,datetime
from unittest.mock import patch
import desk,produce
from desk import topics, requested, sha, read, atomic, import_ready, Path

def sample():
    header=['ID']+['']*5+['Тема статьи']
    row=['V-202612-ART-1406','','','','Образование','','Бесплатные курсы армянского языка','','Как выбрать курс','','https://www.example.org/a https://www.example.org/b','','','В очереди']+['']*7+['Факты\nВопрос?']
    return ','.join(header)+'\n'+','.join(row)
def fake(task, data, images=(),art=False):
    if images:
        assert len(images)==2
        return dict(facts=True,images=True,layout=True,copy=True,remarks=[]),'editor'
    section=[dict(type='p',text='Первый абзац про учёбу. '*12),dict(type='image',query='Yerevan',alt='Класс',visual='Школа'),dict(type='h2',text='Как выбрать'),dict(type='p',text='Второй абзац про учёбу. '*14)]
    return dict(title='Зимняя школа в Армении',description='Как выбрать программу и понять, сколько времени понадобится.',slug='test-article',blocks=section*2),'writer'
class DeskTests(unittest.TestCase):
    def setUp(self):
        self.day=datetime.date(2026,12,14)
        self.meta=list(topics(sample(),self.day))[0]
    def test_intake(self):
        self.assertFalse(list(topics(sample(),self.day+datetime.timedelta(days=7))))
        self.assertFalse(list(topics(sample().replace('Образование','Другой тег'),self.day)))
        self.assertFalse(list(topics(sample().replace('В очереди','Выпущено'),self.day)))
        self.assertFalse(list(topics(sample().replace('https:','file:'),self.day)))
    def test_loop(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(produce,'run',fake), patch.object(produce,'image',lambda b,s:(b'\xff\xd8\xff'+bytes([len(s)])*10000,'CC0')):
            root=Path(tmp)
            d=root/self.meta['id'];d.mkdir();atomic(d/'meta.json',self.meta)
            for rev in (1,2):
                work=root/(d.name+'-'+str(rev));work.mkdir()
                produce.generate(self.meta,requested(d),work)
                import_ready(d,root)
                a=d/'article.json'
                self.assertEqual(read(a)['revision'],rev)
                with patch.object(produce,'JOBS',root):
                    produce.release_staging(d)
                    self.assertTrue((work/'collected.json').exists())
                    self.assertFalse(list(work.glob('*.jpg')))
                    self.assertTrue(all((d/b['file']).is_file() for b in read(a)['blocks'] if b['type']=='image'))
                self.assertIsNone(requested(d))
                vote=d/f'decision-{rev}.json'
                decision=dict(id=d.name,revision=rev,hash='wrong',action='changes',comment='Проще')
                atomic(vote,decision)
                self.assertIsNone(requested(d))
                decision.update(hash=sha(a.read_bytes()))
                if rev==2: decision.update(action='approve')
                atomic(vote,decision)
            self.assertIsNone(requested(d))
            self.assertTrue((d/'article-1.json').exists())
    def test_rejected(self):
        def reject(*args):
            a,t=fake(*args)
            if t=='editor': a['images']=False
            return a,t
        with tempfile.TemporaryDirectory() as tmp, patch.object(produce,'run',reject), patch.object(produce,'image',lambda b,s:(b'\xff\xd8\xff'+bytes([len(s)])*10000,'CC0')):
            with self.assertRaises(produce.StageError): produce.generate(self.meta,(1,{},''),Path(tmp))
            self.assertFalse((Path(tmp)/'ready.json').exists())
            self.assertEqual(read(Path(tmp)/'edit.json')['next'],2)

class MeetingArticleTests(unittest.TestCase):
    def test_next_only(self):
        self.assertFalse(desk.upcoming(next(topics(sample(),datetime.date(2026,12,14)))))
        self.assertFalse(desk.upcoming(dict(id='V-202012-ART-222000',kind='meeting',title='Test',publishedAt='past',start=1608656400000)))

    def test_meeting(self):
        meta=dict(id='V-209912-ART-222000',kind='meeting',title='Пока мы вместе',focus='среди своих',tag=desk.TAGS[0],
                  start=int(datetime.datetime(2099,12,22,17,tzinfo=datetime.timezone.utc).timestamp()*1000),publishedAt='2026-12-21T11:00:00Z')
        self.assertTrue(desk.upcoming(meta))
        draft,_=fake('',{})
        draft.update(questions=[f'Как поступил бы участник {i}?' for i in range(7)],sources=[dict(url='https://example.org/a'),dict(url='https://example.org/b')])
        for qs in [draft['questions'][:-1],draft['questions']*2,draft['questions'][:1]*7,['А что? Зачем?']*7]:
            with self.assertRaises(ValueError): produce.meeting_copy(dict(draft,questions=qs))
        def ai(task,data,images=()):
            self.assertEqual(data['topic']['focus'],'среди своих')
            if images: return dict(facts=True,layout=True,images=True,copy=True,meeting=True,armenian=True,questions=True,remarks=[]),'second'
            return draft,'first'
        with tempfile.TemporaryDirectory() as tmp,patch.object(produce,'run',ai),patch.object(produce,'image',lambda b,s:(b'\xff\xd8\xff'+bytes([len(s)])*10000,'CC0')):
            root=Path(tmp)
            d=root/meta['id'];d.mkdir();atomic(d/'meta.json',meta)
            desk.ensure_group(d,root)
            self.assertEqual(d.stat().st_mode&0o777,0o750)
            self.assertEqual((d/'meta.json').stat().st_mode&0o777,0o640)
            work=root/(d.name+'-1');work.mkdir()
            produce.generate(meta,requested(d),work)
            import_ready(d,root)
            a=read(d/'article.json')
            self.assertEqual(a['blocks'][-8]['text'],desk.HEADING)
            self.assertTrue(a['blocks'][-1]['text'].startswith('7. '))
            self.assertNotIn('focus',a)
            a['blocks'].pop()
            with self.assertRaises(ValueError): desk.validate(a,meta,1)
