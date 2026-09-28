/* DayTrack — offline personal tracker with two sections:
   GYM   : progress (workouts), calories, water, sleep, PRs, training days
   DAILY : day rating (mood / productivity / summary), day log, notes, reminders, history
   Everything is stored on the device in IndexedDB. No server, no accounts. */

'use strict';

/* ---------- Database ---------- */
const DB_NAME = 'gymtrack';           // kept from v1 so existing data carries over
const DB_VER = 2;
const STORES = ['workouts', 'meals', 'foods', 'water', 'days', 'settings', 'sleep', 'daily', 'notes', 'reminders'];
let dbPromise;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = (ev) => {
      const d = r.result;
      if (ev.oldVersion < 1) {
        const w = d.createObjectStore('workouts', { keyPath: 'id', autoIncrement: true }); // {date, exercise, sets:[{w,r}]}
        w.createIndex('date', 'date');
        w.createIndex('exercise', 'exercise');
        const m = d.createObjectStore('meals', { keyPath: 'id', autoIncrement: true });    // {date, name, kcal, protein}
        m.createIndex('date', 'date');
        d.createObjectStore('foods', { keyPath: 'id', autoIncrement: true });              // saved foods
        d.createObjectStore('water', { keyPath: 'date' });                                 // {date, ml, log:[{t, ml}]}
        d.createObjectStore('days', { keyPath: 'date' });                                  // {date, status}
        d.createObjectStore('settings', { keyPath: 'key' });                               // {key, value}
      }
      if (ev.oldVersion < 2) {
        d.createObjectStore('sleep', { keyPath: 'date' });                                 // {date, bed, wake, mins, quality}
        d.createObjectStore('daily', { keyPath: 'date' });                                 // {date, mood, productivity, summary}
        const n = d.createObjectStore('notes', { keyPath: 'id', autoIncrement: true });    // {date, text, t}
        n.createIndex('date', 'date');
        d.createObjectStore('reminders', { keyPath: 'id', autoIncrement: true });          // {title, time, repeat, date, done:[], notified}
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbPromise;
}
const asPromise = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function store(name, mode = 'readonly') { return (await openDB()).transaction(name, mode).objectStore(name); }
const db = {
  all: async (s) => asPromise((await store(s)).getAll()),
  byIndex: async (s, i, v) => asPromise((await store(s)).index(i).getAll(v)),
  get: async (s, k) => asPromise((await store(s)).get(k)),
  put: async (s, v) => asPromise((await store(s, 'readwrite')).put(v)),
  del: async (s, k) => asPromise((await store(s, 'readwrite')).delete(k)),
  clear: async (s) => asPromise((await store(s, 'readwrite')).clear()),
};

/* ---------- Helpers ---------- */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const iso = (d) => { const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return z.toISOString().slice(0, 10); };
const todayISO = () => iso(new Date());
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return iso(d); };
const lastDays = (n, end) => Array.from({ length: n }, (_, i) => addDays(end, i - n + 1));
const fmtDate = (s, opts = { weekday: 'short', day: 'numeric', month: 'short' }) => new Date(s + 'T00:00:00').toLocaleDateString(undefined, opts);
const fmtHM = (hm) => { const [h, m] = hm.split(':').map(Number); return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
const fmtTs = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const nowHM = () => new Date().toTimeString().slice(0, 5);
const toMin = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
const dur = (mins) => `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const round1 = (n) => Math.round(n * 10) / 10;
const e1rm = (w, r) => (r <= 1 ? w : w * (1 + r / 30)); // Epley estimate
const pct = (a, b) => (b > 0 ? Math.min(100, (a / b) * 100) : 0);
const pref = {
  get(k, dflt) { try { return localStorage.getItem('dt.' + k) ?? dflt; } catch { return dflt; } },
  set(k, v) { try { localStorage.setItem('dt.' + k, v); } catch {} },
};

let toastTimer;
// toast(msg, gold) — or toast(msg, false, undoFn) to show an "Undo" button for a few seconds
function toast(msg, gold = false, undo = null) {
  const t = $('#toast');
  state.undo = undo;
  t.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button data-act="undo">Undo</button>' : ''}`;
  t.className = 'show' + (gold ? ' gold' : '') + (undo ? ' act' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; state.undo = null; }, undo ? 4500 : gold ? 2600 : 1800);
}

// Small burst of confetti for wins (PR, water target, great day)
function celebrate(symbols = ['✦', '●', '▲', '★']) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['var(--accent)', 'var(--gold)', 'var(--water)', 'var(--mood)'];
  for (let i = 0; i < 22; i++) {
    const s = document.createElement('span');
    s.className = 'confetti';
    s.textContent = symbols[i % symbols.length];
    s.style.color = colors[i % colors.length];
    s.style.setProperty('--dx', `${Math.round((Math.random() - 0.5) * 320)}px`);
    s.style.setProperty('--dy', `${Math.round(-180 - Math.random() * 260)}px`);
    s.style.setProperty('--r', `${Math.round((Math.random() - 0.5) * 540)}deg`);
    s.style.animationDelay = `${Math.random() * 120}ms`;
    document.body.appendChild(s);
    setTimeout(() => s.remove(), 1400);
  }
}

/* ---------- Daily quotes (works offline; one quote per day) ---------- */
const QUOTES = [
  ['It is not that we have a short time to live, but that we waste a lot of it.', 'Seneca'],
  ['We suffer more often in imagination than in reality.', 'Seneca'],
  ['Difficulties strengthen the mind, as labour does the body.', 'Seneca'],
  ['While we are postponing, life speeds by.', 'Seneca'],
  ['Begin at once to live, and count each separate day as a separate life.', 'Seneca'],
  ['As is a tale, so is life: not how long it is, but how good it is, is what matters.', 'Seneca'],
  ['Associate with people who are likely to improve you.', 'Seneca'],
  ['Waste no more time arguing what a good man should be. Be one.', 'Marcus Aurelius'],
  ['Very little is needed to make a happy life.', 'Marcus Aurelius'],
  ['The happiness of your life depends upon the quality of your thoughts.', 'Marcus Aurelius'],
  ['If it is not right, do not do it; if it is not true, do not say it.', 'Marcus Aurelius'],
  ['Confine yourself to the present.', 'Marcus Aurelius'],
  ['The impediment to action advances action. What stands in the way becomes the way.', 'Marcus Aurelius'],
  ['First say to yourself what you would be; and then do what you have to do.', 'Epictetus'],
  ['No man is free who is not master of himself.', 'Epictetus'],
  ['Men are disturbed not by things, but by the opinions about things.', 'Epictetus'],
  ['Wealth consists not in having great possessions, but in having few wants.', 'Epictetus'],
  ["Don't explain your philosophy. Embody it.", 'Epictetus'],
  ['The journey of a thousand miles begins with a single step.', 'Lao Tzu'],
  ['Nature does not hurry, yet everything is accomplished.', 'Lao Tzu'],
  ['Mastering others is strength; mastering yourself is true power.', 'Lao Tzu'],
  ['He who knows others is wise; he who knows himself is enlightened.', 'Lao Tzu'],
  ['Well begun is half done.', 'Aristotle'],
  ['Happiness depends upon ourselves.', 'Aristotle'],
  ['Pleasure in the job puts perfection in the work.', 'Aristotle'],
  ['The roots of education are bitter, but the fruit is sweet.', 'Aristotle'],
  ['Real knowledge is to know the extent of one’s ignorance.', 'Confucius'],
  ['When anger rises, think of the consequences.', 'Confucius'],
  ['Arise, awake, and stop not till the goal is reached.', 'Swami Vivekananda'],
  ['Take up one idea. Make that one idea your life.', 'Swami Vivekananda'],
  ['We are what our thoughts have made us; so take care about what you think.', 'Swami Vivekananda'],
  ['You have a right to your actions, but never to the fruits of your actions.', 'Bhagavad Gita'],
  ['A man is made by his belief. As he believes, so he is.', 'Bhagavad Gita'],
  ['Strength does not come from physical capacity. It comes from an indomitable will.', 'Mahatma Gandhi'],
  ['Well done is better than well said.', 'Benjamin Franklin'],
  ['Lost time is never found again.', 'Benjamin Franklin'],
  ['Energy and persistence conquer all things.', 'Benjamin Franklin'],
  ['Early to bed and early to rise, makes a man healthy, wealthy, and wise.', 'Benjamin Franklin'],
  ['Diligence is the mother of good luck.', 'Benjamin Franklin'],
  ['Never leave that till tomorrow which you can do today.', 'Benjamin Franklin'],
  ['Nothing great was ever achieved without enthusiasm.', 'Ralph Waldo Emerson'],
  ['Self-trust is the first secret of success.', 'Ralph Waldo Emerson'],
  ['Write it on your heart that every day is the best day in the year.', 'Ralph Waldo Emerson'],
  ['Our life is frittered away by detail. Simplify, simplify.', 'Henry David Thoreau'],
  ['Knowing is not enough; we must apply.', 'Johann Wolfgang von Goethe'],
  ['He who has a why to live can bear almost any how.', 'Friedrich Nietzsche'],
  ['Great things are done by a series of small things brought together.', 'Vincent van Gogh'],
  ['Nothing is particularly hard if you divide it into small jobs.', 'Henry Ford'],
  ['Genius is one percent inspiration, ninety-nine percent perspiration.', 'Thomas Edison'],
  ['Life is like riding a bicycle. To keep your balance you must keep moving.', 'Albert Einstein'],
  ['Do what you can, with what you have, where you are.', 'Theodore Roosevelt'],
  ['Our greatest glory is not in never falling, but in rising every time we fall.', 'Oliver Goldsmith'],
  ['Act as if what you do makes a difference. It does.', 'William James'],
  ['Be kind, for everyone you meet is fighting a hard battle.', 'Ian Maclaren'],
  ['To be, rather than to seem.', 'Cicero'],
  ['Fall seven times, stand up eight.', 'Japanese proverb'],
  ['Be not afraid of going slowly; be afraid only of standing still.', 'Chinese proverb'],
  ['The man who moves a mountain begins by carrying away small stones.', 'Chinese proverb'],
  ['Slow and steady wins the race.', 'Aesop'],
  ['Tomorrow is often the busiest day of the week.', 'Spanish proverb'],
].map(([q, a]) => ({ q, a }));

function quoteFor(date, offset = 0) {
  const day = Math.floor(new Date(date + 'T00:00:00').getTime() / 864e5);
  const n = QUOTES.length;
  return QUOTES[(((day * 7 + offset) % n) + n) % n]; // ×7 spreads authors so the same one rarely repeats on consecutive days
}

/* ---------- Settings / targets ---------- */
const DEFAULTS = { kcal: 2200, protein: 140, water: 3000, glass: 250, unit: 'kg', sleepHours: 8 };
let settings = { ...DEFAULTS };
async function loadSettings() {
  settings = { ...DEFAULTS, favQuotes: [] };
  for (const r of await db.all('settings')) settings[r.key] = r.value;
}
async function saveSetting(key, value) { settings[key] = value; await db.put('settings', { key, value }); }

/* ---------- App state & navigation ---------- */
const TABS = {
  gym: [['progress', 'Progress', '▲'], ['food', 'Calories', '◆'], ['water', 'Water', '◍'], ['sleep', 'Sleep', '☾'], ['prs', 'PRs', '★'], ['days', 'Days', '▦']],
  daily: [['today', 'Today', '●'], ['notes', 'Notes', '✎'], ['reminders', 'Reminders', '◷'], ['history', 'History', '▤']],
};
const TITLES = {
  gym: { progress: 'Gym progress', food: 'Calories', water: 'Water', sleep: 'Sleep', prs: 'Personal records', days: 'Gym days' },
  daily: { today: 'My day', notes: 'Notes', reminders: 'Reminders', history: 'History' },
};
const state = {
  section: pref.get('section', 'daily') === 'gym' ? 'gym' : 'daily',
  tab: { gym: 'progress', daily: 'today' },
  settings: false,
  date: todayISO(),
  calMonth: todayISO().slice(0, 7),
  prExercise: null,
};

async function render() {
  const sec = state.section;
  document.querySelectorAll('[data-section]').forEach((b) => {
    const on = !state.settings && b.dataset.section === sec;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on);
  });
  const tabs = TABS[sec];
  const nav = $('#tabs');
  nav.style.gridTemplateColumns = `repeat(${tabs.length}, 1fr)`;
  nav.innerHTML = tabs.map(([k, label, ic]) =>
    `<button data-tab="${k}" class="${!state.settings && state.tab[sec] === k ? 'on' : ''}"><span>${ic}</span>${label}</button>`).join('');
  const views = {
    gym: { progress: viewProgress, food: viewFood, water: viewWater, sleep: viewSleep, prs: viewPRs, days: viewDays },
    daily: { today: viewDailyToday, notes: viewNotes, reminders: viewReminders, history: viewHistory },
  };
  const title = state.settings ? 'Settings' : TITLES[sec][state.tab[sec]];
  const html = await (state.settings ? viewSettings() : views[sec][state.tab[sec]]());
  const view = $('#view');
  view.innerHTML = `<h1 class="vh">${esc(title)}</h1>` + html;
  // animate only when the screen actually changes (tab, section or day), not on every tap
  const key = `${state.settings ? 'settings' : sec + ':' + state.tab[sec]}|${state.date}|${state.prExercise || ''}`;
  if (key !== state.viewKey) {
    const dir = state.slide || '';
    state.slide = '';
    view.classList.remove('enter', 'from-left', 'from-right');
    void view.offsetWidth; // restart the CSS animation
    view.classList.add('enter');
    if (dir) view.classList.add(dir);
  }
  state.viewKey = key;
}

function go(section, tab) {
  state.section = section;
  if (tab) state.tab[section] = tab;
  state.settings = false;
  pref.set('section', section);
  window.scrollTo(0, 0);
}

function dateBar() {
  const isToday = state.date === todayISO();
  return `<div class="datebar">
    <button class="btn sm" data-act="prevDay" aria-label="Previous day">‹</button>
    <div class="center date-center">
      <label class="date-tap"><strong>${isToday ? 'Today' : esc(fmtDate(state.date))} <span class="caret">▾</span></strong>
        <input type="date" class="date-pick" data-act-change="pickDate" value="${state.date}" max="${todayISO()}" aria-label="Pick a date"></label>
      ${isToday ? `<div class="small muted">${esc(fmtDate(state.date))}</div>` : `<div><button class="btn ghost sm" data-act="goToday">Jump to today</button></div>`}
    </div>
    <button class="btn sm" data-act="nextDay" aria-label="Next day" ${isToday ? 'disabled style="opacity:.3"' : ''}>›</button>
  </div>`;
}

const pills = (name, val, n = 10, cls = '') =>
  `<div class="pills ${cls}" role="radiogroup">${Array.from({ length: n }, (_, i) => i + 1).map((v) =>
    `<label><input type="radio" name="${name}" value="${v}" ${Number(val) === v ? 'checked' : ''}><span>${v}</span></label>`).join('')}</div>`;

/* ---------- Charts (inline SVG) ---------- */
function barChart(points, goal, cls, fmt = (v) => Math.round(v)) {
  const W = 320, H = 150, P = { l: 6, r: 6, t: 16, b: 20 };
  const max = (Math.max(goal || 0, ...points.map((p) => p.y)) * 1.15) || 1;
  const bw = (W - P.l - P.r) / points.length;
  const y = (v) => P.t + (1 - v / max) * (H - P.t - P.b);
  const bars = points.map((p, i) => {
    const x = P.l + i * bw;
    const h = Math.max(0, H - P.b - y(p.y));
    return `${p.y > 0 ? `<rect class="${cls}" x="${(x + bw * 0.18).toFixed(1)}" y="${y(p.y).toFixed(1)}" width="${(bw * 0.64).toFixed(1)}" height="${h.toFixed(1)}" rx="3"/>
      <text x="${(x + bw / 2).toFixed(1)}" y="${(y(p.y) - 4).toFixed(1)}" text-anchor="middle">${esc(fmt(p.y))}</text>` : ''}
      <text x="${(x + bw / 2).toFixed(1)}" y="${H - 5}" text-anchor="middle" class="${p.x === state.date ? 'sel' : ''}">${esc(fmtDate(p.x, { weekday: 'narrow' }))}</text>`;
  }).join('');
  const goalLine = goal ? `<line class="goal" x1="${P.l}" x2="${W - P.r}" y1="${y(goal).toFixed(1)}" y2="${y(goal).toFixed(1)}"/>` : '';
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Last 7 days">
    <line class="axis" x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}"/>${goalLine}${bars}</svg>
    ${goal ? '<p class="small muted" style="margin:4px 0 0">Dashed line = your target</p>' : ''}`;
}

function lineChart(points, unit) {
  if (points.length < 2) return '<p class="empty">Log this exercise on at least two days to see a trend.</p>';
  const W = 320, H = 150, P = { l: 36, r: 10, t: 10, b: 22 };
  const ys = points.map((p) => p.y);
  let lo = Math.min(...ys), hi = Math.max(...ys);
  if (hi === lo) { lo -= 5; hi += 5; }
  const pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
  const x = (i) => P.l + (i / (points.length - 1)) * (W - P.l - P.r);
  const y = (v) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join(' ');
  const short = (s) => fmtDate(s, { day: 'numeric', month: 'short' });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Estimated 1RM trend">
    <line class="axis" x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}"/>
    <text x="${P.l - 4}" y="${y(hi - pad) + 4}" text-anchor="end">${Math.round(hi - pad)}</text>
    <text x="${P.l - 4}" y="${y(lo + pad) + 4}" text-anchor="end">${Math.round(lo + pad)}</text>
    <polyline class="ln" points="${line}"/>
    ${points.map((p, i) => `<circle class="pt" cx="${x(i).toFixed(1)}" cy="${y(p.y).toFixed(1)}" r="3.5"><title>${esc(p.x)}: ${round1(p.y)} ${unit}</title></circle>`).join('')}
    <text x="${P.l}" y="${H - 6}">${esc(short(points[0].x))}</text>
    <text x="${W - P.r}" y="${H - 6}" text-anchor="end">${esc(short(points.at(-1).x))}</text>
  </svg>`;
}

// Mood + productivity (0–10) over a range of days
function scoreChart(days, rows) {
  const W = 320, H = 160, P = { l: 22, r: 8, t: 10, b: 22 };
  const x = (i) => P.l + (i / (days.length - 1)) * (W - P.l - P.r);
  const y = (v) => P.t + (1 - v / 10) * (H - P.t - P.b);
  const grid = [0, 5, 10].map((v) => `<line class="axis" x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}"/><text x="${P.l - 5}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('');
  const series = [['mood', 'mood'], ['productivity', 'prod']].map(([key, cls]) => {
    const pts = days.map((d, i) => (rows.get(d)?.[key] ? [x(i), y(rows.get(d)[key])] : null)).filter(Boolean);
    return `<polyline class="ln ${cls}" points="${pts.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ')}"/>` +
      pts.map((p) => `<circle class="pt ${cls}" cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3"/>`).join('');
  }).join('');
  const short = (s) => fmtDate(s, { day: 'numeric', month: 'short' });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Mood and productivity over time">${grid}${series}
    <text x="${P.l}" y="${H - 5}">${esc(short(days[0]))}</text><text x="${W - P.r}" y="${H - 5}" text-anchor="end">${esc(short(days.at(-1)))}</text></svg>
    <div class="legend"><span><i class="mood"></i>Mood</span><span><i class="prod"></i>Productivity</span></div>`;
}

/* ---------- Data queries ---------- */
async function dayTotals(date) {
  const meals = await db.byIndex('meals', 'date', date);
  return meals.reduce((t, m) => ({ kcal: t.kcal + num(m.kcal), protein: t.protein + num(m.protein) }), { kcal: 0, protein: 0 });
}
async function waterRec(date) { return (await db.get('water', date)) || { date, ml: 0, log: [] }; }

async function bestByExercise() {
  const best = {};
  for (const w of await db.all('workouts')) {
    for (const s of w.sets) {
      const b = (best[w.exercise] ||= { weight: 0, reps: 0, e1rm: 0, date: w.date, e1Date: w.date });
      if (s.w > b.weight || (s.w === b.weight && s.r > b.reps)) Object.assign(b, { weight: s.w, reps: s.r, date: w.date });
      const e = e1rm(s.w, s.r);
      if (e > b.e1rm) Object.assign(b, { e1rm: e, e1Date: w.date });
    }
  }
  return best;
}

async function trainedDates() {
  const map = new Map(); // date -> 'train' | 'rest'
  for (const d of await db.all('days')) if (d.status) map.set(d.date, d.status);
  for (const w of await db.all('workouts')) if (!map.has(w.date)) map.set(w.date, 'train');
  return map;
}

function remindersFor(all, date) {
  const dow = new Date(date + 'T00:00:00').getDay();
  return all.filter((r) => r.repeat === 'daily' || (r.repeat === 'weekdays' && dow >= 1 && dow <= 5) || (r.repeat === 'once' && r.date === date))
    .sort((a, b) => a.time.localeCompare(b.time));
}
const repeatLabel = (r) => (r.repeat === 'daily' ? 'Every day' : r.repeat === 'weekdays' ? 'Mon–Fri' : `Once · ${fmtDate(r.date)}`);

/* =====================  GYM VIEWS  ===================== */
async function viewProgress() {
  const d = state.date;
  const [workouts, tot, wr, sl, day, best, all] = await Promise.all([
    db.byIndex('workouts', 'date', d), dayTotals(d), waterRec(d), db.get('sleep', d), db.get('days', d), bestByExercise(), db.all('workouts')]);
  const exercises = [...new Set(all.map((w) => w.exercise))].sort();
  const status = day?.status || (workouts.length ? 'train' : '');
  const sets = workouts.reduce((n, w) => n + w.sets.length, 0);
  const volume = workouts.reduce((v, w) => v + w.sets.reduce((a, s) => a + s.w * s.r, 0), 0);
  const u = settings.unit;

  const list = workouts.map((w) => {
    const b = best[w.exercise];
    let prShown = false;
    return `<section class="card">
      <div class="ex-title"><span>${esc(w.exercise)}</span>
        <button class="btn sm" data-act="refill" data-ex="${esc(w.exercise)}" data-w="${w.sets.at(-1)?.w ?? ''}" data-r="${w.sets.at(-1)?.r ?? ''}">+ set</button></div>
      ${w.sets.map((s, i) => {
        const isPR = !prShown && b && s.w === b.weight && s.r === b.reps && w.date === b.date;
        if (isPR) prShown = true;
        return `<div class="set"><span class="muted small">Set ${i + 1}</span>
          <span>${s.w} ${u} × ${s.r}${isPR ? '<span class="pr-badge">PR</span>' : ''}</span>
          <button class="x" data-act="delSet" data-id="${w.id}" data-i="${i}" aria-label="Delete set">×</button></div>`;
      }).join('')}
    </section>`;
  }).join('');

  return dateBar() + `
  <section class="mini">
    <button class="stat" data-go="gym:food"><b>${Math.round(tot.kcal)}</b><span>of ${settings.kcal} kcal</span></button>
    <button class="stat" data-go="gym:water"><b>${(wr.ml / 1000).toFixed(2)} L</b><span>of ${(settings.water / 1000).toFixed(1)} L water</span></button>
    <button class="stat" data-go="gym:sleep"><b>${sl ? dur(sl.mins) : '—'}</b><span>sleep (target ${settings.sleepHours}h)</span></button>
    <div class="stat"><b>${sets} set${sets === 1 ? '' : 's'}</b><span>${Math.round(volume).toLocaleString()} ${u} volume</span></div>
  </section>

  <section class="card">
    <div class="row">
      <button class="btn grow ${status === 'train' ? 'on' : ''}" data-act="dayStatus" data-s="train">Trained</button>
      <button class="btn grow ${status === 'rest' ? 'on' : ''}" data-act="dayStatus" data-s="rest">Rest day</button>
    </div>
  </section>

  <form class="card" data-form="addSet" autocomplete="off">
    <h2>ADD SET</h2>
    <label class="f">Exercise
      <input name="exercise" list="exList" required placeholder="e.g. Bench Press" value="${esc(state.lastExercise || '')}">
    </label>
    <datalist id="exList">${exercises.map((e) => `<option value="${esc(e)}">`).join('')}</datalist>
    <div class="grid3">
      <div><label class="f">Weight (${u})<input name="w" type="number" inputmode="decimal" step="any" min="0" required value="${esc(state.lastW ?? '')}"></label>
        <div class="stepper"><button type="button" data-act="step" data-f="w" data-d="-2.5" aria-label="Weight minus 2.5">−</button><button type="button" data-act="step" data-f="w" data-d="2.5" aria-label="Weight plus 2.5">+</button></div></div>
      <div><label class="f">Reps<input name="r" type="number" inputmode="numeric" min="1" step="1" required value="${esc(state.lastR ?? '')}"></label>
        <div class="stepper"><button type="button" data-act="step" data-f="r" data-d="-1" aria-label="Reps minus 1">−</button><button type="button" data-act="step" data-f="r" data-d="1" aria-label="Reps plus 1">+</button></div></div>
      <div><label class="f">× Sets<input name="n" type="number" inputmode="numeric" min="1" max="20" step="1" value="1"></label>
        <div class="stepper"><button type="button" data-act="step" data-f="n" data-d="-1" aria-label="Sets minus 1">−</button><button type="button" data-act="step" data-f="n" data-d="1" aria-label="Sets plus 1">+</button></div></div>
    </div>
    <button class="btn primary" style="width:100%">Add</button>
  </form>
  ${list || '<p class="empty">No exercises logged for this day.</p>'}`;
}

async function viewFood() {
  const [meals, foods, tot] = await Promise.all([db.byIndex('meals', 'date', state.date), db.all('foods'), dayTotals(state.date)]);
  foods.sort((a, b) => a.name.localeCompare(b.name));
  const week = await Promise.all(lastDays(7, state.date).map(async (d) => ({ x: d, y: (await dayTotals(d)).kcal })));
  const left = settings.kcal - Math.round(tot.kcal);
  return dateBar() + `
  <section class="card">
    <div class="row between"><span class="big">${Math.round(tot.kcal)} <span class="small muted">/ ${settings.kcal} kcal</span></span>
      <span class="muted small">${Math.round(tot.protein)} / ${settings.protein} g protein</span></div>
    <div class="bar ${tot.kcal > settings.kcal ? 'over' : ''}"><i style="width:${pct(tot.kcal, settings.kcal)}%"></i></div>
    <div class="bar prot"><i style="width:${pct(tot.protein, settings.protein)}%"></i></div>
    <div class="small muted">${left >= 0 ? `${left} kcal left` : `${-left} kcal over`} · protein bar below calories</div>
    <details style="margin-top:10px"><summary>Edit calorie &amp; protein target</summary>
      <form data-form="foodTargets" class="grid2" style="margin-top:8px">
        <label class="f">Calories / day<input name="kcal" type="number" inputmode="numeric" min="0" value="${settings.kcal}"></label>
        <label class="f">Protein g / day<input name="protein" type="number" inputmode="numeric" min="0" value="${settings.protein}"></label>
        <button class="btn primary" style="grid-column:1/-1">Save target</button>
      </form>
    </details>
  </section>

  ${foods.length ? `<section class="card"><h2>MY FOODS · TAP TO ADD</h2><div class="chips">
    ${foods.map((f) => `<button class="chip" data-act="addFood" data-id="${f.id}">${esc(f.name)} <span class="muted small">${f.kcal}</span></button>`).join('')}
  </div></section>` : ''}

  <form class="card" data-form="addMeal" autocomplete="off">
    <h2>ADD FOOD</h2>
    <label class="f">Name<input name="name" required placeholder="e.g. 4 rotis + dal"></label>
    <div class="grid2">
      <label class="f">Calories<input name="kcal" type="number" inputmode="decimal" min="0" step="any" required></label>
      <label class="f">Protein (g)<input name="protein" type="number" inputmode="decimal" min="0" step="any"></label>
    </div>
    <label class="row small muted" style="margin:0 0 10px"><input type="checkbox" name="save"> Save to My Foods</label>
    <button class="btn primary" style="width:100%">Add</button>
  </form>

  <section class="card"><h2>LOGGED</h2>
    ${meals.length ? `<ul class="list">${meals.map((m) => `<li><span class="grow">${esc(m.name)}</span>
      <span class="small muted">${Math.round(m.kcal)} kcal${m.protein ? ` · ${round1(m.protein)} g` : ''}</span>
      <button class="x" data-act="delMeal" data-id="${m.id}" aria-label="Delete">×</button></li>`).join('')}</ul>`
      : '<p class="empty">Nothing logged.</p>'}
  </section>
  <section class="card"><h2>LAST 7 DAYS · KCAL</h2>${barChart(week, settings.kcal, 'b-accent')}</section>`;
}

async function viewWater() {
  const wr = await waterRec(state.date);
  const earlier = wr.ml - (wr.log || []).reduce((a, e) => a + e.ml, 0);
  const week = await Promise.all(lastDays(7, state.date).map(async (d) => ({ x: d, y: (await waterRec(d)).ml / 1000 })));
  const g = settings.glass;
  return dateBar() + `
  <section class="card">
    <div class="row between"><span class="big">${(wr.ml / 1000).toFixed(2)} L</span><span class="muted">of ${(settings.water / 1000).toFixed(1)} L</span></div>
    <div class="bar water"><i style="width:${pct(wr.ml, settings.water)}%"></i></div>
    <div class="small muted">${wr.ml >= settings.water ? 'Target reached ✓' : `${settings.water - wr.ml} ml to go`}</div>
    <div class="row" style="margin-top:10px">
      <button class="btn water grow" data-act="water" data-ml="${g}">+ ${g} ml</button>
      <button class="btn water grow" data-act="water" data-ml="500">+ 500 ml</button>
      <button class="btn water grow" data-act="water" data-ml="1000">+ 1 L</button>
    </div>
    <form data-form="waterCustom" class="row" style="margin-top:8px">
      <input name="ml" type="number" inputmode="numeric" min="1" step="1" placeholder="Custom ml" required>
      <button class="btn">Add</button>
    </form>
    <details style="margin-top:10px"><summary>Edit water target</summary>
      <form data-form="waterTargets" class="grid2" style="margin-top:8px">
        <label class="f">Target ml / day<input name="water" type="number" inputmode="numeric" min="250" step="50" value="${settings.water}"></label>
        <label class="f">Glass size ml<input name="glass" type="number" inputmode="numeric" min="50" step="10" value="${g}"></label>
        <button class="btn primary" style="grid-column:1/-1">Save target</button>
      </form>
    </details>
  </section>

  <section class="card"><h2>ENTRIES</h2>
    ${wr.log?.length ? `<ul class="list">${wr.log.map((e, i) => `<li><span class="grow">${esc(fmtTs(e.t))}</span><span>${e.ml} ml</span>
      <button class="x" data-act="waterDel" data-i="${i}" aria-label="Delete entry">×</button></li>`).reverse().join('')}
      ${earlier > 0 ? `<li><span class="grow muted">Earlier (before entries were kept)</span><span>${earlier} ml</span></li>` : ''}</ul>`
      : wr.ml ? `<p class="small muted">${wr.ml} ml logged (no individual entries).</p>` : '<p class="empty">No water logged yet.</p>'}
  </section>
  <section class="card"><h2>LAST 7 DAYS · LITRES</h2>${barChart(week, settings.water / 1000, 'b-water', (v) => v.toFixed(1))}</section>`;
}

async function viewSleep() {
  const rec = await db.get('sleep', state.date);
  const days = lastDays(7, state.date);
  const recs = await Promise.all(days.map((d) => db.get('sleep', d)));
  const week = days.map((d, i) => ({ x: d, y: (recs[i]?.mins || 0) / 60 }));
  const logged = recs.filter(Boolean);
  const avg = logged.length ? Math.round(logged.reduce((a, r) => a + r.mins, 0) / logged.length) : 0;
  const target = settings.sleepHours * 60;
  const diff = rec ? rec.mins - target : 0;
  return dateBar() + `
  <section class="card">
    <h2>NIGHT BEFORE ${esc(fmtDate(state.date).toUpperCase())}</h2>
    ${rec ? `<div class="row between"><span class="big">${dur(rec.mins)}</span>
      <span class="muted small">${esc(fmtHM(rec.bed))} → ${esc(fmtHM(rec.wake))}${rec.quality ? ` · quality ${rec.quality}/5` : ''}</span></div>
      <div class="bar sleep"><i style="width:${pct(rec.mins, target)}%"></i></div>
      <div class="small muted">${diff >= 0 ? `Target met${diff ? ` (+${dur(diff)})` : ''} ✓` : `${dur(-diff)} under your ${settings.sleepHours}h target`}</div>`
      : '<p class="muted small" style="margin:0">Not logged yet.</p>'}
  </section>

  <form class="card" data-form="sleep">
    <h2>${rec ? 'UPDATE' : 'LOG'} SLEEP</h2>
    <div class="grid2">
      <label class="f">Went to bed<input name="bed" type="time" required value="${esc(rec?.bed || '23:00')}"></label>
      <label class="f">Woke up<input name="wake" type="time" required value="${esc(rec?.wake || '07:00')}"></label>
    </div>
    <div class="f">Sleep quality (1 = poor, 5 = great)</div>
    ${pills('quality', rec?.quality, 5, 'q5 sleep')}
    <div class="row" style="margin-top:12px">
      <button class="btn primary grow">Save</button>
      ${rec ? '<button type="button" class="btn danger" data-act="delSleep">Delete</button>' : ''}
    </div>
  </form>

  <section class="card"><h2>LAST 7 NIGHTS · HOURS</h2>
    ${barChart(week, settings.sleepHours, 'b-sleep', (v) => v.toFixed(1))}
    <p class="small" style="margin:8px 0 0">Average: <b>${logged.length ? dur(avg) : '—'}</b> <span class="muted">(${logged.length} night${logged.length === 1 ? '' : 's'} logged)</span></p>
    <details style="margin-top:10px"><summary>Edit sleep target</summary>
      <form data-form="sleepTarget" class="row" style="margin-top:8px">
        <input name="sleepHours" type="number" inputmode="decimal" min="4" max="12" step="0.5" value="${settings.sleepHours}" aria-label="Target hours">
        <button class="btn primary">Save</button>
      </form>
    </details>
  </section>`;
}

async function viewPRs() {
  const best = await bestByExercise();
  const names = Object.keys(best).sort();
  const u = settings.unit;
  if (!names.length) return '<p class="empty">Log a workout in Progress and your personal records show up here automatically.</p>';

  if (state.prExercise && best[state.prExercise]) {
    const ex = state.prExercise;
    const records = (await db.byIndex('workouts', 'exercise', ex)).sort((a, b) => a.date.localeCompare(b.date));
    const sessions = records.map((w) => ({
      date: w.date,
      top: w.sets.reduce((m, s) => (s.w > m.w || (s.w === m.w && s.r > m.r) ? s : m), { w: 0, r: 0 }),
      e1: Math.max(...w.sets.map((s) => e1rm(s.w, s.r))),
    }));
    const b = best[ex];
    return `<button class="btn sm" data-act="prBack" style="margin-bottom:12px">‹ All PRs</button>
      <section class="card"><h2>${esc(ex.toUpperCase())}</h2>
        <div class="stats">
          <div class="stat"><b>${b.weight} ${u}</b><span>Heaviest × ${b.reps} · ${esc(fmtDate(b.date))}</span></div>
          <div class="stat"><b>${round1(b.e1rm)} ${u}</b><span>Est. 1-rep max · ${esc(fmtDate(b.e1Date))}</span></div>
        </div>
      </section>
      <section class="card"><h2>EST. 1RM OVER TIME</h2>${lineChart(sessions.map((s) => ({ x: s.date, y: s.e1 })), u)}</section>
      <section class="card"><h2>SESSIONS</h2><ul class="list">
        ${sessions.slice().reverse().map((s) => `<li><span class="grow">${esc(fmtDate(s.date))}</span>
          <span class="small">${s.top.w} ${u} × ${s.top.r}</span><span class="small muted">~${round1(s.e1)}</span></li>`).join('')}
      </ul></section>`;
  }

  return `<section class="card"><ul class="list">
    ${names.map((n) => `<li data-act="prOpen" data-ex="${esc(n)}" style="cursor:pointer">
      <span class="grow"><b>${esc(n)}</b><br><span class="small muted">${esc(fmtDate(best[n].date))}</span></span>
      <span class="center"><b>${best[n].weight} ${u}</b> × ${best[n].reps}<br><span class="small muted">1RM ~${round1(best[n].e1rm)}</span></span>
      <span class="muted">›</span></li>`).join('')}
  </ul></section>
  <p class="small muted center">Est. 1RM uses the Epley formula. Tap an exercise for its history.</p>`;
}

async function viewDays() {
  const marks = await trainedDates();
  const [yy, mm] = state.calMonth.split('-').map(Number);
  const first = new Date(yy, mm - 1, 1);
  const daysIn = new Date(yy, mm, 0).getDate();
  const lead = (first.getDay() + 6) % 7; // Monday first
  const tday = todayISO();

  let cells = '';
  for (let i = 0; i < lead; i++) cells += '<span class="blank"></span>';
  let monthTrain = 0, monthRest = 0;
  for (let d = 1; d <= daysIn; d++) {
    const ds = `${state.calMonth}-${String(d).padStart(2, '0')}`;
    const s = marks.get(ds) || '';
    if (s === 'train') monthTrain++;
    if (s === 'rest') monthRest++;
    cells += `<button class="${s} ${ds === tday ? 'today' : ''}" data-act="openGymDay" data-d="${ds}" ${ds > tday ? 'disabled style="opacity:.35"' : ''}>${d}</button>`;
  }

  let cur = 0, day = marks.has(tday) ? tday : addDays(tday, -1);
  while (marks.has(day)) { cur++; day = addDays(day, -1); }
  const sorted = [...marks.keys()].sort();
  let longest = 0, run = 0, prev = null;
  for (const ds of sorted) { run = prev && addDays(prev, 1) === ds ? run + 1 : 1; longest = Math.max(longest, run); prev = ds; }
  const totalTrain = [...marks.values()].filter((v) => v === 'train').length;

  const monthName = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const isCurMonth = state.calMonth === tday.slice(0, 7);
  return `<section class="card">
    <div class="datebar" style="margin-bottom:10px">
      <button class="btn sm" data-act="prevMonth" aria-label="Previous month">‹</button>
      <strong>${esc(monthName)}</strong>
      <button class="btn sm" data-act="nextMonth" aria-label="Next month" ${isCurMonth ? 'disabled style="opacity:.3"' : ''}>›</button>
    </div>
    <div class="cal">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((x) => `<span class="dow">${x}</span>`).join('')}${cells}</div>
    <p class="small muted" style="margin:10px 0 0">Green = trained · Grey = rest day. Tap a day to open it.</p>
  </section>
  <section class="stats">
    <div class="stat"><b>${monthTrain}</b><span>Trained this month</span></div>
    <div class="stat"><b>${monthRest}</b><span>Rest days this month</span></div>
    <div class="stat"><b>${cur}</b><span>Current streak (days)</span></div>
    <div class="stat"><b>${longest}</b><span>Longest streak</span></div>
    <div class="stat"><b>${totalTrain}</b><span>Total gym days</span></div>
  </section>`;
}

/* =====================  DAILY VIEWS  ===================== */
async function viewDailyToday() {
  const d = state.date;
  const [rate, notes, allRem, workouts, tot, wr, sl, gday] = await Promise.all([
    db.get('daily', d), db.byIndex('notes', 'date', d), db.all('reminders'), db.byIndex('workouts', 'date', d),
    dayTotals(d), waterRec(d), db.get('sleep', d), db.get('days', d)]);
  const rems = remindersFor(allRem, d);
  const doneN = rems.filter((r) => r.done?.includes(d)).length;
  const isToday = d === todayISO();
  const now = nowHM();
  const sets = workouts.reduce((n, w) => n + w.sets.length, 0);
  const gymLine = workouts.length ? `${workouts.map((w) => esc(w.exercise)).join(', ')} · ${sets} set${sets === 1 ? '' : 's'}`
    : gday?.status === 'rest' ? 'Rest day' : '<span class="muted">Not logged</span>';

  if (state.quoteDate !== d) { state.quoteDate = d; state.quoteOffset = 0; }
  const quote = quoteFor(d, state.quoteOffset);
  const favs = settings.favQuotes || [];
  const isFav = favs.some((f) => f.q === quote.q);
  const hour = new Date().getHours();
  const greet = hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  return dateBar() + `
  ${isToday ? `<p class="greet">${greet} 👋</p>` : ''}
  <section class="card quote">
    <h2>${state.quoteOffset ? 'ANOTHER QUOTE' : isToday ? "TODAY'S QUOTE" : 'QUOTE OF THE DAY'}</h2>
    <blockquote class="quote-text" data-act="quoteNext" title="Tap for another quote">“${esc(quote.q)}”</blockquote>
    <div class="row between">
      <cite>— ${esc(quote.a)}</cite>
      <div class="row quote-actions">
        <button class="icon-btn" data-act="quoteNext" aria-label="Another quote">↻</button>
        <button class="icon-btn heart ${isFav ? 'fav' : ''}" data-act="quoteFav" aria-label="${isFav ? 'Remove from saved' : 'Save quote'}">${isFav ? '♥' : '♡'}</button>
        <button class="icon-btn" data-act="quoteShare" aria-label="Share quote">⤴</button>
      </div>
    </div>
    ${state.quoteOffset ? '<button class="btn ghost sm" data-act="quoteToday" style="margin-top:6px">Back to today’s quote</button>' : ''}
    ${favs.length ? `<details ${state.favOpen ? 'open' : ''} style="margin-top:10px"><summary>Saved quotes (${favs.length})</summary>
      <ul class="list">${favs.map((f, i) => `<li style="align-items:flex-start"><span class="grow small">“${esc(f.q)}” <span class="muted">— ${esc(f.a)}</span></span>
        <button class="x" data-act="quoteUnfav" data-i="${i}" aria-label="Remove saved quote">×</button></li>`).join('')}</ul></details>` : ''}
  </section>

  <section class="card"><h2>DAY LOG</h2>
    <ul class="list glance">
      <li data-go="gym:sleep"><span>Sleep</span><span class="grow">${sl ? `${dur(sl.mins)}${sl.quality ? ` · quality ${sl.quality}/5` : ''}` : '<span class="muted">Not logged</span>'}</span><span class="muted">›</span></li>
      <li data-go="gym:progress"><span>Gym</span><span class="grow">${gymLine}</span><span class="muted">›</span></li>
      <li data-go="gym:food"><span>Calories</span><span class="grow">${Math.round(tot.kcal)} / ${settings.kcal} kcal · ${Math.round(tot.protein)} g protein</span><span class="muted">›</span></li>
      <li data-go="gym:water"><span>Water</span><span class="grow">${(wr.ml / 1000).toFixed(2)} / ${(settings.water / 1000).toFixed(1)} L
        <span class="mini-bar"><i style="width:${pct(wr.ml, settings.water)}%"></i></span></span>
        <button class="btn water sm" data-act="water" data-ml="${settings.glass}" aria-label="Add ${settings.glass} ml water">+${settings.glass}</button></li>
      <li><span>Reminders</span><span class="grow">${rems.length ? `${doneN} of ${rems.length} done` : '<span class="muted">None</span>'}</span></li>
      <li><span>Rating</span><span class="grow" id="glanceRating">${rate?.mood || rate?.productivity ? `Mood ${rate.mood ?? '–'}/10 · Productivity ${rate.productivity ?? '–'}/10` : '<span class="muted">Not rated</span>'}</span></li>
    </ul>
  </section>

  <form class="card" data-form="rate">
    <h2>RATE YOUR DAY</h2>
    <p class="small muted" style="margin:-4px 0 10px">Tap a number and it saves instantly.</p>
    <div class="f">Mood</div>${pills('mood', rate?.mood, 10, 'mood')}
    <div class="f" style="margin-top:12px">Productivity</div>${pills('productivity', rate?.productivity, 10, 'prod')}
    <label class="f" style="margin-top:12px">Summary of the day
      <textarea name="summary" rows="3" maxlength="600" placeholder="What went well, what didn't…">${esc(rate?.summary || '')}</textarea>
    </label>
    <button class="btn primary" style="width:100%">${rate ? 'Update' : 'Save'}</button>
  </form>

  <section class="card"><h2>REMINDERS ${isToday ? 'TODAY' : 'THIS DAY'}</h2>
    ${rems.length ? `<ul class="list">${rems.map((r) => {
      const done = r.done?.includes(d);
      const overdue = !done && isToday && r.time <= now;
      return `<li class="rem ${done ? 'done' : ''} ${overdue ? 'overdue' : ''}">
        <input type="checkbox" data-act-change="remDone" data-id="${r.id}" ${done ? 'checked' : ''} aria-label="Done">
        <span class="rem-time small">${esc(fmtHM(r.time))}</span><span class="grow rem-title">${esc(r.title)}</span></li>`;
    }).join('')}</ul>` : '<p class="muted small" style="margin:0 0 8px">No reminders for this day.</p>'}
    <button class="btn sm" data-go="daily:reminders" style="margin-top:8px">Manage reminders</button>
  </section>

  <section class="card"><h2>NOTES</h2>
    <form data-form="note">
      <textarea name="text" rows="2" required placeholder="Write a note…"></textarea>
      <button class="btn primary" style="width:100%;margin-top:8px">Add note</button>
    </form>
    ${notes.length ? `<ul class="list" style="margin-top:8px">${notes.sort((a, b) => b.t - a.t).map((n) => `<li style="align-items:flex-start">
      <span class="small muted" style="min-width:62px;padding-top:2px">${esc(fmtTs(n.t))}</span>
      <span class="grow note-text">${esc(n.text)}</span>
      <button class="x" data-act="delNote" data-id="${n.id}" aria-label="Delete note">×</button></li>`).join('')}</ul>` : ''}
  </section>`;
}

async function viewNotes() {
  const notes = (await db.all('notes')).sort((a, b) => b.date.localeCompare(a.date) || b.t - a.t);
  const groups = new Map();
  for (const n of notes) (groups.get(n.date) || groups.set(n.date, []).get(n.date)).push(n);
  return `
  <form class="card" data-form="note">
    <h2>NEW NOTE · ${esc(fmtDate(state.date).toUpperCase())}</h2>
    <textarea name="text" rows="3" required placeholder="Write anything…"></textarea>
    <button class="btn primary" style="width:100%;margin-top:8px">Save note</button>
  </form>
  ${notes.length ? `<input type="search" data-search placeholder="Search notes" aria-label="Search notes" style="margin-bottom:8px">
  <div id="noteList">${[...groups].map(([date, list]) => `<section class="card note-group">
    <button class="day-h" data-act="openDaily" data-d="${date}">${esc(fmtDate(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))} ›</button>
    <ul class="list">${list.map((n) => `<li data-text="${esc(n.text.toLowerCase())}" style="align-items:flex-start">
      <span class="small muted" style="min-width:62px;padding-top:2px">${esc(fmtTs(n.t))}</span>
      <span class="grow note-text">${esc(n.text)}</span>
      <button class="x" data-act="delNote" data-id="${n.id}" aria-label="Delete note">×</button></li>`).join('')}</ul>
  </section>`).join('')}</div>` : '<p class="empty">No notes yet.</p>'}`;
}

async function viewReminders() {
  const all = (await db.all('reminders')).sort((a, b) => a.time.localeCompare(b.time));
  const tday = todayISO();
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  const permText = {
    granted: 'On ✓ — you get an alert when a reminder is due while the app is open or in the background.',
    denied: 'Blocked. Turn on in iPhone Settings → Notifications → DayTrack.',
    default: 'Off.',
    unsupported: 'Only available after adding the app to your Home Screen (iOS 16.4+).',
  }[perm];
  return `
  <form class="card" data-form="reminder" autocomplete="off">
    <h2>NEW REMINDER</h2>
    <label class="f">What<input name="title" required maxlength="80" placeholder="e.g. Take creatine"></label>
    <div class="grid2">
      <label class="f">Time<input name="time" type="time" required value="09:00"></label>
      <label class="f">Repeat
        <select name="repeat" data-repeat>
          <option value="daily">Every day</option><option value="weekdays">Mon–Fri</option><option value="once">Once</option>
        </select></label>
    </div>
    <label class="f" data-once hidden>Date<input name="date" type="date" value="${tday}" min="${tday}"></label>
    <button class="btn primary" style="width:100%">Add reminder</button>
  </form>

  <section class="card"><h2>YOUR REMINDERS</h2>
    ${all.length ? `<ul class="list">${all.map((r) => {
      const past = r.repeat === 'once' && r.date < tday;
      return `<li class="${past ? 'muted' : ''}"><span class="grow"><b>${esc(r.title)}</b><br>
        <span class="small muted">${esc(fmtHM(r.time))} · ${esc(repeatLabel(r))}${past ? ' · past' : ''}</span></span>
        ${past ? '' : `<button class="btn sm" data-act="ics" data-id="${r.id}">Add to Calendar</button>`}
        <button class="x" data-act="delReminder" data-id="${r.id}" aria-label="Delete reminder">×</button></li>`;
    }).join('')}</ul>` : '<p class="empty">No reminders yet.</p>'}
  </section>

  <section class="card"><h2>HOW YOU GET ALERTED</h2>
    <p class="small" style="margin-top:0"><b>Reliable, even when the app is closed:</b> tap <b>Add to Calendar</b> on a reminder. It becomes a repeating iPhone Calendar event with an alert.</p>
    <p class="small"><b>In-app alerts:</b> ${esc(permText)}</p>
    ${perm === 'default' ? '<button class="btn" data-act="notifPerm">Turn on in-app alerts</button>' : ''}
  </section>`;
}

async function viewHistory() {
  const rows = (await db.all('daily')).filter((r) => r.mood || r.productivity || r.summary);
  const byDate = new Map(rows.map((r) => [r.date, r]));
  const days30 = lastDays(30, todayISO());
  const avg = (key, days) => {
    const v = days.map((d) => byDate.get(d)?.[key]).filter((x) => x);
    return v.length ? round1(v.reduce((a, b) => a + b, 0) / v.length) : '—';
  };
  const d7 = lastDays(7, todayISO());
  const rated30 = days30.filter((d) => byDate.has(d)).length;
  return `
  <section class="stats" style="margin-bottom:12px">
    <div class="stat"><b>${avg('mood', d7)}</b><span>Avg mood · 7 days</span></div>
    <div class="stat"><b>${avg('productivity', d7)}</b><span>Avg productivity · 7 days</span></div>
    <div class="stat"><b>${avg('mood', days30)}</b><span>Avg mood · 30 days</span></div>
    <div class="stat"><b>${avg('productivity', days30)}</b><span>Avg productivity · 30 days</span></div>
  </section>
  <section class="card"><h2>LAST 30 DAYS</h2>
    ${rated30 >= 2 ? scoreChart(days30, byDate) : '<p class="empty">Rate at least two days to see your trend.</p>'}
  </section>
  <section class="card"><h2>PAST DAYS</h2>
    ${rows.length ? `<ul class="list">${rows.sort((a, b) => b.date.localeCompare(a.date)).map((r) => `<li data-act="openDaily" data-d="${r.date}" style="cursor:pointer;align-items:flex-start">
      <span class="grow"><b>${esc(fmtDate(r.date))}</b>
        ${r.summary ? `<br><span class="small muted note-text">${esc(r.summary.length > 110 ? r.summary.slice(0, 110) + '…' : r.summary)}</span>` : ''}</span>
      <span class="score mood">${r.mood ?? '–'}</span><span class="score prod">${r.productivity ?? '–'}</span></li>`).join('')}</ul>
      <div class="legend" style="margin-top:8px"><span><i class="mood"></i>Mood</span><span><i class="prod"></i>Productivity</span></div>`
      : '<p class="empty">No rated days yet. Rate today in <b>Today</b>.</p>'}
  </section>`;
}

/* =====================  SETTINGS  ===================== */
async function viewSettings() {
  const foods = (await db.all('foods')).sort((a, b) => a.name.localeCompare(b.name));
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : null;
  return `<form class="card" data-form="settings">
    <h2>UNITS</h2>
    <label class="f">Weight unit
      <select name="unit"><option ${settings.unit === 'kg' ? 'selected' : ''}>kg</option><option ${settings.unit === 'lb' ? 'selected' : ''}>lb</option></select>
    </label>
    <button class="btn primary" style="width:100%">Save</button>
    <p class="small muted" style="margin-bottom:0">Calorie, water and sleep targets are edited in their own Gym tabs.</p>
  </form>

  <section class="card"><h2>BACKUP</h2>
    <p class="small muted" style="margin-top:0">Your data lives only on this phone. Export a backup every week or two and keep it in Files or Google Drive.</p>
    <div class="row"><button class="btn grow" data-act="export">Export backup</button><button class="btn grow" data-act="import">Import backup</button></div>
    <p class="small muted" style="margin-bottom:0">Storage protection: ${persisted === null ? 'not supported' : persisted ? 'on ✓' : 'off (install to Home Screen)'}</p>
  </section>

  ${foods.length ? `<section class="card"><h2>MY FOODS</h2><ul class="list">
    ${foods.map((f) => `<li><span class="grow">${esc(f.name)}</span><span class="small muted">${f.kcal} kcal · ${f.protein || 0} g</span>
      <button class="x" data-act="delFood" data-id="${f.id}" aria-label="Remove">×</button></li>`).join('')}
  </ul></section>` : ''}

  <section class="card"><h2>DANGER ZONE</h2>
    <button class="btn danger" data-act="wipe" style="width:100%">Delete all data</button>
  </section>
  <p class="small muted center">DayTrack · works offline · no account</p>`;
}

/* ---------- Actions ---------- */
// Delete a record, then offer "Undo" (puts the exact record back, same id)
async function delWithUndo(storeName, key, msg) {
  const rec = await db.get(storeName, key);
  if (!rec) return;
  await db.del(storeName, key);
  toast(msg, false, () => db.put(storeName, rec));
}

async function addWater(delta) {
  const r = await waterRec(state.date);
  r.log ||= [];
  const before = r.ml;
  r.log.push({ t: Date.now(), ml: delta });
  r.ml = before + delta;
  await db.put('water', r);
  if (r.ml >= settings.water && before < settings.water) { toast('Water target reached 💧', true); celebrate(['💧', '●', '✦']); }
  else toast(`+${delta} ml`);
}

async function addSets(exercise, w, r, n) {
  exercise = exercise.trim().replace(/\s+/g, ' ');
  const known = [...new Set((await db.all('workouts')).map((x) => x.exercise))];
  exercise = known.find((k) => k.toLowerCase() === exercise.toLowerCase()) || exercise;

  const prior = (await bestByExercise())[exercise];
  const todays = (await db.byIndex('workouts', 'date', state.date)).find((x) => x.exercise === exercise);
  const rec = todays || { date: state.date, exercise, sets: [] };
  for (let i = 0; i < n; i++) rec.sets.push({ w, r });
  await db.put('workouts', rec);

  const day = (await db.get('days', state.date)) || { date: state.date };
  if (!day.status) await db.put('days', { ...day, status: 'train' });

  if (prior && (w > prior.weight || (w === prior.weight && r > prior.reps))) { toast(`New PR on ${exercise}! 🏆 ${w} ${settings.unit} × ${r}`, true); celebrate(['🏆', '★', '✦']); }
  else if (prior && e1rm(w, r) > prior.e1rm + 0.01) { toast(`New est. 1RM on ${exercise} 🏆`, true); celebrate(); }
  else toast('Set added');

  Object.assign(state, { lastExercise: exercise, lastW: w, lastR: r });
}

function buildICS(r) {
  let start = r.repeat === 'once' ? r.date : todayISO();
  if (r.repeat === 'weekdays') while ([0, 6].includes(new Date(start + 'T00:00:00').getDay())) start = addDays(start, 1);
  const dt = `${start.replace(/-/g, '')}T${r.time.replace(':', '')}00`;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const txt = (s) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  const rule = r.repeat === 'daily' ? 'RRULE:FREQ=DAILY' : r.repeat === 'weekdays' ? 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' : null;
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//DayTrack//EN', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
    `UID:daytrack-${r.id}-${r.createdAt || 0}@daytrack`, `DTSTAMP:${stamp}`, `DTSTART:${dt}`, 'DURATION:PT15M', rule,
    `SUMMARY:${txt(r.title)}`, 'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${txt(r.title)}`, 'TRIGGER:PT0M', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR'].filter(Boolean).join('\r\n');
}

function openICS(r) {
  const ics = buildICS(r);
  // Served by the service worker as a real text/calendar page, so iOS shows its "Add to Calendar" sheet.
  if (navigator.serviceWorker?.controller) { location.href = `calendar.ics?d=${encodeURIComponent(ics)}`; return; }
  const file = new File([ics], 'reminder.ics', { type: 'text/calendar' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: 'reminder.ics' });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function notify(title, body, tag) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(title, { body, tag, icon: 'icons/icon-192.png' });
    else new Notification(title, { body, tag });
  } catch {}
}

async function checkReminders() {
  const t = todayISO(), now = nowHM();
  const due = remindersFor(await db.all('reminders'), t)
    .filter((r) => r.time <= now && !r.done?.includes(t) && r.notified !== t);
  if (!due.length) return;
  for (const r of due) { r.notified = t; await db.put('reminders', r); notify('Reminder', r.title, 'rem-' + r.id); }
  toast(due.length === 1 ? `⏰ ${due[0].title}` : `⏰ ${due.length} reminders due`, true);
}

async function exportData() {
  const data = { app: 'daytrack', version: DB_VER, exportedAt: new Date().toISOString() };
  for (const s of STORES) data[s] = await db.all(s);
  const name = `daytrack-backup-${todayISO()}.json`;
  const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'DayTrack backup' }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function importData(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { return toast('That file is not valid JSON'); }
  if (!['daytrack', 'gymtrack'].includes(data?.app)) return toast('Not a DayTrack backup');
  if (!confirm('Replace ALL current data with this backup?')) return;
  for (const s of STORES) {
    await db.clear(s);
    for (const row of data[s] || []) await db.put(s, row);
  }
  await loadSettings();
  toast('Backup restored');
  render();
}

/* ---------- Events ---------- */
document.addEventListener('click', async (e) => {
  const secBtn = e.target.closest('[data-section]');
  if (secBtn) { go(secBtn.dataset.section); return render(); }
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) {
    if (tabBtn.dataset.tab === 'prs') state.prExercise = null;
    go(state.section, tabBtn.dataset.tab);
    return render();
  }
  const goEl = e.target.closest('[data-go]');
  const el = e.target.closest('[data-act]');
  // a button inside a tappable row (e.g. "+250" in the day log) wins over the row itself
  if (goEl && !(el && goEl.contains(el))) { const [s, t] = goEl.dataset.go.split(':'); go(s, t); return render(); }

  if (!el) return;
  const d = el.dataset;
  switch (d.act) {
    case 'undo': {
      const fn = state.undo;
      state.undo = null;
      $('#toast').className = '';
      if (fn) { await fn(); toast('Restored'); }
      break;
    }
    case 'step': {
      const input = el.closest('form').querySelector(`[name="${d.f}"]`);
      const min = d.f === 'w' ? 0 : 1;
      input.value = String(Math.max(min, round1(num(input.value) + num(d.d))));
      if (d.f === 'n') input.value = String(Math.min(20, num(input.value)));
      return;
    }
    case 'quoteNext': state.quoteOffset = (state.quoteOffset || 0) + 1; break;
    case 'quoteToday': state.quoteOffset = 0; break;
    case 'quoteFav': {
      const q = quoteFor(state.date, state.quoteOffset);
      const favs = settings.favQuotes || [];
      const has = favs.some((f) => f.q === q.q);
      await saveSetting('favQuotes', has ? favs.filter((f) => f.q !== q.q) : [...favs, q]);
      toast(has ? 'Removed from saved quotes' : 'Quote saved ♥');
      break;
    }
    case 'quoteUnfav': {
      const favs = [...(settings.favQuotes || [])];
      const [gone] = favs.splice(Number(d.i), 1);
      await saveSetting('favQuotes', favs);
      state.favOpen = true;
      toast('Quote removed', false, async () => saveSetting('favQuotes', [...(settings.favQuotes || []), gone]));
      break;
    }
    case 'quoteShare': {
      const q = quoteFor(state.date, state.quoteOffset);
      const text = `“${q.q}” — ${q.a}`;
      try {
        if (navigator.share) { await navigator.share({ text }); return; }
        await navigator.clipboard.writeText(text);
        toast('Quote copied');
      } catch (err) { if (err.name !== 'AbortError') toast('Could not share'); }
      return;
    }
    case 'settings': state.settings = true; window.scrollTo(0, 0); break;
    case 'prevDay': state.date = addDays(state.date, -1); state.slide = 'from-left'; break;
    case 'nextDay': if (state.date < todayISO()) { state.date = addDays(state.date, 1); state.slide = 'from-right'; } break;
    case 'goToday': state.date = todayISO(); break;
    case 'water': await addWater(num(d.ml)); break;
    case 'waterDel': {
      const r = await waterRec(state.date);
      const before = structuredClone(r);
      const [gone] = r.log.splice(Number(d.i), 1);
      r.ml = Math.max(0, r.ml - (gone?.ml || 0));
      await db.put('water', r);
      toast(`Removed ${gone?.ml || 0} ml`, false, () => db.put('water', before));
      break;
    }
    case 'dayStatus': {
      const cur = (await db.get('days', state.date)) || { date: state.date };
      await db.put('days', { ...cur, status: cur.status === d.s ? '' : d.s });
      break;
    }
    case 'refill': Object.assign(state, { lastExercise: d.ex, lastW: d.w, lastR: d.r }); await render(); $('[name=w]')?.focus(); return;
    case 'delSet': {
      const rec = await db.get('workouts', Number(d.id));
      const before = structuredClone(rec);
      rec.sets.splice(Number(d.i), 1);
      rec.sets.length ? await db.put('workouts', rec) : await db.del('workouts', rec.id);
      toast('Set deleted', false, () => db.put('workouts', before));
      break;
    }
    case 'addFood': {
      const f = await db.get('foods', Number(d.id));
      await db.put('meals', { date: state.date, name: f.name, kcal: f.kcal, protein: f.protein || 0 });
      toast(`Added ${f.name}`);
      break;
    }
    case 'delMeal': await delWithUndo('meals', Number(d.id), 'Food removed'); break;
    case 'delFood': await delWithUndo('foods', Number(d.id), 'Removed from My Foods'); break;
    case 'delSleep': await delWithUndo('sleep', state.date, 'Sleep entry deleted'); break;
    case 'prOpen': state.prExercise = d.ex; window.scrollTo(0, 0); break;
    case 'prBack': state.prExercise = null; break;
    case 'prevMonth': case 'nextMonth': {
      const [y, m] = state.calMonth.split('-').map(Number);
      const nd = new Date(y, m - 1 + (d.act === 'nextMonth' ? 1 : -1), 1);
      state.calMonth = `${nd.getFullYear()}-${String(nd.getMonth() + 1).padStart(2, '0')}`;
      break;
    }
    case 'openGymDay': state.date = d.d; go('gym', 'progress'); break;
    case 'openDaily': state.date = d.d; go('daily', 'today'); break;
    case 'delNote': await delWithUndo('notes', Number(d.id), 'Note deleted'); break;
    case 'delReminder': await delWithUndo('reminders', Number(d.id), 'Reminder deleted'); break;
    case 'ics': return openICS(await db.get('reminders', Number(d.id)));
    case 'notifPerm':
      if (!('Notification' in window)) { toast('Add the app to your Home Screen first'); return; }
      await Notification.requestPermission();
      break;
    case 'export': return exportData();
    case 'import': return $('#importFile').click();
    case 'wipe':
      if (!confirm('Delete ALL gym and daily data? Export a backup first if unsure.')) return;
      for (const s of STORES) await db.clear(s);
      await loadSettings();
      toast('All data deleted');
      break;
    default: return;
  }
  render();
});

document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'importFile' && t.files[0]) { await importData(t.files[0]); t.value = ''; return; }
  if (t.matches('[data-repeat]')) { const once = t.value === 'once'; const f = $('[data-once]'); f.hidden = !once; return; }
  if (t.dataset.actChange === 'pickDate') {
    if (t.value && t.value <= todayISO()) { state.slide = t.value < state.date ? 'from-left' : 'from-right'; state.date = t.value; render(); }
    return;
  }
  // Mood / productivity save the moment you tap a number (summary still uses the Save button)
  if (t.type === 'radio' && t.closest('form[data-form="rate"]')) {
    const cur = (await db.get('daily', state.date)) || { date: state.date, mood: null, productivity: null, summary: '' };
    cur[t.name] = Number(t.value);
    cur.updatedAt = Date.now();
    await db.put('daily', cur);
    const g = $('#glanceRating');
    if (g) g.textContent = `Mood ${cur.mood ?? '–'}/10 · Productivity ${cur.productivity ?? '–'}/10`;
    toast(`${t.name === 'mood' ? 'Mood' : 'Productivity'} ${t.value}/10 saved`);
    if (cur.mood >= 9 && cur.productivity >= 9) celebrate(['★', '✦', '●']);
    return;
  }
  if (t.dataset.actChange === 'remDone') {
    const r = await db.get('reminders', Number(t.dataset.id));
    const set = new Set(r.done || []);
    t.checked ? set.add(state.date) : set.delete(state.date);
    r.done = [...set].sort().slice(-120);
    await db.put('reminders', r);
    render();
  }
});

document.addEventListener('input', (e) => {
  if (!e.target.matches('[data-search]')) return;
  const q = e.target.value.trim().toLowerCase();
  document.querySelectorAll('#noteList li[data-text]').forEach((li) => { li.hidden = q && !li.dataset.text.includes(q); });
  document.querySelectorAll('#noteList .note-group').forEach((g) => { g.hidden = !g.querySelector('li[data-text]:not([hidden])'); });
});

document.addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-form]');
  if (!form) return;
  e.preventDefault();
  const f = Object.fromEntries(new FormData(form));
  switch (form.dataset.form) {
    case 'addSet': {
      const w = num(f.w), r = Math.round(num(f.r)), n = Math.min(20, Math.max(1, Math.round(num(f.n)) || 1));
      if (!f.exercise.trim() || r < 1) return;
      await addSets(f.exercise, w, r, n);
      break;
    }
    case 'addMeal': {
      const meal = { name: f.name.trim(), kcal: num(f.kcal), protein: num(f.protein) };
      if (!meal.name) return;
      await db.put('meals', { ...meal, date: state.date });
      if (f.save) {
        const exists = (await db.all('foods')).some((x) => x.name.toLowerCase() === meal.name.toLowerCase());
        if (!exists) await db.put('foods', meal);
      }
      toast('Food added');
      break;
    }
    case 'foodTargets':
      await saveSetting('kcal', Math.round(num(f.kcal)) || DEFAULTS.kcal);
      await saveSetting('protein', Math.round(num(f.protein)) || DEFAULTS.protein);
      toast('Target saved');
      break;
    case 'waterTargets':
      await saveSetting('water', Math.round(num(f.water)) || DEFAULTS.water);
      await saveSetting('glass', Math.round(num(f.glass)) || DEFAULTS.glass);
      toast('Target saved');
      break;
    case 'waterCustom': {
      const ml = Math.round(num(f.ml));
      if (ml > 0) await addWater(ml);
      break;
    }
    case 'sleep': {
      let mins = toMin(f.wake) - toMin(f.bed);
      if (mins <= 0) mins += 1440;
      await db.put('sleep', { date: state.date, bed: f.bed, wake: f.wake, mins, quality: f.quality ? Number(f.quality) : null });
      toast(`Sleep saved · ${dur(mins)}`);
      break;
    }
    case 'sleepTarget':
      await saveSetting('sleepHours', Math.min(12, Math.max(4, num(f.sleepHours))) || DEFAULTS.sleepHours);
      toast('Target saved');
      break;
    case 'rate': {
      const rec = {
        date: state.date,
        mood: f.mood ? Number(f.mood) : null,
        productivity: f.productivity ? Number(f.productivity) : null,
        summary: (f.summary || '').trim(),
        updatedAt: Date.now(),
      };
      if (!rec.mood && !rec.productivity && !rec.summary) { toast('Pick a rating or write a summary'); return; }
      await db.put('daily', rec);
      toast('Day saved ✓');
      break;
    }
    case 'note': {
      const text = (f.text || '').trim();
      if (!text) return;
      await db.put('notes', { date: state.date, text, t: Date.now() });
      toast('Note added');
      break;
    }
    case 'reminder': {
      const r = { title: f.title.trim(), time: f.time, repeat: f.repeat, date: f.repeat === 'once' ? (f.date || todayISO()) : null, done: [], createdAt: Date.now() };
      if (!r.title || !r.time) return;
      // don't ping immediately for a time that already passed today
      if (r.time <= nowHM() && remindersFor([r], todayISO()).length) r.notified = todayISO();
      await db.put('reminders', r);
      toast('Reminder added');
      break;
    }
    case 'settings':
      await saveSetting('unit', f.unit === 'lb' ? 'lb' : 'kg');
      toast('Saved');
      break;
  }
  render();
});

// Swipe left / right on any screen with a date bar to change day
let touch = null;
document.addEventListener('touchstart', (e) => {
  const t = e.target;
  if (e.touches.length !== 1 || !$('#view .datebar') || t.closest('input, textarea, select, .pills, .chart, .chips, details')) { touch = null; return; }
  touch = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
}, { passive: true });
document.addEventListener('touchend', (e) => {
  if (!touch) return;
  const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y;
  const quick = Date.now() - touch.t < 600;
  touch = null;
  if (!quick || Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
  if (dx > 0) { state.date = addDays(state.date, -1); state.slide = 'from-left'; }
  else if (state.date < todayISO()) { state.date = addDays(state.date, 1); state.slide = 'from-right'; }
  else return;
  render();
}, { passive: true });

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  const t = todayISO();
  if (state.lastSeenDay && state.lastSeenDay !== t && state.date === state.lastSeenDay) { state.date = t; render(); }
  state.lastSeenDay = t;
  checkReminders();
});

/* ---------- Boot ---------- */
(async function boot() {
  state.lastSeenDay = todayISO();
  await loadSettings();
  await render();
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('SW failed', err));
  }
  checkReminders();
  setInterval(checkReminders, 30000);
})();
