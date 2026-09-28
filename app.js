/* GymTrack — offline personal gym, food, water and PR tracker.
   Everything is stored on the device in IndexedDB. No server, no accounts. */

'use strict';

/* ---------- Database ---------- */
const DB_NAME = 'gymtrack';
const DB_VER = 1;
const STORES = ['workouts', 'meals', 'foods', 'water', 'days', 'settings'];
let dbPromise;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      // one record = one exercise on one date, with its sets
      const w = d.createObjectStore('workouts', { keyPath: 'id', autoIncrement: true });
      w.createIndex('date', 'date');
      w.createIndex('exercise', 'exercise');
      const m = d.createObjectStore('meals', { keyPath: 'id', autoIncrement: true });
      m.createIndex('date', 'date');
      d.createObjectStore('foods', { keyPath: 'id', autoIncrement: true }); // saved foods
      d.createObjectStore('water', { keyPath: 'date' });                      // {date, ml}
      d.createObjectStore('days', { keyPath: 'date' });                       // {date, status, note}
      d.createObjectStore('settings', { keyPath: 'key' });                    // {key, value}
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
const fmtDate = (s, opts = { weekday: 'short', day: 'numeric', month: 'short' }) => new Date(s + 'T00:00:00').toLocaleDateString(undefined, opts);
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const round1 = (n) => Math.round(n * 10) / 10;
const e1rm = (w, r) => (r <= 1 ? w : w * (1 + r / 30)); // Epley estimate
const pct = (a, b) => (b > 0 ? Math.min(100, (a / b) * 100) : 0);

let toastTimer;
function toast(msg, gold = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (gold ? ' gold' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), gold ? 2600 : 1600);
}

/* ---------- Settings ---------- */
const DEFAULTS = { kcal: 2200, protein: 140, water: 3000, glass: 250, unit: 'kg' };
let settings = { ...DEFAULTS };
async function loadSettings() {
  const rows = await db.all('settings');
  for (const r of rows) settings[r.key] = r.value;
}
async function saveSetting(key, value) { settings[key] = value; await db.put('settings', { key, value }); }

/* ---------- App state ---------- */
const state = { tab: 'today', date: todayISO(), calMonth: todayISO().slice(0, 7), prExercise: null };
const TITLES = { today: 'Today', workout: 'Workout', food: 'Food', prs: 'PRs', days: 'Days', settings: 'Settings' };

async function render() {
  $('#title').textContent = TITLES[state.tab];
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  const views = { today: viewToday, workout: viewWorkout, food: viewFood, prs: viewPRs, days: viewDays, settings: viewSettings };
  $('#view').innerHTML = await views[state.tab]();
}

function dateBar() {
  const isToday = state.date === todayISO();
  return `<div class="datebar">
    <button class="btn sm" data-act="prevDay" aria-label="Previous day">‹</button>
    <div class="center"><strong>${isToday ? 'Today' : esc(fmtDate(state.date))}</strong>
      ${isToday ? `<div class="small muted">${esc(fmtDate(state.date))}</div>` : `<div><button class="btn ghost sm" data-act="goToday">Jump to today</button></div>`}
    </div>
    <button class="btn sm" data-act="nextDay" aria-label="Next day" ${isToday ? 'disabled style="opacity:.3"' : ''}>›</button>
  </div>`;
}

/* ---------- Data queries ---------- */
async function dayTotals(date) {
  const meals = await db.byIndex('meals', 'date', date);
  return meals.reduce((t, m) => ({ kcal: t.kcal + num(m.kcal), protein: t.protein + num(m.protein) }), { kcal: 0, protein: 0 });
}
async function waterFor(date) { return (await db.get('water', date))?.ml || 0; }

// Best lift per exercise across all history (optionally excluding one record id)
async function bestByExercise(excludeId) {
  const best = {};
  for (const w of await db.all('workouts')) {
    if (w.id === excludeId) continue;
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
  const set = new Map(); // date -> 'train' | 'rest'
  for (const d of await db.all('days')) if (d.status) set.set(d.date, d.status);
  for (const w of await db.all('workouts')) if (!set.has(w.date)) set.set(w.date, 'train');
  return set;
}

/* ---------- Views ---------- */
async function viewToday() {
  const d = state.date;
  const [tot, ml, day, workouts] = await Promise.all([dayTotals(d), waterFor(d), db.get('days', d), db.byIndex('workouts', 'date', d)]);
  const status = day?.status || (workouts.length ? 'train' : '');
  const sets = workouts.reduce((n, w) => n + w.sets.length, 0);
  const volume = workouts.reduce((v, w) => v + w.sets.reduce((a, s) => a + s.w * s.r, 0), 0);
  const kcalOver = tot.kcal > settings.kcal;

  return dateBar() + `
  <section class="card">
    <h2>WATER</h2>
    <div class="row between"><span class="big">${(ml / 1000).toFixed(2)} L</span><span class="muted">of ${(settings.water / 1000).toFixed(1)} L</span></div>
    <div class="bar water"><i style="width:${pct(ml, settings.water)}%"></i></div>
    <div class="row" style="margin-top:10px">
      <button class="btn water grow" data-act="water" data-ml="${settings.glass}">+ ${settings.glass} ml</button>
      <button class="btn water grow" data-act="water" data-ml="500">+ 500 ml</button>
      <button class="btn sm" data-act="water" data-ml="-${settings.glass}" aria-label="Undo a glass">−</button>
    </div>
  </section>

  <section class="card">
    <h2>CALORIES</h2>
    <div class="row between"><span class="big">${Math.round(tot.kcal)}</span><span class="muted">of ${settings.kcal} kcal</span></div>
    <div class="bar ${kcalOver ? 'over' : ''}"><i style="width:${pct(tot.kcal, settings.kcal)}%"></i></div>
    <div class="row between small"><span class="muted">Protein ${Math.round(tot.protein)} / ${settings.protein} g</span>
      <button class="btn sm" data-tab="food">Log food</button></div>
  </section>

  <section class="card">
    <h2>WORKOUT</h2>
    ${workouts.length
      ? `<div class="small">${workouts.length} exercise${workouts.length > 1 ? 's' : ''} · ${sets} sets · ${Math.round(volume).toLocaleString()} ${settings.unit} volume</div>
         <div class="small muted" style="margin:4px 0 10px">${workouts.map((w) => esc(w.exercise)).join(', ')}</div>`
      : `<p class="muted small" style="margin:0 0 10px">Nothing logged yet.</p>`}
    <button class="btn primary" data-tab="workout">${workouts.length ? 'Open workout' : 'Start workout'}</button>
  </section>

  <section class="card">
    <h2>DAY</h2>
    <div class="row">
      <button class="btn grow ${status === 'train' ? 'on' : ''}" data-act="dayStatus" data-s="train">Trained</button>
      <button class="btn grow ${status === 'rest' ? 'on' : ''}" data-act="dayStatus" data-s="rest">Rest day</button>
    </div>
    <label class="f" style="margin:10px 0 0">Note
      <input data-act-change="dayNote" value="${esc(day?.note || '')}" placeholder="Energy, sleep, soreness…">
    </label>
  </section>`;
}

async function viewWorkout() {
  const workouts = await db.byIndex('workouts', 'date', state.date);
  const best = await bestByExercise();
  const exercises = [...new Set((await db.all('workouts')).map((w) => w.exercise))].sort();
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
  <form class="card" data-form="addSet" autocomplete="off">
    <h2>ADD SET</h2>
    <label class="f">Exercise
      <input name="exercise" list="exList" required placeholder="e.g. Bench Press" value="${esc(state.lastExercise || '')}">
    </label>
    <datalist id="exList">${exercises.map((e) => `<option value="${esc(e)}">`).join('')}</datalist>
    <div class="grid3">
      <label class="f">Weight (${u})<input name="w" type="number" inputmode="decimal" step="any" min="0" required value="${esc(state.lastW ?? '')}"></label>
      <label class="f">Reps<input name="r" type="number" inputmode="numeric" min="1" step="1" required value="${esc(state.lastR ?? '')}"></label>
      <label class="f">× Sets<input name="n" type="number" inputmode="numeric" min="1" max="20" step="1" value="1"></label>
    </div>
    <button class="btn primary" style="width:100%">Add</button>
  </form>
  ${list || '<p class="empty">No exercises logged for this day.</p>'}`;
}

async function viewFood() {
  const [meals, foods, tot] = await Promise.all([db.byIndex('meals', 'date', state.date), db.all('foods'), dayTotals(state.date)]);
  foods.sort((a, b) => a.name.localeCompare(b.name));
  return dateBar() + `
  <section class="card">
    <div class="row between"><span class="big">${Math.round(tot.kcal)} <span class="small muted">/ ${settings.kcal} kcal</span></span>
      <span class="muted">${Math.round(tot.protein)} / ${settings.protein} g protein</span></div>
    <div class="bar ${tot.kcal > settings.kcal ? 'over' : ''}"><i style="width:${pct(tot.kcal, settings.kcal)}%"></i></div>
    <div class="small muted">${settings.kcal - Math.round(tot.kcal) >= 0 ? `${settings.kcal - Math.round(tot.kcal)} kcal left` : `${Math.round(tot.kcal) - settings.kcal} kcal over`}</div>
  </section>

  ${foods.length ? `<section class="card"><h2>MY FOODS · TAP TO ADD</h2><div class="chips">
    ${foods.map((f) => `<button class="chip" data-act="addFood" data-id="${f.id}">${esc(f.name)} <span class="muted small">${f.kcal}</span></button>`).join('')}
  </div><p class="small muted" style="margin:8px 0 0">Long list? Remove foods in Settings.</p></section>` : ''}

  <form class="card" data-form="addMeal" autocomplete="off">
    <h2>ADD FOOD</h2>
    <label class="f">Name<input name="name" required placeholder="e.g. 4 rotis + dal"></label>
    <div class="grid2">
      <label class="f">Calories<input name="kcal" type="number" inputmode="decimal" min="0" step="any" required></label>
      <label class="f">Protein (g)<input name="protein" type="number" inputmode="decimal" min="0" step="any"></label>
    </div>
    <label class="row small muted" style="margin:0 0 10px"><input type="checkbox" name="save" style="width:auto"> Save to My Foods</label>
    <button class="btn primary" style="width:100%">Add</button>
  </form>

  <section class="card"><h2>LOGGED</h2>
    ${meals.length ? `<ul class="list">${meals.map((m) => `<li><span class="grow">${esc(m.name)}</span>
      <span class="small muted">${Math.round(m.kcal)} kcal${m.protein ? ` · ${round1(m.protein)} g` : ''}</span>
      <button class="x" data-act="delMeal" data-id="${m.id}" aria-label="Delete">×</button></li>`).join('')}</ul>`
      : '<p class="empty">Nothing logged.</p>'}
  </section>`;
}

async function viewPRs() {
  const best = await bestByExercise();
  const names = Object.keys(best).sort();
  const u = settings.unit;
  if (!names.length) return '<p class="empty">Log a workout and your personal records show up here automatically.</p>';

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
      <section class="card"><h2>EST. 1RM OVER TIME</h2>${chart(sessions.map((s) => ({ x: s.date, y: s.e1 })), u)}</section>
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

function chart(points, unit) {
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
    cells += `<button class="${s} ${ds === tday ? 'today' : ''}" data-act="openDay" data-d="${ds}" ${ds > tday ? 'disabled style="opacity:.35"' : ''}>${d}</button>`;
  }

  // streaks: consecutive logged days (train or marked rest). Today may still be empty.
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

async function viewSettings() {
  const foods = (await db.all('foods')).sort((a, b) => a.name.localeCompare(b.name));
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : null;
  const s = settings;
  return `<form class="card" data-form="settings">
    <h2>DAILY GOALS</h2>
    <div class="grid2">
      <label class="f">Calories (kcal)<input name="kcal" type="number" inputmode="numeric" min="0" value="${s.kcal}"></label>
      <label class="f">Protein (g)<input name="protein" type="number" inputmode="numeric" min="0" value="${s.protein}"></label>
      <label class="f">Water (ml)<input name="water" type="number" inputmode="numeric" min="0" step="50" value="${s.water}"></label>
      <label class="f">Glass size (ml)<input name="glass" type="number" inputmode="numeric" min="50" step="50" value="${s.glass}"></label>
    </div>
    <label class="f">Weight unit
      <select name="unit"><option ${s.unit === 'kg' ? 'selected' : ''}>kg</option><option ${s.unit === 'lb' ? 'selected' : ''}>lb</option></select>
    </label>
    <button class="btn primary" style="width:100%">Save goals</button>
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
  <p class="small muted center">GymTrack · works offline · no account</p>`;
}

/* ---------- Actions ---------- */
async function addWater(delta) {
  const ml = Math.max(0, (await waterFor(state.date)) + delta);
  await db.put('water', { date: state.date, ml });
  if (delta > 0 && ml >= settings.water && ml - delta < settings.water) toast('Water goal hit 💧');
}

async function addSets(exercise, w, r, n) {
  exercise = exercise.trim().replace(/\s+/g, ' ');
  // reuse existing casing for the same exercise name
  const known = [...new Set((await db.all('workouts')).map((x) => x.exercise))];
  exercise = known.find((k) => k.toLowerCase() === exercise.toLowerCase()) || exercise;

  const prior = (await bestByExercise())[exercise];
  const todays = (await db.byIndex('workouts', 'date', state.date)).find((x) => x.exercise === exercise);
  const rec = todays || { date: state.date, exercise, sets: [] };
  for (let i = 0; i < n; i++) rec.sets.push({ w, r });
  await db.put('workouts', rec);

  if (!(await db.get('days', state.date))?.status) {
    const d = (await db.get('days', state.date)) || { date: state.date };
    await db.put('days', { ...d, status: 'train' });
  }

  if (prior && (w > prior.weight || (w === prior.weight && r > prior.reps))) toast(`New PR on ${exercise}! 🏆 ${w} ${settings.unit} × ${r}`, true);
  else if (prior && e1rm(w, r) > prior.e1rm + 0.01) toast(`New est. 1RM on ${exercise} 🏆`, true);
  else toast('Set added');

  Object.assign(state, { lastExercise: exercise, lastW: w, lastR: r });
}

async function exportData() {
  const data = { app: 'gymtrack', version: DB_VER, exportedAt: new Date().toISOString() };
  for (const s of STORES) data[s] = await db.all(s);
  const name = `gymtrack-backup-${todayISO()}.json`;
  const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'GymTrack backup' }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function importData(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { return toast('That file is not valid JSON'); }
  if (data?.app !== 'gymtrack') return toast('Not a GymTrack backup');
  if (!confirm('Replace ALL current data with this backup?')) return;
  for (const s of STORES) {
    await db.clear(s);
    for (const row of data[s] || []) await db.put(s, row);
  }
  settings = { ...DEFAULTS };
  await loadSettings();
  toast('Backup restored');
  render();
}

/* ---------- Events ---------- */
document.addEventListener('click', async (e) => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) {
    state.tab = tabBtn.dataset.tab;
    if (state.tab === 'prs') state.prExercise = null;
    window.scrollTo(0, 0);
    return render();
  }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const d = el.dataset;
  switch (d.act) {
    case 'settings': state.tab = 'settings'; break;
    case 'prevDay': state.date = addDays(state.date, -1); break;
    case 'nextDay': if (state.date < todayISO()) state.date = addDays(state.date, 1); break;
    case 'goToday': state.date = todayISO(); break;
    case 'water': await addWater(num(d.ml)); break;
    case 'dayStatus': {
      const cur = (await db.get('days', state.date)) || { date: state.date };
      await db.put('days', { ...cur, status: cur.status === d.s ? '' : d.s });
      break;
    }
    case 'refill': Object.assign(state, { lastExercise: d.ex, lastW: d.w, lastR: d.r }); await render(); $('[name=w]')?.focus(); return;
    case 'delSet': {
      const rec = await db.get('workouts', Number(d.id));
      rec.sets.splice(Number(d.i), 1);
      rec.sets.length ? await db.put('workouts', rec) : await db.del('workouts', rec.id);
      break;
    }
    case 'addFood': {
      const f = await db.get('foods', Number(d.id));
      await db.put('meals', { date: state.date, name: f.name, kcal: f.kcal, protein: f.protein || 0 });
      toast(`Added ${f.name}`);
      break;
    }
    case 'delMeal': await db.del('meals', Number(d.id)); break;
    case 'delFood': await db.del('foods', Number(d.id)); break;
    case 'prOpen': state.prExercise = d.ex; window.scrollTo(0, 0); break;
    case 'prBack': state.prExercise = null; break;
    case 'prevMonth': case 'nextMonth': {
      const [y, m] = state.calMonth.split('-').map(Number);
      const nd = new Date(y, m - 1 + (d.act === 'nextMonth' ? 1 : -1), 1);
      state.calMonth = `${nd.getFullYear()}-${String(nd.getMonth() + 1).padStart(2, '0')}`;
      break;
    }
    case 'openDay': state.date = d.d; state.tab = 'today'; window.scrollTo(0, 0); break;
    case 'export': return exportData();
    case 'import': return $('#importFile').click();
    case 'wipe':
      if (!confirm('Delete ALL workouts, food, water and day logs? Export a backup first if unsure.')) return;
      for (const s of STORES) await db.clear(s);
      settings = { ...DEFAULTS };
      toast('All data deleted');
      break;
    default: return;
  }
  render();
});

document.addEventListener('change', async (e) => {
  if (e.target.id === 'importFile' && e.target.files[0]) {
    await importData(e.target.files[0]);
    e.target.value = '';
    return;
  }
  if (e.target.dataset.actChange === 'dayNote') {
    const cur = (await db.get('days', state.date)) || { date: state.date };
    await db.put('days', { ...cur, note: e.target.value.trim() });
    toast('Note saved');
  }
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
    case 'settings': {
      for (const k of ['kcal', 'protein', 'water', 'glass']) await saveSetting(k, Math.max(0, Math.round(num(f[k]))) || DEFAULTS[k]);
      await saveSetting('unit', f.unit === 'lb' ? 'lb' : 'kg');
      toast('Goals saved');
      break;
    }
  }
  render();
});

// When the app comes back after midnight, move "today" forward
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  const t = todayISO();
  if (state.lastSeenDay && state.lastSeenDay !== t && state.date === state.lastSeenDay) { state.date = t; render(); }
  state.lastSeenDay = t;
});

/* ---------- Boot ---------- */
(async function boot() {
  state.lastSeenDay = todayISO();
  await loadSettings();
  await render();
  // Ask the browser not to evict our data (granted automatically for Home Screen apps on iOS)
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('SW failed', err));
  }
})();
