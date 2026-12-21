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

    def test_reading_budget(self):
        a=dict(title='Пока мы вместе',tag='Жизнь диаспоры',description='Вступление',sources=[dict(title='example.org')],
               blocks=[dict(type='p',text='Вступление'),dict(type='image',alt='Наш дом',rights='Вернатун'),
                       dict(type='h2',text=desk.HEADING),dict(type='p',text='7. Кто здесь свой?')])
        self.assertEqual(desk.word_count(a),21)
        a['blocks'].insert(1,dict(type='p',text='տուն '*699))
        self.assertEqual(desk.word_count(a),desk.MAX_WORDS)
        with tempfile.TemporaryDirectory() as tmp:
            d=Path(tmp)/'V-209912-ART-222000'
            d.mkdir()
            a.update(status='review',revision=1)
            atomic(d/'article.json',a)
            self.assertIsNone(requested(d))
            a['blocks'][-1]['text']+=' слово'
            atomic(d/'article.json',a)
            self.assertEqual(desk.word_count(a),721)
            self.assertEqual(requested(d)[0],2)
            atomic(d/'telegram-1.json',dict(sent=True))
            self.assertIsNone(requested(d))

    @patch.object(produce,'live_focus',return_value='среди своих')
    def test_meeting(self,focus):
        meta=dict(id='V-209912-ART-222000',kind='meeting',title='Пока мы вместе',focus='старое пояснение',tag=desk.TAGS[0],
                  start=int(datetime.datetime(2099,12,22,17,tzinfo=datetime.timezone.utc).timestamp()*1000),publishedAt='2026-12-21T11:00:00Z')
        self.assertTrue(desk.upcoming(meta))
        draft,_=fake('',{})
        draft.update(questions=[f'Как поступил бы участник {i}?' for i in range(7)],sources=[dict(url='https://example.org/a'),dict(url='https://example.org/b')])
        for qs in [draft['questions'][:-1],draft['questions']*2,draft['questions'][:1]*7,['А что? Зачем?']*7]:
            with self.assertRaises(ValueError): produce.meeting_copy(dict(draft,questions=qs))
        calls=[]
        def ai(task,data,images=()):
            self.assertEqual(data['topic']['focus'],'среди своих')
            if task==produce.POLISH: return data['article'],'polish'
            if images: return dict(facts=True,layout=True,images=True,copy=True,meeting=True,armenian=True,questions=True,focusUsed=True,noFoodDrift=True,remarks=[]),'second'
            calls.append(task)
            if len(calls)==1:
                return dict(draft,blocks=draft['blocks']+[dict(type='p',text='мы '*280)]*2),'oversized'
            self.assertIn('Сократи',data['editorFeedback'][0])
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
            self.assertEqual(len(calls),2)
            self.assertEqual(focus.call_count,2)
            self.assertTrue(a['topicChecked'])
            self.assertEqual(a['briefVersion'],desk.focus_signature(meta,'среди своих'))
            self.assertIsNone(requested(d))
            legacy=dict(a); legacy.pop('topicChecked')
            atomic(d/'article.json',legacy)
            self.assertEqual(requested(d)[0],2)
            atomic(d/'decision-1.json',dict(action='approve'))
            self.assertIsNone(requested(d))
            self.assertFalse((work/'copy-0.json').exists())
            self.assertLessEqual(desk.word_count(a),720)
            self.assertEqual(a['blocks'][-8]['text'],desk.HEADING)
            self.assertTrue(a['blocks'][-1]['text'].startswith('7. '))
            self.assertNotIn('focus',a)
            a['blocks'].pop()
            with self.assertRaises(ValueError): desk.validate(a,meta,1)

class FocusTests(unittest.TestCase):
    meta=dict(kind='meeting',title='Пока мы вместе',id='V-202612-ART-222000',tag=desk.TAGS[0],
              start=int(datetime.datetime(2026,12,22,17,tzinfo=datetime.timezone.utc).timestamp()*1000),
              focus='Дружба и близость. В конце армянский тост за этим столом.')
    header='Дата,Время,Место,Тема,Примечание,Статус,Примечание к вопросам\n'
    row='22.12.26,20:00,Москва,ПОКА мы  вместе,Оплата,1,'
    def test_exact_row(self):
        csv=self.header+self.row.replace('20:00','19:00')+'Чужой текст\n'+self.row
        self.assertEqual(desk.focus_from_csv(csv+'"Среди своих, друзья\nЛичные истории"',self.meta),'Среди своих, друзья\nЛичные истории')
        self.assertEqual(desk.focus_from_csv(csv,self.meta),'')
        for bad in (csv+'раз\n'+self.row+'два',csv.replace('22.12.26','23.12.26'),csv.replace('Примечание к вопросам','Описание'),csv[:-1]):
            with self.assertRaises(ValueError): desk.focus_from_csv(bad,self.meta)
    def test_scope(self):
        self.assertFalse(desk.culinary_topic(self.meta))
        self.assertFalse(desk.culinary_topic(dict(self.meta,focus='Дружба без еды и застолья')))
        self.assertFalse(desk.culinary_topic(dict(self.meta,focus='За чашкой кофе обсудим дружбу')))
        self.assertTrue(desk.culinary_topic(dict(self.meta,title='Армянская кухня')))
        self.assertTrue(desk.culinary_topic(dict(self.meta,focus='Обсудим традиционные блюда Армении')))
        for key,word in [('text','Откуда появился лаваш?'),('alt','Застолье'),('query','Armenian dinner'),('visual','A cafe with coffee'),('text','Хоровац')]:
            a=dict(title='Наши истории',description='В кругу друзей',blocks=[{key:word}])
            self.assertTrue(desk.food_drift(a,self.meta))
            self.assertFalse(desk.food_drift(a,dict(self.meta,title='Кухня Армении')))
        self.assertFalse(desk.food_drift(dict(title='Дом',description='Я еду домой',blocks=[dict(text='Среди своих')]),self.meta))
    def test_no_silent_fallback(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(produce,'live_focus',side_effect=ValueError),patch.object(produce,'run') as writer:
            with self.assertRaisesRegex(produce.StageError,'agenda_unavailable'):
                produce.generate(self.meta,(1,{},''),Path(tmp))
            writer.assert_not_called()
    def test_no_food_in_rewrite_and_editor_veto(self):
        first,_=fake('',{})
        first.update(questions=[f'Как поступил бы участник {i}?' for i in range(7)],sources=[dict(url='https://example.org/a'),dict(url='https://example.org/b')])
        with tempfile.TemporaryDirectory() as tmp,patch.object(produce,'live_focus',side_effect=['Люди','Дружба']),patch.object(produce,'image',lambda b,s:(b'\xff\xd8\xff'+bytes([len(s)])*10000,'CC0')):
            steps=[]
            def ai(task,data,images=()):
                if task==produce.POLISH: return data['article'],'polish'
                steps.append(data['topic']['focus'])
                self.assertFalse(data['culinary'])
                if images:
                    return dict(facts=True,layout=True,images=True,copy=True,meeting=True,armenian=True,questions=True,focusUsed=False,noFoodDrift=True,remarks=[]),'editor'
                if len(steps)==1: return dict(first,title='Армянское застолье'),'bad'
                self.assertNotIn('previous',data)
                return first,'fresh'
            with patch.object(produce,'run',ai), self.assertRaises(produce.StageError):
                produce.generate(self.meta,(2,dict(first,title='Застолье'),''),Path(tmp))
            self.assertEqual(steps,['Люди','Дружба','Дружба'])
            self.assertFalse((Path(tmp)/'copy-0.json').exists())
            self.assertFalse((Path(tmp)/'ready.json').exists())
    def test_post_image_edit_cannot_swap_media(self):
        a,_=fake('',{})
        a.update(questions=[f'Как поступил бы участник {i}?' for i in range(7)],sources=[dict(url='https://example.org/a'),dict(url='https://example.org/b')])
        article=dict(produce.meeting_copy(a),tag=desk.TAGS[0])
        for b in article['blocks']:
            if b['type']=='image': b.update(file='checked.png',rights='CC0')
        reply=dict(article,blocks=[dict(b,file='wrong.png',alt='Новая подпись') if b['type']=='image' else b for b in article['blocks']])
        with patch.object(produce,'run',return_value=(reply,'proofreader')):
            clean,_,_=produce.refine(article,self.meta,'',[])
            self.assertEqual(clean['blocks'][1]['alt'],'Новая подпись')
            self.assertEqual(clean['blocks'][1]['file'],'checked.png')
            reply['title']='Большой семейный ужин'
            self.assertEqual(produce.refine(article,self.meta,'',[])[0],article)

    def test_independent_correction(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(produce,'live_focus',return_value=self.meta['focus']):
            work=Path(tmp)
            context=desk.focus_signature(self.meta,self.meta['focus'])
            atomic(work/'edit.json',dict(context=context,next=1,article={},remarks=['Исправить подпись']))
            atomic(work/'copy-0.json',dict(context=context,thread='writer'))
            draft,_=fake('',{})
            draft.update(questions=[f'Как поступил бы участник {i}?' for i in range(7)],sources=[dict(url='https://example.org/a'),dict(url='https://example.org/b')])
            draft['blocks']=[b.copy() for b in draft['blocks']]
            for i in range(2):
                img=b'\xff\xd8\xff'+bytes([i])*9000
                name='v2-'+sha(img)+'.jpg'
                atomic(work/name,img)
                atomic(work/f'photo-0-{i}.json',dict(file=name,sha256=sha(img),rights='CC0'))
                draft['blocks'][1+i*4]['number']=i+1
            result=dict.fromkeys(produce.MEETING_CHECKS,True)
            job=(2,{},'')
            with patch.object(produce,'run',return_value=(dict(result,article=draft,images=False,remarks=[]),'editor')):
                with self.assertRaises(produce.StageError): produce.final_review(self.meta,job,work)
            self.assertFalse((work/'ready.json').exists())
            with patch.object(produce,'run',return_value=(dict(result,article=draft,remarks=[]),'editor')):
                produce.final_review(self.meta,job,work)
            self.assertTrue(read(work/'ready.json')['topicChecked'])
