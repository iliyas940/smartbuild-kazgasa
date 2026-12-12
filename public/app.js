const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const store = (k, v) => { try { return v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v); } catch { return null; } };
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

let sessionId = store('sb_sid');
if (!sessionId) { sessionId = crypto.randomUUID(); store('sb_sid', sessionId); }
let modules = [], materials = [], currentId = store('sb_module') || '';
const TEX = { m1: 'mat-ruler', m2: 'mat-brick', m3: 'mat-plaster', m4: 'mat-concrete', m5: 'mat-wood', m6: 'mat-mineralwool' };

/* ---------- Көмекшілер ---------- */
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 6000);
}
async function api(url, opts = {}) {
  let res;
  try { res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts }); }
  catch { throw new Error('Серверге қосылу мүмкін болмады. Сервердің жұмыс істеп тұрғанын тексеріңіз.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { if (data.auth) showLogin(); throw new Error(data.error || `Қате ${res.status}`); }
  return data;
}
const post = (url, body) => api(url, { method: 'POST', body: JSON.stringify(body) });
function md(node, text) {
  node.classList.add('md');
  node.innerHTML = DOMPurify.sanitize(marked.parse(text, { breaks: true }));
  node.querySelectorAll('pre code').forEach((b) => hljs.highlightElement(b));
  try {
    if (window.renderMathInElement) renderMathInElement(node, { throwOnError: false, delimiters: [
      { left: '$$', right: '$$', display: true }, { left: '\\[', right: '\\]', display: true },
      { left: '$', right: '$', display: false }, { left: '\\(', right: '\\)', display: false }] });
  } catch { /* формула көрсетілмесе, мәтін қалады */ }
}
const loading = (node, msg = '') => { node.hidden = false; node.innerHTML = (msg ? `<p class="hint">${msg}</p>` : '') + '<span class="typing"><i></i><i></i><i></i></span>'; };
async function run(btn, fn) { btn.disabled = true; try { await fn(); } catch (e) { toast(e.message); } finally { btn.disabled = false; } }
const getMod = (id) => modules.find((m) => m.id === id);

/* ---------- Тема және бөлімдер ---------- */
function setTheme(t) { document.documentElement.dataset.theme = t; $('#themeBtn').textContent = t === 'dark' ? 'Ашық тема' : 'Қараңғы тема'; store('sb_theme', t); }
setTheme(store('sb_theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
$('#themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
function showView(name) {
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
}
$$('.tabs button').forEach((b) => (b.onclick = () => showView(b.dataset.view)));

/* ---------- Модульдер ---------- */
function renderTiles() {
  $('#tiles').innerHTML = '';
  modules.forEach((m, i) => {
    const b = el('button', 'tile'); b.dataset.id = m.id; b.type = 'button';
    b.append(el('div', `tex ${TEX[m.id] || 'mat-concrete'}`), el('span', '', `${i + 1}. ${m.title}`));
    b.onclick = () => selectModule(m.id);
    $('#tiles').append(b);
    $('#chatModule').append(new Option(m.title, m.id));
  });
}
function selectModule(id) {
  currentId = id; store('sb_module', id);
  $$('.tile').forEach((t) => t.classList.toggle('active', t.dataset.id === id));
  $('#chatModule').value = id;
  const m = getMod(id);
  $('#modBody').hidden = !m; renderChips();
  if (!m) return;
  $('#modTitle').textContent = m.title;
  $('#modTopics').innerHTML = '';
  m.topics.forEach((t) => $('#modTopics').append(el('li', '', t)));
  md($('#modNotes'), m.notes);
  $('#genOut').hidden = true; $('#quizBox').hidden = true;
}
$$('[data-gen]').forEach((b) => (b.onclick = () => run(b, async () => {
  const out = $('#genOut'); loading(out, 'Жауап дайындалып жатыр… (10–20 секунд)');
  try { md(out, (await post('/api/generate', { moduleId: currentId, kind: b.dataset.gen })).text); }
  catch (e) { out.hidden = true; throw e; }
})));

async function saveNotes(mode) {
  const text = $('#noteText').value.trim();
  if (!text) return toast('Алдымен мәтін енгізіңіз немесе файл таңдаңыз.');
  try {
    const { module } = await post(`/api/syllabus/${currentId}/notes`, { text, mode });
    Object.assign(getMod(currentId), module);
    $('#noteText').value = ''; $('#noteFile').value = ''; selectModule(currentId);
  } catch (e) { toast(e.message); }
}
$('#noteAppend').onclick = () => saveNotes('append');
$('#noteReplace').onclick = () => saveNotes('replace');
$('#noteFile').onchange = (e) => {
  const f = e.target.files[0]; if (!f) return;
  if (f.size > 500000) { e.target.value = ''; return toast('Файл тым үлкен (максимум 500 КБ).'); }
  const r = new FileReader();
  r.onload = () => ($('#noteText').value = String(r.result));
  r.onerror = () => toast('Файлды оқу мүмкін болмады.');
  r.readAsText(f, 'utf-8');
};

/* ---------- Тест ---------- */
$('#quizBtn').onclick = (e) => run(e.target, async () => {
  const box = $('#quizBox'); loading(box, 'Тест дайындалып жатыр… (10–20 секунд)');
  try { const { items } = await post('/api/quiz', { moduleId: currentId }); runQuiz(items, box); }
  catch (err) { box.hidden = true; throw err; }
});
function runQuiz(items, box) {
  let i = 0, score = 0;
  const step = () => {
    box.innerHTML = '';
    if (i >= items.length) {
      box.append(el('h3', '', `Нәтиже: ${score}/${items.length}`),
        el('p', '', score === items.length ? 'Мінсіз нәтиже!' : score >= 3 ? 'Жақсы, тақырып игерілген.' : 'Конспектті қайта оқып, тағы көріңіз.'));
      return;
    }
    const it = items[i];
    box.append(el('h3', '', `${i + 1}/${items.length}. ${it.q}`));
    it.options.forEach((o, k) => {
      const b = el('button', 'btn opt', o); b.type = 'button';
      b.onclick = () => {
        box.querySelectorAll('.opt').forEach((x, j) => { x.disabled = true; if (j === it.answer) x.classList.add('right'); });
        if (k === it.answer) score++; else b.classList.add('wrong');
        const n = el('button', 'btn primary', i + 1 < items.length ? 'Келесі' : 'Нәтижені көру');
        n.onclick = () => { i++; step(); };
        box.append(el('p', 'hint', it.why || ''), n);
      };
      box.append(b);
    });
  };
  step();
}

/* ---------- Чат ---------- */
function addMsg(role, text, cls = '') {
  const d = el('div', `msg ${role} ${cls}`);
  if (role === 'model' && !cls) md(d, text); else d.textContent = text;
  $('#messages').append(d); d.scrollIntoView({ block: 'end' });
  return d;
}
function renderChips() {
  const m = getMod(currentId); $('#chips').innerHTML = '';
  (m ? m.chips : ['Бетон мен цементтің айырмасы неде?', 'Какой кирпич лучше для наружных стен?', 'Минерал мақта қалай жұмыс істейді?']).forEach((q) => {
    const b = el('button', '', q); b.type = 'button'; b.onclick = () => send(q); $('#chips').append(b);
  });
}
async function send(text) {
  text = text.trim(); if (!text) return;
  addMsg('user', text); $('#input').value = ''; autosize();
  const wait = el('div', 'msg model'); wait.innerHTML = '<span class="typing" aria-label="Жауап жазылуда"><i></i><i></i><i></i></span>';
  $('#messages').append(wait); wait.scrollIntoView({ block: 'end' }); $('#send').disabled = true;
  try { const { reply } = await post('/api/chat', { sessionId, moduleId: currentId || null, message: text }); wait.remove(); addMsg('model', reply); }
  catch (e) { wait.remove(); addMsg('model', e.message, 'error'); }
  finally { $('#send').disabled = false; $('#input').focus(); }
}
function autosize() { const i = $('#input'); i.style.height = 'auto'; i.style.height = Math.min(i.scrollHeight, 160) + 'px'; }
$('#composer').onsubmit = (e) => { e.preventDefault(); send($('#input').value); };
$('#input').oninput = autosize;
$('#input').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send($('#input').value); } };
$('#chatModule').onchange = (e) => selectModule(e.target.value);
$('#clearChat').onclick = async () => {
  if (!confirm('Чат тарихын толық өшіру керек пе?')) return;
  try { await api(`/api/history/${sessionId}`, { method: 'DELETE' }); $('#messages').innerHTML = ''; } catch (e) { toast(e.message); }
};

/* ---------- Лаборатория: қабырға ---------- */
const RSI = 0.115, RSE = 0.043;
let layers = [{ id: 'plaster', mm: 20 }, { id: 'brick', mm: 380 }, { id: 'mineralwool', mm: 100 }];
const mat = (id) => materials.find((m) => m.id === id);

function calc() {
  const valid = layers.filter((l) => mat(l.id) && l.mm > 0);
  const R = RSI + RSE + valid.reduce((s, l) => s + l.mm / 1000 / mat(l.id).lambda, 0);
  return { R, U: 1 / R, total: valid.reduce((s, l) => s + l.mm, 0), valid };
}
function renderWall() {
  const { R, U, total, valid } = calc();
  $('#wall').innerHTML = '';
  valid.forEach((l) => { const d = el('div', `mat-${l.id}`); d.style.width = `${(l.mm / total) * 100}%`; d.title = `${mat(l.id).name}, ${l.mm} мм`; $('#wall').append(d); });
  const target = parseFloat($('#target').value) || 0;
  const ok = R >= target;
  $('#calc').innerHTML = `<div>${R.toFixed(2)}<small>R, м²·°С/Вт</small></div><div>${U.toFixed(2)}<small>U, Вт/(м²·°С)</small></div><div>${total}<small>қалыңдығы, мм</small></div><div class="${ok ? 'ok' : 'bad'}">${ok ? 'Мақсатқа жетті' : 'Жеткіліксіз'}<small>мақсатты R = ${target}</small></div>`;
}
function renderLayers() {
  $('#layers').innerHTML = '';
  layers.forEach((l, i) => {
    const row = el('div', 'lrow'), sel = el('select'), mm = el('input'), del = el('button', 'btn', '✕');
    sel.setAttribute('aria-label', `Қабат ${i + 1} материалы`);
    materials.forEach((m) => sel.append(new Option(`${m.name} (λ=${m.lambda})`, m.id)));
    sel.value = l.id; sel.onchange = () => { l.id = sel.value; renderWall(); };
    mm.type = 'number'; mm.min = 1; mm.max = 2000; mm.value = l.mm; mm.setAttribute('aria-label', 'Қалыңдығы, мм');
    mm.oninput = () => { l.mm = Number(mm.value) || 0; renderWall(); };
    del.type = 'button'; del.setAttribute('aria-label', 'Қабатты өшіру');
    del.onclick = () => { layers.splice(i, 1); renderLayers(); renderWall(); };
    row.append(sel, mm, del); $('#layers').append(row);
  });
}
$('#addLayer').onclick = () => { if (layers.length >= 12) return toast('Қабат саны 12-ден аспауы керек.'); layers.push({ id: materials[0].id, mm: 100 }); renderLayers(); renderWall(); };
$('#target').oninput = renderWall;
$('#wallAsk').onclick = (e) => run(e.target, async () => {
  const { R, U, valid } = calc(); const out = $('#wallOut');
  if (!valid.length) return toast('Кемінде бір қабат қосыңыз.');
  loading(out, 'Сараптама дайындалып жатыр…');
  try { md(out, (await post('/api/wall', { layers: valid, R, U, target: parseFloat($('#target').value) || 0 })).text); }
  catch (err) { out.hidden = true; throw err; }
});
$('#cmpBtn').onclick = (e) => run(e.target, async () => {
  const out = $('#cmpOut');
  if ($('#cmpA').value === $('#cmpB').value) return toast('Екі түрлі материалды таңдаңыз.');
  loading(out, 'Салыстыру дайындалып жатыр…');
  try { md(out, (await post('/api/compare', { a: $('#cmpA').value, b: $('#cmpB').value })).text); }
  catch (err) { out.hidden = true; throw err; }
});

/* ---------- Материалдар каталогы ---------- */
function renderCatalog() {
  $('#catalog').innerHTML = '';
  $('#catNote').textContent = $('#matNote').textContent;
  materials.forEach((m) => {
    const c = el('div', 'cat-card');
    c.append(el('div', `cat-tex mat-${m.id}`), el('strong', '', m.name),
      el('span', '', `λ = ${m.lambda} Вт/(м·°С)`), el('span', '', `ρ ≈ ${m.density} кг/м³`), el('span', '', `Беріктік: ${m.strength}`));
    $('#catalog').append(c);
  });
}

/* ---------- Іске қосу ---------- */
async function init() {
  try {
    if (!(await api('/api/health')).hasKey) toast('GEMINI_API_KEY көрсетілмеген: .env файлын толтырыңыз (README.md қараңыз).');
    ({ modules } = await api('/api/syllabus'));
    const d = await api('/api/materials'); materials = d.materials; $('#matNote').textContent = d.note;
  } catch (e) { toast(e.message); }
  renderTiles();
  materials.forEach((m) => { $('#cmpA').append(new Option(m.name, m.id)); $('#cmpB').append(new Option(m.name, m.id)); });
  if ($('#cmpB').options.length > 1) $('#cmpB').selectedIndex = 1;
  renderLayers(); renderWall(); renderCatalog();
  getMod(currentId) ? selectModule(currentId) : renderChips();
  try { (await api(`/api/history/${sessionId}`)).messages.forEach((m) => addMsg(m.role, m.text)); } catch (e) { toast(e.message); }
}


/* ---------- Кіру ---------- */
let booted = false, loginRequired = true;
function showLogin() { $('#boot').hidden = true; $('#login').hidden = false; $('#logoutBtn').hidden = true; $('#lUser').focus(); }
async function afterLogin() {
  $('#boot').hidden = true; $('#login').hidden = true; $('#logoutBtn').hidden = !loginRequired;
  if (!booted) { booted = true; await init(); }
}
$('#loginForm').onsubmit = async (e) => {
  e.preventDefault(); $('#lErr').textContent = ''; $('#lBtn').disabled = true;
  try { await post('/api/login', { user: $('#lUser').value.trim(), password: $('#lPass').value }); $('#lPass').value = ''; await afterLogin(); }
  catch (err) { $('#lErr').textContent = err.message; }
  finally { $('#lBtn').disabled = false; }
};
$('#logoutBtn').onclick = async () => { try { await post('/api/logout', {}); } catch { /* елеусіз */ } location.reload(); };
(async () => { try { loginRequired = (await api('/api/me')).login; await afterLogin(); } catch { showLogin(); } })();
