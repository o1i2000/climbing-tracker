/* Climbing log: static site. All data comes from data.json, which is updated after each session. */
(() => {
'use strict';

const TRAIN = ['Finger', 'Board', 'Pull', 'Weakness'];
const HEAVY = ['Finger', 'Board'];
const TYPES = [...TRAIN, 'Stretching'];
const DAY = 86400000;
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* ---------- small helpers ---------- */
const NS = 'http://www.w3.org/2000/svg';
function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
}
function s(tag, attrs = {}, ...kids) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
}

const toUTC = iso => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const isoOf = ms => new Date(ms).toISOString().slice(0, 10);
const addDays = (iso, n) => isoOf(toUTC(iso) + n * DAY);
const diffDays = (a, b) => Math.round((toUTC(a) - toUTC(b)) / DAY);
const pad = n => String(n).padStart(2, '0');
const localISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const fmt = iso => { const t = new Date(toUTC(iso)); return `${WD[t.getUTCDay()]} ${t.getUTCDate()} ${MO[t.getUTCMonth()]}`; };
const fmtLong = iso => { const t = new Date(toUTC(iso)); return `${t.getUTCDate()} ${MO[t.getUTCMonth()]} ${t.getUTCFullYear()}`; };
const kg = v => (Math.round(v * 10 + 1e-6) / 10).toFixed(1);
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
const sinceText = n => n == null ? 'never' : n === 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`;

const params = new URLSearchParams(location.search);
const state = { data: null, today: params.get('today') || localISO(), tab: 'today', sub: null, back: null };

function store(key, val) {
  try { if (val === undefined) return localStorage.getItem(key); localStorage.setItem(key, val); } catch (e) { return null; }
  return null;
}

/* ---------- session logic ---------- */
const shortName = n => n.split(':')[0];
const opId = () => Log.uid();

/* Exercises ticked off on their own count for the week (last 7 days). Ticking all of them counts as the session. */
const liveEx = w => w.exercises.filter(e => !e.removed); // exercises taken out of a workout stay in the data, marked removed

/* Stretching is two sessions that you alternate, with no fixed days. A stretch belongs to session 1 or 2 (`session`), or to
   both when it has none. A logged session is named "Session 1" or "Session 2" in its title, and the one you did not do last
   time is the one suggested. */
const inSession = (e, n) => e.session == null || Number(e.session) === n;
const sessionNo = x => { const m = /^Session ([12])\b/.exec(x.title || ''); return m ? Number(m[1]) : null; };
function lastStretch(data, day) {
  let hit = null;
  for (const x of data.sessions) if (x.type === 'Stretching' && sessionNo(x) && x.date <= day && (!hit || x.date >= hit.date)) hit = x;
  return hit;
}
const nextStretch = (data, day) => { const l = lastStretch(data, day); return l ? (sessionNo(l) === 1 ? 2 : 1) : 1; };
/* The session shown today: the one you tapped, else the one already logged today, else the one after your last one. */
function stretchSel(data, day) {
  const saved = Number(store('stretch-sel:' + day));
  if (saved === 1 || saved === 2) return saved;
  const mine = data.sessions.filter(x => x.type === 'Stretching' && x.date === day && sessionNo(x));
  return mine.length ? sessionNo(mine[mine.length - 1]) : nextStretch(data, addDays(day, -1));
}
function partsFor(data, key, day) {
  const w = data.workouts && data.workouts[key];
  if (!w || !TRAIN.includes(key)) return null;
  const rows = (data.parts || []).filter(p => p.session === key && p.date <= day && diffDays(day, p.date) < 7);
  const ids = new Set(rows.map(p => p.exercise));
  const need = liveEx(w).filter(e => !e.optional); // optional exercises can be ticked but are never required
  const done = need.filter(e => ids.has(e.id));
  return { total: need.length, done: done.length, left: need.filter(e => !ids.has(e.id)), rows };
}

/* When the last required exercise of a workout is done, the workout is logged as a session for that day, so there is
   nothing left to log by hand. These sessions carry auto: true, which lets Undo take them back. */
function autoSessionOp(data, key, day, title) {
  const picked = liveEx(data.workouts[key]).filter(x => x.variants).map(x => chosenVariant(key, x).name);
  return { id: opId(), op: 'addSession', at: localISO(), session: {
    date: day, type: key, title: title || (picked.length === 1 ? picked[0] : key), readiness: getReadiness(day), details: '', auto: true } };
}
/* Stretching has no weekly ticks: a session is done when every stretch of it is finished today (optional ones never
   wait). Undoing one takes an automatic session back. Only the session on screen is looked at, so a finished Session 1
   is not undone by ticking in Session 2. */
function autoDayOps(key, data = state.data) {
  const { today } = state, stretch = key === 'Stretching', sel = stretch ? stretchSel(data, today) : null;
  const need = liveEx(data.workouts[key]).filter(x => !x.optional && (!stretch || inSession(x, sel))).map(x => withCycle(key, x));
  const all = need.length > 0 && need.every(x => isFinished(today, x));
  const mine = data.sessions.filter(x => x.type === key && x.date === today && (!stretch || !sessionNo(x) || sessionNo(x) === sel));
  if (all && !mine.length) return [autoSessionOp(data, key, today, stretch ? `Session ${sel}` : undefined)];
  const auto = mine.find(x => x.auto);
  if (!all && auto) return [{ id: opId(), op: 'deleteSession', at: localISO(), target: auto.id }];
  return [];
}
function syncAuto(key, extra = []) {
  const ops = [...extra, ...autoDayOps(key)];
  if (!ops.length) return;
  const added = ops.some(o => o.op === 'addSession'), removed = ops.some(o => o.op === 'deleteSession');
  Log.submit(ops, added ? `All done. ${key} is logged as a session for today.` : removed ? `Undone. The automatic ${key} session is removed too.` : undefined);
}

function stateAt(data, day) {
  const out = {};
  for (const t of TYPES) {
    const mine = data.sessions.filter(x => x.type === t && x.date <= day);
    const last = mine.length ? mine.map(x => x.date).sort().pop() : null;
    out[t] = {
      type: t, last,
      count7: mine.filter(x => diffDays(day, x.date) < 7).length,
      target: data.targets[t],
      since: last == null ? null : diffDays(day, last),
      parts: partsFor(data, t, day),
    };
  }
  return out;
}

function statusFor(t, st, day) {
  const x = st[t];
  if (x.count7 >= x.target) return { kind: 'done' };
  if (x.parts && x.parts.total && x.parts.done === x.parts.total) return { kind: 'done', byParts: true };
  if (HEAVY.includes(t)) {
    const other = st[t === 'Finger' ? 'Board' : 'Finger'];
    if (other.last && diffDays(day, other.last) < 2) return { kind: 'wait', until: addDays(other.last, 2), after: other.type };
  }
  return { kind: 'go' };
}

const groupsOf = data => (data.groups && data.groups.length ? data.groups : TRAIN.map(t => [t]));
function groupInfo(members, st, status) {
  const live = members.filter(t => status[t].kind !== 'done');
  const waiting = live.filter(t => status[t].kind === 'wait');
  const since = Math.max(...members.map(t => st[t].since ?? 1e9));
  if (waiting.length) return { members, live, kind: 'wait', until: waiting.map(t => status[t].until).sort().pop(), open: [], since };
  return { members, live, kind: live.length ? 'go' : 'done', open: live, since };
}

function recommend(data, today, readiness) {
  const todays = data.sessions.filter(x => x.date === today);
  const trainedToday = todays.some(x => x.type !== 'Stretching');
  const day = trainedToday ? addDays(today, 1) : today;
  const st = stateAt(data, day);
  const status = Object.fromEntries(TRAIN.map(t => [t, statusFor(t, st, day)]));
  const groups = groupsOf(data).map(m => groupInfo(m, st, status));
  const open = groups.filter(g => g.kind === 'go');
  const weak = open.find(g => g.open.includes('Weakness'));
  const yest = addDays(day, -1);
  const heavyYest = HEAVY.find(t => data.sessions.some(x => x.date === yest && x.type === t));
  const light = !trainedToday && readiness != null && readiness <= 2;
  let picks = [];
  const why = [];

  if (light) {
    picks = weak ? weak.open : (st.Stretching.count7 < st.Stretching.target ? ['Stretching'] : []);
    why.push(`You rated today ${readiness} out of 5, so keep it light.`);
  } else if (heavyYest && weak) {
    picks = weak.open;
    why.push(`Light day after ${heavyYest} on ${fmt(yest)}.`);
  } else if (open.length) {
    const best = [...open].sort((a, b) => ((b.since - a.since) || (groups.indexOf(a) - groups.indexOf(b))))[0];
    picks = best.open;
    const logged = picks.filter(t => st[t].last != null);
    if (!logged.length) why.push(`You haven't logged ${picks.join(' or ')} yet.`);
    else {
      const lead = logged.sort((a, b) => st[b].since - st[a].since)[0];
      why.push(`${lead} was last logged ${fmt(st[lead].last)}, ${sinceText(diffDays(day, st[lead].last))}.`);
    }
  }
  for (const t of picks) {
    const p = st[t].parts;
    if (p && p.done && p.done < p.total) why.push(`${t}: ${p.done} of ${p.total} parts already done. Left: ${p.left.map(e => shortName(e.name).toLowerCase()).join(', ')}.`);
  }
  if (!picks.length) why.unshift(light ? '' : 'Every session is done for the week or waiting on a gap.');
  for (const g of groups) {
    if (g.kind === 'wait' && !g.members.some(t => picks.includes(t))) {
      why.push(`${g.live.join(' and ')} ${g.live.length > 1 ? 'are' : 'is'} free again on ${fmt(g.until)}.`);
    }
  }

  return {
    title: picks.length ? picks.join(' and ') : 'Rest or stretch',
    picks,
    ring: picks.length ? 'go' : 'rest',
    kicker: trainedToday ? `Tomorrow, ${fmt(day)}` : `Today, ${fmt(day)}`,
    trainedToday,
    why: why.filter(Boolean).join(' '),
    logged: [...new Set(todays.map(x => x.type))],
  };
}

/* ---------- Cycle: weeks, phases, goals ---------- */
const trainWeeks = c => c.weeks.filter(w => w.phase !== 'Benchmarks').length;
const weekLabel = (c, w) => (w.phase === 'Benchmarks' ? 'Benchmark week' : `Week ${w.n} of ${trainWeeks(c)}`);
/* The calendar, week by week. Each slot is one real Monday-to-Sunday week and says which plan week it runs.
   `c.repeats` lists the Mondays that run the previous plan week again, so everything after them moves back seven days. */
function cycleSlots(c) {
  const reps = new Set(c.repeats || []), total = c.weeks.length, slots = [];
  let plan = 0;
  for (let k = 0; plan < total || reps.has(addDays(c.start, k * 7)); k++) {
    const from = addDays(c.start, k * 7), repeat = reps.has(from) && k > 0 && slots.length > 0;
    const idx = repeat ? slots[slots.length - 1].plan : plan++;
    slots.push({ k, from, to: addDays(from, 6), plan: idx, repeat });
    if (k > 200) break;
  }
  return slots;
}
/* the days a plan week covers: from its first real week to the end of its last one (longer than seven days when repeated) */
function weekSpan(c, idx) {
  const mine = cycleSlots(c).filter(x => x.plan === idx);
  return mine.length ? { from: mine[0].from, to: mine[mine.length - 1].to, runs: mine.length } : { from: addDays(c.start, idx * 7), to: addDays(c.start, idx * 7 + 6), runs: 1 };
}
const clamp01 = v => Math.max(0, Math.min(1, v));
const restText = s => (s % 60 === 0 ? `${s / 60} min` : `${s} s`);

/* Where today falls in the cycle. data.cycle.start is a Monday; each week is seven days. */
function cycleInfo(data, day) {
  const c = data.cycle;
  if (!c || !c.start || !c.weeks || !c.weeks.length) return null;
  const off = diffDays(day, c.start), slots = cycleSlots(c);
  if (off < 0) return { c, kind: 'before', days: -off, idx: 0, week: c.weeks[0], slots };
  const k = Math.floor(off / 7);
  if (k >= slots.length) return { c, kind: 'after', idx: c.weeks.length - 1, week: c.weeks[c.weeks.length - 1], end: slots[slots.length - 1].to, slots };
  const sl = slots[k];
  return { c, kind: 'active', idx: sl.plan, week: c.weeks[sl.plan], dayNo: (off % 7) + 1, repeat: sl.repeat, cal: k, slot: sl, slots };
}

/* This week's numbers for an exercise: the cycle week can set sets, reps, load and hold, and a deload week
   (scale) cuts the sets of everything else. The edit button still changes the usual numbers (_base). */
const CYCLE_FIELDS = ['sets', 'reps', 'load', 'hold'];
function withCycle(key, e) {
  const info = cycleInfo(state.data, state.today);
  if (!info || info.kind !== 'active' || !(TRAIN.includes(key) || key === 'Stretching')) return e;
  const w = info.week, rx = (w.rx && w.rx[e.id]) || null, scale = w.scale == null ? 1 : w.scale;
  const patch = {};
  if (rx) for (const k of CYCLE_FIELDS) if (rx[k] !== undefined) patch[k] = rx[k];
  let note = rx && rx.note ? fillTokens(state.data, rx.note, rx.pct) : '';
  if (scale !== 1 && patch.sets === undefined && e.sets) {
    patch.sets = Math.max(1, Math.ceil(e.sets * scale));
    if (!note) note = `Deload week: ${patch.sets} ${patch.sets === 1 ? 'set' : 'sets'} instead of ${e.sets}. Keep it easy.`;
  }
  if (!Object.keys(patch).length && !note) return e;
  return { ...e, ...patch, cycleNote: note, cycleWeek: w.n, _base: e };
}

/* Finger targets are a percentage of the highest of your last three 20mm tests (one bad day cannot drag them down). */
function refPeak(data) {
  const rows = tests20(data).slice(-3);
  if (!rows.length) return null;
  return { left: Math.max(...rows.map(r => r.left)), right: Math.max(...rows.map(r => r.right)), from: rows[rows.length - 1] };
}
/* notes can use {pct} {left} {right} {leftHelp} {rightHelp} {peakLeft} {peakRight}, worked out from the peaks */
function fillTokens(data, text, pct) {
  const p = refPeak(data);
  if (!p || pct == null) return text;
  const bw = data.athlete.bodyweight;
  const help = v => { const g = bw - v; return g >= 0 ? `${kg(g)} kg of help` : `${kg(-g)} kg of added weight`; };
  const vals = { pct: numText(pct), left: kg(p.left * pct / 100), right: kg(p.right * pct / 100),
    leftHelp: help(p.left * pct / 100), rightHelp: help(p.right * pct / 100), peakLeft: kg(p.left), peakRight: kg(p.right) };
  return text.replace(/\{(\w+)\}/g, (m, k) => (k in vals ? vals[k] : m));
}
/* "6 hangs, 3 per hand": logged one hand at a time (`hands`), every saved hang is one set, so the sets are the total of both hands.
   An exercise without `hands` (pinch lifts) keeps "5 × 5 per hand": each of its sets does both hands. */
const perHandDose = (sets, reps, unit) => sets && /^\d+ per hand$/.test(String(reps || '').trim()) ? `${unitText(sets, unit || 'set')}, ${String(reps).trim()}` : null;
/* the week's finger prescription, read from the f-rep and f-oah entries of the cycle week */
function fingerLines(data, w) {
  const rep = w.rx && w.rx['f-rep'], oah = w.rx && w.rx['f-oah'], p = refPeak(data);
  const lines = [];
  if (rep) {
    lines.push({ main: `At home, Tindeq repeaters: ${rep.sets} sets of ${rep.reps} at ${numText(rep.pct)}% of your peak`,
      sub: p ? `One hand at a time: left ${kg(p.left * rep.pct / 100)} kg, then right ${kg(p.right * rep.pct / 100)} kg. ${restOf(rep)}` : '' });
  }
  if (oah) lines.push({ main: `At the gym, one-arm hangs on the pulley: ${perHandDose(oah.sets, oah.reps, 'hang') || oah.reps}, ${numText(oah.pct)}% of your peak`, sub: p ? fillTokens(data, 'Take off {leftHelp} on the left and {rightHelp} on the right.', oah.pct) : '' });
  const drag = lines.length && data.workouts && data.workouts.Finger && data.workouts.Finger.exercises.find(e => e.id === 'w-drag');
  if (drag) {
    const sc = w.scale == null ? 1 : w.scale, sets = sc !== 1 ? Math.max(1, Math.ceil(drag.sets * sc)) : drag.sets;
    lines.push({ main: `At the gym, open hand drag (optional): ${unitText(sets, drag.unit)} of ${drag.reps}`, sub: 'Add it before the max pull when your fingers feel fresh. It is not part of the home session.' });
  }
  return { lines, from: p && p.from, p, note: w.fingerNote };
}
const restOf = r => { const m = /(\d+) s between sets/.exec(r.note || ''); return m ? `${m[1]} s between sets.` : ''; };

/* progress towards each goal, worked out from what is already logged */
const inCycle = (c, date) => date >= c.start;
const bestOf = (xs, f) => xs.reduce((a, x) => (a == null || f(x) > f(a) ? x : a), null);
const benchEntries = (data, id) => (data.benchLog || []).filter(x => x.bench === id).sort((a, b) => a.date.localeCompare(b.date));

function bar({ label, cls, base, now, target, text, baseText, targetText }) {
  const frac = target === base ? 0 : clamp01(((now == null ? base : now) - base) / (target - base));
  return { label, cls, frac, text, baseText, targetText, reached: now != null && now >= target };
}
const GOAL_METRICS = {
  peak(data, c, g) {
    const rows = tests20(data).filter(x => inCycle(c, x.date));
    return [['Right hand', 's1', 'right'], ['Left hand', 's2', 'left']].map(([label, cls, k]) => {
      const best = rows.length ? Math.max(...rows.map(x => x[k])) : null;
      return bar({ label, cls, base: g.baseline[k], now: best, target: g.target[k],
        text: best == null ? 'No test this cycle yet' : `${kg(best)} kg best this cycle`, baseText: `Start ${kg(g.baseline[k])} kg`, targetText: `Target ${kg(g.target[k])} kg` });
    });
  },
  pullup(data, c, g) {
    const sets = (data.setLog || []).filter(x => x.exercise === 'p-pullups' && x.load != null && x.reps >= g.target.reps && inCycle(c, x.date));
    const top = bestOf(sets, x => x.load);
    return [bar({ label: `Weighted pullup, ${g.target.reps}+ reps`, cls: 'ink', base: g.baseline.load, now: top ? top.load : null, target: g.target.load,
      text: top ? `${numText(top.load)} kg × ${top.reps} best this cycle` : 'No set of 3 or more this cycle yet',
      baseText: `Start ${g.baseline.load} kg × ${g.baseline.reps}`, targetText: `Target ${g.target.load} kg × ${g.target.reps}` })];
  },
  pinch(data, c, g) {
    const rows = data.strength.filter(x => x.type === 'Pinch block' && inCycle(c, x.date)).sort((a, b) => a.date.localeCompare(b.date));
    if (!rows.length) return [{ note: 'No pinch block right now. The first test after it is back is the baseline, and the target is ' + g.targetPct + '% above it.' }];
    return [['Right hand', 's1', 'right'], ['Left hand', 's2', 'left']].map(([label, cls, k]) => {
      const base = rows[0][k], target = base * (1 + g.targetPct / 100), best = Math.max(...rows.map(x => x[k]));
      return bar({ label, cls, base, now: best, target, text: `${kg(best)} kg best this cycle`,
        baseText: `Start ${kg(base)} kg (${shortDate(toUTC(rows[0].date), true)})`, targetText: `Target ${kg(target)} kg` });
    });
  },
  list(data, c, g) {
    const l = data.lists.find(x => x.id === g.list);
    const total = l ? l.climbs.length : g.target.sent, sent = l ? l.climbs.filter(x => x.sent).length : 0;
    const cp = g.checkpoint;
    return [bar({ label: l ? l.name : 'List', cls: 'ink', base: g.baseline.sent, now: sent, target: Math.min(g.target.sent, total || g.target.sent),
      text: `${sent} of ${total} sent`, baseText: `Start ${g.baseline.sent} of ${total}`,
      targetText: cp ? `Checkpoint ${cp.sent} by the end of week ${cp.week}, then ${g.target.sent}` : `Target ${g.target.sent}` })];
  },
  bench(data, c, g) {
    const got = g.bench.flatMap(id => benchEntries(data, id)).filter(x => inCycle(c, x.date));
    const last = got[got.length - 1];
    return [bar({ label: 'Sent', cls: 'ink', base: 0, now: got.length ? 1 : 0, target: 1,
      text: last ? `Sent ${last.note} on ${shortDate(toUTC(last.date), true)}` : 'Not sent yet', baseText: '', targetText: 'Target 1 send' })];
  },
};

function benchLines(data, c, g, today) {
  const out = [];
  for (const id of g.bench || []) {
    const b = (c.benchmarks || []).find(x => x.id === id);
    if (!b) continue;
    const got = benchEntries(data, id);
    const first = got[0], last = got[got.length - 1];
    const num = x => (b.unit === 's' ? `${numText(x.value)} s` : x.note);
    const text = !got.length ? 'No result logged yet'
      : got.length === 1 ? `First result: ${num(first)} on ${shortDate(toUTC(first.date), true)}`
      : `${num(first)} → ${num(last)} (${shortDate(toUTC(first.date))} to ${shortDate(toUTC(last.date), true)})`;
    out.push(h('div', { class: 'bench' },
      h('div', { class: 'bench-t' }, h('b', {}, b.name), h('span', {}, text)),
      h('button', { type: 'button', class: 'btn quiet', 'aria-label': `Log a result for ${b.name}`, onclick: () => Log.benchSheet({ bench: b, today }) }, 'Log result')));
  }
  return out;
}

/* ---------- shared pieces ---------- */
function ringIcon(kind, size) {
  const color = kind === 'go' ? 'var(--good)' : kind === 'wait' ? 'var(--warn)' : 'var(--muted)';
  const c = s('svg', { viewBox: '0 0 48 48', width: size, height: size, 'aria-hidden': 'true' },
    s('circle', { cx: 24, cy: 24, r: 19, fill: 'none', stroke: color, 'stroke-width': 5 }));
  if (kind === 'go') c.append(s('circle', { cx: 24, cy: 24, r: 7, fill: color }));
  if (kind === 'wait') c.append(s('path', { d: 'M24 12.5v11.5l7.5 4.5', fill: 'none', stroke: color, 'stroke-width': 4.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  if (kind === 'done') c.append(s('path', { d: 'M15.5 24.5l6 6 11-12.5', fill: 'none', stroke: 'var(--ink-2)', 'stroke-width': 4.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  return c;
}

function section(title, sub, ...kids) {
  return h('section', { class: 'section' }, h('h2', {}, title), sub ? h('p', { class: 'sub' }, sub) : null, ...kids);
}

/* ---------- Today ---------- */
function getReadiness(today) {
  const v = store('readiness:' + today);
  const n = v == null ? null : Number(v);
  return n >= 1 && n <= 5 ? n : null;
}

function cycleCard(data, today) {
  const info = cycleInfo(data, today);
  if (!info) return null;
  const { c } = info;
  const head = info.kind === 'before' ? `Starts ${fmt(c.start)}` : info.kind === 'after' ? 'Cycle finished' : `${weekLabel(c, info.week)}${info.repeat ? ' again' : ''}, ${info.week.phase}`;
  const line = info.kind === 'before' ? `In ${plural(info.days, 'day', 'days')}. Week 1: ${c.weeks[0].title}.`
    : info.kind === 'after' ? 'Check the goals and plan the next cycle.' : `${info.week.title}. ${info.week.aim}`;
  const open = () => go('cycle', true);
  const strip = h('div', { class: 'cy-mini', 'aria-hidden': 'true' }, c.weeks.map((w, i) => h('i', {
    class: `${info.kind === 'active' ? (i < info.idx ? 'past' : i === info.idx ? 'now' : '') : info.kind === 'after' ? 'past' : ''} ${w.phase.toLowerCase()}` })));
  return h('div', { class: 'card cy-card tap', role: 'button', tabindex: '0', 'aria-label': `${c.name}. ${head}. ${line} Open the cycle`, onclick: open,
    onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } } },
    h('p', { class: 'kicker' }, `${c.name}: ${c.focus}`),
    h('h3', {}, head),
    h('p', { class: 'sub' }, line),
    strip);
}

/* The first day a greyed-out session is available again, if nothing else is logged. */
function nextFree(data, t, today) {
  for (let i = 1; i <= 14; i++) {
    const day = addDays(today, i), st = stateAt(data, day);
    const k = t === 'Stretching' ? (st.Stretching.count7 < st.Stretching.target ? 'go' : 'done') : statusFor(t, st, day).kind;
    if (k === 'go') return day;
  }
  return null;
}
const fingerDose = (data, day) => {
  const ci = cycleInfo(data, day), f = ci && ci.kind === 'active' && ci.week.rx && ci.week.rx['f-rep'];
  return f ? `${f.sets} × ${parseInt(f.reps, 10)} repeaters at ${numText(f.pct)}% of peak` : null;
};
/* What the app would suggest on the days after the card at the top, if each suggestion is followed. The first row is always
   the next day, even when it is a rest day; after that only days with a session are listed. */
function outlook(data, today, rec) {
  const start = rec.trainedToday ? addDays(today, 1) : today;
  const sim = { ...data, sessions: [...data.sessions] };
  const rows = [];
  for (let i = 0; i <= 10 && rows.length < 4; i++) {
    const day = addDays(start, i);
    const fresh = recommend(sim, day, null), tired = recommend(sim, day, 1);
    if (i > 0 && (fresh.picks.length || !rows.length)) rows.push({ day, fresh, tired });
    for (const t of (i === 0 ? rec.picks : fresh.picks)) sim.sessions.push({ date: day, type: t, title: t, readiness: null, details: '', id: `sim-${day}-${t}` });
  }
  return rows;
}
function comingUp(data, today, rec) {
  const rows = outlook(data, today, rec);
  if (!rows.length) return null;
  const tomorrow = addDays(today, 1);
  const list = h('ul', { class: 'queue ahead' });
  for (const r of rows) {
    const picks = r.fresh.picks, bits = [];
    if (r.day === tomorrow) bits.push(`${fmt(r.day)}.`);
    if (picks.length) {
      bits.push(r.fresh.why);
      if (picks.includes('Finger')) { const d = fingerDose(data, r.day); if (d) bits.push(`That week: ${d}.`); }
      const alt = r.tired.picks.filter(t => !picks.includes(t));
      if (alt.length) bits.push(`Feeling rough? ${alt.join(' or ')} instead.`);
    } else {
      const next = rows.find(x => x.fresh.picks.length);
      bits.push(next ? `Nothing is free yet. ${next.fresh.title} ${next.fresh.picks.length > 1 ? 'are' : 'is'} free on ${fmt(next.day)}.` : 'Nothing else is free in the next 10 days.');
    }
    list.append(h('li', {},
      h('span', { class: 'ico' }, ringIcon(picks.length ? 'go' : 'rest', 26)),
      h('span', { class: 'name' }, picks.length ? r.fresh.title : 'Rest or stretch'),
      h('span', { class: `state ${picks.length ? 'go' : 'wait'}` }, r.day === tomorrow ? 'Tomorrow' : fmt(r.day)),
      h('span', { class: 'since' }, bits.join(' '))));
  }
  return section('Coming up', 'What the app suggests on the next days if you follow each suggestion. It updates as you log things.', list);
}

function renderToday() {
  const { data, today } = state;
  const readiness = getReadiness(today);
  const rec = recommend(data, today, readiness);
  const root = h('div');

  root.append(h('section', { class: 'hero' },
    h('p', { class: 'kicker' }, rec.kicker),
    h('h1', { class: rec.title.length > 9 ? 'hero-title long' : 'hero-title' }, ringIcon(rec.ring, 46), rec.title),
    h('p', { class: 'hero-why' }, rec.why),
    rec.logged.length ? h('p', { class: 'hero-logged' }, `Logged today: ${rec.logged.join(', ')}.`) : null));

  if (!rec.trainedToday) {
    const group = h('div', { class: 'scale', role: 'radiogroup', 'aria-label': 'Readiness today, 1 to 5' });
    for (let i = 1; i <= 5; i++) {
      group.append(h('button', {
        type: 'button', role: 'radio', 'aria-checked': readiness === i ? 'true' : 'false', 'aria-label': `${i} out of 5`,
        onclick: () => { store('readiness:' + today, readiness === i ? '' : String(i)); mount(); },
      }, String(i)));
    }
    root.append(h('div', { class: 'ask' },
      h('p', { class: 'ask-label' }, 'How ready do you feel?'),
      h('p', { class: 'ask-hint' }, '1 is wrecked, 5 is fresh. A 1 or 2 makes today a light day.'),
      group));
  }
  const stTitle = `Session ${nextStretch(data, today)}`; // a stretching session is logged as Session 1 or 2, so the app can alternate them
  const sugg = rec.picks.length === 1 ? rec.picks : (rec.picks.length ? [] : ['Stretching']);
  root.append(h('button', { type: 'button', class: 'btn primary block cta', onclick: () => Log.sessionSheet({
    today, readiness, suggested: sugg, title: sugg.length === 1 && sugg[0] === 'Stretching' ? stTitle : '',
  }) }, 'Log a session'));
  const altBtn = (label, types) => h('button', { type: 'button', class: 'btn quiet', onclick: () => Log.sessionSheet({ today, readiness, suggested: types, title: types.length === 1 && types[0] === 'Stretching' ? stTitle : '' }) }, label);
  root.append(h('div', { class: 'alt-row' }, h('span', {}, 'Too tired for the full session? Log instead:'), altBtn('Normal climb', ['Climb']), altBtn('Stretching', ['Stretching'])));

  const cyc = cycleCard(data, today);
  if (cyc) root.append(cyc);

  // queue: grouped by day, so Finger and Pull sit together but stay separate tasks
  const st = stateAt(data, today);
  const stat = Object.fromEntries(TRAIN.map(t => [t, statusFor(t, st, today)]));
  const groups = groupsOf(data).map(m => groupInfo(m, st, stat));
  const rank = { go: 0, wait: 1, done: 2 };
  groups.sort((a, b) => rank[a.kind] - rank[b.kind] || (b.since - a.since));
  const rows = [];
  for (const g of groups) {
    for (const t of g.members) {
      const mates = g.members.filter(x => x !== t);
      rows.push({ t, st: st[t], mates, status: g.kind === 'wait' && stat[t].kind === 'go' ? { kind: 'wait', until: g.until } : stat[t] });
    }
  }
  rows.push({ t: 'Stretching', st: st.Stretching, mates: [], status: { kind: st.Stretching.count7 >= st.Stretching.target ? 'done' : 'go' } });
  const queue = h('ul', { class: 'queue' });
  const cinfo = cycleInfo(data, today);
  for (const r of rows) {
    const k = r.status.kind;
    const label = k === 'go' ? 'Go' : k === 'wait' ? `Wait until ${fmt(r.status.until)}` : 'Done this week';
    const filled = k === 'done' ? r.st.target : Math.min(r.st.count7, r.st.target);
    const p = r.st.parts;
    const bits = [r.st.since == null ? 'Not logged yet' : `Last done ${sinceText(r.st.since)}`];
    if (p && p.done) bits.push(k === 'done' && r.st.count7 < r.st.target ? 'every part ticked off' : `${p.done} of ${p.total} parts ticked off`);
    if (k === 'done') { const free = nextFree(data, r.t, today); if (free) bits.splice(1, 0, `Free again ${fmt(free)}`); }
    if (r.mates.length) bits.push(`Same day as ${r.mates.join(' and ')}`);
    if (r.t === 'Stretching') bits.push(`Next: Session ${nextStretch(data, today)}`);
    if (r.t === 'Finger' && cinfo && cinfo.kind === 'active') { const d = fingerDose(data, today); if (d) bits.push(`This week: ${d}`); }
    const hasW = data.workouts && data.workouts[r.t];
    const open = () => go('plan', true, r.t, 'today');
    queue.append(h('li', hasW ? { class: 'tap', role: 'button', tabindex: '0', 'aria-label': `${r.t}. Open the workout`, onclick: open,
      onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } } } : {},
      h('span', { class: 'ico' }, ringIcon(k, 26)),
      h('span', { class: 'name' }, r.t),
      h('span', { class: `state ${k}` }, label),
      h('span', { class: 'since' }, bits.join('. ')),
      h('span', { class: 'dots', 'aria-label': `${filled} of ${r.st.target} this week` }, '●'.repeat(filled) + '○'.repeat(r.st.target - filled))));
  }
  const shared = groupsOf(data).filter(g => g.length > 1).map(g => `${g.join(' and ')} share a day.`).join(' ');
  root.append(section('This week', `Finger and Board need two days between them. ${shared} A week is the last 7 days. Tap a session to open its workout. In Pull and Weakness you can tick off single exercises.`.replace('  ', ' '), queue));
  const ahead = comingUp(data, today, rec);
  if (ahead) root.append(ahead);

  // recent activity (sessions and single exercises), newest first
  const items = [
    ...data.sessions.filter(x => x.date <= today).map(x => ({ date: x.date, s: x })),
    ...(data.parts || []).filter(x => x.date <= today).map(x => ({ date: x.date, p: x })),
  ].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
  if (items.length) {
    const list = h('ul', { class: 'recent' });
    for (const it of items) {
      if (it.s) {
        const x = it.s;
        const extra = [x.title && x.title !== x.type ? x.title : null, x.readiness ? `readiness ${x.readiness}` : null].filter(Boolean).join(', ');
        list.append(h('li', {},
          h('span', { class: 'rt' }, `${x.type}, ${fmt(x.date)}`),
          extra ? h('span', { class: 'rm' }, extra) : null,
          x.id ? Log.confirmButton('Remove', 'Tap again to remove', () => Log.submit([{ id: opId(), op: 'deleteSession', at: localISO(), target: x.id }])) : null));
      } else {
        const x = it.p;
        list.append(h('li', {},
          h('span', { class: 'rt' }, `${x.session} exercise, ${fmt(x.date)}`),
          h('span', { class: 'rm' }, x.name + (x.detail ? `, ${x.detail}` : '')),
          Log.confirmButton('Remove', 'Tap again to remove', () => Log.submit([{ id: opId(), op: 'deletePart', at: localISO(), target: x.id }]))));
      }
    }
    root.append(section('Recent activity', 'Logged something by mistake? Remove it here.', list));
  }

  // figures
  const trainingDates = data.sessions.filter(x => x.type !== 'Stretching').map(x => x.date);
  const in7 = new Set(trainingDates.filter(d => diffDays(today, d) < 7 && diffDays(today, d) >= 0)).size;
  const in30 = new Set(trainingDates.filter(d => diffDays(today, d) < 30 && diffDays(today, d) >= 0)).size;
  const climbs = data.lists.flatMap(l => l.climbs);
  const sent = climbs.filter(c => c.sent).length;
  root.append(section('Training load', null, h('div', { class: 'figs' },
    h('div', { class: 'fig' }, h('b', {}, String(in7)), h('span', {}, plural(in7, 'training day', 'training days') + ' in the last 7 days')),
    h('div', { class: 'fig' }, h('b', {}, String(in30)), h('span', {}, plural(in30, 'training day', 'training days') + ' in the last 30 days')),
    h('div', { class: 'fig' }, h('b', {}, `${sent}/${climbs.length}`), h('span', {}, 'list climbs sent')))));

  root.append(section('Last 8 weeks', null, activityGrid(data, today)));
  return root;
}

function activityGrid(data, today) {
  const t = new Date(toUTC(today));
  const dow = (t.getUTCDay() + 6) % 7; // Monday = 0
  const start = addDays(today, -dow - 49);
  const CW = 34, RH = 26, LX = 16, TY = 20;
  const W = LX + 8 * CW, H = TY + 7 * RH;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', role: 'img',
    'aria-label': 'Calendar of the last 8 weeks. Filled circles are training days, rings are stretching or single exercises only.' });
  svg.style.maxWidth = '420px';
  svg.style.display = 'block';
  ['M', 'W', 'F'].forEach((d, i) => svg.append(s('text', { x: 0, y: TY + (i * 2) * RH + 8 + 4, fill: 'var(--muted)', 'font-size': 11, 'font-family': 'var(--font)' }, d)));
  let lastMonth = -1;
  for (let w = 0; w < 8; w++) {
    const wk = addDays(start, w * 7);
    const m = new Date(toUTC(wk)).getUTCMonth();
    if (m !== lastMonth) {
      svg.append(s('text', { x: LX + w * CW + 11, y: 10, 'text-anchor': 'middle', fill: 'var(--muted)', 'font-size': 11, 'font-family': 'var(--font)' }, MO[m]));
      lastMonth = m;
    }
    for (let d = 0; d < 7; d++) {
      const iso = addDays(start, w * 7 + d);
      if (iso > today) continue;
      const cx = LX + w * CW + 11, cy = TY + d * RH + 8;
      const ses = data.sessions.filter(x => x.date === iso);
      const train = ses.filter(x => x.type !== 'Stretching');
      const bits = (data.parts || []).filter(x => x.date === iso);
      let mark;
      if (train.length) mark = s('circle', { cx, cy, r: 8.5, fill: 'var(--ink)' });
      else if (ses.length || bits.length) mark = s('circle', { cx, cy, r: 7.5, fill: 'none', stroke: 'var(--ink)', 'stroke-width': 2 });
      else mark = s('circle', { cx, cy, r: 2.5, fill: 'var(--axis)' });
      mark.append(s('title', {}, `${fmt(iso)}: ${ses.length || bits.length ? [...new Set([...ses.map(x => x.type), ...bits.map(x => x.name)])].join(', ') : 'no session'}`));
      svg.append(mark);
      if (iso === today) svg.append(s('circle', { cx, cy, r: 12, fill: 'none', stroke: 'var(--s1)', 'stroke-width': 2 }));
    }
  }
  const key = (node, text) => h('span', {}, node, text);
  const swatch = (inner) => { const v = s('svg', { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': 'true' }, inner); v.style.verticalAlign = '-3px'; v.style.marginRight = '6px'; return v; };
  return h('div', {}, svg, h('div', { class: 'legend' },
    key(swatch(s('circle', { cx: 8, cy: 8, r: 6, fill: 'var(--ink)' })), 'Training'),
    key(swatch(s('circle', { cx: 8, cy: 8, r: 5.5, fill: 'none', stroke: 'var(--ink)', 'stroke-width': 2 })), 'Stretching or single exercises'),
    key(swatch(s('circle', { cx: 8, cy: 8, r: 6.5, fill: 'none', stroke: 'var(--s1)', 'stroke-width': 2 })), 'Today')));
}

/* ---------- Strength ---------- */
function tests20(data) {
  return data.strength.filter(x => x.type === '20mm half crimp').map(x => {
    const [hh, mm] = x.time ? x.time.split(':').map(Number) : [12, 0];
    return { ...x, t: toUTC(x.date) + (hh * 60 + mm) * 60000, gap: (x.right - x.left) / x.right * 100 };
  }).sort((a, b) => a.t - b.t);
}

function slope(rows, key) { // kg per month, least squares
  const n = rows.length;
  const xs = rows.map(r => r.t / (DAY * 30.4375)), ys = rows.map(r => r[key]);
  const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  return num / den;
}

function renderStrength() {
  const { data } = state;
  const bw = data.athlete.bodyweight;
  const rows = tests20(data);
  const last = rows[rows.length - 1];
  const root = h('div');
  root.append(stopwatchCard());
  root.append(h('section', { class: 'section' },
    h('h2', {}, '20mm half crimp'),
    h('p', { class: 'sub' }, `Latest test ${fmtLong(last.date)}. Goal: ${data.athlete.goal.toLowerCase()}, about ${bw} kg of pull.`),
    h('button', { type: 'button', class: 'btn block cta', onclick: () => Log.testSheet({ today: state.today }) }, 'Add a Tindeq test')));

  const hands = h('div', { class: 'hands' });
  for (const [side, cls, key] of [['Right hand', 's1', 'right'], ['Left hand', 's2', 'left']]) {
    const now = last[key];
    const best = rows.reduce((a, b) => (b[key] > a[key] ? b : a));
    const vsBest = (now / best[key] - 1) * 100;
    const toGo = bw - now;
    const meter = h('div', { class: 'meter', role: 'img', 'aria-label': `${side}: ${Math.round(now / bw * 100)}% of bodyweight, best ${Math.round(best[key] / bw * 100)}%` },
      h('div', { class: `fill ${cls}`, style: `width:${Math.min(100, now / bw * 100)}%` }),
      h('div', { class: 'best', style: `left:calc(${Math.min(100, best[key] / bw * 100)}% - 1px)` }));
    hands.append(h('div', { class: 'hand' },
      h('div', { class: 'who' }, h('i', { class: `key ${cls}` }), side),
      h('div', { class: 'big' }, kg(now), h('small', {}, 'kg')),
      h('div', { class: 'pct' }, `${Math.round(now / bw * 100)}% of bodyweight`),
      meter,
      h('dl', {},
        h('dd', {}, 'Best ', h('b', {}, `${kg(best[key])} kg`), `, ${fmtLong(best.date)}`),
        h('dd', {}, h('b', {}, `${vsBest >= 0 ? '+' : '−'}${Math.abs(vsBest).toFixed(1)}%`), ' vs best'),
        h('dd', {}, h('b', {}, `${kg(Math.max(0, toGo))} kg`), ' to bodyweight'))));
  }
  root.append(hands);
  root.append(h('p', { class: 'foot' }, 'The line on each bar marks that hand’s best test.'));

  // trend chart
  const chartBox = h('div', { class: 'chart', tabindex: '0', role: 'group', 'aria-label': 'Line chart of right and left hand max pull over time. A table version is available below.' });
  const tableWrap = h('div', { hidden: true });
  tableWrap.append(dataTable(rows));
  const toggle = h('button', { type: 'button', class: 'toggle', 'aria-pressed': 'false', onclick: () => {
    const on = tableWrap.hidden;
    tableWrap.hidden = !on; chartBox.hidden = on;
    toggle.setAttribute('aria-pressed', String(on));
    toggle.textContent = on ? 'Show chart' : 'Show table';
  } }, 'Show table');
  const sr = slope(rows, 'right'), sl = slope(rows, 'left');
  const sgn = v => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}`;
  root.append(h('div', { class: 'card' },
    h('h3', {}, 'Max pull over time'),
    h('p', { class: 'sub' }, 'Tindeq peak force, one point per test'),
    h('div', { class: 'legend-row' },
      h('span', {}, h('i', { class: 'key s1' }), 'Right hand'),
      h('span', {}, h('i', { class: 'key s2' }), 'Left hand')),
    chartBox, tableWrap, toggle,
    h('p', { class: 'foot' }, `A straight line through every test moves ${sgn(sr)} kg a month on the right and ${sgn(sl)} kg a month on the left. Single tests swing with how fresh you were, so judge direction over several.`)));
  mountLineChart(chartBox, rows, bw);

  // gap chart
  const gapBox = h('div', { class: 'chart', tabindex: '0', role: 'group', 'aria-label': 'Bar chart of how far the left hand is behind the right, per test.' });
  const now = last.gap;
  root.append(h('div', { class: 'card' },
    h('h3', {}, 'Left hand behind right'),
    h('p', { class: 'sub' }, `${now.toFixed(1)}% behind on the latest test. Lower is more even.`),
    gapBox));
  mountGapChart(gapBox, rows);

  // pinch
  const pinches = data.strength.filter(x => x.type === 'Pinch block').sort((a, b) => a.date.localeCompare(b.date));
  if (pinches.length) {
    const p = pinches[pinches.length - 1], prev = pinches[pinches.length - 2];
    const chg = (a, b) => { const v = (a / b - 1) * 100; return `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%`; };
    root.append(h('section', { class: 'section' },
      h('h2', {}, 'Pinch block'),
      h('p', { class: 'sub' }, prev
        ? `One-hand max, ${fmtLong(p.date)}. Since ${fmtLong(prev.date)}: ${chg(p.right, prev.right)} right, ${chg(p.left, prev.left)} left.`
        : `One-hand max, ${fmtLong(p.date)}. Retest to see the trend.`),
      h('div', { class: 'figs', style: 'grid-template-columns:1fr 1fr' },
        h('div', { class: 'fig' }, h('b', {}, `${kg(p.right)} kg`), h('span', {}, 'Right hand')),
        h('div', { class: 'fig' }, h('b', {}, `${kg(p.left)} kg`), h('span', {}, 'Left hand')))));
  }
  return root;
}

function dataTable(rows) {
  const t = h('table', { class: 'data' },
    h('caption', { class: 'sub', style: 'text-align:left;caption-side:top' }, 'Max pull, 20mm half crimp (kg)'),
    h('thead', {}, h('tr', {}, h('th', {}, 'Date'), h('th', { class: 'n' }, 'Right'), h('th', { class: 'n' }, 'Left'), h('th', {}, 'Note'))));
  const body = h('tbody');
  for (const r of [...rows].reverse()) {
    body.append(h('tr', {}, h('td', {}, fmtLong(r.date) + (r.time ? ` ${r.time}` : '')), h('td', { class: 'n' }, kg(r.right)), h('td', { class: 'n' }, kg(r.left)), h('td', {}, r.note || '')));
  }
  t.append(body);
  return t;
}

/* tooltip shared by both charts */
function makeTip(box) {
  const tip = h('div', { class: 'tip', hidden: true });
  box.append(tip);
  return {
    show(x, w, lines) {
      tip.replaceChildren(...lines);
      tip.hidden = false;
      const tw = tip.offsetWidth;
      let left = x + 14;
      if (left + tw > w) left = x - 14 - tw;
      tip.style.left = Math.max(0, left) + 'px';
    },
    hide() { tip.hidden = true; },
  };
}

function mountLineChart(box, rows, bw) {
  const H = 244, M = { t: 14, r: 82, b: 28, l: 34 };
  const vals = rows.flatMap(r => [r.right, r.left]).concat(bw);
  const y0 = Math.floor((Math.min(...vals) - 3) / 5) * 5, y1 = Math.ceil((Math.max(...vals) + 3) / 5) * 5;
  const tMin = rows[0].t, tMax = rows[rows.length - 1].t;
  let idx = null;
  const tip = makeTip(box);
  let svgEl = null;

  function draw() {
    const w = Math.max(260, Math.round(box.clientWidth));
    const pw = w - M.l - M.r, ph = H - M.t - M.b;
    const X = t => M.l + (t - tMin) / (tMax - tMin) * pw;
    const Y = v => M.t + (1 - (v - y0) / (y1 - y0)) * ph;
    const xs = rows.map(r => X(r.t));
    const svg = s('svg', { viewBox: `0 0 ${w} ${H}`, width: w, height: H, 'aria-hidden': 'true' });

    for (let v = Math.ceil(y0 / 10) * 10; v < y1; v += 10) {
      if (Math.abs(v - bw) < 2.5 || v <= y0) continue;
      svg.append(s('line', { class: 'grid', x1: M.l, x2: w - M.r, y1: Y(v), y2: Y(v) }));
      svg.append(s('text', { class: 'ax', x: M.l - 8, y: Y(v) + 4, 'text-anchor': 'end' }, v));
    }
    svg.append(s('line', { class: 'base', x1: M.l, x2: w - M.r, y1: Y(y0), y2: Y(y0) }));
    svg.append(s('text', { class: 'ax', x: M.l - 8, y: Y(y0) + 4, 'text-anchor': 'end' }, y0));
    svg.append(s('text', { class: 'ax', x: 0, y: 10 }, 'kg'));

    // x ticks on quarter or half-year starts
    const months = (tMax - tMin) / (DAY * 30.4375);
    const step = (pw * 3 / months) < 50 ? 6 : 3;
    const d0 = new Date(tMin);
    let cur = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), 1);
    for (let i = 0; i < 40; i++) {
      const d = new Date(cur);
      if (cur > tMax) break;
      if (cur >= tMin && d.getUTCMonth() % step === 0) {
        const x = X(cur);
        if (x > M.l + 8 && x < w - M.r - 6) {
          svg.append(s('line', { class: 'base', x1: x, x2: x, y1: Y(y0), y2: Y(y0) + 4 }));
          svg.append(s('text', { class: 'ax', x, y: H - 8, 'text-anchor': 'middle' }, `${MO[d.getUTCMonth()]} ’${String(d.getUTCFullYear()).slice(2)}`));
        }
      }
      cur = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    }

    // bodyweight reference
    svg.append(s('line', { class: 'goal', x1: M.l, x2: w - M.r, y1: Y(bw), y2: Y(bw) }));
    svg.append(s('text', { x: M.l + 2, y: Y(bw) - 6 }, `Bodyweight ${bw} kg`));

    const cross = s('line', { class: 'cross', y1: M.t, y2: Y(y0), x1: 0, x2: 0, style: 'display:none' });
    svg.append(cross);
    const dots = { right: [], left: [] };
    for (const [key, cls] of [['right', 's1'], ['left', 's2']]) {
      svg.append(s('path', { class: `line ${cls}`, d: rows.map((r, i) => `${i ? 'L' : 'M'}${xs[i].toFixed(1)} ${Y(r[key]).toFixed(1)}`).join('') }));
      rows.forEach((r, i) => {
        const c = s('circle', { class: `dot ${cls}`, cx: xs[i], cy: Y(r[key]), r: 5 });
        dots[key].push(c); svg.append(c);
      });
    }
    // end labels, kept apart if the hands converge
    const lastR = rows[rows.length - 1];
    let yR = Y(lastR.right), yL = Y(lastR.left);
    if (Math.abs(yR - yL) < 16) { const mid = (yR + yL) / 2, up = yR < yL ? -1 : 1; yR = mid + up * 8; yL = mid - up * 8; }
    svg.append(s('text', { class: 'lbl', x: w - M.r + 10, y: yR + 4 }, `Right ${kg(lastR.right)}`));
    svg.append(s('text', { class: 'lbl', x: w - M.r + 10, y: yL + 4 }, `Left ${kg(lastR.left)}`));

    const hit = s('rect', { x: M.l - 12, y: 0, width: pw + 24, height: H - M.b + 4, fill: 'transparent' });
    svg.append(hit);

    function setIdx(i) {
      idx = i;
      cross.setAttribute('x1', xs[i]); cross.setAttribute('x2', xs[i]); cross.style.display = '';
      for (const k of ['right', 'left']) dots[k].forEach((c, j) => c.setAttribute('r', j === i ? 6.5 : 5));
      const r = rows[i];
      const row = (cls, name, v) => h('div', { class: 'r' }, h('i', { class: `key ${cls}` }), h('b', {}, `${kg(v)} kg`), h('span', {}, `${name}, ${Math.round(v / bw * 100)}% of bodyweight`));
      tip.show(xs[i], w, [
        h('div', { class: 'd' }, fmtLong(r.date) + (r.time ? `, ${r.time}` : '')),
        row('s1', 'Right', r.right), row('s2', 'Left', r.left),
        r.note ? h('div', { class: 'n' }, r.note) : null]);
    }
    function clear() { idx = null; cross.style.display = 'none'; tip.hide(); for (const k of ['right', 'left']) dots[k].forEach(c => c.setAttribute('r', 5)); }
    const nearest = e => {
      const px = e.clientX - svg.getBoundingClientRect().left;
      let best = 0;
      xs.forEach((x, i) => { if (Math.abs(x - px) < Math.abs(xs[best] - px)) best = i; });
      return best;
    };
    hit.addEventListener('pointermove', e => setIdx(nearest(e)));
    hit.addEventListener('pointerdown', e => setIdx(nearest(e)));
    hit.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') clear(); });
    box.onkeydown = e => {
      if (e.key === 'ArrowLeft') { setIdx(Math.max(0, (idx ?? rows.length) - 1)); e.preventDefault(); }
      else if (e.key === 'ArrowRight') { setIdx(Math.min(rows.length - 1, (idx ?? -1) + 1)); e.preventDefault(); }
      else if (e.key === 'Escape') clear();
    };
    box.onblur = clear;
    if (svgEl) svgEl.remove();
    svgEl = svg;
    box.prepend(svg);
    if (idx != null) setIdx(Math.min(idx, rows.length - 1));
  }
  draw();
  new ResizeObserver(() => { if (box.clientWidth) draw(); }).observe(box);
}

function mountGapChart(box, rows) {
  const H = 170, M = { t: 14, r: 10, b: 28, l: 34 };
  const top = Math.max(10, Math.ceil(Math.max(...rows.map(r => r.gap)) / 10) * 10);
  const tip = makeTip(box);
  let svgEl = null;
  function draw() {
    const w = Math.max(260, Math.round(box.clientWidth));
    const pw = w - M.l - M.r, ph = H - M.t - M.b;
    const Y = v => M.t + (1 - v / top) * ph;
    const slot = pw / rows.length, bw = Math.min(24, slot * 0.62);
    const svg = s('svg', { viewBox: `0 0 ${w} ${H}`, width: w, height: H, 'aria-hidden': 'true' });
    for (let v = 10; v <= top; v += 10) {
      svg.append(s('line', { class: 'grid', x1: M.l, x2: w - M.r, y1: Y(v), y2: Y(v) }));
      svg.append(s('text', { class: 'ax', x: M.l - 8, y: Y(v) + 4, 'text-anchor': 'end' }, `${v}%`));
    }
    svg.append(s('text', { class: 'ax', x: M.l - 8, y: Y(0) + 4, 'text-anchor': 'end' }, '0%'));
    rows.forEach((r, i) => {
      const cx = M.l + slot * (i + 0.5), x = cx - bw / 2, y = Y(r.gap), r4 = Math.min(4, bw / 2);
      const hgt = Y(0) - y;
      const d = `M${x} ${Y(0)}V${y + r4}Q${x} ${y} ${x + r4} ${y}H${x + bw - r4}Q${x + bw} ${y} ${x + bw} ${y + r4}V${Y(0)}Z`;
      const last = i === rows.length - 1;
      const bar = s('path', { class: `bar${last ? ' now' : ''}`, d });
      svg.append(bar);
      const hitR = s('rect', { x: M.l + slot * i, y: M.t, width: slot, height: ph + 14, fill: 'transparent' });
      const on = () => {
        bar.classList.add('hot');
        tip.show(cx, w, [
          h('div', { class: 'd' }, fmtLong(r.date) + (r.time ? `, ${r.time}` : '')),
          h('div', { class: 'r' }, h('b', {}, `${r.gap.toFixed(1)}%`), h('span', {}, 'left behind right')),
          h('div', { class: 'r' }, h('span', {}, `Right ${kg(r.right)} kg, left ${kg(r.left)} kg`)),
          r.note ? h('div', { class: 'n' }, r.note) : null]);
      };
      const off = () => { bar.classList.remove('hot'); tip.hide(); };
      hitR.addEventListener('pointerenter', on);
      hitR.addEventListener('pointerdown', on);
      hitR.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') off(); });
      svg.append(hitR);
      if (last) svg.append(s('text', { class: 'lbl', x: cx, y: y - 6, 'text-anchor': 'middle' }, `${r.gap.toFixed(1)}%`));
    });
    svg.append(s('line', { class: 'base', x1: M.l, x2: w - M.r, y1: Y(0), y2: Y(0) }));
    const lab = (i, anchor) => {
      const r = rows[i], d = new Date(toUTC(r.date));
      svg.append(s('text', { class: 'ax', x: M.l + slot * (i + 0.5), y: H - 8, 'text-anchor': anchor }, `${MO[d.getUTCMonth()]} ’${String(d.getUTCFullYear()).slice(2)}`));
    };
    lab(0, 'start'); lab(rows.length - 1, 'end');
    if (svgEl) svgEl.remove();
    svgEl = svg;
    box.prepend(svg);
  }
  draw();
  new ResizeObserver(() => { if (box.clientWidth) draw(); }).observe(box);
}

/* ---------- Climbs ---------- */
function holdRow(climbs) {
  const n = climbs.length, step = 20, r = 6.5;
  const svg = s('svg', { viewBox: `0 0 ${n * step} 16`, width: n * step, height: 16, 'aria-hidden': 'true' });
  climbs.forEach((c, i) => {
    const cx = i * step + step / 2;
    svg.append(c.sent
      ? s('circle', { cx, cy: 8, r, fill: 'var(--good)' })
      : s('circle', { cx, cy: 8, r: r - 1, fill: 'none', stroke: 'var(--axis)', 'stroke-width': 2 }));
  });
  return svg;
}
function checkIcon(sent) {
  return sent
    ? s('svg', { viewBox: '0 0 18 18', 'aria-hidden': 'true' }, s('circle', { cx: 9, cy: 9, r: 8, fill: 'var(--good)' }), s('path', { d: 'M5 9.3l2.8 2.8L13 6.5', fill: 'none', stroke: '#fff', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }))
    : s('svg', { viewBox: '0 0 18 18', 'aria-hidden': 'true' }, s('circle', { cx: 9, cy: 9, r: 7, fill: 'none', stroke: 'var(--axis)', 'stroke-width': 2 }));
}

function renderClimbs() {
  const { data } = state;
  const all = data.lists.flatMap(l => l.climbs);
  const sends = all.filter(c => c.sent);
  const withTries = sends.filter(c => c.tries != null);
  const avg = withTries.length ? withTries.reduce((a, c) => a + c.tries, 0) / withTries.length : null;
  const flashes = withTries.filter(c => c.tries === 1).length;
  const root = h('div');
  root.append(section('Climb lists', 'Tap a list to see its climbs. Tap a climb to mark it sent or add your tries.'));

  const lists = h('div', { class: 'lists' });
  for (const l of data.lists) {
    const sentN = l.climbs.filter(c => c.sent).length, left = l.climbs.length - sentN;
    let next = '';
    if (!l.climbs.length) next = 'No climbs yet';
    else if (left === 0) next = 'All sent';
    else if (l.building) next = 'Still adding climbs, so no move up yet';
    else if (l.promote && left <= 1) next = 'One left: move up a list';
    const body = h('ul', { class: 'climbs' });
    for (const c of l.climbs) {
      const open = () => Log.climbSheet({ list: l, climb: c, today: state.today });
      body.append(h('li', {
        class: 'tap', role: 'button', tabindex: '0', 'aria-label': `${c.name}, ${c.grade}, ${c.sent ? 'sent' : 'not sent'}. Edit`,
        onclick: open, onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } },
      },
        checkIcon(c.sent),
        h('span', { class: 'cn' }, c.name),
        h('span', { class: 'cg' }, c.grade),
        (c.tries != null || c.note) ? h('span', { class: 'cm' }, [c.sent && c.tries != null ? plural(c.tries, 'try', 'tries') : null, c.note].filter(Boolean).join(', ')) : null));
    }
    body.append(h('li', { class: 'addrow' }, h('button', { type: 'button', class: 'btn quiet', onclick: () => Log.addClimbSheet({ list: l }) }, 'Add a climb')));
    lists.append(h('details', { class: 'list', open: l.id === 'tension-1' || null },
      h('summary', {},
        h('span', { class: 'nm' }, l.name),
        h('span', { class: 'ct' }, `${sentN}/${l.climbs.length} sent`),
        h('span', { class: 'holds' }, holdRow(l.climbs)),
        next ? h('span', { class: 'next' }, next) : null),
      body));
  }
  root.append(lists);

  root.append(section('Tries per send', 'Add the number of tries when you mark a climb sent.', h('div', { class: 'figs' },
    h('div', { class: 'fig' }, h('b', {}, `${sends.length}/${all.length}`), h('span', {}, 'climbs sent')),
    h('div', { class: 'fig' }, h('b', {}, avg == null ? 'none' : avg.toFixed(1)), h('span', {}, `tries per send, from ${plural(withTries.length, 'send', 'sends')} with tries logged`)),
    h('div', { class: 'fig' }, h('b', {}, String(flashes)), h('span', {}, (flashes === 1 ? 'flash' : 'flashes') + ' (sent first try)')))));
  return root;
}

/* ---------- Plan ---------- */
function renderPlan() {
  const { data } = state;
  if (state.sub && data.workouts && data.workouts[state.sub]) return renderWorkout(state.sub);
  const root = h('div');
  const plan = h('ul', { class: 'plan' });
  for (const p of data.plan) {
    const has = data.workouts && data.workouts[p.session];
    const open = () => go('plan', true, p.session);
    plan.append(h('li', has ? { class: 'tap', role: 'button', tabindex: '0', 'aria-label': `${p.session}. Open the workout`, onclick: open,
      onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } } } : {},
      h('h3', {}, p.session), h('p', {}, p.what), h('p', { class: 'meta' }, `${p.load}. ${p.spacing}.`),
      has ? h('p', { class: 'open' }, 'Open the workout') : null));
  }
  root.append(section('The plan', `Weekly targets: ${TYPES.map(t => `${t} ${data.targets[t]}`).join(', ')}.${data.planNote ? ' ' + data.planNote : ''}`, plan));

  const rules = h('ul', { class: 'rules' });
  for (const r of data.rules) rules.append(h('li', {}, h('b', {}, r.title + ': '), r.text));
  root.append(h('details', { class: 'fold' }, h('summary', {}, 'Rules'), rules));

  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (!standalone) root.append(h('p', { class: 'tip-install' }, h('b', {}, 'Add to your home screen. '), 'In Safari, tap Share, then Add to Home Screen. It opens full screen and keeps working when the gym has no signal.'));
  root.append(Log.settingsCard(() => mount()));
  root.append(h('p', { class: 'foot', style: 'margin-top:24px' }, `Data updated ${fmtLong(data.updated)}. Board screenshots: send them to Claude and they get added for you.`));
  return root;
}

/* ---------- Cycle tab ---------- */
let cycleSel = null; // week tapped in the strip, to look ahead or back; null means this week

function weekStrip(info, sel, onPick) {
  const { c } = info;
  const strip = h('div', { class: 'cy-strip', role: 'group', 'aria-label': 'Weeks of the cycle' });
  c.weeks.forEach((w, i) => {
    const span = weekSpan(c, i);
    const state_ = info.kind === 'active' ? (i < info.idx ? 'past' : i === info.idx ? 'now' : 'next') : (info.kind === 'after' ? 'past' : 'next');
    const again = span.runs > 1;
    const label = `${weekLabel(c, w)}, ${w.phase}, ${fmt(span.from)} to ${fmt(span.to)}${again ? ', repeated' : ''}${state_ === 'now' ? ', this week' : ''}`;
    strip.append(h('button', {
      type: 'button', class: `wk ${state_} ${w.phase.toLowerCase()}${again ? ' rep' : ''}`, 'aria-label': label, 'aria-pressed': String(i === sel),
      onclick: () => onPick(i),
    }, w.phase === 'Benchmarks' ? 'B' : String(w.n)));
  });
  return strip;
}

function goalCard(data, c, g, today) {
  const bars = GOAL_METRICS[g.metric] ? GOAL_METRICS[g.metric](data, c, g) : [];
  const card = h('div', { class: 'card goal' }, h('h3', {}, g.name));
  for (const b of bars) {
    if (b.note) { card.append(h('p', { class: 'sub gnote' }, b.note)); continue; }
    card.append(h('div', { class: 'gbar' },
      h('div', { class: 'row' }, h('span', {}, b.label), h('b', {}, b.reached ? 'Reached' : `${Math.round(b.frac * 100)}%`)),
      h('div', { class: 'meter', role: 'img', 'aria-label': `${b.label}: ${Math.round(b.frac * 100)}% of the way from the start to the target` },
        h('div', { class: `fill ${b.cls}`, style: `width:${Math.round(b.frac * 100)}%` })),
      h('p', { class: 'sub' }, b.text),
      h('p', { class: 'sub' }, [b.baseText, b.targetText].filter(Boolean).join('. '))));
  }
  card.append(...benchLines(data, c, g, today));
  if (g.stretch) card.append(h('p', { class: 'sub gnote' }, g.stretch));
  card.append(h('details', { class: 'why' }, h('summary', {}, 'Why this goal'), h('p', {}, g.why)));
  return card;
}

/* ---------- Baseline tests (cycle.benchmarks with group "baseline", results in data.benchLog) ---------- */
/* a result in words: "135% of bodyweight", "12 hangs", "14 cm" */
function baseText(b, x, data) {
  if (!x || x.value == null) return '';
  const v = x.value;
  if (b.unit === 'kg') {
    const bw = x.bw || data.athlete.bodyweight, pct = Math.round((bw + v) / bw * 100);
    return `${pct}% of bodyweight (${v < 0 ? `${numText(-v)} kg of help` : `+${numText(v)} kg`})`;
  }
  if (b.unit === 'reps') return `${numText(v)} ${v === 1 ? (b.noun || 'rep') : (b.noun || 'rep') + 's'}`;
  if (b.unit === 'cm') return `${numText(v)} cm`;
  return `${numText(v)} s`;
}
/* the change between two results, as a reader would say it */
function baseChange(b, first, last, data) {
  const unitless = b.unit === 'kg' ? 'point of bodyweight' : b.unit === 'cm' ? 'cm' : (b.noun || 'rep');
  const val = x => (b.unit === 'kg' ? Math.round(((x.bw || data.athlete.bodyweight) + x.value) / (x.bw || data.athlete.bodyweight) * 100) : x.value);
  const d = Math.round((val(last) - val(first)) * 10) / 10;
  if (d === 0) return 'No change since the first test';
  const better = b.better === 'down' ? d < 0 : d > 0;
  const n = Math.abs(d), w = b.unit === 'kg' ? (n === 1 ? unitless : 'points of bodyweight') : b.unit === 'cm' ? 'cm' : (n === 1 ? unitless : unitless + 's');
  return `${better ? 'Better' : 'Down'} by ${numText(n)} ${w} since the first test`;
}
function baselineSection(data, c, today) {
  const tests = (c.benchmarks || []).filter(b => b.group === 'baseline');
  if (!tests.length) return null;
  const done = tests.filter(b => benchEntries(data, b.id).length).length;
  const bi = c.weeks.findIndex(w => w.phase === 'Benchmarks');
  const span = bi >= 0 ? weekSpan(c, bi) : null;
  const retest = !span ? '' : today < span.from ? `Test again in the benchmark week, from ${fmt(span.from)}.` : today <= span.to ? 'Benchmark week: test again this week.' : 'The benchmark week has passed: test again now.';
  const sec = section('Baseline tests', null,
    h('p', { class: 'sub' }, c.baselineIntro || 'Test once now and again in the benchmark week.'),
    h('p', { class: 'sub bl-status' }, `${done} of ${tests.length} tested. ${retest}`.trim()));
  for (const b of tests) {
    const got = benchEntries(data, b.id).filter(x => x.value != null), first = got[0], last = got[got.length - 1];
    const meta = last ? baseText(b, last, data).replace(/ of bodyweight \(.*\)$/, '').replace(/ \(.*\)$/, '') : 'Not tested';
    const body = [h('p', { class: 'sub' }, b.how)];
    if (b.id === 'b-bl-rep') {
      const hang = benchEntries(data, 'b-bl-hang').filter(x => x.value != null).pop();
      if (hang) {
        const bw = hang.bw || data.athlete.bodyweight, total = bw + hang.value, load = total * 0.6, diff = load - bw;
        const k1 = v => numText(Math.round(v * 10) / 10);
        body.push(h('p', { class: 'bl-load' }, `Your load: 60% of ${k1(total)} kg is ${k1(load)} kg in total, which is ${diff >= 0 ? `${k1(diff)} kg added` : `${k1(-diff)} kg of help from the pulley or a band`}.`));
      } else body.push(h('p', { class: 'sub' }, 'Do the two-arm hang first: this test uses 60% of that result.'));
    }
    if (got.length) {
      body.push(h('p', { class: 'bl-res' }, got.length === 1
        ? `First result: ${baseText(b, first, data)}, ${shortDate(toUTC(first.date), true)}`
        : `${baseText(b, first, data)} → ${baseText(b, last, data)}. ${baseChange(b, first, last, data)}.`));
    }
    body.push(h('button', { type: 'button', class: 'btn quiet', 'aria-label': `Log a result for ${b.name}`, onclick: () => Log.benchSheet({ bench: b, today }) }, got.length ? 'Log a new result' : 'Log the first result'));
    sec.append(dropdown('base:' + b.id, b.name, meta, ...body));
  }
  return sec;
}

/* Run a plan week again. The week is saved as a Monday in data.cycle.repeats; cycleSlots shifts everything after it. */
function repeatSection(info, today) {
  const { c, slots } = info;
  const label = idx => weekLabel(c, c.weeks[idx]);
  const sec = h('section', { class: 'section repeat' }, h('h2', {}, 'Repeat a week'),
    h('p', { class: 'sub' }, 'Missed sessions or a busy week? Run a week again instead of skipping on. Every week after it, including the deload and the benchmark week, moves back seven days.'));
  const add = (week, msg) => Log.submit([{ id: opId(), op: 'addRepeat', at: localISO(), week }], msg);
  if (info.kind === 'active') {
    const cur = info.slot, prev = info.cal > 0 ? slots[info.cal - 1] : null, nextMon = addDays(cur.from, 7);
    const reps = new Set(c.repeats || []);
    const act = (text, note, on) => h('div', { class: 'rp-act' },
      h('button', { type: 'button', class: 'btn block', disabled: on ? null : 'disabled', onclick: on || (() => {}) }, text), h('p', { class: 'sub' }, note));
    sec.append(act('Repeat last week',
      cur.repeat ? 'This week is already a repeat.' : !prev ? 'There is no earlier week to repeat yet.'
        : `This week becomes ${label(prev.plan)} again. Use it when last week mostly did not happen.`,
      !cur.repeat && prev ? () => add(cur.from, `Done. This week is ${label(prev.plan)} again.`) : null));
    sec.append(act('Do this week again next week',
      reps.has(nextMon) ? 'Next week is already a repeat.' : `Next week runs ${label(cur.plan)} again, from ${fmt(nextMon)}.`,
      !reps.has(nextMon) ? () => add(nextMon, `Done. ${label(cur.plan)} runs again from ${fmt(nextMon)}.`) : null));
  } else if (info.kind === 'before') sec.append(h('p', { class: 'sub' }, `You can repeat a week once the cycle starts on ${fmt(c.start)}.`));
  const made = slots.filter(x => x.repeat);
  if (made.length) {
    const list = h('ul', { class: 'rp-list' });
    for (const x of made) {
      const live = x.to >= today;
      list.append(h('li', {}, h('span', {}, `${fmt(x.from)} to ${fmt(x.to)}: ${label(x.plan)} again`),
        live ? Log.confirmButton('Undo', 'Tap again to undo', () => Log.submit([{ id: opId(), op: 'deleteRepeat', at: localISO(), week: x.from }])) : h('span', { class: 'muted' }, 'Done')));
    }
    const at = ph => { const i = c.weeks.findIndex(w => w.phase === ph); return i < 0 ? null : weekSpan(c, i).from; };
    const dl = at('Deload'), bm = at('Benchmarks');
    const moved = [dl ? `the deload to ${fmt(dl)}` : null, bm ? `the benchmark week to ${fmt(bm)}` : null].filter(Boolean).join(' and ');
    sec.append(list, h('p', { class: 'sub' }, `${moved ? `That moves ${moved}. ` : ''}The cycle now ends ${fmt(slots[slots.length - 1].to)}.`));
  }
  return sec;
}

function renderCycle() {
  const { data, today } = state;
  const info = cycleInfo(data, today);
  const root = h('div');
  if (!info) { root.append(section('Cycle', 'No training cycle is set up yet.')); return root; }
  const { c } = info;
  const sel = cycleSel != null && cycleSel >= 0 && cycleSel < c.weeks.length ? cycleSel : info.idx;
  const w = c.weeks[sel], span = weekSpan(c, sel);
  const here = info.kind === 'active' && sel === info.idx;

  const title = info.kind === 'before' ? `Starts ${fmt(c.start)}`
    : info.kind === 'after' ? 'Cycle finished' : weekLabel(c, info.week) + (info.repeat ? ' again' : '');
  const why = info.kind === 'before' ? `${plural(info.days, 'day', 'days')} to go. Week 1 is ${c.weeks[0].title.toLowerCase()}.`
    : info.kind === 'after' ? `The cycle ran to ${fmt(info.end)}. Check the goals below, then plan the next cycle.`
    : `${info.week.phase} week${info.repeat ? ', run a second time' : ''}, ${fmt(info.slot.from)} to ${fmt(info.slot.to)}.`;
  root.append(h('section', { class: 'hero' },
    h('p', { class: 'kicker' }, `${c.name}: ${c.focus}`),
    h('h1', { class: title.length > 12 ? 'hero-title long' : 'hero-title' }, title),
    h('p', { class: 'hero-why' }, why)));
  root.append(weekStrip(info, sel, i => { cycleSel = i === info.idx && info.kind === 'active' ? null : i; mount(); }));
  root.append(h('p', { class: 'legend wk-legend' }, 'Tap a week to look at it. Dashed is the deload, B is benchmark week.' + (c.weeks.some((x, i) => weekSpan(c, i).runs > 1) ? ' A dot marks a week you repeat.' : '')));

  // the selected week
  const sec = h('section', { class: 'section' },
    h('h2', {}, here ? `This week: ${w.title}` : `${weekLabel(c, w)}: ${w.title}`),
    here ? (info.repeat ? h('p', { class: 'sub' }, `You are running this week a second time. It first ran ${fmt(span.from)}.`) : null)
      : h('p', { class: 'sub' }, `${w.phase}, ${fmt(span.from)} to ${fmt(span.to)}${span.runs > 1 ? ` (run ${span.runs} times)` : ''}${info.kind === 'active' && sel < info.idx ? '. Already done.' : '.'}`));
  if (!here && info.kind === 'active') sec.append(h('button', { type: 'button', class: 'btn quiet cy-back', onclick: () => { cycleSel = null; mount(); } }, 'Back to this week'));
  sec.append(h('p', { class: 'cy-aim' }, w.aim), h('p', { class: 'sub' }, c.phases[w.phase] || ''));
  const sess = h('ul', { class: 'cy-sess' });
  const fl = fingerLines(data, w);
  if (fl.lines.length || fl.note) {
    const finger = data.workouts && data.workouts.Finger;
    const openF = () => go('plan', true, 'Finger', 'cycle');
    sess.append(h('li', finger ? { class: 'tap', role: 'button', tabindex: '0', 'aria-label': 'Finger: open the workout', onclick: openF,
        onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openF(); } } } : {},
      h('b', {}, 'Finger'),
      ...fl.lines.flatMap(x => [h('span', { class: 'cy-main' }, x.main), x.sub ? h('span', { class: 'cy-line' }, x.sub) : null]),
      fl.note ? h('span', { class: 'cy-line' }, fl.note) : null,
      fl.p ? h('span', { class: 'cy-line muted' }, `Worked out from the highest of your last three tests (left ${kg(fl.p.left)}, right ${kg(fl.p.right)} kg). A new max pull changes these.`) : null,
      finger ? h('span', { class: 'cy-line open' }, 'Open the workout') : null));
  }
  for (const key of ['Board', 'Pull', 'Weakness']) {
    const txt = w.sessions && w.sessions[key];
    if (!txt) continue;
    const open = data.workouts && data.workouts[key] && key !== 'Board';
    sess.append(h('li', open ? { class: 'tap', role: 'button', tabindex: '0', 'aria-label': `${key}: ${txt} Open the workout`,
      onclick: () => go('plan', true, key, 'cycle'),
      onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go('plan', true, key, 'cycle'); } } } : {},
      h('b', {}, key), h('span', { class: 'cy-main' }, txt), open ? h('span', { class: 'cy-line open' }, 'Open the workout') : null));
  }
  if (w.tests) for (const t of w.tests) sess.append(h('li', {}, h('span', { class: 'cy-main' }, t)));
  sec.append(sess);
  if (w.scale && w.scale !== 1) sec.append(h('p', { class: 'sub' }, 'Deload: the sets of every Pull and Weakness exercise are cut to about half unless this week sets its own number.'));
  root.append(sec);
  root.append(repeatSection(info, today));
  const base = baselineSection(data, c, today);
  if (base) root.append(base);

  // goals
  const goals = h('section', { class: 'section' }, h('h2', {}, 'Goals'),
    h('p', { class: 'sub' }, 'Worked out from the tests, sets and sends you log. Start is where you began on the cycle’s first day.'));
  for (const g of c.goals || []) goals.append(goalCard(data, c, g, today));
  root.append(goals);

  root.append(h('details', { class: 'fold' }, h('summary', {}, 'How the cycle works'),
    h('div', { class: 'cy-how' },
      h('p', {}, c.intro),
      h('p', {}, 'Finger loads are a percentage of your latest 20mm Tindeq peak. The percentages come from common practice, not from a trial, so treat them as a starting point and drop them if the hangs feel bad.'),
      h('p', {}, 'Weights in Pull and Weakness go up only if the last session was clean. If a number looks wrong, Edit this exercise changes the usual numbers, and the cycle week sets this week’s.'),
      h('p', {}, 'The one-arm pull-up itself is a longer goal than one cycle. The pull-up weight and lock-off hold are the steps toward it.'))));
  return root;
}

/* ---------- Workouts ---------- */
const fmtClock = sec => { const s = Math.max(0, Math.ceil(sec)); return `${Math.floor(s / 60)}:${pad(s % 60)}`; };
const unitText = (n, u) => `${n} ${u}${n === 1 ? '' : 's'}`;

const T = { end: 0, timeout: 0, bar: null, ac: null, wake: null, label: '' };
function releaseWake() { try { if (T.wake) T.wake.release(); } catch (e) { /* ignore */ } T.wake = null; }
function stopTimer() {
  clearTimeout(T.timeout); releaseWake();
  if (T.bar) { T.bar.remove(); T.bar = null; }
}
function beep() {
  try {
    const ac = T.ac; if (!ac) return;
    [0, 0.28, 0.56].forEach(t => {
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(ac.destination);
      g.gain.setValueAtTime(0.0001, ac.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.35, ac.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + t + 0.2);
      o.start(ac.currentTime + t); o.stop(ac.currentTime + t + 0.22);
    });
  } catch (e) { /* ignore */ }
}
function startTimer(label, seconds) {
  stopTimer();
  try {
    T.ac = T.ac || new (window.AudioContext || window.webkitAudioContext)();
    if (T.ac.state === 'suspended') T.ac.resume();
  } catch (e) { T.ac = null; }
  try { if (navigator.wakeLock) navigator.wakeLock.request('screen').then(l => { T.wake = l; }).catch(() => {}); } catch (e) { /* ignore */ }
  const clock = h('span', { class: 't-clock' }, fmtClock(seconds));
  const name = h('span', { class: 't-label' }, label);
  const live = h('span', { class: 'sr', role: 'status' });
  const more = h('button', { type: 'button', onclick: () => { T.end += 30000; tick(); } }, '+30 s');
  const stop = h('button', { type: 'button', onclick: stopTimer }, 'Stop');
  T.bar = h('div', { class: 'timer', role: 'timer', 'aria-label': 'Timer' }, h('div', { class: 't-text' }, name, clock), h('div', { class: 't-btns' }, more, stop), live);
  document.body.append(T.bar);
  T.end = Date.now() + seconds * 1000;
  function tick() {
    const left = (T.end - Date.now()) / 1000;
    if (left <= 0) {
      clock.textContent = '0:00'; name.textContent = 'Time is up'; live.textContent = 'Time is up';
      T.bar.classList.add('done'); stop.textContent = 'Done'; more.hidden = true;
      releaseWake(); beep();
      try { if (navigator.vibrate) navigator.vibrate([200, 100, 200]); } catch (e) { /* ignore */ }
      return;
    }
    clock.textContent = fmtClock(left);
    T.timeout = setTimeout(tick, 250);
  }
  clearTimeout(T.timeout);
  tick();
}

/* A stopwatch that counts up, for timing hangs and holds. Its state lives in the browser (`stopwatch`), not in the page:
   it keeps running when you change tab or the page redraws, and after a reload it is still right, because it stores when
   it started. `base` is the time already counted before the current run; `laps` are the totals at each Lap press. */
const SW_KEY = 'stopwatch';
const swRead = () => {
  try {
    const x = JSON.parse(store(SW_KEY) || 'null');
    if (x && typeof x === 'object') return { running: !!x.running, startedAt: Number(x.startedAt) || 0, base: Math.max(0, Number(x.base) || 0), laps: (Array.isArray(x.laps) ? x.laps.map(Number).filter(Number.isFinite) : []).slice(-50) };
  } catch (e) { /* ignore */ }
  return { running: false, startedAt: 0, base: 0, laps: [] };
};
const swElapsed = x => x.base + (x.running ? Math.max(0, Date.now() - x.startedAt) : 0);
const swText = ms => {
  const t = Math.floor(Math.max(0, ms) / 100), tenths = t % 10, sec = Math.floor(t / 10), m = Math.floor(sec / 60) % 60, hr = Math.floor(sec / 3600);
  return `${hr ? hr + ':' + pad(m) : m}:${pad(sec % 60)}.${tenths}`;
};
const SW = { wake: null };
function swWake(on) {
  try { if (SW.wake) SW.wake.release(); } catch (e) { /* ignore */ }
  SW.wake = null;
  try { if (on && navigator.wakeLock) navigator.wakeLock.request('screen').then(l => { SW.wake = l; }).catch(() => {}); } catch (e) { /* ignore */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && swRead().running) swWake(true); });
function stopwatchCard() {
  const read = h('div', { class: 'sw-read', role: 'timer', 'aria-label': 'Stopwatch' }, '0:00.0');
  const say = h('span', { class: 'sr', role: 'status' });
  const go = h('button', { type: 'button', class: 'btn primary' }, 'Start');
  const lap = h('button', { type: 'button', class: 'btn' }, 'Lap');
  const reset = h('button', { type: 'button', class: 'btn quiet' }, 'Reset');
  const list = h('ol', { class: 'sw-laps', 'aria-label': 'Laps' });
  const save = x => store(SW_KEY, x.base || x.running || x.laps.length ? JSON.stringify(x) : '');
  const draw = () => {
    const x = swRead(), ms = swElapsed(x);
    read.textContent = swText(ms);
    go.textContent = x.running ? 'Pause' : ms > 0 ? 'Resume' : 'Start';
    lap.disabled = !x.running; reset.disabled = x.running || (ms === 0 && !x.laps.length);
    const rows = [];
    for (let i = x.laps.length - 1; i >= Math.max(0, x.laps.length - 5); i--) {
      rows.push(h('li', {}, h('span', {}, `Lap ${i + 1}`), h('b', {}, swText(x.laps[i] - (i ? x.laps[i - 1] : 0))), h('span', { class: 'sw-tot' }, `at ${swText(x.laps[i])}`)));
    }
    list.replaceChildren(...rows);
  };
  let gen = 0;                                   // a newer run makes an older frame loop stop
  const loop = () => {
    const g = ++gen;
    const step = () => {
      if (g !== gen || !read.isConnected) return;  // redrawn, or left this tab
      const x = swRead();
      read.textContent = swText(swElapsed(x));
      if (x.running) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  go.addEventListener('click', () => {
    const x = swRead();
    if (x.running) { x.base = swElapsed(x); x.running = false; x.startedAt = 0; save(x); swWake(false); draw(); say.textContent = `Paused at ${swText(x.base)}`; }
    else { x.running = true; x.startedAt = Date.now(); save(x); swWake(true); draw(); loop(); }
  });
  lap.addEventListener('click', () => { const x = swRead(); if (!x.running) return; x.laps.push(swElapsed(x)); save(x); draw(); });
  reset.addEventListener('click', () => { const x = swRead(); if (x.running) return; save({ running: false, startedAt: 0, base: 0, laps: [] }); swWake(false); draw(); say.textContent = 'Stopwatch reset'; });
  draw();
  if (swRead().running) loop();
  return h('section', { class: 'section sw' }, h('h2', {}, 'Stopwatch'), read, h('div', { class: 'sw-btns' }, go, lap, reset), list, say);
}

/* Ticks for today only: they key on the date, so they start fresh each day. Stretching uses these. */
const setsKey = (day, id) => `done:${day}:${id}`;
const finKey = (day, id) => `fin:${day}:${id}`;
const setsDone = (day, e) => Math.min(Number(store(setsKey(day, e.id))) || 0, e.sets || 0);
const isFinished = (day, e) => (e.sets ? setsDone(day, e) >= e.sets : store(finKey(day, e.id)) === '1');

function finishControl(e, key) {
  const { today } = state;
  const set = on => {
    if (e.sets) store(setsKey(today, e.id), String(on ? e.sets : 0));
    else store(finKey(today, e.id), on ? '1' : '');
    syncAuto(key);
    mount();
  };
  if (isFinished(today, e)) {
    return h('div', { class: 'part done' },
      h('span', { class: 'part-label' }, ringIcon('done', 22), 'Done today'),
      h('button', { type: 'button', class: 'btn quiet', onclick: () => set(false) }, 'Undo'));
  }
  return h('div', { class: 'part' }, h('button', { type: 'button', class: 'btn', onclick: () => set(true) }, e.sets ? 'Mark all sets done' : 'Mark done'));
}

function partControl(key, e, detail) {
  const { data, today } = state;
  const hits = (data.parts || []).filter(p => p.session === key && p.exercise === e.id && p.date <= today && diffDays(today, p.date) < 7).sort((a, b) => b.date.localeCompare(a.date));
  if (hits.length) {
    return h('div', { class: 'part done' },
      h('span', { class: 'part-label' }, ringIcon('done', 22), `Ticked off ${fmt(hits[0].date)}`),
      h('button', { type: 'button', class: 'btn quiet', onclick: () => {
        const ops = hits.map(x => ({ id: opId(), op: 'deletePart', at: localISO(), target: x.id }));
        /* taking back a required tick means the week is no longer complete, so an automatic session goes too */
        const auto = e.optional ? null : data.sessions.filter(x => x.type === key && x.auto && x.date <= today && diffDays(today, x.date) < 7).sort((a, b) => b.date.localeCompare(a.date))[0];
        if (auto) ops.push({ id: opId(), op: 'deleteSession', at: localISO(), target: auto.id });
        Log.submit(ops, auto ? `Undone. The automatic ${key} session is removed too.` : undefined);
      } }, 'Undo'));
  }
  const tick = () => {
    const ops = [{ id: opId(), op: 'addPart', at: localISO(),
      part: { date: today, session: key, exercise: e.id, name: shortName(e.name), detail: detail() || undefined } }];
    /* the last required exercise logs the workout as a session for today, unless this week already has one */
    const pr = partsFor(data, key, today);
    const completes = pr && !e.optional && pr.total > 0 && pr.left.length === 1 && pr.left[0].id === e.id;
    if (completes && stateAt(data, today)[key].count7 < (data.targets[key] || 1)) ops.push(autoSessionOp(data, key, today));
    Log.submit(ops, ops.length > 1 ? `Ticked off. ${key} is logged as a session for today.` : undefined);
  };
  return h('div', { class: 'part' }, h('button', { type: 'button', class: 'btn', onclick: () => {
    const hits = Log.clashFor(data, today, { session: key, exercise: e.id });
    if (hits.length) Log.warnSheet({ hits, day: today, confirmLabel: 'Tick it off anyway', onConfirm: tick });
    else tick();
  } }, 'Tick off for this week'));
}

const kgText = v => `${Number.isInteger(v) ? v : Number(v.toFixed(2))} kg`;

/* ---------- Set chart: average weight of each day's (or week's) sets, one line per hand ---------- */
const numText = v => String(Number.isInteger(v) ? v : Number(v.toFixed(2)));
const setsText = sets => sets.map(x => (x.reps != null ? `${numText(x.load)} × ${x.reps}` : numText(x.load))).join(', ');
/* Pinch block work counts every lift: the sets times the lifts in a set, so 5 sets of 5 is 25 lifts. */
const liftsOf = e => { const per = parseInt(e.reps, 10); return per > 0 && e.sets > 0 ? { per, total: per * e.sets } : null; };
const shortDate = (t, withYear) => { const d = new Date(t); return `${d.getUTCDate()} ${MO[d.getUTCMonth()]}${withYear ? ` ’${String(d.getUTCFullYear()).slice(2)}` : ''}`; };
const weekStart = iso => addDays(iso, -((new Date(toUTC(iso)).getUTCDay() + 6) % 7)); // the Monday of that week

/* The lines to draw. Exercises done one hand at a time get a line per hand (right is s1 and left is s2, as on the
   20mm chart), and sets saved before hands were recorded go on a grey line of their own. Each point is the mean of the
   weights in its bucket, a day or a Monday-to-Sunday week. */
function setSeries(e, entries, mode) {
  const hands = e.hands && e.hands.length ? e.hands : null;
  const defs = hands
    ? [...hands.map((hd, i) => ({ name: hd, cls: hd === 'Right' ? 's1' : hd === 'Left' ? 's2' : (i ? 's2' : 's1'), pick: x => x.hand === hd })),
      { name: 'Hand not noted', short: 'Not noted', cls: 's0', pick: x => !hands.includes(x.hand) }]
    : [{ name: e.name, cls: 's1', pick: () => true }];
  /* `chart: "lifts"` averages over every lift, so a set of 6 counts for more than a set of 4 */
  const lifts = e.chart === 'lifts';
  const withLoad = entries.filter(x => x.load != null && (!lifts || x.reps > 0));
  const series = [];
  for (const d of defs) {
    const by = new Map();
    for (const x of withLoad) if (d.pick(x)) { const k = mode === 'week' ? weekStart(x.date) : x.date; if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
    if (!by.size) continue;
    series.push({ ...d, short: d.short || d.name, pts: [...by].sort((a, b) => a[0].localeCompare(b[0])).map(([k, sets]) => ({ k, t: toUTC(k), sets, ...(lifts ? { n: sets.reduce((n, x) => n + x.reps, 0) } : {}),
      avg: lifts ? sets.reduce((n, x) => n + x.load * x.reps, 0) / sets.reduce((n, x) => n + x.reps, 0) : sets.reduce((n, x) => n + x.load, 0) / sets.length })) });
  }
  // no set has a hand yet: one plain line, not a grey one with nothing to compare it with
  if (series.length === 1 && series[0].cls === 's0') Object.assign(series[0], { cls: 's1', name: e.name, short: e.name });
  const ks = [...new Set(series.flatMap(x => x.pts.map(p => p.k)))].sort();
  return { series, ks, mode, lifts: lifts ? { total: (liftsOf(e._base || e) || {}).total || null } : null };
}
const bucketName = (k, mode) => mode === 'week' ? `Week of ${fmtLong(k)}` : fmtLong(k);

/* getModel() is read on every draw, so switching between days and weeks redraws the same chart. */
function mountSetChart(box, getModel) {
  const H = 220;
  let idx = null, svgEl = null;
  const tip = makeTip(box);

  function draw() {
    const { series, ks, mode, lifts } = getModel();
    const multi = series.length > 1;
    const M = { t: 14, r: multi ? 86 : 66, b: 28, l: 34 };
    const vals = series.flatMap(x => x.pts.map(p => p.avg));
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const pad = Math.max(2, (8 - (hi - lo)) / 2), a = lo - pad, b = hi + pad;
    const step = b - a <= 10 ? 2 : b - a <= 25 ? 5 : b - a <= 60 ? 10 : 20;
    const y0 = Math.max(0, Math.floor(a / step) * step), y1 = Math.ceil(b / step) * step;
    const ts = ks.map(toUTC), tMin = ts[0], tMax = ts[ts.length - 1];
    const w = Math.max(260, Math.round(box.clientWidth));
    const pw = w - M.l - M.r, ph = H - M.t - M.b;
    const X = t => (tMax === tMin ? M.l + pw / 2 : M.l + (t - tMin) / (tMax - tMin) * pw);
    const Y = v => M.t + (1 - (v - y0) / (y1 - y0)) * ph;
    const xs = ts.map(X);
    const svg = s('svg', { viewBox: `0 0 ${w} ${H}`, width: w, height: H, 'aria-hidden': 'true' });

    for (let v = y0 + step; v < y1; v += step) {
      svg.append(s('line', { class: 'grid', x1: M.l, x2: w - M.r, y1: Y(v), y2: Y(v) }));
      svg.append(s('text', { class: 'ax', x: M.l - 8, y: Y(v) + 4, 'text-anchor': 'end' }, v));
    }
    svg.append(s('line', { class: 'base', x1: M.l, x2: w - M.r, y1: Y(y0), y2: Y(y0) }));
    svg.append(s('text', { class: 'ax', x: M.l - 8, y: Y(y0) + 4, 'text-anchor': 'end' }, y0));
    svg.append(s('text', { class: 'ax', x: 0, y: 10 }, 'kg'));

    // date ticks on whole days, spaced so the labels never touch
    const n = tMax === tMin ? 0 : Math.max(1, Math.min(4, Math.floor(pw / 64)));
    const span = tMax - tMin, yr = span > 300 * DAY;
    // by week the labels sit on real week starts, spread along the line
    const m = Math.min(ts.length, n + 1);
    const ticks = mode === 'week' && ts.length > 1
      ? [...new Set(Array.from({ length: m }, (_, k) => ts[Math.round((ts.length - 1) * k / Math.max(1, m - 1))]))]
      : [...new Set(n === 0 ? [tMin] : Array.from({ length: n + 1 }, (_, k) => tMin + Math.round(span / n * k / DAY) * DAY))];
    for (const t of ticks) {
      svg.append(s('line', { class: 'base', x1: X(t), x2: X(t), y1: Y(y0), y2: Y(y0) + 4 }));
      svg.append(s('text', { class: 'ax', x: X(t), y: H - 8, 'text-anchor': 'middle' }, shortDate(t, yr)));
    }

    const cross = s('line', { class: 'cross', y1: M.t, y2: Y(y0), x1: 0, x2: 0, style: 'display:none' });
    svg.append(cross);
    const dots = [];
    for (const sr of series) {
      svg.append(s('path', { class: `line ${sr.cls}`, d: sr.pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)} ${Y(p.avg).toFixed(1)}`).join('') }));
      for (const p of sr.pts) { const c = s('circle', { class: `dot ${sr.cls}`, cx: X(p.t), cy: Y(p.avg), r: 5, 'data-k': p.k }); dots.push(c); svg.append(c); }
    }
    // end labels, nudged apart when the lines finish close together
    const ends = series.filter(sr => sr.pts[sr.pts.length - 1].k === ks[ks.length - 1]).map(sr => { const p = sr.pts[sr.pts.length - 1]; return { y: Y(p.avg), text: multi ? `${sr.short} ${kg(p.avg)}` : `${kg(p.avg)} kg` }; });
    const byY = [...ends].sort((p, q) => p.y - q.y);
    for (let i = 1; i < byY.length; i++) if (byY[i].y - byY[i - 1].y < 15) byY[i].y = byY[i - 1].y + 15;
    for (const l of ends) svg.append(s('text', { class: 'lbl', x: w - M.r + 10, y: l.y + 4 }, l.text));

    const hit = s('rect', { x: M.l - 12, y: 0, width: pw + 24, height: H - M.b + 4, fill: 'transparent' });
    svg.append(hit);

    function setIdx(i) {
      idx = i;
      cross.setAttribute('x1', xs[i]); cross.setAttribute('x2', xs[i]); cross.style.display = '';
      dots.forEach(c => c.setAttribute('r', c.getAttribute('data-k') === ks[i] ? 6.5 : 5));
      const lines = [h('div', { class: 'd' }, bucketName(ks[i], mode))];
      for (const sr of series) {
        const p = sr.pts.find(q => q.k === ks[i]);
        if (!p) continue;
        const liftNote = lifts && `average per lift, ${lifts.total && mode !== 'week' ? `${p.n} of ${lifts.total} lifts` : `${plural(p.n, 'lift', 'lifts')}${lifts.total ? ` (${lifts.total} a session)` : ''}`}`;
        lines.push(h('div', { class: 'r' }, h('i', { class: `key ${sr.cls}` }), h('b', {}, `${kg(p.avg)} kg`), h('span', {}, liftNote || (multi ? `${sr.name}, ${plural(p.sets.length, 'set', 'sets')}` : `average of ${plural(p.sets.length, 'set', 'sets')}`))));
        // with two lines the tooltip stays short: the sets are listed only when their weights differ
        if (!multi || p.sets.some(x => x.load !== p.sets[0].load || x.reps != null)) lines.push(h('div', { class: 'n' }, `${p.sets.some(x => x.reps != null) ? (lifts ? 'kg × lifts' : 'kg × reps') : 'kg'}: ${setsText(p.sets)}`));
      }
      tip.show(xs[i], w, lines);
    }
    function clear() { idx = null; cross.style.display = 'none'; tip.hide(); dots.forEach(c => c.setAttribute('r', 5)); }
    const nearest = e => {
      const px = e.clientX - svg.getBoundingClientRect().left;
      let best = 0;
      xs.forEach((x, i) => { if (Math.abs(x - px) < Math.abs(xs[best] - px)) best = i; });
      return best;
    };
    hit.addEventListener('pointermove', e => setIdx(nearest(e)));
    hit.addEventListener('pointerdown', e => setIdx(nearest(e)));
    hit.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') clear(); });
    box.onkeydown = e => {
      if (e.key === 'ArrowLeft') { setIdx(Math.max(0, (idx ?? ks.length) - 1)); e.preventDefault(); }
      else if (e.key === 'ArrowRight') { setIdx(Math.min(ks.length - 1, (idx ?? -1) + 1)); e.preventDefault(); }
      else if (e.key === 'Escape') clear();
    };
    box.onblur = clear;
    if (svgEl) svgEl.remove();
    svgEl = svg;
    box.prepend(svg);
    if (idx != null) setIdx(Math.min(idx, ks.length - 1)); else tip.hide();
  }
  draw();
  new ResizeObserver(() => { if (box.clientWidth) draw(); }).observe(box);
  return { redraw() { idx = null; draw(); } };
}

function setTable(model, name) {
  const { series, ks, mode, lifts } = model;
  const t = h('table', { class: 'data' },
    h('caption', { class: 'sub', style: 'text-align:left;caption-side:top' }, lifts ? `${name}: average weight per lift in each ${mode === 'week' ? 'week' : 'day'}` : `${name}: average weight of each ${mode === 'week' ? 'week’s' : 'day’s'} sets`),
    h('thead', {}, h('tr', {}, h('th', {}, mode === 'week' ? 'Week of' : 'Date'), series.map(x => h('th', { class: 'n' }, series.length > 1 ? `${x.short} kg` : 'Average kg')), lifts ? h('th', { class: 'n' }, 'Lifts') : null, h('th', {}, lifts ? 'Sets, kg × lifts' : 'Sets, kg × reps'))));
  const body = h('tbody');
  for (const k of [...ks].reverse()) {
    const at = series.map(x => x.pts.find(p => p.k === k));
    body.append(h('tr', {}, h('td', {}, fmtLong(k)),
      at.map(p => h('td', { class: 'n' }, p ? kg(p.avg) : '')),
      lifts ? h('td', { class: 'n' }, at[0] ? `${at[0].n}${lifts.total && mode !== 'week' ? ` of ${lifts.total}` : ''}` : '') : null,
      h('td', {}, at.map((p, i) => p ? (series.length > 1 ? `${series[i].short}: ` : '') + setsText(p.sets) : null).filter(Boolean).join('; '))));
  }
  t.append(body);
  return t;
}

/* A dropdown that stays shut until it is opened. Whether it is open is remembered, so saving a set does not close it. */
function dropdown(openKey, title, meta, ...body) {
  const d = h('details', { class: 'fold drop' }, h('summary', {}, h('span', { class: 'dt' }, title), meta ? h('span', { class: 'dm' }, meta) : null), ...body);
  d.open = store(openKey) === '1';
  d.addEventListener('toggle', () => store(openKey, d.open ? '1' : ''));
  return d;
}

/* The progress chart of a tracked exercise, inside a dropdown. Day or week points, a line per hand when the exercise is
   done one hand at a time, and a table version of the same numbers. */
function setChartBlock(e, entries) {
  const hands = e.hands && e.hands.length ? e.hands : null;
  const modeKey = `chartmode:${e.id}`;
  let mode = store(modeKey) === 'day' || store(modeKey) === 'week' ? store(modeKey) : (hands ? 'week' : 'day');
  const model = () => setSeries(e, entries, mode);
  if (!model().series.length) return null;
  const sub = h('p', { class: 'sub' });
  const legend = h('div', { class: 'legend-row' });
  const box = h('div', { class: 'chart', tabindex: '0', role: 'group', 'aria-label': `Line chart of the average weight ${e.chart === 'lifts' ? 'per lift' : 'of your sets'} of ${e.name}${hands ? ', a line for each hand' : ''}. A table version is available.` });
  const tableWrap = h('div', { hidden: true });
  const trend = h('ul', { class: 'trend' });
  const foot = h('p', { class: 'foot' });
  let chart = null;
  const swap = h('button', { type: 'button', class: 'toggle', 'aria-pressed': 'false', onclick: () => {
    const on = tableWrap.hidden;
    tableWrap.hidden = !on; box.hidden = on;
    swap.setAttribute('aria-pressed', String(on));
    swap.textContent = on ? 'Show chart' : 'Show table';
  } }, 'Show table');
  const modeBox = h('div', { class: 'chips mode', role: 'group', 'aria-label': 'Group the sets by' }, [['week', 'By week'], ['day', 'By day']].map(([v, label]) => h('button', { type: 'button', 'data-mode': v, 'aria-pressed': String(v === mode), onclick: () => {
    mode = v; store(modeKey, v);
    modeBox.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    refresh(true);
  } }, label)));

  function refresh(redraw) {
    const m = model();
    sub.textContent = m.lifts ? (mode === 'week' ? 'Average weight per lift, by week, Monday to Sunday' : 'Average weight per lift, by day')
      : mode === 'week' ? 'Average weight per week, Monday to Sunday' : 'Average weight per day';
    legend.replaceChildren(...(m.series.length > 1 ? m.series.map(x => h('span', {}, h('i', { class: `key ${x.cls}` }), x.name)) : []));
    legend.hidden = m.series.length < 2;
    tableWrap.replaceChildren(setTable(m, e.name));
    // how far each line has moved, first point to last
    trend.replaceChildren(...m.series.filter(x => x.cls !== 's0' && x.pts.length > 1).map(x => {
      const f = x.pts[0], l = x.pts[x.pts.length - 1], d = l.avg - f.avg;
      const sign = Math.abs(d) < 0.05 ? 'no change' : `${d > 0 ? '+' : '−'}${numText(Number(Math.abs(d).toFixed(1)))} kg`;
      return h('li', {}, h('i', { class: `key ${x.cls}` }), h('span', {}, h('b', {}, m.series.length > 1 ? `${x.name}: ` : ''), `${kg(f.avg)} → ${kg(l.avg)} kg (${sign}) since ${mode === 'week' ? 'the week of ' : ''}${shortDate(f.t)}`));
    }));
    const points = Math.max(...m.series.map(x => x.pts.length));
    foot.textContent = (m.lifts
      ? `Each point is the average weight across every lift ${mode === 'week' ? 'that week' : 'that day'}, so 5 lifts at 30 kg and 5 at 40 kg plots as 35 kg.${m.lifts.total ? ` A full session is ${m.lifts.total} lifts.` : ''}`
      : mode === 'week'
        ? `Each point is the mean of ${m.series.length > 1 ? 'that hand’s' : 'the'} set weights over the week, so 30, 35 and 40 kg plots as 35 kg.`
        : 'Each point is the mean of that day’s set weights, so 30, 35 and 40 kg plots as 35 kg.')
      + (points > 1 ? ' Tap a point to see its sets.' : ` Log another ${mode === 'week' ? 'week' : 'day'} to see a trend. Tap the point to see its sets.`)
      + (m.series.length > 1 ? ' A higher line is a stronger hand.' : '');
    if (redraw && chart) chart.redraw();
  }
  refresh(false);
  const body = h('div', { class: 'setchart-body' }, modeBox, sub, legend, box, tableWrap, swap, trend, foot);
  const drop = dropdown(`chart:${e.id}`, 'Progress chart', plural(entries.filter(x => x.load != null).length, 'set', 'sets'), body);
  chart = mountSetChart(box, model);
  return h('div', { class: 'setchart' }, drop);
}

/* Weight and time you can edit, a timer that uses that time, and the sets you logged before. `track: true` logs weight and
   time. `track: "reps"` logs weight and reps for each set (weighted pullups), with no timer, so every set can differ. */
function trackPanel(key, e) {
  const { data, today } = state;
  const repsMode = e.track === 'reps';
  const liftsMode = repsMode && e.chart === 'lifts';
  const rows = (data.setLog || []).filter(x => x.exercise === e.id && x.date <= today).reverse().sort((x, y) => y.date.localeCompare(x.date));
  const last = rows[0];
  const draftKey = `track:${e.id}`;
  let draft = null;
  try { draft = JSON.parse(store(draftKey) || 'null'); } catch (x) { draft = null; }
  /* with nothing logged yet, reps mode starts from the planned weight and reps */
  const planned = k => {
    if (!repsMode) return '';
    const v = k === 'load' ? parseFloat(e.load) : (e.chart === 'lifts' ? parseInt(e.reps, 10) : (/^\d+$/.test(String(e.reps || '').trim()) ? Number(e.reps) : NaN));
    return Number.isFinite(v) ? String(v) : '';
  };
  const startVal = (d, k) => draft && draft[d] !== undefined ? (draft[d] == null ? '' : draft[d]) : (last && last[k] != null ? String(last[k]) : planned(k));
  /* one-arm work is logged per hand, left first, and each hand keeps its own weight (the weaker hand can stay lighter) */
  const hands = e.hands && e.hands.length ? e.hands : null;
  let hand = hands ? (draft && draft.hand && hands.includes(draft.hand) ? draft.hand : (last && last.hand && hands.includes(last.hand) ? (hands[(hands.indexOf(last.hand) + 1) % hands.length]) : hands[0])) : null;
  const loadBy = hands && draft && draft.loadBy && typeof draft.loadBy === 'object' ? { ...draft.loadBy } : {};
  const lastFor = hd => rows.find(x => x.hand === hd && x.load != null);
  /* this hand's weight: what is typed for it, else its last saved set; null when it has neither */
  const loadFor = hd => loadBy[hd] != null ? loadBy[hd] : (hands && draft && draft.hand === hd && draft.load != null ? draft.load : (lastFor(hd) ? String(lastFor(hd).load) : null));
  const baseLabel = e.loadLabel || 'Weight (kg)';
  const labelFor = hd => !hd ? baseLabel : (/ \(kg\)$/.test(baseLabel) ? baseLabel.replace(/ \(kg\)$/, `, ${hd.toLowerCase()} hand (kg)`) : `${baseLabel}, ${hd.toLowerCase()} hand`);
  const wLabel = h('span', { class: 'f-l' }, labelFor(hand));
  const wIn = h('input', { type: 'number', inputmode: 'decimal', min: '0', max: '200', step: '0.5', placeholder: 'e.g. 10', value: (hands && loadFor(hand)) ?? startVal('load', 'load') });
  const handBox = hands ? h('div', { class: 'chips hand', role: 'group', 'aria-label': 'Hand' }, hands.map(x => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(x === hand), onclick: ev => {
    loadBy[hand] = wIn.value; hand = x;
    const w = loadFor(hand); if (w != null) wIn.value = w;
    wLabel.textContent = labelFor(hand);
    handBox.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.textContent === hand))); keep();
  } }, x))) : null;
  const sIn = repsMode ? null : h('input', { type: 'number', inputmode: 'numeric', min: '1', max: '3600', step: '1', placeholder: 'e.g. 60', value: startVal('seconds', 'seconds') });
  const rIn = repsMode ? h('input', { type: 'number', inputmode: 'numeric', min: '1', max: '100', step: '1', placeholder: 'e.g. 5', value: startVal('reps', 'reps') }) : null;
  const err = h('p', { class: 'err', role: 'alert' });
  err.hidden = true;
  const fail = msg => { err.textContent = msg; err.hidden = false; };
  const keep = () => { err.hidden = true; if (hands) loadBy[hand] = wIn.value; store(draftKey, JSON.stringify({ load: wIn.value, seconds: sIn ? sIn.value : '', reps: rIn ? rIn.value : '', hand, ...(hands ? { loadBy } : {}) })); };
  for (const i of [wIn, sIn, rIn]) if (i) i.addEventListener('input', keep);
  const num = i => (!i || i.value.trim() === '') ? null : Number(i.value);
  const read = () => ({ load: num(wIn), seconds: num(sIn), reps: num(rIn) });
  const secondsOk = v => Number.isFinite(v) && v >= 1 && v <= 3600;

  const start = repsMode ? null : h('button', { type: 'button', class: 'btn', onclick: () => {
    const { seconds } = read();
    if (!secondsOk(seconds)) { fail('Enter a time in seconds first, from 1 to 3600.'); sIn.focus(); return; }
    err.hidden = true;
    startTimer(e.name, Math.round(seconds));
  } }, 'Start timer');
  const save = h('button', { type: 'button', class: 'btn primary', onclick: () => {
    const { load, seconds, reps } = read();
    if (load == null && seconds == null && reps == null) { fail(repsMode ? 'Enter a weight or reps first.' : 'Enter a weight or a time first.'); return; }
    if (liftsMode && (load == null || reps == null)) { fail('Enter the weight and how many lifts you did in this set.'); (load == null ? wIn : rIn).focus(); return; }
    if (load != null && !(Number.isFinite(load) && load >= 0 && load <= 200)) { fail('The weight must be from 0 to 200 kg.'); wIn.focus(); return; }
    if (seconds != null && !secondsOk(seconds)) { fail('The time must be from 1 to 3600 seconds.'); sIn.focus(); return; }
    if (reps != null && !(Number.isInteger(reps) && reps >= 1 && reps <= 100)) { fail('The reps must be a whole number from 1 to 100.'); rIn.focus(); return; }
    /* what is typed for the other hand stays, so its weight is still there for the next set */
    const others = hands ? Object.fromEntries(Object.entries(loadBy).filter(([k, v]) => k !== hand && v !== '' && v != null)) : {};
    store(draftKey, Object.keys(others).length ? JSON.stringify({ loadBy: others }) : '');
    if (e.sets) store(setsKey(today, e.id), String(Math.min(setsDone(today, e) + 1, e.sets)));
    const logOp = { id: opId(), op: 'addSetLog', at: localISO(),
      entry: { date: today, session: key, exercise: e.id, name: e.name, load, seconds: seconds == null ? null : Math.round(seconds), ...(repsMode ? { reps } : {}), ...(hand ? { hand } : {}) } };
    if (TRAIN.includes(key)) Log.submit([logOp]); else syncAuto(key, [logOp]);
  } }, 'Save this set');

  /* every lift counts, so one set can have more than another: "Lifts today: 15 of 25" */
  const liftsToday = () => {
    const n = rows.filter(x => x.date === today).reduce((a, x) => a + (x.reps || 0), 0), plan = liftsOf(e);
    return h('p', { class: 'ex-count lifts-today', 'aria-live': 'polite' }, plan ? `Lifts today: ${n} of ${plan.total}` : `Lifts today: ${n}`);
  };
  /* today's sets are numbered in the order you did them */
  const todayIds = rows.filter(x => x.date === today).map(x => x.id).reverse();
  const setNo = x => todayIds.includes(x.id) ? `Set ${todayIds.indexOf(x.id) + 1}: ` : '';
  const what = x => {
    const w = x.load != null ? (e.loadLabel ? `${kgText(x.load)} of help` : kgText(x.load)) : null;
    const r = x.reps != null ? (w ? `× ${x.reps}` : `${x.reps} reps`) : null;
    return [[w, r].filter(Boolean).join(' '), x.seconds != null ? `${x.seconds} s` : null].filter(Boolean).join(', ');
  };
  const item = x => h('li', {},
    h('span', { class: 'rt' }, setNo(x) + (x.hand ? `${x.hand}: ` : '') + what(x)),
    h('span', { class: 'rm' }, fmt(x.date)),
    Log.confirmButton('Remove', 'Tap again to remove', () => Log.submit([{ id: opId(), op: 'deleteSetLog', at: localISO(), target: x.id }])));
  /* the saved sets sit in a dropdown, so a long history does not fill the screen */
  const hist = h('div', { class: 'tlog' });
  if (!rows.length) hist.append(h('p', { class: 'hint' }, 'No sets saved yet. Each one you save shows up here with its date.'));
  else {
    const doneToday = todayIds.length;
    hist.append(dropdown(`hist:${e.id}`, `Previous sets (${rows.length})`, doneToday ? `${doneToday} today` : `last ${fmt(rows[0].date)}`,
      h('ul', { class: 'recent' }, rows.slice(0, 5).map(item)),
      rows.length > 5 ? h('details', { class: 'fold' }, h('summary', {}, `Earlier sets (${rows.length - 5})`), h('ul', { class: 'recent' }, rows.slice(5).map(item))) : null));
  }
  return h('div', { class: 'track' },
    handBox,
    h('div', { class: 'pair' },
      h('label', { class: 'f' }, wLabel, wIn),
      repsMode
        ? h('label', { class: 'f' }, h('span', { class: 'f-l' }, liftsMode ? 'Lifts in this set' : 'Reps'), rIn)
        : h('label', { class: 'f' }, h('span', { class: 'f-l' }, 'Time (seconds)'), sIn)),
    liftsMode ? liftsToday() : null,
    h('div', { class: repsMode ? 'track-actions one' : 'track-actions' }, ...(repsMode ? [save] : [start, save])), err, hist,
    /* weight over time for anything logged with a weight, except where the weight is help (less help is stronger) */
    repsMode || !e.loadLabel ? setChartBlock(e, (data.setLog || []).filter(x => x.exercise === e.id && x.date <= today)) : null);
}

function exerciseBody(key, e, parent, part) {
  const { today } = state;
  const doneKey = setsKey(today, e.id);
  let done = setsDone(today, e);
  const unit = e.unit || 'set';
  const out = [];
  const dose = e.sets && e.reps ? ((e.hands && perHandDose(e.sets, e.reps, unit)) || `${e.sets} × ${e.reps}`) + (e.hold ? `, ${e.hold} s hold` : '') : (e.sets && e.hold ? `${e.sets} × ${e.hold} s hold` : null);
  out.push(dose
    ? h('p', { class: 'dose' }, dose)
    : h('p', { class: 'dose unset' }, 'Sets and reps not set yet'));
  if (e.load || e.needsLoad) out.push(h('p', { class: 'load' }, 'Weight: ', e.load ? h('b', {}, e.load) : 'not set yet'));
  if (e.cycleNote) out.push(h('p', { class: 'cyc' }, h('b', {}, `Week ${e.cycleWeek}: `), e.cycleNote));
  if (e.how) out.push(h('p', { class: 'how' }, e.how));
  if (e.sets) {
    const count = h('p', { class: 'ex-count', 'aria-live': 'polite' });
    const dots = h('div', { class: 'ticks', role: 'group', 'aria-label': `${unitText(e.sets, unit)} to tick off` });
    const draw = () => {
      dots.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-checked', String(i < done)));
      count.textContent = `${done} of ${unitText(e.sets, unit)} done`;
    };
    for (let i = 0; i < e.sets; i++) {
      const apply = () => {
        done = done === i + 1 ? i : i + 1; store(doneKey, String(done)); draw();
        if (!TRAIN.includes(key) && !parent) { syncAuto(key); mount(); }
      };
      dots.append(h('button', { type: 'button', role: 'checkbox', 'aria-label': `${unit} ${i + 1} of ${e.sets}`, onclick: () => {
        /* the first set of an exercise is the moment to warn, before the rest of its sets are done */
        const hits = done === 0 ? Log.clashFor(state.data, today, { session: key, exercise: (parent || e).id }) : [];
        if (hits.length) Log.warnSheet({ hits, day: today, confirmLabel: 'Do it anyway', onConfirm: apply });
        else apply();
      } }, String(i + 1)));
    }
    draw();
    out.push(dots, count);
  }
  if (e.track) out.push(trackPanel(key, e));
  if (e.action === 'tindeq-test') out.push(h('button', { type: 'button', class: 'btn block', onclick: () => Log.testSheet({ today }) }, 'Add the Tindeq test'));
  const timers = e.timers && e.timers.length ? e.timers : (e.hold ? [{ label: 'Hold', s: e.hold, work: true }] : []);
  if (e.hold == null && 'hold' in e) out.push(h('p', { class: 'load' }, 'Hold time: not set yet'));
  if (timers.length) {
    const row = h('div', { class: 'timers' });
    for (const t of timers) {
      row.append(h('button', { type: 'button', class: t.work ? 'work' : '', onclick: () => startTimer(`${e.name}: ${t.label.toLowerCase()}`, t.s) },
        h('span', { class: 'tl' }, t.label), h('span', { class: 'tt' }, fmtClock(t.s))));
    }
    out.push(row);
  }
  if (part) out.push(part);
  out.push(h('button', { type: 'button', class: 'btn quiet ex-edit', onclick: () => Log.exerciseSheet(parent ? { workout: key, exercise: parent, variant: e._base || e } : { workout: key, exercise: e._base || e, noun: key === 'Stretching' ? 'stretch' : 'exercise', sessions: key === 'Stretching', onRemove: () => changeExercise(key, e._base || e, true) }) }, 'Edit this exercise'));
  return out;
}

/* a "pick one" exercise: choose today's variant; the choice is remembered for the day */
const variantKey = e => `variant:${state.today}:${e.id}`;
function lastVariant(key, e) {
  const mine = state.data.sessions.filter(x => x.type === key && x.date <= state.today).sort((a, b) => b.date.localeCompare(a.date));
  for (const x of mine) {
    const v = e.variants.find(v => (x.title || '').toLowerCase().includes(v.name.toLowerCase()));
    if (v) return { v, date: x.date };
  }
  return null;
}
function chosenVariant(key, e) {
  const saved = store(variantKey(e));
  const hit = e.variants.find(v => v.id === saved);
  if (hit) return hit;
  const last = lastVariant(key, e);
  return last ? e.variants[(e.variants.indexOf(last.v) + 1) % e.variants.length] : e.variants[0];
}

function exerciseCard(key, e, n) {
  const ticks = TRAIN.includes(key);
  const fin = !ticks && isFinished(state.today, e);
  const li = h('li', { class: fin ? 'ex finished' : 'ex' });
  li.append(h('div', { class: 'ex-head' }, h('span', { class: 'ex-n', 'aria-hidden': 'true' }, fin ? '✓' : String(n)), h('h3', {}, e.name, fin ? h('span', { class: 'sr' }, ' (done today)') : null), e.optional ? h('span', { class: 'ex-opt' }, 'Optional') : null));
  if (!e.variants) { const ec = withCycle(key, e); li.append(...exerciseBody(key, ec, null, ticks ? partControl(key, e, () => null) : finishControl(ec, key))); return li; }
  const last = lastVariant(key, e);
  const body = h('div', { class: 'variant-body' });
  const row = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': 'Choose one for today' });
  let cur = chosenVariant(key, e);
  const draw = () => {
    row.querySelectorAll('button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.v === cur.id)));
    body.replaceChildren(...exerciseBody(key, withCycle(key, cur), e, ticks ? partControl(key, e, () => cur.name) : null));
  };
  for (const v of e.variants) row.append(h('button', { type: 'button', role: 'radio', 'data-v': v.id, onclick: () => { cur = v; store(variantKey(e), v.id); draw(); } }, v.name));
  if (last) li.append(h('p', { class: 'how', style: 'margin-top:8px' }, `Last time: ${last.v.name}, ${fmt(last.date)}.`));
  li.append(row, body);
  draw();
  return li;
}

function cycleLine(key) {
  const info = cycleInfo(state.data, state.today);
  if (!info || info.kind !== 'active' || !TRAIN.includes(key)) return null;
  const w = info.week, scaled = w.scale && w.scale !== 1;
  return h('p', { class: 'cyc-line' }, h('b', {}, `${weekLabel(info.c, w)}${info.repeat ? ' again' : ''}, ${w.phase}. `),
    scaled ? 'Sets are cut to about half this week.' : 'This week’s sets and weights come from the cycle.');
}

/* Take an exercise out of a workout, or put it back. It is only marked, so nothing logged against it is lost. Because
   "everything done" now means something different, the automatic session follows: removing the last unfinished one
   completes the workout, and putting back one that is not done takes an automatic session away. */
function changeExercise(key, e, removed) {
  const { data, today } = state, w = data.workouts[key];
  const ops = [{ id: opId(), op: 'setExercise', at: localISO(), workout: key, exercise: e.id, fields: { removed } }];
  const after = { ...data, workouts: { ...data.workouts, [key]: { ...w, exercises: w.exercises.map(x => x.id === e.id ? { ...x, removed } : x) } } };
  let msg = removed ? `Removed ${e.name}. You can put it back from the bottom of this page.` : `Put back ${e.name}.`;
  if (TRAIN.includes(key)) {
    const before = partsFor(data, key, today), now = partsFor(after, key, today);
    const auto = data.sessions.filter(x => x.type === key && x.auto && x.date <= today && diffDays(today, x.date) < 7).sort((a, b) => b.date.localeCompare(a.date))[0];
    if (removed && !e.optional && before.left.length === 1 && before.left[0].id === e.id && now.total > 0 && stateAt(data, today)[key].count7 < (data.targets[key] || 1)) {
      ops.push(autoSessionOp(after, key, today)); msg += ` That was the last one left, so ${key} is logged as a session for today.`;
    }
    if (!removed && !e.optional && auto && now.left.some(x => x.id === e.id)) {
      ops.push({ id: opId(), op: 'deleteSession', at: localISO(), target: auto.id }); msg += ` The automatic ${key} session is removed, as this one is not done.`;
    }
  } else {
    const extra = autoDayOps(key, after);
    ops.push(...extra);
    if (extra.some(o => o.op === 'addSession')) msg += ` Everything else is done, so ${key} is logged as a session for today.`;
    if (extra.some(o => o.op === 'deleteSession')) msg += ` The automatic ${key} session is removed, as this one is not done.`;
  }
  Log.submit(ops, msg);
}

/* Session 1 / Session 2 for the Stretching page, with the one to do next. */
function stretchPicker(data, today, sel) {
  const names = (data.workouts.Stretching.sessions) || {};
  const before = addDays(today, -1), last = lastStretch(data, before), next = nextStretch(data, before);
  const doneToday = n => data.sessions.some(x => x.type === 'Stretching' && x.date === today && sessionNo(x) === n);
  const row = h('div', { class: 'chips st-pick', role: 'radiogroup', 'aria-label': 'Which stretching session' });
  for (const n of [1, 2]) {
    row.append(h('button', { type: 'button', role: 'radio', 'aria-checked': String(n === sel), 'data-session': String(n),
      onclick: () => { store('stretch-sel:' + today, String(n)); mount(); } }, `Session ${n}`, doneToday(n) ? ' ✓' : ''));
  }
  const nm = n => (names[n] && names[n].name) || '';
  const lines = [];
  if (doneToday(sel)) lines.push(`Session ${sel} is logged for today.`);
  else if (!last) lines.push('You have not logged a numbered session yet. Start with Session 1.');
  else {
    lines.push(`Last time: Session ${sessionNo(last)}, ${fmt(last.date)}. Next up: Session ${next}.`);
    if (sel === sessionNo(last)) lines.push(`That is the session you did last, so Session ${next} is the better one today.`);
  }
  return h('div', { class: 'st-box' }, row,
    h('p', { class: 'st-focus' }, h('b', {}, `Session ${sel}${nm(sel) ? ': ' + nm(sel) : ''}. `), (names[sel] && names[sel].note) || ''),
    h('p', { class: 'sub st-next', role: 'status' }, lines.join(' ')));
}

function renderWorkout(key) {
  const { data, today } = state;
  const w = data.workouts[key];
  const root = h('div');
  const backTo = state.back === 'today' ? 'today' : state.back === 'cycle' ? 'cycle' : 'plan';
  root.append(h('button', { type: 'button', class: 'back', onclick: () => go(backTo, true) },
    s('svg', { viewBox: '0 0 24 24', width: 20, height: 20, 'aria-hidden': 'true' }, s('path', { d: 'M15 5l-7 7 7 7', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })), backTo === 'today' ? 'Today' : backTo === 'cycle' ? 'Cycle' : 'Plan'));
  const stretch = key === 'Stretching', sel = stretch ? stretchSel(data, today) : null;
  const shown = liveEx(w).filter(e => !stretch || inSession(e, sel)); // a stretch with no session belongs to both
  const pr = partsFor(data, key, today);
  const loggedWeek = data.sessions.filter(x => x.type === key && x.date <= today && diffDays(today, x.date) < 7).sort((a, b) => b.date.localeCompare(a.date))[0];
  let todayLine = null;
  if (!TRAIN.includes(key)) {
    const n = shown.filter(x => isFinished(today, x)).length, total = shown.length;
    const wk = stateAt(data, today)[key];
    const noun = key === 'Stretching' ? 'stretches' : 'exercises';
    const logged = data.sessions.some(x => x.type === key && x.date === today && (!stretch || !sessionNo(x) || sessionNo(x) === sel));
    todayLine = h('div', {},
      h('p', { class: 'progress' }, `Today: ${n} of ${total} ${noun} done.` + (logged ? ' Session logged.' : '')),
      wk ? h('p', { class: 'sub', style: 'margin-top:4px' }, `This week: ${wk.count7} of ${wk.target} ${key.toLowerCase()} sessions logged.`) : null);
  }
  root.append(h('section', { class: 'section tight' }, h('h2', {}, w.title), w.intro ? h('p', { class: 'sub' }, w.intro) : null, todayLine,
    cycleLine(key),
    stretch ? stretchPicker(data, today, sel) : null,
    pr && pr.done ? h('p', { class: 'progress' }, `This week: ${pr.done} of ${pr.total} exercises ticked off.` + (pr.done === pr.total
      ? (loggedWeek ? ` Logged as a session on ${fmt(loggedWeek.date)}.` : ` That counts as a full ${key} session for the week.`) : '')) : null));
  const list = h('ol', { class: 'workout' });
  shown.forEach((e, i) => list.append(exerciseCard(key, e, i + 1)));
  root.append(list);
  if (stretch && w.progress && w.progress.length) root.append(dropdown('prog:Stretching', 'How to progress', null, ...w.progress.map(t => h('p', { class: 'sub' }, t))));
  const noun = key === 'Stretching' ? 'stretch' : 'exercise', nouns = key === 'Stretching' ? 'stretches' : 'exercises', gone = w.exercises.filter(x => x.removed);
  if (!shown.length) root.append(h('p', { class: 'sub empty-ex' }, stretch ? `No ${nouns} in Session ${sel}. Add one below${gone.length ? ' or put one back' : ''}.` : `Every ${noun} is removed. Add one below${gone.length ? ' or put one back' : ''}.`));
  root.append(h('button', { type: 'button', class: 'btn block add-ex', onclick: () => Log.addExerciseSheet({ workout: key, noun, taken: w.exercises.map(x => x.name), ticks: TRAIN.includes(key), sessions: stretch, session: sel }) }, `Add ${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`));
  if (gone.length) {
    const rows = gone.map(x => h('div', { class: 'gone' }, h('span', { class: 'gone-name' }, x.name + (stretch && x.session ? ` (Session ${x.session})` : '')),
      h('button', { type: 'button', class: 'btn quiet', 'aria-label': `Put back ${x.name}`, onclick: () => changeExercise(key, x, false) }, 'Put back')));
    root.append(dropdown(`gone:${key}`, `Removed ${nouns}`, String(gone.length), ...rows));
  }
  root.append(h('button', { type: 'button', class: 'btn primary block cta', onclick: () => {
    const picked = liveEx(w).filter(x => x.variants).map(x => chosenVariant(key, x).name);
    Log.sessionSheet({ today, readiness: getReadiness(today), suggested: TYPES.includes(key) ? [key] : [], title: stretch ? `Session ${sel}` : picked.length === 1 ? picked[0] : '' });
  } }, 'Log this session'));
  return root;
}

/* ---------- shell ---------- */
const VIEWS = { today: renderToday, strength: renderStrength, climbs: renderClimbs, cycle: renderCycle, plan: renderPlan };
const view = document.getElementById('view');

function renderHeader() {
  const n = Log.pendingCount();
  document.getElementById('updated').textContent = `Updated ${fmt(state.data.updated)}` + (n ? `, ${n} not uploaded` : '');
}
function mount() {
  const y = window.scrollY;
  view.replaceChildren(VIEWS[state.tab]());
  window.scrollTo(0, y);
}
function go(tab, fresh, sub, from) {
  state.back = from || null;
  if (fresh && tab === 'cycle') cycleSel = null;
  state.tab = VIEWS[tab] ? tab : 'today';
  state.sub = state.tab === 'plan' && sub && state.data.workouts && state.data.workouts[sub] ? sub : null;
  document.querySelectorAll('.tabs button').forEach(b => {
    if (b.dataset.tab === state.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  view.replaceChildren(VIEWS[state.tab]());
  if (fresh) window.scrollTo(0, 0);
  history.replaceState(null, '', location.pathname + location.search + '#' + state.tab + (state.sub ? '/' + state.sub.toLowerCase() : ''));
}

document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => go(b.dataset.tab, true)));
document.addEventListener('pointerdown', e => {
  // tapping outside a chart hides its tooltip (touch has no hover-out)
  document.querySelectorAll('.chart .tip').forEach(t => { if (!t.parentElement.contains(e.target)) t.hidden = true; });
});

const pinnedDay = params.has('today');
function refreshDay() {
  if (pinnedDay || !state.data) return;
  const now = localISO();
  if (now !== state.today) { state.today = now; renderHeader(); mount(); }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshDay(); });
window.addEventListener('pageshow', refreshDay);

function start(data) {
  state.data = data;
  Log.onChange = d => { state.data = d; renderHeader(); mount(); };
  renderHeader();
  const [t0, s0] = location.hash.slice(1).split('/');
  const sub0 = Object.keys(data.workouts || {}).find(k => k.toLowerCase() === (s0 || '').toLowerCase());
  go(t0 || 'today', false, sub0);
  Log.init();
}
fetch('data.json', { cache: 'no-cache' })
  .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
  .then(data => start(Log.resolve(data)))
  .catch(() => {
    const saved = Log.resolve(null);
    if (saved) start(saved);
    else view.replaceChildren(h('p', { class: 'loading' }, 'Could not load the data. Check your connection and reload.'));
  });

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
})();
