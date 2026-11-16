import { PrismaClient, EventStatus } from "@prisma/client";

const prisma = new PrismaClient();

const DEPARTMENTS = [
  { slug: "conversation", title: "Разговорный клуб", icon: "💬", sortOrder: 1 },
  { slug: "volleyball", title: "Волейбол", icon: "🏐", sortOrder: 2 },
  { slug: "dance", title: "Танцы", icon: "💃", sortOrder: 3 },
  { slug: "petanque", title: "Петанк / Ракеточный", icon: "🎾", sortOrder: 4 },
  { slug: "special", title: "Спецпроекты", icon: "✨", sortOrder: 5 },
] as const;

function daysFromNow(days: number, hour = 18, minute = 0): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hour, minute, 0, 0);
  return d;
}

async function seedTma() {
  const deptMap = new Map<string, string>();

  for (const dept of DEPARTMENTS) {
    const row = await prisma.department.upsert({
      where: { slug: dept.slug },
      create: dept,
      update: {
        title: dept.title,
        icon: dept.icon,
        sortOrder: dept.sortOrder,
        isActive: true,
      },
    });
    deptMap.set(dept.slug, row.id);
  }

  const eventCount = await prisma.event.count();
  if (eventCount === 0) {
    const events = [
      {
        title: "Разговорный клуб — тема недели",
        departmentSlug: "conversation",
        startAt: daysFromNow(3),
        location: "ул. Пример, 1",
        maxCapacity: 20,
        price: 0,
        description:
          "Открытая дискуссия на армянском и русском. Тема недели — путешествия и культура.",
      },
      {
        title: "Разговорный клуб — кино и сериалы",
        departmentSlug: "conversation",
        startAt: daysFromNow(10),
        location: "ул. Пример, 1",
        maxCapacity: 18,
        price: 0,
        description: "Обсуждаем любимые фильмы и сериалы на двух языках.",
      },
      {
        title: "Волейбол — тренировка для начинающих",
        departmentSlug: "volleyball",
        startAt: daysFromNow(4, 19),
        location: "Спортзал «Вернатун»",
        maxCapacity: 16,
        price: 50000,
        description: "Разминка, основы подачи и приёма. Все уровни welcome.",
      },
      {
        title: "Волейбол — вечерний матч",
        departmentSlug: "volleyball",
        startAt: daysFromNow(11, 20),
        location: "Спортзал «Вернатун»",
        maxCapacity: 12,
        price: 0,
        description: "Дружеский матч 6×6. Запись обязательна.",
      },
      {
        title: "Танцы — сальса для новичков",
        departmentSlug: "dance",
        startAt: daysFromNow(5, 19, 30),
        location: "Студия Dance Hall",
        maxCapacity: 24,
        price: 80000,
        description: "Базовые шаги, ритм и пара. Кроссовки и вода с собой.",
      },
      {
        title: "Танцы — вечеринка Latin Night",
        departmentSlug: "dance",
        startAt: daysFromNow(14, 21),
        location: "Студия Dance Hall",
        maxCapacity: 30,
        price: 120000,
        description: "Свободный танцпол + мини-урок от 21:00.",
      },
      {
        title: "Петанк — открытая игра",
        departmentSlug: "petanque",
        startAt: daysFromNow(6, 17),
        location: "Парк у клуба",
        maxCapacity: 20,
        price: 0,
        description: "Играем на кортах клуба. Шары выдаём на месте.",
      },
      {
        title: "Спецпроект — встреча с гостем",
        departmentSlug: "special",
        startAt: daysFromNow(8, 18, 30),
        location: "Клуб «Вернатун»",
        maxCapacity: 40,
        price: 0,
        description: "Гость из Еревана расскажет о современной культуре Армении.",
      },
      {
        title: "Разговорный клуб — книжный кружок",
        departmentSlug: "conversation",
        startAt: daysFromNow(17),
        location: "ул. Пример, 1",
        maxCapacity: 15,
        price: 0,
        description: "Читаем отрывок и обсуждаем на двух языках.",
      },
      {
        title: "Спецпроект — кинопоказ",
        departmentSlug: "special",
        startAt: daysFromNow(21, 19),
        location: "Клуб «Вернатун»",
        maxCapacity: 35,
        price: 0,
        description: "Показ короткометражек армянских режиссёров + Q&A.",
      },
    ];

    for (const ev of events) {
      const departmentId = deptMap.get(ev.departmentSlug);
      if (!departmentId) continue;
      await prisma.event.create({
        data: {
          title: ev.title,
          departmentId,
          startAt: ev.startAt,
          location: ev.location,
          maxCapacity: ev.maxCapacity,
          price: ev.price,
          description: ev.description,
          status: EventStatus.published,
        },
      });
    }
    console.log(`Seeded events: ${events.length} rows`);
  }

  const materialCount = await prisma.material.count();
  if (materialCount === 0) {
    const materials = [
      {
        title: "Гид по разговорному клубу",
        slug: "conversation-guide",
        description: "Как подготовиться к первому визиту в разговорный клуб.",
        departmentSlug: "conversation",
        sortOrder: 1,
      },
      {
        title: "Чек-лист волейболиста",
        slug: "volleyball-checklist",
        description: "Что взять с собой на первую тренировку.",
        departmentSlug: "volleyball",
        sortOrder: 2,
      },
      {
        title: "Плейлист для танцев",
        slug: "dance-playlist",
        description: "Подборка треков для разминки и практики дома.",
        departmentSlug: "dance",
        sortOrder: 3,
      },
      {
        title: "Правила петанка",
        slug: "petanque-rules",
        description: "Краткие правила игры для новичков.",
        departmentSlug: "petanque",
        sortOrder: 4,
      },
      {
        title: "Афиша спецпроектов",
        slug: "special-projects-brief",
        description: "Обзор ближайших спецпроектов клуба.",
        departmentSlug: "special",
        sortOrder: 5,
      },
    ];

    for (const mat of materials) {
      const departmentId = deptMap.get(mat.departmentSlug);
      await prisma.material.create({
        data: {
          title: mat.title,
          slug: mat.slug,
          description: mat.description,
          departmentId: departmentId ?? null,
          sortOrder: mat.sortOrder,
          isActive: true,
        },
      });
    }
    console.log(`Seeded materials: ${materials.length} rows`);
  }
}

async function main() {
  await prisma.contentConfig.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      postsPerDay: 2,
      weightNews: 1,
      weightHumor: 1,
      weightDiscussion: 1,
      weightLanguage: 1,
      sourcesEnabledJson: {},
      forumTopicCommandGate: process.env.FORUM_TOPIC_COMMAND_GATE === "1",
    },
    update: {},
  });

  const quizCount = await prisma.quizQuestion.count();
  if (quizCount === 0) {
    await prisma.quizQuestion.createMany({
      data: [
        {
          question: "В каком году Армения приняла христианство как государственную религию?",
          optionsJson: ["301 г.", "405 г.", "622 г.", "1918 г."],
          correctIndex: 0,
          explanation:
            "По общепринятой традиции, в 301 году при Трдате III христианство стало государственной религией Армении.",
        },
        {
          question: "Кто считается создателем армянского алфавита?",
          optionsJson: ["Аветик Исаакян", "Месроп Маштоц", "Егише Чаренц", "Паруюр Севак"],
          correctIndex: 1,
          explanation:
            "Месроп Маштоц завершил алфавит в 405 году; армянская письменность с тех пор остаётся непрерывной.",
        },
        {
          question: "Какая столица современной Республики Армения?",
          optionsJson: ["Ереван", "Гюмри", "Ванадзор", "Цахкадзор"],
          correctIndex: 0,
          explanation: "Ереван — политический и культурный центр страны.",
        },
        {
          question: "Какое приветствие в разговорной речи встречается чаще всего?",
          optionsJson: ["Барев", "Шалом", "Салам алейкум", "Гуд морнинг"],
          correctIndex: 0,
          explanation: "«Барев» — привычное неформальное «привет» в армянском быту.",
        },
        {
          question: "Что из перечисленного чаще пекут в тандыре (тонире)?",
          optionsJson: ["Лаваш", "Круассан", "Чиабатта", "Бублик"],
          correctIndex: 0,
          explanation: "Тонкий лаваш и тандыр — классическая пара в армянской кухне.",
        },
        {
          question: "Кто написал поэму «Ануш»?",
          optionsJson: ["Раффи", "Ованес Туманян", "Саят-Нова", "Микаел Налбандян"],
          correctIndex: 1,
          explanation: "«Ануш» — лирическая поэма Ованеса Туманяна, одного из столпов новой армянской литературы.",
        },
      ],
    });
    console.log("Seeded quiz_questions: 6 rows");
  }

  await seedTma();
}

main()
  .then(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e);
    void prisma.$disconnect();
    process.exit(1);
  });
