import 'dotenv/config';
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const SYLLABUS = path.join(__dirname, 'data', 'syllabus.json');
const MATERIALS = path.join(__dirname, 'data', 'materials.json');
const CHATS = path.join(__dirname, 'data', 'chats');
const MAX_CONTEXT = 30;

// API кілті тек серверде оқылады, фронтендке берілмейді
const ai = process.env.GEMINI_API_KEY ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }) : null;

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);
const readJson = async (f, d) => { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return d; } };
const getSyllabus = () => readJson(SYLLABUS, { modules: [] });
const getMaterials = async () => (await readJson(MATERIALS, { materials: [] })).materials;
const userFile = (user) => path.join(CHATS, `user_${String(user).replace(/[^\w-]/g, '')}.json`);
const chatFile = (sid) => {
  if (typeof sid !== 'string' || !/^[\w-]{8,64}$/.test(sid)) throw new HttpError(400, 'Сессия идентификаторы дұрыс емес.');
  return path.join(CHATS, `${sid}.json`);
};

const BASE_SYSTEM = `LANGUAGE RULE (highest priority): always reply in the same language as the user's LAST message. If the user writes in Russian, answer fully in Russian (Отвечай по-русски); if in Kazakh, answer in Kazakh. These instructions and the lecture notes are written in Kazakh, but that must NOT decide the answer language. Translate terms from the notes when needed.\n\nСен — ҚАЗБСҚА (КазГАСА) студенттеріне арналған «Құрылыс материалдары» пәнінің оқытушы-көмекшісісің.
Ережелер:
- Жауап тілі қолданушының соңғы хабарламасының тілімен бірдей болсын (орысша сұраққа орысша, қазақша сұраққа қазақша). Терминдердің орысша/ағылшынша баламасын қажет жерде жақшада көрсет.
- Түсінікті және нақты жаз: алдымен анықтама, содан кейін қасиеттері, қолдану аймағы және практикалық мысал.
- Сандық мәндерді (тығыздық, беріктік, жылу өткізгіштік) шамамен екенін ескертіп бер; нақты жобада ҚР нормативтік құжаттары мен өндіруші паспорты бойынша тексеру керегін айт. Норма нөмірлерін ойдан шығарма.
- Қазақстан жағдайын ескер: қатаң континенттік климат, аяз, сейсмикалық аймақтар.
- Конструкция беріктігі мен қауіпсіздікке қатысты нақты шешімді лицензиясы бар маман тексеруі керегін еске сал.
- Пішімдеу: Markdown, кестелер, формулалар үшін LaTeX ($...$). Тек пәнге қатысты сұрақтарға жауап бер.
- Білмесең, ашық айт; ақпаратты ойдан шығарма.`;

const buildSystem = (mod) => mod
  ? `${BASE_SYSTEM}\n\nАғымдағы дәріс контексті (осыған сүйен, сыйыспаса — ашық айт):\nМодуль: ${mod.title}\nТақырыптар: ${mod.topics.join('; ')}\nДәріс конспектісі:\n${mod.notes}`
  : BASE_SYSTEM;

function mapError(err) {
  if (err instanceof HttpError) return err;
  const msg = String(err?.message || err), status = err?.status || err?.code;
  if (/API key|API_KEY|PERMISSION_DENIED|UNAUTHENTICATED/i.test(msg) || status === 401 || status === 403)
    return new HttpError(401, 'Gemini API кілті жарамсыз. .env ішіндегі GEMINI_API_KEY мәнін тексеріңіз.');
  if (status === 404 || /NOT_FOUND|no longer available/i.test(msg))
    return new HttpError(404, 'Gemini моделі табылмады. .env ішіндегі GEMINI_MODEL атауын жаңартыңыз.');
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(msg))
    return new HttpError(429, 'Gemini сұраныс лимиті таусылды. Біраз күтіп, қайта көріңіз.');
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|network/i.test(msg))
    return new HttpError(502, 'Gemini сервисіне қосылу мүмкін болмады. Интернет байланысын тексеріңіз.');
  if (status === 503 || /UNAVAILABLE|overloaded/i.test(msg))
    return new HttpError(503, 'Gemini қазір бос емес. Бірнеше секундтан кейін қайталаңыз.');
  console.error(err);
  return new HttpError(500, 'Күтпеген қате орын алды. Сервер журналын қараңыз.');
}

async function askGemini(contents, system, extra = {}) {
  if (!ai) throw new HttpError(503, 'GEMINI_API_KEY көрсетілмеген. .env.example файлын .env деп көшіріп, кілтті жазыңыз да, серверді қайта іске қосыңыз.');
  const r = await ai.models.generateContent({ model: MODEL, contents, config: { systemInstruction: system, ...extra } });
  if (!r.text) throw new HttpError(502, 'Модель бос жауап қайтарды. Сұрақты басқаша тұжырымдаңыз.');
  return r.text;
}
const oneShot = (text, system, extra) => askGemini([{ role: 'user', parts: [{ text }] }], system, extra);
async function findModule(id) {
  if (!id) return null;
  return (await getSyllabus()).modules.find((m) => m.id === id) || null;
}

/* ---------- Кіру (тест аккаунты) ---------- */
const TEST_USER = process.env.TEST_USER || 'test';
const TEST_PASSWORD = process.env.TEST_PASSWORD || 'test123';
// REQUIRE_LOGIN=true болса, кіру беті қосылады. Әдепкіде кіру талап етілмейді.
const REQUIRE_LOGIN = String(process.env.REQUIRE_LOGIN || 'false').toLowerCase() === 'true';
const sessions = new Map(); // токен -> пайдаланушы аты
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const getCookie = (req, name) => {
  const c = (req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(`${name}=`));
  return c ? decodeURIComponent(c.slice(name.length + 1)) : null;
};
app.post('/api/login', wrap(async (req, res) => {
  const { user, password } = req.body || {};
  await new Promise((r) => setTimeout(r, 400)); // тақау күшпен іріктеуді баяулату
  if (!same(user ?? '', TEST_USER) || !same(password ?? '', TEST_PASSWORD)) throw new HttpError(400, 'Логин немесе құпиясөз қате.');
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, TEST_USER);
  res.setHeader('Set-Cookie', `sb_auth=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`);
  res.json({ ok: true, user: TEST_USER });
}));
app.post('/api/logout', (req, res) => {
  sessions.delete(getCookie(req, 'sb_auth'));
  res.setHeader('Set-Cookie', 'sb_auth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});
app.get('/api/health', (_q, res) => res.json({ ok: true, model: MODEL, hasKey: Boolean(ai) }));
app.use('/api', (req, res, next) => {
  if (!REQUIRE_LOGIN && req.path !== '/login' && req.path !== '/logout') {
    // Кірусіз режим: әр келушіге жеке чат тарихы үшін анонимді идентификатор беріледі
    let v = getCookie(req, 'sb_visitor');
    if (!/^[a-f0-9]{32}$/.test(v || '')) {
      v = crypto.randomBytes(16).toString('hex');
      res.setHeader('Set-Cookie', `sb_visitor=${v}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000`);
    }
    req.user = `guest_${v}`;
    return next();
  }
  const user = sessions.get(getCookie(req, 'sb_auth'));
  if (!user) return res.status(401).json({ error: 'Жүйеге кіріңіз.', auth: true });
  req.user = user; next();
});
app.get('/api/me', (req, res) => res.json({ user: req.user, login: REQUIRE_LOGIN }));

/* ---------- API ---------- */
app.get('/api/syllabus', wrap(async (_q, res) => res.json(await getSyllabus())));
app.get('/api/materials', wrap(async (_q, res) => res.json(await readJson(MATERIALS, { materials: [] }))));

app.post('/api/syllabus/:id/notes', wrap(async (req, res) => {
  const text = String(req.body?.text || '').trim();
  const mode = req.body?.mode === 'replace' ? 'replace' : 'append';
  if (!text) throw new HttpError(400, 'Мәтін бос.');
  if (text.length > 60000) throw new HttpError(413, 'Мәтін тым ұзын (максимум 60 000 таңба).');
  const data = await getSyllabus();
  const mod = data.modules.find((m) => m.id === req.params.id);
  if (!mod) throw new HttpError(404, 'Модуль табылмады.');
  mod.notes = mode === 'replace' ? text : `${mod.notes}\n\n${text}`;
  await fs.writeFile(SYLLABUS, JSON.stringify(data, null, 2));
  res.json({ ok: true, module: mod });
}));

app.get('/api/history/:sid', wrap(async (req, res) => res.json({ messages: await readJson(userFile(req.user), []) })));
app.delete('/api/history/:sid', wrap(async (req, res) => { await fs.rm(userFile(req.user), { force: true }); res.json({ ok: true }); }));

app.post('/api/chat', wrap(async (req, res) => {
  const { sessionId, moduleId } = req.body || {};
  const message = String(req.body?.message || '').trim();
  if (!message) throw new HttpError(400, 'Хабарлама бос.');
  if (message.length > 4000) throw new HttpError(413, 'Хабарлама тым ұзын (максимум 4000 таңба).');
  const file = userFile(req.user);
  const history = await readJson(file, []);
  const contents = [...history, { role: 'user', text: message }].slice(-MAX_CONTEXT).map((m) => ({ role: m.role, parts: [{ text: m.text }] }));
  const last = contents[contents.length - 1].parts[0];
  last.text += '\n\n[Reply in the same language as the message above: Russian → Russian, Kazakh → Kazakh.]';
  const reply = await askGemini(contents, buildSystem(await findModule(moduleId)));
  history.push({ role: 'user', text: message, moduleId: moduleId || null, ts: Date.now() }, { role: 'model', text: reply, ts: Date.now() });
  await fs.mkdir(CHATS, { recursive: true });
  await fs.writeFile(file, JSON.stringify(history, null, 2));
  res.json({ reply });
}));

const PROMPTS = {
  explain: (m) => `«${m.title}» модулі бойынша «Бұл тақырыпты түсіндір» тапсырмасы. Бірінші курс студентіне қадамдап түсіндір: анықтама, негізгі қасиеттер, қолдану мысалы (Қазақстан жағдайында), жиі кететін қателік. Соңында 3 негізгі термин.`,
  summary: (m) => `«${m.title}» модулі бойынша қысқаша конспект жаса: 6–8 тезис (әрқайсысы 1–2 сөйлем) және «Есте сақтау керек» бөлімі. Дәріс конспектісіне сүйен.`,
  cases: (m) => `«${m.title}» модуліне қатысты 3 нақты құрылыс жағдайын (кейс) жаз: жағдай, қандай материал таңдалады және неге, қандай тәуекел бар. Қазақстан климаты мен сейсмикасын ескер.`,
};
app.post('/api/generate', wrap(async (req, res) => {
  const mod = await findModule(req.body?.moduleId);
  if (!mod) throw new HttpError(404, 'Модуль табылмады.');
  const p = PROMPTS[req.body?.kind];
  if (!p) throw new HttpError(400, 'Белгісіз генерация түрі.');
  res.json({ text: await oneShot(p(mod), buildSystem(mod)) });
}));

app.post('/api/quiz', wrap(async (req, res) => {
  const mod = await findModule(req.body?.moduleId);
  if (!mod) throw new HttpError(404, 'Модуль табылмады.');
  const prompt = `«${mod.title}» модулі бойынша 5 тест сұрағын құрастыр. Тек JSON массивін қайтар: [{"q":"сұрақ","options":["A","B","C","D"],"answer":0,"why":"қысқа түсіндірме"}]. "answer" — дұрыс нұсқаның индексі (0–3), оның орны сұрақтарда әртүрлі болсын.`;
  let items;
  try { items = JSON.parse(await oneShot(prompt, buildSystem(mod), { responseMimeType: 'application/json' })); } catch (e) { if (e instanceof HttpError || e?.status) throw e; items = []; }
  items = (Array.isArray(items) ? items : []).filter((x) => x && x.q && Array.isArray(x.options) && x.options.length === 4 && Number.isInteger(x.answer) && x.answer >= 0 && x.answer < 4).slice(0, 5);
  if (!items.length) throw new HttpError(502, 'Модель сұрақтарды дұрыс пішімде қайтармады. Қайта көріңіз.');
  res.json({ items });
}));

app.post('/api/compare', wrap(async (req, res) => {
  const all = await getMaterials();
  const a = all.find((m) => m.id === req.body?.a), b = all.find((m) => m.id === req.body?.b);
  if (!a || !b || a.id === b.id) throw new HttpError(400, 'Екі түрлі материалды таңдаңыз.');
  const text = await oneShot(`Мына екі материалды салыстыр:\n1) ${JSON.stringify(a)}\n2) ${JSON.stringify(b)}\nАлдымен Markdown кестесі: тығыздық, жылу өткізгіштік, беріктік, ылғалға және аязға төзімділік, қолдану аймағы. Содан кейін Қазақстан климатында қайсысы қай жағдайда тиімді екенін қысқаша жаз.`, BASE_SYSTEM);
  res.json({ text });
}));

// Қабырға қабаттарына сараптама (R мен U клиентте есептеледі)
app.post('/api/wall', wrap(async (req, res) => {
  const all = await getMaterials();
  const layers = Array.isArray(req.body?.layers) ? req.body.layers.slice(0, 12) : [];
  const rows = layers.map((l) => ({ m: all.find((x) => x.id === l.id), mm: Number(l.mm) })).filter((x) => x.m && x.mm > 0 && x.mm <= 2000);
  if (!rows.length) throw new HttpError(400, 'Кемінде бір қабат қосыңыз.');
  const list = rows.map((x, i) => `${i + 1}. ${x.m.name}, ${x.mm} мм (λ=${x.m.lambda})`).join('\n');
  const text = await oneShot(`Сыртқы қабырға қабаттары (ішкі жағынан сыртқа қарай):\n${list}\nЖылу кедергісі R=${Number(req.body.R).toFixed(2)} м²·°С/Вт, U=${Number(req.body.U).toFixed(2)} Вт/(м²·°С), мақсатты R=${Number(req.body.target) || '—'}.\nҚысқаша сараптама бер: 1) жылу тұрғысынан жеткілікті ме, 2) қабаттардың реті мен ылғал/шық нүктесі қаупі, 3) нені жақсартуға болады. Нақты норма мәндерін ойдан шығарма.`, BASE_SYSTEM);
  res.json({ text });
}));

app.use('/api', (_q, _r, next) => next(new HttpError(404, 'API маршруты табылмады.')));
app.use((err, _q, res, _n) => {
  const e = err?.type === 'entity.parse.failed' ? new HttpError(400, 'Сұраныс форматы қате.') : mapError(err);
  res.status(e.status).json({ error: e.message });
});

app.listen(PORT, () => {
  console.log(`SmartBuild KazGASA: http://localhost:${PORT}`);
  if (!ai) console.warn('⚠ GEMINI_API_KEY табылмады — чат пен генерация жұмыс істемейді.');
});
