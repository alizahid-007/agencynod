import { addDays, daysBetween, localNow } from './dates.js';
import { fetchSheet, parseTracker, saveTracker } from './importers.js';
import { syncGmail } from './gmail.js';
import { aiProblem, aiReady, askClaude } from './ai.js';

const OPEN = "('suggested','approved','in_progress','submitted')";
const MAX_CHARS = 1_000_000;            // per client and run; anything left out is reported
export const AI_MONTHLY_LIMIT = Number(process.env.AI_MONTHLY_LIMIT_USD ?? 10);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const norm = s => String(s).normalize('NFKC').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
const threadOf = m => (m.thread ? 'g:' + m.thread : norm(m.title).replace(/^((re|fw|fwd)\s*:\s*)+/, ''));

/** Fixed rules: what is late, stuck, unanswered or finished without proof. No AI. */
export function findFacts(rows, messages, today, stuckDays) {
  const facts = [];
  for (const r of rows) {
    const touched = [r.updated, r.changed_at].filter(Boolean).sort().at(-1);
    const add = (type, detail, priority) => facts.push({ key: 'row:' + r.key, type, detail, priority, row: r });
    if (r.state === 'cancelled') continue;
    if (r.state === 'done') {
      if (!r.delivered && touched && daysBetween(touched, today) <= 7) add('no_proof', 'Marked finished, but nothing says what was delivered', 'normal');
      continue;
    }
    const idle = daysBetween(touched ?? r.first_seen, today);
    if (r.due && r.due < today) add('overdue', `Due ${r.due}, ${plural(daysBetween(r.due, today), 'day')} late`, 'high');
    else if (r.due === today) add('due_today', 'Due today', 'high');
    else if (r.state === 'blocked') add('stuck', `Marked "${r.status}" in the tracker`, 'normal');
    else if (idle >= stuckDays) add('stuck', `No change for ${plural(idle, 'day')}`, 'normal');
  }
  const threads = new Map();
  for (const m of messages) if (m.kind === 'email' && !m.other) { // mail from third parties is not an answer
    const t = threadOf(m), last = threads.get(t);
    if (!last || m.date > last.date || (m.date === last.date && ((m.at ?? 0) - (last.at ?? 0) || m.id - last.id) > 0)) threads.set(t, m);
  }
  for (const [t, m] of threads) {
    const age = daysBetween(m.date, today);
    if (m.from_client && age >= 1) facts.push({ key: 'thread:' + t, type: 'unanswered', detail: `Client email has waited ${plural(age, 'day')} for a reply`, priority: age >= 3 ? 'high' : 'normal', message: m });
  }
  return facts;
}

export function ruleTask(f) {
  if (f.message) return { key: f.key, kind: 'task', title: `Reply to "${f.message.title}"`, why: f.detail, priority: f.priority, assignee: '',
    steps: ['Read the whole email thread.', 'List every question or request in it.', 'Draft a reply that answers each one, and ask the manager about anything unclear.', 'Send it after the manager agrees.'],
    done_when: 'The client has a reply that answers every point, and it is saved in the thread.' };
  const r = f.row, who = r.assignee || 'the person responsible';
  const base = { key: f.key, kind: 'task', why: f.detail, priority: f.priority, assignee: r.assignee };
  if (f.type === 'no_proof') return { ...base, kind: 'check', title: `Confirm what was delivered: ${r.title}`,
    steps: [`Ask ${who} for the finished work.`, r.requested ? `Compare it with the request: ${r.requested}` : 'Ask the manager what was requested, because the tracker does not say.', 'Write what was delivered in the tracker.'],
    done_when: 'The tracker says what was delivered, with a link or file name, and it matches the request.' };
  if (f.type === 'stuck') return { ...base, title: `Unblock: ${r.title}`,
    steps: [`Ask ${who} what is holding this up.`, 'Write the reason and who can clear it in the tracker.', 'Contact that person and agree a date.'],
    done_when: 'The tracker shows the reason, who is clearing it and a new date.' };
  return { ...base, title: `Finish: ${r.title}`,
    steps: [r.requested ? `Read the request: ${r.requested}` : 'Ask the manager what is needed, because the tracker does not say.', 'Finish the work, or tell the manager today what stops you.', 'Write what was delivered in the tracker.'],
    done_when: 'The tracker shows this as finished and says what was delivered, with a link or file name.' };
}

const rowText = r => ({ task: r.title, assignee: r.assignee, status: r.status, due: r.due, requested: r.requested, delivered: r.delivered });

export function monthSpend(db, ws, today) {
  return db.get("select coalesce(sum(cost),0) c from runs where ws=? and local_date like ?", ws, today.slice(0, 7) + '%').c;
}

async function planClient(db, ws, client, ctx) {
  const { today, team, warnings } = ctx;
  const rows = db.all('select * from rows where ws=? and client_id=?', ws.id, client.id);
  const messages = db.all('select * from messages where ws=? and client_id=? and date>=? order by date,id', ws.id, client.id, addDays(today, -30));
  const past = db.all('select * from tasks where ws=? and client_id=?', ws.id, client.id);
  const rowByKey = new Map(rows.map(r => ['row:' + r.key, r]));
  // Skip what is already on the list, and what was finished or rejected in the last week unless something changed since.
  const blocked = new Set(past.filter(t => {
    if (['suggested', 'approved', 'in_progress', 'submitted'].includes(t.state)) return true;
    if (t.key.startsWith('thread:') && messages.some(m => m.kind === 'email' && m.from_client && 'thread:' + threadOf(m) === t.key && m.date >= t.changed_on)) return false;
    const changed = rowByKey.get(t.key.replace(/^check:/, 'row:'))?.changed_at;
    return daysBetween(t.changed_on, today) < 7 && !(changed && changed > t.changed_on);
  }).map(t => t.key));
  const facts = findFacts(rows, messages, today, ws.stuck_days).filter(f => !blocked.has(f.key));
  const tasks = [], reviewed = [], notes = [];
  let usedAi = false;

  const recentDone = rows.filter(r => r.state === 'done' && r.delivered && r.requested && !blocked.has('check:' + r.key)
    && [r.updated, r.changed_at].filter(Boolean).some(d => daysBetween(d, today) <= 7));
  const submitted = past.filter(t => t.state === 'submitted' && t.check_note === null);
  const fresh = messages.filter(m => !m.reviewed);
  if (ctx.ai && (facts.length || fresh.length || recentDone.length || submitted.length)) {
    const sources = new Map(); let size = 0, left = 0;
    const put = (label, view, ref) => {
      const text = JSON.stringify(view);
      if (size + text.length > MAX_CHARS) { left++; return false; }
      size += text.length; sources.set(label, { view: { source: label, ...view }, text: norm(Object.values(view).filter(v => typeof v === 'string').join('\n')), ...ref });
      return true;
    };
    const factRows = new Set(facts.map(f => f.row).filter(Boolean));
    for (const m of [...fresh].reverse()) put('M' + m.id, { type: m.kind, new: true, title: m.title, from: m.sender, from_client: !!m.from_client, date: m.date, text: m.body }, { message: m });
    for (const r of rows) if (r.state !== 'cancelled' && (r.state !== 'done' || recentDone.includes(r) || factRows.has(r)))
      put('T' + r.id, { type: 'tracker', check: recentDone.includes(r) || undefined, ...rowText(r) }, { row: r });
    for (const t of submitted) put('W' + t.id, { type: 'submitted work', check: true, task: t.title, requested: `${JSON.parse(t.steps).join(' ')} Done when: ${t.done_when}`, delivered: t.submission }, { work: t });
    for (const m of messages.filter(m => m.reviewed).reverse()) put('M' + m.id, { type: m.kind, new: false, title: m.title, from: m.sender, from_client: !!m.from_client, date: m.date, text: m.body }, { message: m });
    if (left) warnings.push(`${client.name}: ${plural(left, 'item')} did not fit and will not be read by Claude this time.`);
    const label = f => (f.row ? 'T' + f.row.id : 'M' + f.message.id);
    try {
      const out = await ctx.ask({
        today, client: client.name, standing_notes: client.notes, team,
        facts: facts.map(f => ({ source: label(f), type: f.type, detail: f.detail })),
        open_tasks: past.filter(t => ['suggested', 'approved', 'in_progress', 'submitted'].includes(t.state)).map(t => t.title),
        rejected_tasks: past.filter(t => t.state === 'rejected').slice(-20).map(t => ({ title: t.title, reason: t.reason })),
        sources: [...sources.values()].map(s => s.view),
      });
      ctx.cost += out.cost; usedAi = true;
      const proven = list => (list ?? []).filter(e => { const q = norm(e.quote ?? ''); return q.length >= 3 && sources.get(e.source)?.text.includes(q); });
      const covered = new Set(), keys = new Set(blocked); let dropped = 0;
      const factByLabel = new Map(facts.map(f => [label(f), f]));
      for (const t of out.tasks) {
        const ev = proven(t.evidence);
        const factKeys = ev.map(e => factByLabel.get(e.source)?.key).filter(Boolean);
        const news = ev.map(e => sources.get(e.source).message).find(m => m && !m.reviewed);
        // A task has to rest on a fact the code found or on a message nobody has handled yet.
        if (!ev.length || (!factKeys.length && !news) || !t.title?.trim() || !t.steps?.length || !t.done_when?.trim()) { dropped++; continue; }
        const key = factKeys.find(k => !keys.has(k)) ?? (news ? `msg:${news.id}:${norm(t.title)}` : null);
        if (!key || keys.has(key)) continue;
        keys.add(key); factKeys.forEach(k => covered.add(k));
        tasks.push({ key, kind: 'task', title: t.title, why: t.why, steps: t.steps, done_when: t.done_when, priority: t.priority,
          assignee: team.find(n => norm(n) === norm(t.assignee ?? '')) ?? '', origin: 'ai', sources: ev.map(e => cite(sources.get(e.source), e.quote)) });
      }
      for (const c of out.checks) {
        const s = sources.get(c.source), ev = proven(c.evidence);
        if (!s?.view.check) continue;
        if (c.verdict !== 'cannot_tell' && !ev.length) { dropped++; continue; }
        if (s.work) notes.push([s.work.id, `${{ matches: 'Looks complete', mismatch: 'Does not match', cannot_tell: 'Cannot tell' }[c.verdict]}: ${c.explanation}`]);
        else if (c.verdict === 'mismatch') {
          const key = 'check:' + s.row.key; if (keys.has(key)) continue; keys.add(key);
          tasks.push({ key, kind: 'check', title: `Finished work does not match the request: ${s.row.title}`, why: c.explanation, priority: 'high', assignee: s.row.assignee, origin: 'ai',
            steps: [`Compare the request with what was delivered. Requested: ${s.row.requested}`, `Fix this: ${c.explanation}`, 'Update the tracker with what was delivered.'],
            done_when: 'Everything in the request is delivered and the tracker says where to see it.', sources: ev.map(e => cite(sources.get(e.source), e.quote)) });
        }
      }
      if (dropped) warnings.push(`${client.name}: ${plural(dropped, 'suggestion')} from Claude had no matching source and ${dropped === 1 ? 'was' : 'were'} dropped.`);
      reviewed.push(...fresh.filter(m => sources.has('M' + m.id)).map(m => m.id));
      for (let i = facts.length - 1; i >= 0; i--) if (covered.has(facts[i].key)) facts.splice(i, 1);
    } catch (e) {
      ctx.cost += e.cost ?? 0; ctx.aiFailed = true;
      console.error(`AI step failed for workspace ${ws.id}, client ${client.id}:`, e.name, e.status ?? '');
      warnings.push(`${client.name}: ${aiProblem(e)}, so only the fixed rules were used. New messages will be read next time.`);
    }
  }
  // Whatever Claude missed, the rules still cover.
  for (const f of facts) tasks.push({ ...ruleTask(f), origin: 'rule', sources: [cite(f, f.row ? f.row.title : f.message.body.slice(0, 200))] });
  return { client, tasks, reviewed, notes, usedAi };
}
const cite = (s, quote) => ({ quote, label: s.row ? `Tracker: ${s.row.title}` : s.message ? `${s.message.kind === 'email' ? 'Email' : 'Meeting'} ${s.message.date}: ${s.message.title}` : `Submitted work: ${s.work.title}` });

const running = new Set();
export const isRunning = ws => running.has(ws);

export async function runWorkspace(db, wsId, trigger, opts = {}) {
  if (running.has(wsId)) throw Object.assign(new Error('A run is already going.'), { status: 409 });
  running.add(wsId);
  let runId;
  try {
    const ws = db.get('select * from workspaces where id=?', wsId);
    const today = opts.today ?? localNow(ws.tz).date;
    runId = Number(db.run("insert into runs(ws,local_date,trigger,state,started) values(?,?,?,'running',?)", wsId, today, trigger, Date.now()).lastInsertRowid);
    const warnings = [];
    if (ws.sheet_id) {
      try {
        const parsed = parseTracker(await fetchSheet({ id: ws.sheet_id, gid: ws.sheet_gid }, opts.fetcher), ws.date_order);
        saveTracker(db, wsId, parsed, today); warnings.push(...parsed.warnings.slice(0, 20));
      } catch (e) { warnings.push(`The Google Sheet could not be read, so the last copy was used. ${e.name === 'TimeoutError' || e instanceof TypeError ? 'Google did not answer.' : e.message}`); }
    }
    warnings.push(...(await syncGmail(db, opts.google, wsId, opts.now)).warnings);
    const ctx = { today, warnings, cost: 0, aiFailed: false, ask: opts.ask ?? askClaude, team: db.all('select name from users where ws=? order by name', wsId).map(u => u.name) };
    const wantAi = !!ws.use_ai && (opts.ask || aiReady());
    let created = 0, usedAi = false;
    for (const client of db.all('select * from clients where ws=? order by name', wsId)) {
      ctx.ai = wantAi && monthSpend(db, wsId, today) < AI_MONTHLY_LIMIT;
      if (wantAi && !ctx.ai && !ctx.capped) { ctx.capped = true; warnings.push('The monthly AI spending limit was reached, so the fixed rules were used.'); }
      const plan = await planClient(db, ws, client, ctx);
      usedAi ||= plan.usedAi;
      db.tx(() => {
        for (const t of plan.tasks) {
          if (db.get(`select 1 from tasks where ws=? and client_id=? and key=? and state in ${OPEN}`, wsId, client.id, t.key)) continue;
          db.run(`insert into tasks(ws,client_id,run_id,key,title,why,steps,done_when,priority,assignee,sources,origin,kind,created_on,changed_on) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            wsId, client.id, runId, t.key, t.title, t.why, JSON.stringify(t.steps), t.done_when, t.priority, t.assignee, JSON.stringify(t.sources), t.origin, t.kind, today, today);
          created++;
        }
        for (const id of plan.reviewed) db.run('update messages set reviewed=1 where id=? and ws=?', id, wsId);
        for (const [id, note] of plan.notes) db.run("update tasks set check_note=? where id=? and ws=? and state='submitted'", note, id, wsId);
        db.run('update runs set cost=?, created=? where id=?', ctx.cost, created, runId);
      });
    }
    db.run("update runs set state=?,finished=?,mode=?,warnings=? where id=?", warnings.length ? 'warnings' : 'ok', Date.now(), usedAi ? 'ai' : 'rules', JSON.stringify(warnings), runId);
  } catch (e) {
    console.error(`Run failed for workspace ${wsId}:`, e);
    if (runId) db.run("update runs set state='failed',finished=?,error=? where id=?", Date.now(), 'Something went wrong in the app. It will be tried again.', runId);
  } finally { running.delete(wsId); }
  return db.get('select * from runs where id=?', runId);
}

/** Is the morning run due now, or late? Works from saved runs, so a restart or a sleeping computer only delays it. */
export function schedule(db, ws, now = new Date()) {
  const { date, time } = localNow(ws.tz, now);
  const runs = db.all('select state,started,trigger from runs where ws=? and local_date=? order by started', ws.id, date);
  const tries = runs.filter(r => r.trigger === 'schedule');
  // A run started by hand after the set time counts as the morning run too.
  const done = runs.some(r => ['ok', 'warnings'].includes(r.state) && (r.trigger === 'schedule' || localNow(ws.tz, new Date(r.started)).time >= ws.run_time));
  const since = db.get('select min(added) t from clients where ws=?', ws.id).t;
  const settled = since !== null && now.getTime() / 1000 - since >= 45 * 60; // someone who just joined has not missed anything
  const minutes = t => +t.slice(0, 2) * 60 + +t.slice(3);
  const late = minutes(time) - minutes(ws.run_time);
  const wait = tries.length && now.getTime() - tries.at(-1).started < 10 * 60e3;
  return { due: late >= 0 && !done && tries.length < 3 && !wait, missed: late >= 45 && !done && settled };
}
const active = db => db.all('select * from workspaces w where exists(select 1 from clients c where c.ws=w.id)');
export async function tick(db, now = new Date(), opts = {}) {
  for (const ws of active(db)) if (schedule(db, ws, now).due && !isRunning(ws.id)) await runWorkspace(db, ws.id, 'schedule', { ...opts, today: localNow(ws.tz, now).date });
}
export const healthy = (db, now = new Date()) => !active(db).some(ws => schedule(db, ws, now).missed);
