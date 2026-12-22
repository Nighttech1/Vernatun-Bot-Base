import unittest,tempfile,datetime,os,struct,subprocess,time,zlib
from unittest.mock import patch
import desk,produce
from desk import topics, requested, sha, read, atomic, import_ready, Path

def evidence(quote):
    return dict(quote=quote,visible='На снимке виден '+quote,sameSubject=True,peopleVerified=True,interchangeable=False)

def sample():
    header=['ID']+['']*5+['Тема статьи']
    row=['V-202612-ART-1406','','','','Образование','','Бесплатные курсы армянского языка','','Как выбрать курс','','https://www.example.org/a https://www.example.org/b','','','В очереди']+['']*7+['Факты\nВопрос?']
    return ','.join(header)+'\n'+','.join(row)
class DeskTests(unittest.TestCase):
    def setUp(self):
        self.day=datetime.date(2026,12,14)
        self.meta=list(topics(sample(),self.day))[0]
    def test_intake(self):
        self.assertFalse(list(topics(sample(),self.day+datetime.timedelta(days=7))))
        self.assertFalse(list(topics(sample().replace('Образование','Другой тег'),self.day)))
        self.assertFalse(list(topics(sample().replace('В очереди','Выпущено'),self.day)))
        self.assertFalse(list(topics(sample().replace('https:','file:'),self.day)))
class MeetingArticleTests(unittest.TestCase):
    def test_next_only(self):
        self.assertFalse(desk.upcoming(next(topics(sample(),datetime.date(2026,12,14)))))
        self.assertFalse(desk.upcoming(dict(id='V-202012-ART-222000',kind='meeting',title='Test',publishedAt='past',start=1608656400000)))

    def test_reading_budget(self):
        a=dict(title='Пока мы вместе',tag='Жизнь диаспоры',description='Вступление',sources=[dict(title='example.org')],
               blocks=[dict(type='p',text='Вступление'),dict(type='image',alt='Наш дом',rights='Вернатун'),
                       dict(type='h2',text=desk.HEADING),dict(type='p',text='7. Кто здесь свой?')])
        self.assertEqual(desk.word_count(a),18)
        self.assertEqual(desk.word_count(dict(a,tag='Технологии')),18)
        a['blocks'].insert(1,dict(type='p',text='տուն '*702))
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
class MagazineTests(unittest.TestCase):
    meta=dict(kind='meeting',title='Пока мы вместе',id='V-209912-ART-222000',tag=desk.TAGS[0],
              start=int(datetime.datetime(2099,12,22,17,tzinfo=datetime.timezone.utc).timestamp()*1000),
              focus='старое',publishedAt='2026-12-21T08:00:00Z')
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.d=self.root/self.meta['id'];self.d.mkdir()
        atomic(self.d/'meta.json',self.meta)
        desk.ensure_group(self.d,self.root)
        self.work=self.root/(self.d.name+'-1');self.work.mkdir()
        self.request=dict(format=desk.FORMAT,id=self.d.name,mode='manual')
        atomic(self.d/'article-request.json',self.request)
        self.words=[dict(hy=a,pron=b,ru=c) for a,b,c in [('վստահություն','встахутюн','доверие'),('կապվածություն','капвацутюн','привязанность'),('կիսվել','кисвел','делиться'),('մտերմություն','мтермутюн','близость'),('աջակցել','аджакцел','поддерживать')]]
        self.questions=[dict(hy=f'Ի՞նչ է նշանակում {i}։',ru=f'Что означает {i}?') for i in range(7)]
        self.draft=dict(title='Люди, которых мы помним',description='Что остаётся в памяти после встречи.',slug='memory',
            sources=[dict(url='https://example.org/a'),dict(url='https://example.org/b')],words=self.words,questions=self.questions,
            blocks=[dict(type='p',text='Ереван. '+'Однажды во дворе. '*17),dict(type='image',queries=['Yerevan','Armenia'],number=1,kind='place',anchor='Ереван',identity='Yerevan',name='Ереван',alt='Ереван',fit='Место действия первой сцены в городе'),
                    dict(type='h2',text='Новый взгляд'),dict(type='p',text='Ереван. '+'Среди своих в городе. '*14),dict(type='p',text='Улица Абовяна. '+'Друзья по школе. '*18),
                    dict(type='image',queries=['friends','street'],number=2,kind='scene',anchor='Улица Абовяна',identity='Abovyan',name='Улица Абовяна',alt='Улица Абовяна в Ереване',fit='Соседний абзац о друзьях по школе'),
                    dict(type='h2',text='Память'),dict(type='p',text='Общее воспоминание. '*16)])
        self.flags=dict.fromkeys(produce.CHECKS,True)
        self.flags.update(imageFit=[True,True],feedbackApplied=True,evidence=[evidence('Ереван'),evidence('Улица Абовяна')])
        self.flags['wordLevels']=['B2','B2','B1','B2','B1']
        self.steps=[]
        env=patch.dict(os.environ,CODEX_HOME=str(self.root))
        env.start(); self.addCleanup(env.stop)
        self.focus='Новое пояснение'
        for mock in [patch.object(produce,'reserve',return_value=[]),patch.object(produce,'run',self.ai),patch.object(produce,'live_focus',lambda _:self.focus),patch.object(produce,'web_photos',self.images)]:
            mock.start();self.addCleanup(mock.stop)
    def images(self,q,used,no_food):
        self.assertTrue(no_food)
        n=len(used)
        used.add(n)
        return [(b'\xff\xd8\xff'+bytes([n])*10000,dict(title='Yerevan, Abovyan street',source='https://commons.wikimedia.org/wiki/File:'+str(n),collection='Wikimedia Commons',year='1991' if n==0 else '',license='CC0'))]
    def native(self):
        thread='11111111-2222-3333-4444-555555555555'
        directory=self.root/'generated_images'/thread
        directory.mkdir(exist_ok=True,parents=True)
        path=directory/'exec-deadbeef.png'
        def chunk(tag,raw):
            return struct.pack('>I',len(raw))+tag+raw+struct.pack('>I',zlib.crc32(tag+raw))
        header=struct.pack('>IIBBBBB',512,512,8,0,0,0,0)
        raster=zlib.compress((bytes([0])+bytes(range(256))*2)*512,0)
        path.write_bytes(bytes.fromhex('89504e470d0a1a0a')+chunk(b'IHDR',header)+chunk(b'IDAT',raster)+chunk(b'IEND',b''))
        return dict(status='generated',built_in_tool=True,file_path=str(path),slot=1,anchor='Ереван',
                    name='Двор в Ереване',alt='Открытая калитка ереванского двора',fit='Место действия первого абзаца'),thread
    def ai(self,task,data,images=()):
        if task==produce.DRAW:
            self.steps.append(task)
            self.assertNotIn(self.focus,str(data))
            self.assertEqual(data['slots'][0]['paragraph'].strip(),self.draft['blocks'][0]['text'].strip())
            return self.native()
        self.assertEqual(data['topic']['focus'],self.focus)
        self.steps.append(task)
        if task==produce.VISUAL_PLAN:
            return dict(slots=[dict(after=1,subject='Воспоминания',queries=['memories']),dict(after=3,subject='Улица Абовяна',queries=['Abovyan street'])]),'planner'
        if task in (produce.VISUAL_EDITOR,produce.EDITOR):
            if len(images)==1:
                self.assertTrue(data['article']['blocks'][1]['origin']['synthetic'])
                return dict(self.flags,imageFit=[True],evidence=[evidence('Ереван')],remarks=[]),'editor'
            self.assertEqual(len(images),2)
            return dict(self.flags,remarks=[]),'editor'
        if task==produce.POLISH:
            self.assertTrue(1<=len(images)<=8)
            return dict(photos=[b for b in self.draft['blocks'] if b['type']=='image']),'polish'
        return self.draft,'writer' if task==produce.WRITER else 'polish'
    def test_loop(self):
        for rev in (1,2):
            work=self.root/(self.d.name+'-'+str(rev));work.mkdir(exist_ok=True)
            produce.generate(self.meta,requested(self.d),work)
            import_ready(self.d,self.root)
            a=read(self.d/'article.json')
            self.assertEqual(a['revision'],rev)
            self.assertTrue(a['languageChecked'])
            self.assertEqual(a['briefVersion'],desk.focus_signature(self.meta,self.focus))
            self.assertNotIn(self.focus,str(a))
            self.assertEqual(a['blocks'][1]['caption'],'Ереван, 1991')
            self.assertEqual(a['blocks'][5]['caption'],'Улица Абовяна')
            self.assertEqual(a['blocks'][-21]['text'],desk.VOCAB)
            self.assertEqual(a['blocks'][-20]['text'],'վստահություն [встахутюн] — доверие')
            self.assertEqual(a['blocks'][-2]['text'],'7. Ի՞նչ է նշանակում 6։')
            self.assertEqual(a['blocks'][-1]['text'],'Что означает 6?')
            with patch.object(produce,'JOBS',self.root):
                produce.release_staging(self.d)
                self.assertTrue((work/'collected.json').exists())
                self.assertFalse(list(work.glob('*.jpg')))
            self.assertIsNone(requested(self.d))
            vote=self.d/f'decision-{rev}.json'
            decision=dict(id=self.d.name,revision=rev,hash='wrong',action='changes',comment='Проще')
            atomic(vote,decision)
            self.assertIsNone(requested(self.d))
            decision.update(hash=sha((self.d/'article.json').read_bytes()))
            if rev==2: decision.update(action='approve')
            atomic(vote,decision)
            self.focus='Дружба и поддержка'
        self.assertIsNone(requested(self.d))
        self.assertTrue((self.d/'article-1.json').exists())
    def test_restart_overrides_pending_image_job(self):
        produce.generate(self.meta,requested(self.d),self.work)
        import_ready(self.d,self.root)
        original=read(self.d/'article.json')
        vote=dict(id=self.d.name,revision=1,hash=sha((self.d/'article.json').read_bytes()),action='changes')
        atomic(self.d/'decision-1.json',dict(vote,scope='images',comment='Старый портрет'))
        old=requested(self.d)
        self.assertTrue(desk.image_only(old[2]))
        pending=self.root/(self.d.name+'-2');pending.mkdir()
        atomic(pending/'ready.json',original)
        atomic(pending/'state.json',dict(stage='illustrating',at=123))
        atomic(self.d/'article-fresh-1-1.json',dict(vote,scope='fresh'))
        with self.assertRaises(produce.Superseded):
            produce.generate(self.meta,old,pending,active=lambda:requested(self.d)==old)
        import_ready(self.d,self.root)
        desk.sync_status(self.d,self.root)
        self.assertFalse((self.d/'article-status.json').exists())
        self.assertEqual(read(self.d/'article.json'),original)
        job=requested(self.d)
        self.assertEqual(job[2:],('',1))
        work=desk.job_dir(self.root,self.d,2,1);work.mkdir()
        # The same story with a new headline or a changed lesson must never pass.
        self.draft['title']='Совсем другая история'
        self.words.reverse()
        with self.assertRaises(produce.StageError): produce.generate(self.meta,job,work)
        self.assertFalse((work/'ready.json').exists())
        self.draft['blocks'][0]['text']='Ереван. '+'Письма из другого города. '*14
        self.draft['blocks'][3]['text']='Рукопись лежала на полке. '*12
        self.steps.clear()
        with patch.object(produce,'run',side_effect=self.ai) as run:
            produce.generate(self.meta,job,work,cycle=1)
            first=run.call_args_list[0].args
            self.assertEqual(first[0],produce.WRITER)
            self.assertEqual(first[1]['previous'],{})
            self.assertTrue(first[1]['newArticle'])
            self.assertEqual(first[1]['recentAngles'][0]['title'],original['title'])
            self.assertNotIn(original['description'],str(first[1]))
            self.assertNotIn('Старый портрет',str(first[1]))
        self.assertIn(produce.EDITOR,self.steps)
        self.assertNotIn(produce.VISUAL_PLAN,self.steps)
        desk.sync_status(self.d,self.root)
        self.assertEqual(read(self.d/'article-status.json')['generation'],1)
        import_ready(self.d,self.root)
        new=read(self.d/'article.json')
        self.assertEqual(new['revision'],2)
        self.assertFalse(desk.media_keys(new)&desk.media_keys(original))
        self.assertEqual(read(self.d/'article-1.json'),original)
        self.assertFalse((self.d/'.article-importing').exists())
        self.assertIsNone(requested(self.d))
        with patch.object(produce,'JOBS',self.root): produce.release_staging(self.d)
        self.assertTrue((work/'collected.json').exists())
    def test_fresh_vote_and_approval_guard(self):
        produce.generate(self.meta,requested(self.d),self.work)
        import_ready(self.d,self.root)
        vote=dict(id=self.d.name,revision=1,hash=sha((self.d/'article.json').read_bytes()),action='changes',scope='fresh')
        atomic(self.d/'decision-1.json',dict(vote,hash='bad'))
        self.assertIsNone(requested(self.d))
        atomic(self.d/'decision-1.json',vote)
        self.assertEqual(requested(self.d)[2:],('',1))
        atomic(self.d/'article-fresh-1-2.json',vote)
        self.assertEqual(requested(self.d)[2:],('',2))
        atomic(self.d/'decision-1.json',dict(vote,action='approve'))
        self.assertIsNone(requested(self.d))
    def test_fresh_first_run(self):
        atomic(self.d/'article-fresh-0-1.json',dict(id=self.d.name,revision=0,hash='',action='changes',scope='fresh'))
        self.assertEqual(requested(self.d),(1,{},'',1))
        work=desk.job_dir(self.root,self.d,1,1);work.mkdir()
        atomic(work/'progress.json',dict(attempts=3,cycle=0,engine=produce.ENGINE))
        record=dict(id=self.d.name,cycle=0,revision=1)
        atomic(self.d/'article-retry-1-0.json',record)
        self.assertIsNone(produce.schedule(self.d,work,1,1))
        atomic(self.d/'article-retry-1-0-fresh-1.json',record)
        self.assertEqual(produce.schedule(self.d,work,1,1),(0,1))
    def test_all_genres_and_editor_contract(self):
        self.assertEqual(set(desk.GENRES),set(produce.GENRE_BRIEFS))
        for code in desk.GENRES:
            brief=produce.GENRE_BRIEFS[code]
            self.assertGreater(len(brief),500)
            for base in (produce.WRITER,produce.EDITOR,produce.REPAIR,produce.TARGETED):
                self.assertIn(brief,produce.genre_task(base,code))
            self.assertIn('"genreFit":true',produce.genre_task(produce.EDITOR,code))
            self.assertTrue(produce.genre_task(produce.REPAIR,code).startswith(produce.REPAIR))
        self.assertIn('знаменатель',produce.GENRE_BRIEFS['info'])
        atomic(self.d/'article-request.json',dict(self.request,genre='other'))
        with self.assertRaisesRegex(ValueError,'invalid_genre'): requested(self.d)

    def test_genre_flow_repair_import_followup_and_restart(self):
        atomic(self.d/'article-request.json',dict(self.request,genre='info'))
        job=requested(self.d)
        self.assertEqual(desk.job_genre(job),'info')
        self.assertEqual(desk.generation(job),0)
        checks=[]
        def run(task,data,images=()):
            if task==produce.genre_task(produce.WRITER,'info'):
                self.assertEqual(data['genre'],'info')
                return self.ai(produce.WRITER,data,images)
            if task==produce.genre_task(produce.EDITOR,'info'):
                checks.append(True)
                self.assertEqual(data['article']['genre'],'info')
                return dict(self.flags,genreFit=len(checks)>1,remarks=[]),'editor'
            if task==produce.genre_task(produce.REPAIR,'info'):
                self.assertIn('blocks',data['fields'])
                self.assertEqual(data['genre'],'info')
                return {k:self.draft[k] for k in data['fields']},'repair'
            return self.ai(task,data,images)
        with patch.object(produce,'run',run):
            produce.generate(self.meta,job,self.work)
        self.assertEqual(len(checks),2)
        ready=read(self.work/'ready.json')
        atomic(self.work/'ready.json',dict(ready,genre='list'))
        with self.assertRaisesRegex(ValueError,'genre_mismatch'): import_ready(self.d,self.root)
        atomic(self.work/'ready.json',ready)
        import_ready(self.d,self.root)
        self.assertEqual(read(self.d/'article.json')['genre'],'info')
        vote=dict(id=self.d.name,revision=1,action='changes',hash=sha((self.d/'article.json').read_bytes()))
        atomic(self.d/'decision-1.json',dict(vote,comment='Сократи заголовок'))
        self.assertEqual(desk.job_genre(requested(self.d)),'info')
        atomic(self.d/'article-fresh-1-1.json',dict(vote,scope='fresh',genre='case'))
        self.assertEqual(desk.job_genre(requested(self.d)),'case')
        atomic(self.d/'article-fresh-1-2.json',dict(vote,scope='fresh',genre='guide'))
        self.assertEqual(desk.job_genre(requested(self.d)),'guide')

    def test_genre_fresh_choice_and_retry(self):
        produce.generate(self.meta,requested(self.d),self.work)
        import_ready(self.d,self.root)
        vote=dict(id=self.d.name,revision=1,hash=sha((self.d/'article.json').read_bytes()),action='changes',scope='fresh',genre='info')
        atomic(self.d/'decision-1.json',vote)
        job=requested(self.d)
        self.assertEqual((desk.job_genre(job),desk.generation(job)),('info',1))
        atomic(self.d/'article-retry-2-0-fresh-1.json',dict(id=self.d.name,revision=2,cycle=0,generation=1))
        self.assertEqual(requested(self.d),job)
        self.assertEqual(desk.window(self.d,2,1)[0],1)

    def test_open_formats_and_statistics(self):
        for prompt in (produce.WRITER,produce.REPAIR,produce.EDITOR):
            self.assertNotRegex(prompt.casefold(),r'вернатун|туманян|литературного кружка')
            self.assertIn('любом жанре',prompt)
            self.assertIn('выборку',prompt)
            self.assertIn('исходную таблицу',prompt)
        self.assertIn('facts=false',produce.EDITOR)
        self.assertIn('малоизвестный факт',produce.WRITER)
        self.assertIn('опросов',produce.WRITER)

    def test_history_without_old_body_or_private_data(self):
        def old(key,title):
            return dict(id=key,revision=4,title=title,reviewedByEditor=True,
                        description='Внутренний лид',focus='закрыто',sources=[dict(url='https://private.invalid/')],
                        blocks=[dict(type='p',text='Прежний текст'),dict(type='h2',text='Язык детства')])
        last=old(self.d.name,'У кого собирались по четвергам')
        last['blocks'][0]['text']='В Тифлисе литературный кружок «Вернатун» собрал писателей.'
        atomic(self.d/'article-3.json',last)
        atomic(self.d/'article-2.json',old(self.d.name,'Игры во дворах'))
        for day in ('01','02','03','04','05','23'):
            folder=self.root/f'V-209912-ART-{day}2000'
            folder.mkdir()
            atomic(folder/'article.json',old(folder.name,'Наблюдение '+day))
        (self.root/'V-209912-ART-042000'/'article.json').write_text('invalid')
        with patch.object(produce,'ROOT',self.root):
            angles=produce.recent_angles(self.meta,last)
        self.assertEqual(angles[0],dict(subject='история литературного объединения в Тифлисе'))
        self.assertEqual(angles[1]['title'],'Игры во дворах')
        self.assertEqual(len(angles),6)
        self.assertIn('Наблюдение 05',str(angles))
        self.assertNotRegex(str(angles),'Прежний|частн|закрыто|Внутренний|private|Вернатун|Наблюдение 23')

    def test_group_can_have_an_indirect_headline(self):
        def summary(text):
            return produce.angle_summary(dict(title='На верхнем этаже',blocks=[dict(type='p',text=text)]))
        self.assertIn('subject',summary('Ованес Туманян созвал литературный кружок в Тифлисе.'))
        self.assertNotIn('subject',summary('Книга Ованеса Туманяна вышла в новом переводе.'))
        self.assertNotIn('subject',summary('Разговорный клуб Вернатун собирается по вторникам.'))

    def test_repeat_sends_writer_back_for_new_angle(self):
        deadlines=[]
        clock=[time.time()-70]
        def run(task,data,images=()):
            if task==produce.EDITOR:
                deadlines.append(read(self.work/'resume.json')['searchUntil'])
                if len(deadlines)==1:
                    clock[0]+=70
                    self.steps.append(task)
                    return dict(self.flags,angleFit=False,remarks=['Тот же эпизод']),'review'
            if task==produce.WRITER and deadlines:
                self.assertIn('Тот же эпизод',data['editorFeedback'])
                self.assertEqual(data['previous'],{})
                self.draft['title']='Что показал опрос в Ереване'
            return self.ai(task,data,images)
        with patch.object(produce,'run',run),patch.object(produce.time,'time',side_effect=lambda:clock[0]):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertEqual(self.steps.count(produce.POLISH),1)
        self.assertEqual(self.steps.count(produce.DRAW),1)
        self.assertEqual(self.steps.count(produce.WRITER),2)
        self.assertEqual(self.steps.count(produce.EDITOR),2)
        self.assertEqual(deadlines[0],deadlines[1])
        self.assertEqual(read(self.work/'editor-budget-0.json')['return'],1)
        self.assertNotIn(produce.REPAIR,self.steps)
        a=read(self.work/'ready.json')
        self.assertEqual(a['title'],'Что показал опрос в Ереване')
        self.assertNotIn('recentAngles',a)

    def test_no_forced_change_for_explicit_topic_or_correction(self):
        self.focus='История литературного кружка Вернатун'
        with patch.object(produce,'run',side_effect=self.ai) as run:
            produce.generate(self.meta,requested(self.d),self.work)
            self.assertEqual(run.call_args_list[0].args[1]['topic']['focus'],self.focus)
        import_ready(self.d,self.root)
        vote=dict(id=self.d.name,revision=1,hash=sha((self.d/'article.json').read_bytes()),
                  action='changes',comment='Исправь только перевод')
        atomic(self.d/'decision-1.json',vote)
        self.flags.pop('angleFit')
        work=self.root/(self.d.name+'-2');work.mkdir()
        with patch.object(produce,'run',side_effect=self.ai) as run:
            produce.generate(self.meta,requested(self.d),work)
            data=run.call_args_list[0].args[1]
            self.assertFalse(data['newArticle'])
            self.assertNotIn('recentAngles',data)
            self.assertEqual(data['previous']['title'],self.draft['title'])
            self.assertTrue((work/'ready.json').exists())

    def test_unconfirmed_angle_cannot_be_approved(self):
        self.flags.pop('angleFit')
        with self.assertRaises(produce.StageError):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertFalse((self.work/'ready.json').exists())

    def test_delay(self):
        self.assertEqual(requested(self.d)[0],1)
        atomic(self.d/'article-request.json',dict(self.request,mode='auto',due=50000))
        with patch.object(desk.time,'time',return_value=49): self.assertIsNone(requested(self.d))
        with patch.object(desk.time,'time',return_value=50): self.assertEqual(requested(self.d)[0],1)
    def test_legacy_once(self):
        atomic(self.d/'article.json',dict(revision=2,status='review'))
        self.assertEqual(requested(self.d)[0],3)
        atomic(self.d/'decision-2.json',dict(action='approve'))
        self.assertIsNone(requested(self.d))
    def test_sections(self):
        for w,q in [(self.words[:-1],self.questions),(self.words[:1]*5,self.questions),(self.words,self.questions[:-1]),(self.words,self.questions[:1]*7)]:
            with self.assertRaises(ValueError): desk.lesson(w,q)
        self.questions[1]['hy']='Только русский?'
        with self.assertRaises(ValueError): desk.lesson(self.words,self.questions)
    def test_beginner_glosses_only(self):
        self.questions[0]['hy']='Ո՞վ է քո ընկերը։'
        desk.lesson(self.words,self.questions)
        for lemma in ('Ընկեր','տուն','սեր','ժպիտ','հանդիպում'):
            self.words[2]['hy']=lemma
            with self.assertRaisesRegex(ValueError,'beginner_word'): desk.lesson(self.words,self.questions)
        with self.assertRaises(produce.StageError): produce.generate(self.meta,requested(self.d),self.work)
        self.assertNotIn(produce.POLISH,self.steps)
        self.assertIn('B1',read(self.work/'edit.json')['remarks'][0])
    def test_each_word_needs_intermediate_review(self):
        for invalid in (None,[],['B1']*4,['B2']*6,['B1']*4+['A2'],['C1']+['B2']*4):
            self.assertFalse(produce.intermediate_levels(dict(wordLevels=invalid)))
        self.flags['wordLevels'][3]='A2'
        with self.assertRaises(produce.StageError): produce.generate(self.meta,requested(self.d),self.work)
        self.assertIn(produce.EDITOR,self.steps)
        self.assertFalse((self.work/'ready.json').exists())
    def test_empty_search_generates_and_imports(self):
        self.draft['blocks'][1]['illustration']='Деталь старого двора'
        with patch.object(produce,'web_photos',return_value=[]):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertEqual(self.steps,[produce.WRITER,produce.DRAW,produce.EDITOR])
        import_ready(self.d,self.root)
        a=read(self.d/'article.json')
        image=a['blocks'][1]
        self.assertEqual(image['caption'],'Двор в Ереване')
        self.assertEqual(image['rights'],image['caption'])
        def with_caption(value):
            return dict(image,caption=value,rights=value,origin=dict(image['origin'],name=value))
        desk.valid_media(with_caption('Семейные фотографии на подоконнике'))
        for label in ('Архивное фото села','Калитка, сгенерировано ИИ'):
            with self.assertRaises(ValueError): desk.valid_media(with_caption(label))
        self.assertNotIn('source',image['origin'])
        self.assertEqual(sha((self.d/image['file']).read_bytes()),image['origin']['digest'])
        self.assertEqual(len(a['sources']),2)
        self.assertEqual(a['blocks'][0]['text'],self.draft['blocks'][0]['text'].strip())
        self.assertEqual(len(produce.cached_gallery(self.work,1,read(self.work/'resume.json')['gallery'])),1)
        for key,val in [('year','1991'),('license','CC0'),('digest','f'*64),('source','https://example.org')]:
            with self.assertRaises(ValueError): desk.valid_media(dict(image,origin=dict(image['origin'],**{key:val})))

    def test_generation_failure_preserves_draft(self):
        with patch.object(produce,'web_photos',return_value=[]),patch.object(self,'native',return_value=({'status':'unsupported'},'gen')):
            with self.assertRaisesRegex(produce.StageError,'illustrating'):
                produce.generate(self.meta,requested(self.d),self.work)
        self.assertFalse((self.work/'ready.json').exists())
        self.assertEqual(read(self.work/'resume.json')['draft']['title'],self.draft['title'])
        with patch.object(produce,'web_photos',side_effect=AssertionError):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertEqual(self.steps.count(produce.WRITER),1)
        self.assertTrue(read(self.work/'ready.json')['illustrationsChecked'])

    def test_deadline_covers_review_and_parallel_downloads(self):
        def web(q,used,nonculinary):
            self.assertLessEqual(produce.remaining(100),35)
            return self.images(q,used,nonculinary)
        def run(task,data,images=()):
            if task==produce.POLISH:
                self.assertLessEqual(produce.remaining(100),60)
                raise subprocess.TimeoutExpired('review',60)
            self.assertIsNone(produce.deadline.get())
            return self.ai(task,data,images)
        with patch.object(produce,'web_photos',web),patch.object(produce,'run',run):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertEqual(self.steps.count(produce.DRAW),1)
        self.assertTrue(read(self.work/'ready.json')['blocks'][1]['origin']['synthetic'])

    def test_expired_budget_does_not_restart(self):
        with patch.object(produce,'SEARCH_SECONDS',0),patch.object(produce,'web_photos',side_effect=AssertionError):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertEqual(self.steps,[produce.WRITER,produce.DRAW,produce.EDITOR])

    def test_reject_unrelated_or_modified_native_image(self):
        reply,thread=self.native()
        path=Path(reply['file_path'])
        now=time.time()
        self.assertEqual(produce.generated_png(reply,thread,now),path.read_bytes())
        for bad in [dict(built_in_tool=False),dict(file_path=str(self.root/'fake.png')),dict(status='unsupported')]:
            with self.assertRaises(ValueError): produce.generated_png(dict(reply,**bad),thread,now)
        with self.assertRaises(ValueError): produce.generated_png(reply,thread,now+60)
        with self.assertRaises(ValueError): produce.generated_png(reply,'other-session',now)
        copy=path.with_name('exec-aaaa.png')
        copy.symlink_to(path)
        with self.assertRaises(ValueError): produce.generated_png(dict(reply,file_path=str(copy)),thread,now)
        path.write_bytes(b'x'*8000)
        with self.assertRaises(ValueError): produce.generated_png(reply,thread,now)

    def test_real_image_priority_and_review_veto(self):
        def run(task,data,images=()):
            if task==produce.EDITOR and len(images)>1:
                return dict(self.flags,images=False,remarks=['Покажи калитку']),'veto'
            if task==produce.DRAW: self.assertIn('Покажи калитку',data['corrections'])
            return self.ai(task,data,images)
        with patch.object(produce,'run',run):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertEqual(self.steps,[produce.WRITER,produce.POLISH,produce.DRAW,produce.EDITOR])

    def test_locked_revision_can_draw(self):
        produce.generate(self.meta,requested(self.d),self.work)
        self.assertNotIn(produce.DRAW,self.steps)
        import_ready(self.d,self.root)
        old=read(self.d/'article.json')
        vote=dict(id=self.d.name,revision=1,action='changes',comment='Замени иллюстрации',hash=sha((self.d/'article.json').read_bytes()))
        atomic(self.d/'decision-1.json',vote)
        work=self.root/(self.d.name+'-2');work.mkdir()
        self.steps.clear()
        with patch.object(produce,'web_photos',return_value=[]):
            produce.generate(self.meta,requested(self.d),work)
        self.assertEqual(self.steps,[produce.VISUAL_PLAN,produce.DRAW,produce.VISUAL_EDITOR])
        import_ready(self.d,self.root)
        a=read(self.d/'article.json')
        self.assertEqual(a['revision'],2)
        self.assertEqual(desk.text_payload(a),desk.text_payload(old))

    def test_language_or_editor_veto(self):
        for key in ('translations','vocabulary','images','focusUsed'):
            self.flags[key]=False
            with self.assertRaises(produce.StageError): produce.generate(self.meta,requested(self.d),self.work)
            self.assertFalse((self.work/'ready.json').exists())
            self.flags[key]=True
    def test_no_food(self):
        self.draft['title']='Семейное застолье'
        with self.assertRaises(produce.StageError): produce.generate(self.meta,requested(self.d),self.work)
        self.assertNotIn(produce.POLISH,self.steps)
    def test_generated_review_veto(self):
        self.flags['images']=False
        with patch.object(produce,'web_photos',return_value=[]),self.assertRaisesRegex(produce.StageError,'photos'):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertFalse((self.work/'ready.json').exists())
        self.assertEqual(self.steps.count(produce.WRITER),1)
        self.assertEqual(self.steps.count(produce.DRAW),2)

    def test_search_timeout_is_shared(self):
        def run(task,data,images=()):
            if task==produce.POLISH:
                clock[0]+=61
            return self.ai(task,data,images)
        clock=[100.]
        with patch.object(produce.time,'monotonic',side_effect=lambda:clock[0]),patch.object(produce,'run',run):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertEqual(self.steps.count(produce.DRAW),1)
        self.assertTrue(read(self.work/'ready.json')['blocks'][1]['origin']['synthetic'])

    def test_no_swap(self):
        self.draft['blocks'][1]['number']=2
        produce.generate(self.meta,requested(self.d),self.work)
        images=[b for b in read(self.work/'ready.json')['blocks'] if b['type']=='image']
        self.assertEqual(len(images),1)
        self.assertTrue(images[0]['origin']['synthetic'])
        self.assertEqual(self.steps[-2:],[produce.DRAW,produce.EDITOR])
    def test_year(self):
        self.assertEqual(produce.year_of('1991-09-21'),'1991')
        self.assertEqual(produce.year_of('circa 1890'),'')
        self.assertEqual(desk.make_caption(dict(kind='art',name='Картина',year='')),'Картина')
        with self.assertRaises(ValueError): desk.make_caption(dict(kind='place',name='Собор, 2025',year=''))
    def test_no_download_from_model(self):
        with self.assertRaises(ValueError): produce.download('https://example.org/picture.jpg')
    def test_over_budget(self):
        self.draft['blocks']+=[dict(type='p',text='мы '*260)]*2
        with self.assertRaises(produce.StageError): produce.generate(self.meta,requested(self.d),self.work)
        self.assertIn('Сократи',read(self.work/'edit.json')['remarks'][0])
    def test_resume_after_old_research_hold(self):
        atomic(self.work/'progress.json',dict(attempts=3,reason='research_hold',retry=10**12))
        atomic(self.work/'edit.json',dict(next=2,remarks=['discard failure'],context=desk.focus_signature(self.meta,self.focus)))
        import json
        key=sha(json.dumps([produce.ENGINE,desk.focus_signature(self.meta,self.focus),1,{},''],sort_keys=True,ensure_ascii=False).encode())
        atomic(self.work/'copy-1.json',dict(draft=self.draft,context=key,thread='old'))
        produce.collect_images(self.draft,self.meta,self.work,1,1)
        self.assertEqual(produce.schedule(self.d,self.work,1),(0,0))
        with patch.object(produce,'web_photos',side_effect=AssertionError):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertEqual(self.steps,[produce.POLISH,produce.EDITOR])
        self.assertTrue(read(self.work/'ready.json')['reviewedByEditor'])
    def test_deadline_in_queue_and_during_review(self):
        now=time.time()
        atomic(self.d/'article-request.json',dict(self.request,at=(now-601)*1000))
        job=requested(self.d)
        produce.run_window(self.d,self.meta,job,self.work,0,0)
        self.assertFalse(self.steps)
        self.assertEqual(read(self.work/'state.json')['reason'],'deadline')
        self.assertIsNone(produce.schedule(self.d,self.work,1))
        ticket=dict(id=self.d.name,revision=1,cycle=0,generation=0,at=(now-592)*1000)
        atomic(self.d/'article-retry-1-0.json',ticket)
        clock=[0]
        def tick(task,data,images=()):
            self.assertLessEqual(produce.remaining(240),8.1)
            result=self.ai(task,data,images)
            if task==produce.EDITOR: clock[0]+=10
            return result
        with patch.object(produce.time,'monotonic',side_effect=lambda:clock[0]),patch.object(produce,'run',tick):
            produce.run_window(self.d,self.meta,job,self.work,*produce.schedule(self.d,self.work,1))
        state=read(self.work/'state.json')
        self.assertEqual((state['stage'],state['last'],state['reason'],state['cycle']),('paused','checking','deadline',1))
        self.assertFalse((self.work/'ready.json').exists())
        self.assertIsNone(produce.expires.get())
        atomic(self.d/'article-retry-1-1.json',dict(ticket,cycle=1,at=now*1000))
        produce.run_window(self.d,self.meta,job,self.work,*produce.schedule(self.d,self.work,1))
        self.assertTrue(read(self.work/'ready.json')['reviewedByEditor'])
        self.assertEqual(self.steps.count(produce.WRITER),1)
        self.assertEqual(self.steps.count(produce.POLISH),1)

    def test_late_import_still_offers_completed_copy(self):
        now=time.time()
        atomic(self.d/'article-request.json',dict(self.request,at=now*1000))
        produce.generate(self.meta,requested(self.d),self.work)
        with patch.object(desk.time,'time',return_value=now+600):
            import_ready(self.d,self.root)
        self.assertEqual(read(self.d/'article.json')['revision'],1)

    def stalled(self,legacy=False):
        def reject(task,data,images=()):
            if task==produce.EDITOR: return dict(self.flags,facts=False,remarks=['Проверить дату в третьем абзаце']),'review'
            if task==produce.REPAIR: raise produce.WindowClosed()
            return self.ai(task,data,images)
        with patch.object(produce,'run',reject),self.assertRaises(produce.WindowClosed):
            produce.generate(self.meta,requested(self.d),self.work)
        import_ready(self.d,self.root)
        self.assertFalse((self.d/'article.json').exists())
        if legacy:
            (self.work/'offer.json').unlink()
            produce.signal_stage(self.work,'paused','review')
        with patch.object(desk.time,'time',return_value=time.time()+560):
            import_ready(self.d,self.root)
        article=read(self.d/'article.json')
        self.assertTrue(article['ownerChoice'] and article['reviewedByEditor'])
        self.assertFalse(article['editorAccepted'])
        self.assertIsNone(requested(self.d))
        self.assertNotIn('Проверить дату',str(article))
        self.assertIn('Проверить дату',str(read(self.d/'notes-1.json')))
        self.assertEqual(article['notesHash'],desk.sha((self.d/'notes-1.json').read_bytes()))
        return article

    def test_legacy_paused_offer_continue(self):
        a=self.stalled(legacy=True)
        atomic(self.d/'decision-1.json',dict(id=a['id'],revision=1,scope='editor',action='changes',hash=desk.sha((self.d/'article.json').read_bytes())))
        job=requested(self.d)
        self.assertEqual(job[2],'')
        self.assertEqual(job[5]['issues'],['facts'])
        work=self.root/(self.d.name+'-2');work.mkdir()
        def fix(task,data,images=()):
            if task==produce.TARGETED:
                self.assertFalse(data['ownerFeedback'])
                self.assertIn('Проверить дату',str(data['editorFeedback']))
                return dict(title='Новый заголовок'),'writer'
            return self.ai(task,data,images)
        with patch.object(produce,'ROOT',self.root),patch.object(produce,'run',fix):
            produce.generate(self.meta,job,work)
        import_ready(self.d,self.root)
        updated=read(self.d/'article.json')
        self.assertEqual(updated['title'],'Новый заголовок')
        self.assertEqual(updated['slug'],a['slug'])
        self.assertEqual(desk.media_keys(a),desk.media_keys(updated))
        self.assertNotIn('ownerChoice',updated)

    def question_request(self,choice=True):
        if choice: original=self.stalled()
        else:
            produce.generate(self.meta,requested(self.d),self.work)
            import_ready(self.d,self.root)
            original=read(self.d/'article.json')
        vote=dict(id=self.d.name,revision=1,action='changes',comment='обнови только вопросы',
                  hash=sha((self.d/'article.json').read_bytes()))
        if choice: vote['scope']='owner'
        atomic(self.d/'decision-1.json',vote)
        work=self.root/(self.d.name+'-2');work.mkdir()
        return original,requested(self.d),work

    def new_questions(self,task,data,images=()):
        self.assertFalse(images)
        self.assertNotIn('Проверить дату',str(data))
        self.assertNotIn('words',data)
        if task==produce.NEW_QUESTIONS:
            return dict(questions=[dict(hy=f'Ի՞նչ եք հիշում {i}։',ru=f'Что вы помните о встрече {i}?') for i in range(7)],
                        title='Нельзя изменить',blocks=[],sources=[]),'new'
        self.assertEqual(task,produce.CHECK_QUESTIONS)
        return dict(questions=data['questions']),'proof'

    def test_only_questions_after_failed_generic_edit(self):
        original,job,work=self.question_request()
        atomic(work/'state.json',dict(stage='paused',cycle=1,reason='format'))
        atomic(work/'progress.json',dict(engine=produce.ENGINE,attempts=3,cycle=1))
        for cycle in (0,1):
            atomic(self.d/f'article-retry-2-{cycle}.json',dict(id=self.d.name,revision=2,cycle=cycle,generation=0,at=time.time()*1000))
        self.assertEqual(produce.schedule(self.d,work,2),(0,2))
        atomic(work/'ready.json',dict(original,title='Устаревшая правка'))
        import_ready(self.d,self.root)
        self.assertEqual(read(self.d/'article.json'),original)
        with patch.object(produce,'run',self.new_questions),patch.object(produce,'live_focus',side_effect=AssertionError):
            produce.run_window(self.d,self.meta,job,work,0,2)
        import_ready(self.d,self.root)
        new=read(self.d/'article.json')
        self.assertEqual(new['revision'],2)
        self.assertEqual(read(self.d/'article-1.json'),original)
        self.assertEqual(read(self.d/'notes-2.json'),read(self.d/'notes-1.json'))
        self.assertTrue(new['ownerChoice'])
        for i in range(14):
            self.assertNotEqual(original['blocks'][-1-i],new['blocks'][-1-i])
        for b in new['blocks'][:-14]:
            if b['type']=='image':
                self.assertEqual(sha((self.d/b['file']).read_bytes()),b['sha256'])
                b['file']=b['url']=b['file'].replace('media/v2-','media/v1-')
        self.assertEqual(dict(new,revision=1,blocks=new['blocks'][:-14]+original['blocks'][-14:]),original)
        self.assertIsNone(requested(self.d))

    def test_question_only_also_on_editor_accepted_copy(self):
        original,job,work=self.question_request(False)
        with patch.object(produce,'run',self.new_questions):
            produce.generate(self.meta,job,work)
        import_ready(self.d,self.root)
        new=read(self.d/'article.json')
        self.assertEqual(new['revision'],2)
        self.assertNotIn('ownerChoice',new)
        self.assertTrue(new['reviewedByEditor'])
        self.assertEqual(desk.media_keys(new),desk.media_keys(original))

    def test_question_scope_and_repeats(self):
        original,job,work=self.question_request()
        for text in ('только вопросы','Обнови все 7 вопросов!','Замени только вопросы, пожалуйста.'):
            self.assertTrue(desk.question_job((2,original,text)))
        for text in ('не меняй вопросы','обнови вопросы и заголовок','обнови только вопросы и словарь',''):
            self.assertFalse(desk.question_job((2,original,text)))
        self.assertFalse(desk.question_job((2,original,'обнови только вопросы',1)))
        with self.assertRaises(ValueError): desk.replace_questions(original,2,self.questions[::-1])
        with self.assertRaises(ValueError): desk.replace_questions(original,2,self.questions[:-1])
        with patch.object(produce,'run',self.new_questions):
            produce.generate(self.meta,job,work)
        atomic(self.d/'article-retry-2-0.json',dict(id=self.d.name,revision=2,cycle=0))
        import_ready(self.d,self.root)
        self.assertEqual(read(self.d/'article.json'),original)

    def test_bad_questions_keep_original(self):
        original,job,work=self.question_request()
        with patch.object(produce,'run',return_value=({'questions':[]},'same')):
            produce.run_window(self.d,self.meta,job,work,0,0)
        import_ready(self.d,self.root)
        self.assertEqual(read(self.d/'article.json'),original)
        self.assertEqual(read(work/'state.json')['reason'],'questions')
        self.assertFalse((self.d/'decision-2.json').exists())

    def test_owner_remarks_only(self):
        a=self.stalled()
        atomic(self.d/'decision-1.json',dict(id=a['id'],revision=1,scope='owner',action='changes',comment='Смени заголовок',hash=desk.sha((self.d/'article.json').read_bytes())))
        job=requested(self.d)
        self.assertNotIn('Проверить дату',str(job))
        work=self.root/(self.d.name+'-2');work.mkdir()
        def fix(task,data,images=()):
            self.assertNotIn('Проверить дату',str(data))
            self.assertEqual(data['ownerFeedback'],'Смени заголовок')
            if task==produce.TARGETED: return dict(title='Новый заголовок'),'writer'
            self.assertEqual(task,produce.EDITOR)
            return dict(self.flags,armenian=False,remarks=['Проверить перевод']),'editor'
        with patch.object(produce,'ROOT',self.root),patch.object(produce,'run',fix):
            produce.generate(self.meta,job,work)
        import_ready(self.d,self.root)
        updated=read(self.d/'article.json')
        self.assertEqual(updated['title'],'Новый заголовок')
        self.assertEqual(desk.text_payload(updated),desk.text_payload(dict(a,title='Новый заголовок')))
        self.assertIn('Проверить перевод',str(read(self.d/'notes-2.json')))
        self.assertIsNone(requested(self.d))

    def test_no_photo_before_deadline(self):
        with patch.object(produce,'select_archive',side_effect=produce.WindowClosed),self.assertRaises(produce.WindowClosed):
            produce.generate(self.meta,requested(self.d),self.work)
        with patch.object(desk.time,'time',return_value=time.time()+600):
            import_ready(self.d,self.root)
        a=read(self.d/'article.json')
        self.assertFalse(a['reviewedByEditor'])
        self.assertFalse(desk.media_keys(a))
        with self.assertRaises(ValueError): desk.validate(a,self.meta,1)
        atomic(self.d/'decision-1.json',dict(id=a['id'],revision=1,scope='editor',action='changes',hash=desk.sha((self.d/'article.json').read_bytes())))
        work=self.root/(self.d.name+'-2');work.mkdir()
        self.steps.clear()
        produce.generate(self.meta,requested(self.d),work)
        self.assertNotIn(produce.WRITER,self.steps)
        self.assertEqual(desk.text_payload(read(work/'ready.json')),desk.text_payload(a))

    def test_changed_agenda_blocks_offer(self):
        with patch.object(produce,'live_focus',side_effect=[self.focus,'Другая тема']),self.assertRaises(produce.StageError):
            produce.generate(self.meta,requested(self.d),self.work)
        with patch.object(desk.time,'time',return_value=time.time()+600): import_ready(self.d,self.root)
        self.assertFalse((self.d/'article.json').exists())

    def test_clock_for_decision_fresh_and_continuation(self):
        now=time.time()
        stamp=datetime.datetime.fromtimestamp(now,datetime.timezone.utc).isoformat()
        atomic(self.d/'decision-9.json',dict(at=stamp,scope='fresh'))
        self.assertAlmostEqual(desk.window(self.d,10,1)[1],now,places=4)
        atomic(self.d/'article-fresh-9-2.json',dict(at=(now+20)*1000))
        self.assertAlmostEqual(desk.window(self.d,10,2)[1],now+20,places=4)
        ticket=dict(id=self.d.name,revision=10,cycle=0,generation=1,at=(now+10)*1000)
        atomic(self.d/'article-retry-10-0-fresh-1.json',ticket)
        self.assertEqual(desk.window(self.d,10,1)[0],1)
        self.assertEqual(desk.window(self.d,10,2)[0],0)

    def test_partial_repair_keeps_valid_parts_and_photo(self):
        def run(task,data,images=()):
            if task==produce.EDITOR and task not in self.steps:
                self.steps.append(task)
                return dict(self.flags,facts=False,copy=False,armenian=False,vocabulary=False,remarks=['PRIVATE']),'review-a'
            if task==produce.REPAIR:
                self.steps.append(task)
                self.assertEqual(len(data['fields']),6)
                return dict(self.draft,title='Сверенный заголовок',words=self.words[:4]),'fix-a'
            return self.ai(task,data,images)
        with patch.object(produce,'run',run):
            produce.run_window(self.d,self.meta,requested(self.d),self.work,0,0)
        self.assertEqual(self.steps,[produce.WRITER,produce.POLISH,produce.EDITOR,produce.REPAIR,produce.EDITOR])
        self.assertEqual(read(self.work/'ready.json')['title'],'Сверенный заголовок')

    def test_missing_field_stays_pending(self):
        fixed,pending,_=produce.repair_parts(self.draft,dict(title='Правильный заголовок'),['title','sources'],self.meta)
        self.assertEqual(pending,['sources'])
        self.assertEqual(fixed['title'],'Правильный заголовок')

    def test_editor_fixes_without_writer_return(self):
        self.draft['title']='Люди  которых мы помним'
        words=[dict(w) for w in self.words]
        words[0]['ru']='доверительные отношения'
        questions=[dict(q) for q in self.questions]
        questions[0]['ru']='Что для вас означает 0?'
        def run(task,data,images=()):
            if task==produce.EDITOR:
                self.steps.append(task)
                self.assertTrue(data['allowEdits'])
                return dict(self.flags,remarks=[],fixes=dict(words=words,questions=questions,
                    text=[dict(before='Люди  которых',after='Люди, которых')])),'editor'
            return self.ai(task,data,images)
        with patch.object(produce,'run',run):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertEqual(self.steps,[produce.WRITER,produce.POLISH,produce.EDITOR])
        a=read(self.work/'ready.json')
        self.assertEqual(a['title'],'Люди, которых мы помним')
        self.assertIn('доверительные отношения',a['blocks'][-20]['text'])
        self.assertEqual(a['blocks'][-13]['text'],questions[0]['ru'])
        self.assertTrue(read(self.work/'review-0.json')['fixesApplied'])
        self.assertNotIn('fixes',a)

    def test_return_limit_and_immediate_choice(self):
        self.flags['facts']=False
        def reject(task,data,images=()):
            if task==produce.REPAIR:
                self.steps.append(task)
                return self.draft,'writer-repair'
            if task==produce.EDITOR:
                self.assertEqual(data['followUp'],produce.REPAIR in self.steps)
            return self.ai(task,data,images)
        job=requested(self.d)
        with patch.object(produce,'run',reject):
            produce.run_window(self.d,self.meta,job,self.work,0,0)
            self.assertEqual(read(self.work/'state.json')['stage'],'choice')
            self.assertIsNone(produce.schedule(self.d,self.work,1))
            with self.assertRaises(produce.ReviewClosed): produce.generate(self.meta,job,self.work)
        self.assertEqual(self.steps.count(produce.EDITOR),2)
        self.assertEqual(self.steps.count(produce.REPAIR),1)
        import_ready(self.d,self.root)
        self.assertTrue(read(self.d/'article.json')['ownerChoice'])
        self.assertIn('facts',read(self.d/'notes-1.json')['issues'])

    def test_lesson_only_recheck_preserves_visual_and_fact_checks(self):
        calls=[]
        def language(task,data,images=()):
            calls.append(task)
            if task==produce.EDITOR:
                return dict(self.flags,translations=False,remarks=['Неточный перевод']),'first'
            if task==produce.REPAIR:
                self.assertEqual(data['fields'],['questions'])
                return dict(questions=self.questions),'repair'
            if task==produce.LESSON_CHECK:
                self.assertFalse(images)
                self.assertNotIn('article',data)
                return dict(self.flags,remarks=[],facts=False,images=False),'final'
            return self.ai(task,data,images)
        with patch.object(produce,'run',language):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertEqual(calls,[produce.WRITER,produce.POLISH,produce.EDITOR,produce.REPAIR,produce.LESSON_CHECK])
        a=read(self.work/'ready.json')
        self.assertTrue(a['languageChecked'])
        self.assertTrue(read(self.work/'review-1.json')['lessonOnly'])
        self.assertNotEqual(produce.body_signature(a),produce.body_signature(dict(a,sources=[])))

    def test_bad_word_does_not_spend_author_return(self):
        import copy
        def ai(task,data,images=()):
            if task==produce.WRITER:
                draft,writer=self.ai(task,data,images)
                draft=copy.deepcopy(draft)
                draft['words'][1]['pron']='latin'
                return draft,writer
            if task==produce.FORMAT_LESSON:
                self.assertEqual(data['issue'],'word')
                return dict(words=[None,self.words[0],self.words[0]]+self.words,questions=[]),'language'
            if task==produce.EDITOR and produce.REPAIR not in self.steps:
                self.steps.append(task)
                return dict(self.flags,facts=False,remarks=['Сверить дату']),'editor'
            return self.ai(task,data,images)
        with patch.object(produce,'run',ai):
            produce.run_window(self.d,self.meta,requested(self.d),self.work,0,0)
        self.assertTrue(read(self.work/'ready.json')['reviewedByEditor'])
        self.assertEqual(self.steps.count(produce.REPAIR),1)
        self.assertEqual(self.steps.count(produce.WRITER),1)
        self.assertEqual(read(self.work/'editor-budget-0.json'),{'author':1,'lessonFormat':1,'reviews':2,'return':1})

    def test_word_punctuation_normalization(self):
        word=dict(self.words[0],pron='[вста‑хутюн]')
        self.assertEqual(desk.clean_word(word)['pron'],'вста-хутюн')
        desk.lesson([word]+self.words[1:],self.questions)
        with self.assertRaises(ValueError):
            desk.lesson([dict(word,pron='[latin]')]+self.words[1:],self.questions)

    def test_parallel_proof_overlaps_photos(self):
        import threading
        started=threading.Event()
        found=threading.Event()
        def images(*args,**kwargs):
            self.assertTrue(started.wait(2))
            found.set()
            return self.images(*args)
        def ai(task,data,images=()):
            if task==produce.PROOF:
                started.set()
                self.assertTrue(found.wait(2))
                return dict(words=self.words[:1]),'broken'
            if task==produce.genre_task(produce.WRITER,'info'): return self.ai(produce.WRITER,data)
            if task==produce.genre_task(produce.EDITOR,'info'):
                self.assertEqual(len(data['article']['blocks'][-20:-15]),5)
                return dict(self.flags,genreFit=True,remarks=[]),'editor'
            return self.ai(task,data,images)
        atomic(self.d/'article-request.json',dict(self.request,genre='info'))
        with patch.object(produce,'run',ai),patch.object(produce,'web_photos',images):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertTrue(found.is_set())
        self.assertTrue(read(self.work/'ready.json')['languageChecked'])

    def test_editor_rejects_unsafe_diffs(self):
        draft=dict(self.draft,description='За год доля выросла на 1.5 процента.')
        with self.assertRaises(ValueError):
            produce.edit_copy(draft,dict(text=[dict(before='.5',after='5')]),self.meta)

        for fixes in (dict(sources=[]),dict(blocks=[]),dict(words=self.words[:4]),
                      dict(text=[dict(before='1991',after='1992')]),
                      dict(text=[dict(before='Ереван',after='Лондон')])):
            with self.assertRaises(ValueError): produce.edit_copy(self.draft,fixes,self.meta)
        self.assertEqual(self.draft['title'],'Люди, которых мы помним')

    def test_minor_issue_does_not_restart(self):
        self.flags['vocabulary']=False
        produce.run_window(self.d,self.meta,requested(self.d),self.work,0,0)
        self.assertNotIn(produce.REPAIR,self.steps)
        self.assertEqual(self.steps.count(produce.EDITOR),1)
        self.assertEqual(read(self.work/'state.json')['stage'],'choice')

    def test_continue_interrupted_brief_in_new_window(self):
        cache=dict(editorRequest='abc',editorCycle=0,corrections=['Сверить источник'])
        budget=produce.EditorialBudget(self.work,1)
        budget.start_author(cache)
        budget.accept_author(cache)
        self.assertEqual(cache,dict(corrections=['Сверить источник']))
        self.assertEqual(budget.counts,{'author':1})

    def test_pre_review_retries_preserve_editor_return(self):
        brief=['Сверить дату с первоисточником']
        def run(task,data,images=()):
            if task==produce.WRITER:
                self.assertFalse(data['editorFeedback'])
                if task not in self.steps:
                    self.steps.append(task)
                    return {'blocks':[]},'broken'
                self.assertTrue(data['localValidation'])
            if task==produce.EDITOR and produce.REPAIR not in self.steps:
                self.assertFalse(data['followUp'])
                if task not in self.steps:
                    self.steps.append(task)
                    return dict(remarks=[]),'broken-check'
                self.steps.append(task)
                return dict(self.flags,facts=False,remarks=brief),'editor'
            if task==produce.REPAIR:
                self.assertEqual(data['editorFeedback'],brief)
                counts=read(self.work/'editor-budget-0.json')
                self.assertEqual(counts['reviews'],1)
                self.assertNotIn('return',counts)
            return self.ai(task,data,images)
        with patch.object(produce,'run',run):
            produce.run_window(self.d,self.meta,requested(self.d),self.work,0,0)
        self.assertTrue(read(self.work/'ready.json')['reviewedByEditor'])
        self.assertEqual(self.steps.count(produce.REPAIR),1)
        self.assertEqual(read(self.work/'editor-budget-0.json'),
            {'author':1,'technicalRetries':1,'reviews':2,'checkRetries':1,'return':1})

    def test_editor_describes_gap_before_return(self):
        def run(task,data,images=()):
            if task==produce.EDITOR and task not in self.steps:
                self.steps.append(task)
                return dict(self.flags,copy=False,flowBreak=True,remarks=['Как из опроса следует вывод?']),'editor'
            if task==produce.REPAIR:
                self.assertIn('blocks',data['fields'])
                self.assertEqual(data['editorFeedback'],['Как из опроса следует вывод?'])
                if task not in self.steps:
                    self.steps.append(task)
                    return dict(title=self.draft['title'],blocks=[]),'malformed'
                self.assertNotIn('return',read(self.work/'editor-budget-0.json'))
                self.steps.append(task)
                blocks=[dict(b) for b in self.draft['blocks']]
                blocks[-1]['text']='Ответы участников объясняют эту разницу. '+blocks[-1]['text']
                return dict(self.draft,blocks=blocks),'repair'
            return self.ai(task,data,images)
        with patch.object(produce,'run',run):
            produce.run_window(self.d,self.meta,requested(self.d),self.work,0,0)
        self.assertTrue(read(self.work/'ready.json')['reviewedByEditor'])
        self.assertEqual(self.steps.count(produce.REPAIR),2)
        self.assertEqual(read(self.work/'editor-budget-0.json')['return'],1)

    def test_broken_author_repair_retries_same_request_only(self):
        attempts=[]
        def broken(task,data,images=()):
            if task==produce.REPAIR:
                attempts.append((read(self.work/'editor-budget-0.json')['pending'],data['editorFeedback']))
                raise produce.StageError('timeout')
            return self.ai(task,data,images)
        self.flags['facts']=False
        job=requested(self.d)
        with patch.object(produce,'run',broken):
            with self.assertRaises(produce.StageError): produce.generate(self.meta,job,self.work)
            produce.run_window(self.d,self.meta,job,self.work,1,0)
            produce.run_window(self.d,self.meta,job,self.work,2,0)
        self.assertEqual(len(attempts),2)
        self.assertEqual(attempts[0],attempts[1])
        self.assertNotIn('return',read(self.work/'editor-budget-0.json'))
        self.assertEqual(read(self.work/'state.json')['stage'],'choice')

    def test_photo_retry_preserves_text(self):
        def run(task,data,images=()):
            if task==produce.POLISH and task not in self.steps:
                self.steps.append(task)
                return dict(hold=True,queries=['friends','Yerevan']),'old'
            return self.ai(task,data,images)
        with patch.object(produce,'run',run):
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertEqual(self.steps.count(produce.WRITER),1)
        self.assertEqual(self.steps.count(produce.POLISH),1)
        self.assertEqual(self.steps.count(produce.DRAW),1)
    def test_status_and_bounded_retries(self):
        atomic(self.work/'state.json',dict(stage='paused',at=459,cycle=1,reason='photos',remarks='private'))
        desk.sync_status(self.d,self.root)
        status=read(self.d/'article-status.json')
        self.assertEqual(status['stage'],'paused')
        self.assertNotIn('private',str(status))
        atomic(self.work/'progress.json',dict(attempts=3,cycle=1,engine=produce.ENGINE))
        self.assertIsNone(produce.schedule(self.d,self.work,1))
        atomic(self.d/'article-retry-1-0.json',dict(id=self.d.name,cycle=0,revision=1))
        self.assertIsNone(produce.schedule(self.d,self.work,1))
        atomic(self.d/'article-retry-1-1.json',dict(id=self.d.name,cycle=1,revision=1))
        self.assertEqual(produce.schedule(self.d,self.work,1),(0,2))
    def test_restart_changes_context(self):
        self.flags['facts']=False
        with self.assertRaises(produce.StageError): produce.generate(self.meta,requested(self.d),self.work)
        self.focus='Другое направление'
        self.flags['facts']=True
        produce.generate(self.meta,requested(self.d),self.work,cycle=1)
        self.assertEqual(self.steps.count(produce.WRITER),2)
        self.assertEqual(read(self.work/'ready.json')['briefVersion'],desk.focus_signature(self.meta,self.focus))
    def test_changed_note_blocks_handoff(self):
        with patch.object(produce,'live_focus',side_effect=[self.focus,'Новая тема']):
            with self.assertRaisesRegex(produce.StageError,'agenda_changed'):
                produce.generate(self.meta,requested(self.d),self.work)
        self.assertFalse((self.work/'ready.json').exists())
    def test_combined_photo_language_rejection(self):
        def run(task,data,images=()):
            if task==produce.EDITOR and produce.REPAIR not in self.steps:
                self.steps.append(task)
                return dict(self.flags,vocabulary=False,images=False,remarks=['Исправь третье слово и замени фото']),'review-1'
            if task==produce.REPAIR:
                self.steps.append(task)
                self.assertEqual(data['fields'],['words'])
                self.assertIn('третье слово',data['editorFeedback'][0])
                return dict(words=self.words),'repair-1'
            if task==produce.DRAW and task not in self.steps:
                self.steps.append(task)
                return dict(status='unsupported'),'generator'
            return self.ai(task,data,images)
        with patch.object(produce,'run',run):
            with self.assertRaisesRegex(produce.StageError,'illustrating'): produce.generate(self.meta,requested(self.d),self.work)
            self.assertEqual(self.steps.count(produce.REPAIR),1)
            produce.generate(self.meta,requested(self.d),self.work)
        self.assertEqual(self.steps.count(produce.REPAIR),1)
        self.assertEqual(self.steps.count(produce.WRITER),1)
        self.assertTrue(read(self.work/'ready.json')['reviewedByEditor'])

    def test_author_counts_and_partial_fit(self):
        for n in (1,2,3,4):
            blocks=[]
            gallery=[]
            selection=[]
            for i in range(n):
                blocks.extend([dict(type='p',text='Площадь Республики. '*20),dict(type='image',queries=['friends'])])
                selection.append(dict(slot=i+1,number=i+1,kind='scene',name='Площадь Республики',anchor='Площадь Республики',identity='Republic Square',alt='Разговор во дворе',fit='Люди встретились во дворе из рассказа'))
                gallery.append(dict(file=f'{i}.jpg',sha256=str(i),origin=dict(source='https://commons.wikimedia.org/wiki/File:'+str(i),license='CC0',title='Republic Square',collection='Wikimedia Commons')))
            blocks.extend([dict(type='p',text='Среди своих. '*25)]*4)
            draft=dict(self.draft,blocks=blocks)
            chosen=produce.choose(draft,selection)
            article=produce.assemble(self.meta,1,chosen,gallery,'context')
            self.assertEqual(sum(bool(b.get('caption')) for b in article['blocks']),n)
            one=produce.choose(draft,[selection[-1]])
            self.assertEqual([b['number'] for b in one['blocks'] if b['type']=='image'],[n])
            self.assertFalse(produce.review_images(dict(feedbackApplied=True,imageFit=[True]*(n-1)+[False],evidence=[evidence('Площадь Республики')]*n),article))
        with self.assertRaises(ValueError): produce.choose(self.draft,[])
    def test_portrait_and_scene(self):
        meta=dict(title='Portrait of Aram Khachaturian',kind='portrait',source='https://commons.wikimedia.org/wiki/File:Portrait',license='CC0',name='Арам Хачатурян',fit='Композитор из соседнего абзаца')
        b=dict(origin=meta,caption=meta['name'])
        with self.assertRaisesRegex(ValueError,'portrait'): desk.valid_media(b)
        meta.update(identity='Aram Khachaturian')
        desk.valid_media(b)
        with self.assertRaisesRegex(ValueError,'caption'): desk.valid_media(dict(b,caption=''))
        meta.update(kind='scene',name='')
        with self.assertRaises(ValueError): desk.make_caption(meta)
    def test_image_feedback(self):
        self.assertTrue(desk.image_only('Текст прекрасный, замени фотографии и убери ссылки на отдельные картинки'))
        self.assertFalse(desk.image_only('Замени фото и убери ссылки на источники'))
        self.assertTrue(desk.image_only('Текст огонь, поменяй иллюстрации'))
        self.assertTrue(desk.image_only('Убери портрет, добавь фотографию встречи'))
        self.assertTrue(desk.image_only(desk.IMAGE_ONLY+'Встреча друзей'))
        self.assertFalse(desk.image_only('Замени фото и перепиши абзац о друзьях'))
        self.assertFalse(desk.image_only('Сократи заголовок'))
    def test_visual_revision_freezes_text_and_rejects_prior_media(self):
        produce.generate(self.meta,requested(self.d),self.work)
        import_ready(self.d,self.root)
        old=read(self.d/'article.json')
        atomic(self.d/'decision-1.json',dict(id=self.d.name,revision=1,hash=sha((self.d/'article.json').read_bytes()),action='changes',comment='Замени иллюстрации'))
        work=self.root/(self.d.name+'-2');work.mkdir()
        steps=[]
        def run(task,data,images=()):
            steps.append(task)
            if task==produce.VISUAL_PLAN:
                return dict(slots=[dict(after=2,subject='Встреча друзей',queries=['friends talking'])]),'plan'
            if task==produce.POLISH:
                self.assertEqual(len(images),1)
                return dict(photos=[dict(slot=1,number=1,kind='place',anchor='Ереван',identity='Yerevan',name='Ереван, двор школы',fit='Абзац о встрече старых друзей во дворе',alt='Люди разговаривают')]),'photos'
            self.assertEqual(task,produce.VISUAL_EDITOR)
            return dict(images=True,captions=True,layout=True,feedbackApplied=True,imageFit=[True],evidence=[evidence('Ереван')],remarks=[]),'review'
        raw=bytes.fromhex('ffd8ff')+b'z'*11000
        repeated=old['blocks'][1]
        media=[(raw,dict(repeated['origin'])),(raw,dict(repeated['origin'],source='https://commons.wikimedia.org/wiki/File:New'))]
        with patch.object(produce,'run',run),patch.object(produce,'web_photos',return_value=media):
            produce.generate(self.meta,requested(self.d),work)
        candidate=read(work/'ready.json')
        atomic(work/'ready.json',dict(candidate,title='Подмена заголовка'))
        with self.assertRaisesRegex(ValueError,'copy_changed'): import_ready(self.d,self.root)
        atomic(work/'ready.json',candidate)
        import_ready(self.d,self.root)
        result=read(self.d/'article.json')
        self.assertEqual(steps,[produce.VISUAL_PLAN,produce.POLISH,produce.VISUAL_EDITOR])
        self.assertEqual(desk.text_payload(old),desk.text_payload(result))
        self.assertFalse(desk.media_keys(old)&desk.media_keys(result))
        self.assertEqual([b['caption'] for b in result['blocks'] if b['type']=='image'],['Ереван, двор школы, 1991'])

class ReserveTests(unittest.TestCase):
    def test_topic_and_license(self):
        with patch.object(produce,'download',return_value=b'\xff\xd8\xff'+b'0'*6000) as fetch:
            self.assertEqual(produce.reserve(dict(title='Технологии'),[]),[])
            fetch.assert_not_called()
            self.assertEqual(produce.reserve(dict(title='Пока мы вместе'),[]),[])
            self.assertEqual(produce.reserve(dict(visualCues='friends conversation reunion',options=[1]),[]),[])
            self.assertEqual(produce.reserve(dict(paragraph='Друзья обнялись после долгой разлуки.'),[]),[])
            fetch.assert_not_called()
            self.assertEqual(produce.reserve(dict(paragraph='Ованеса Туманяна'),[]),[])  # incorrect archive digest
            fetch.assert_called_once_with('https://upload.wikimedia.org/wikipedia/commons/d/d9/Hovhannes_Tumanyan_portrait.jpg')

    def test_no_stock_by_mood(self):
        with patch.object(produce,'commons') as search,patch.object(produce,'download') as fetch:
            self.assertEqual(produce.web_photos(['friends','Armenia','conversation','встреча друзей'],set(),True),[])
            search.assert_not_called()
            fetch.assert_not_called()

    def test_catalog_filters_before_downloading(self):
        def row(title):
            return dict(title=title,source='https://commons.wikimedia.org/wiki/File:'+title,
                        url='https://upload.wikimedia.org/'+title)
        with patch.object(produce,'commons',return_value=[row('Friends_talk'),row('Hovhannes_Tumanyan')]), \
             patch.object(produce,'download',return_value=b'\xff\xd8\xff'+b'0'*6000) as download:
            result=produce.web_photos(['Hovhannes Tumanyan'],set(),True,limit=1)
            self.assertEqual(result[0][1]['title'],'Hovhannes_Tumanyan')
            download.assert_called_once_with('https://upload.wikimedia.org/Hovhannes_Tumanyan')

    def test_old_gallery_is_not_a_ready_result(self):
        old=dict(illustrationsChecked=True)
        self.assertFalse(desk.checked_gallery(old))
        self.assertTrue(desk.checked_gallery(dict(old,photoPolicy=produce.ENGINE)))

    def test_named_village_precedes_a_generic_view(self):
        for local,original,caption in [('Дсех','Dsegh','Дсех'),('Дсехе','Դսեղ','Дсех'),
                                       ('Ахпат','Haghpat','Ахпат'),('Агарцин','Haghartsin','Агарцин')]:
            place=dict(kind='place',anchor=local,identity=original,title='Village '+original,name=caption)
            desk.check_subject(place,'Село '+local)
            with self.assertRaisesRegex(ValueError,'wrong_subject'):
                desk.check_subject(dict(place,title='Village Garni',identity='Garni'),'Село '+local)

    def test_literary_portrait(self):
        paragraph='Ованес Туманян и его друг говорили о письме.'
        info=dict(anchor='Туманян',name='Ованес Туманян',identity='Hovhannes Tumanyan',
                  title='File:Hovhannes_Tumanyan_portrait.jpg',kind='portrait')
        desk.check_subject(info,paragraph)
        desk.check_subject(dict(info,anchor='Туманяна',title='Հովհաննես Թումանյան',identity='Թումանյան'),'Письмо Туманяна.')
        for bad in [dict(anchor='друг'),dict(anchor='Комитас'),dict(identity='portrait'),
                    dict(title='Young people in conversation, Los Angeles'),dict(name='Друзья'),
                    dict(kind='scene',identity='Los Angeles',title='Young people in conversation, Los Angeles'),
                    dict(kind='portrait',identity='John Smith',title='John Smith')]:
            with self.subTest(bad=bad),self.assertRaises(ValueError):
                desk.check_subject(dict(info,**bad),paragraph)
        with self.assertRaises(ValueError):
            desk.check_subject(info,'Друзья вспоминали детство.')

    def test_visual_editor_needs_independent_evidence(self):
        article=dict(blocks=[dict(type='p',text='Туманян обсуждал письмо.'),dict(type='image',
                     origin=dict(anchor='Туманян',fit='convincing explanation',identity='Tumanyan',title='Tumanyan'))])
        self.assertEqual(produce.review_copy(article)['blocks'][1]['origin'],dict(title='Tumanyan'))
        review=dict(imageFit=[True],feedbackApplied=True)
        self.assertFalse(produce.review_images(review,article))
        ok=evidence('Туманян')
        self.assertTrue(produce.review_images(dict(review,evidence=[ok]),article))
        for bad in [dict(peopleVerified=False),dict(interchangeable=True),dict(visible=''),dict(sameSubject=False),
                    dict(quote='письмо'),dict(quote='Ованес Туманян')]:
            self.assertFalse(produce.review_images(dict(review,evidence=[dict(ok,**bad)]),article))

    def test_sources_exclude_photo_pages(self):
        for url in ['https://commons.wikimedia.org/wiki/File%3APortrait.jpg','https://example.org/photo.PNG?dl=1',
                    'https://openverse.org/image/1234/','https://commons.wikimedia.org/w/index.php?title=File%3AName']:
            with self.assertRaisesRegex(ValueError,'image_source'):
                desk.sources([dict(url=url),dict(url='https://example.org/essay')])
