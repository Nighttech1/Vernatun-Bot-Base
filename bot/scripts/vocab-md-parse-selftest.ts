import {
  mergeParsedTopics,
  normalizeTopicKey,
  canonicalTopicTitle,
  parseVocabMarkdown,
  pickRandomWordsFromTopic,
  resolveTopicByUserInput,
} from "../src/modules/vocabRenderer/parseVocabMarkdown.js";

const sample = `# Приветствия

բարև | barev | привет
շնորհակալություն | shnorhakalutyun | спасибо
բարի գալուստ | bari galust | добро пожаловать
այո | ayo | да
ոչ | voch | нет

# Еда

հաց | hats | хлеб
հրացar | hratzar | сыр
`;

const p = parseVocabMarkdown(sample);
if (p.totalWords < 6) {
  console.error("FAIL: parse count", p.totalWords);
  process.exit(1);
}

const merged = mergeParsedTopics(p.topics);
if (merged.length !== 2) {
  console.error("FAIL: topic count", merged.length);
  process.exit(1);
}

const greet = resolveTopicByUserInput("приветствия", merged);
if (!greet || greet.words.length !== 5) {
  console.error("FAIL: resolve greeting", greet?.words.length);
  process.exit(1);
}

const five = pickRandomWordsFromTopic(greet, 5);
if (five.length !== 5) {
  console.error("FAIL: pick 5");
  process.exit(1);
}

if (normalizeTopicKey("  Еда ") !== "еда") {
  console.error("FAIL: normalize");
  process.exit(1);
}

if (canonicalTopicTitle("Школа (Слова)") !== "Школа") {
  console.error("FAIL: canonicalTopicTitle");
  process.exit(1);
}

const school = resolveTopicByUserInput("Школа", mergeParsedTopics([
  ...parseVocabMarkdown("# Школа (Слова)\nբարև | barev | привет\nայո | ayo | да\nոչ | voch | нет\nlav | lav | хорошо\nshnor | sh | спасибо\n").topics,
]));
if (!school || school.title !== "Школа") {
  console.error("FAIL: school topic rename");
  process.exit(1);
}

console.log("OK vocab-md-parse:selftest", { words: p.totalWords, topics: merged.length });
