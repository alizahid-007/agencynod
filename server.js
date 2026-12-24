import http from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDb } from './db.js';
import { checkPassword, hashPassword, hashToken, limiter, newToken } from './auth.js';
import { addDays, localNow, parseDate, validTz } from './dates.js';
import { fetchSheet, parseSheetLink, parseTracker, saveTracker } from './importers.js';
import { AI_MONTHLY_LIMIT, findFacts, healthy, isRunning, monthSpend, runWorkspace, schedule, tick } from './engine.js';
import { aiReady } from './ai.js';
import { loadSample } from './sample.js';
import { connect, consentUrl, disconnect, googleFromEnv, parseContacts, syncGmail } from './gmail.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGES = { '/': ['index.html', 'text/html'], '/google/callback': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'], '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/font.woff2': ['font.woff2', 'font/woff2'], '/font-ext.woff2': ['font-ext.woff2', 'font/woff2'] };
const WEEK = 7 * 864e5;
const bad = (message, status = 400) => Object.assign(new Error(message), { status, safe: true });
const text = (v, name, max, min = 1) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min) throw bad(min > 1 ? `${name} needs at least ${min} characters.` : `${name} is missing.`);
  if (s.length > max) throw bad(`${name} is too long (at most ${max.toLocaleString('en')} characters).`);
  return s;
};

export function createApp(db, opts = {}) {
  const secure = opts.secure ?? process.env.SECURE_COOKIES === '1';
  const proxy = process.env.TRUST_PROXY === '1';
  const loginLimit = limiter(opts.loginMax ?? 10, 15 * 60e3), joinLimit = limiter(opts.joinMax ?? 10, 3600e3);
  // With sign-up off, only the very first workspace can be created. Invited assistants can still join.
  const allowSignup = opts.signup ?? !/^(0|false|no|off)$/i.test((process.env.ALLOW_SIGNUP ?? '').trim());
  const signupOpen = () => allowSignup || !db.get('select 1 from users');
  const needSignup = () => { if (!signupOpen()) throw bad('Sign-up is closed on this server. Ask its owner.', 403); };
  const google = opts.google ?? null, syncing = new Set();
  const routes = [];
  const on = (role, method, path, fn) => routes.push({ role, method, re: new RegExp('^' + path.replace(/:id/g, '(\\d+)') + '$'), fn });
  const wsOf = u => db.get('select * from workspaces where id=?', u.ws);
  const todayOf = u => localNow(wsOf(u).tz).date;
  const cookie = (v, age) => `md=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`;
  const signIn = (res, userId) => {
    const t = newToken();
    db.run('delete from sessions where expires<?', Date.now());
    db.run('insert into sessions values(?,?,?)', hashToken(t), userId, Date.now() + 30 * 864e5);
    res.setHeader('Set-Cookie', cookie(t, 30 * 86400));
    return { ok: true };
  };
  const mine = (table, id, u) => db.get(`select * from ${table} where id=? and ws=?`, id, u.ws) ?? (() => { throw bad('Not found.', 404); })();
  const addUser = async (ws, b, role) => {
    const email = text(b.email, 'Email', 200), name = text(b.name, 'Name', 80);
    if (!/^\S+@\S+\.\S+$/.test(email)) throw bad('That email address does not look right.');
    const pw = await hashPassword(text(b.password, 'Password', 200, 10));
    return { insert: w => {
      if (db.get('select 1 from users where email=?', email)) throw bad('That email address cannot be used. If it is yours, sign in instead.');
      return Number(db.run('insert into users(ws,email,name,role,pw) values(?,?,?,?,?)', w ?? ws, email, name, role, pw).lastInsertRowid);
    } };
  };

  on('public', 'GET', '/api/signup', () => ({ open: signupOpen() }));
  on('public', 'POST', '/api/signup', async ({ b, res, ip }) => {
    needSignup();
    if (!joinLimit(ip)) throw bad('Too many attempts. Try again in an hour.', 429);
    const name = text(b.workspace, 'Agency name', 80), tz = validTz(b.tz) && b.tz ? b.tz : 'UTC';
    const user = await addUser(null, b, 'owner');
    return signIn(res, db.tx(() => { needSignup(); return user.insert(Number(db.run('insert into workspaces(name,tz,created_at) values(?,?,?)', name, tz, new Date().toISOString()).lastInsertRowid)); }));
  });
  on('public', 'POST', '/api/join', async ({ b, res, ip }) => {
    if (!joinLimit(ip)) throw bad('Too many attempts. Try again in an hour.', 429);
    const token = hashToken(String(b.token ?? ''));
    const find = () => db.get('select * from invites where token=? and expires>?', token, Date.now()) ?? (() => { throw bad('This invitation was used or has expired. Ask for a new one.'); })();
    find();
    const user = await addUser(null, b, 'assistant');
    return signIn(res, db.tx(() => { const inv = find(); db.run('delete from invites where token=?', token); return user.insert(inv.ws); }));
  });
  on('public', 'POST', '/api/login', async ({ b, res, ip }) => {
    const email = String(b.email ?? '').trim();
    if (!loginLimit('ip' + ip) || !loginLimit('em' + email.toLowerCase())) throw bad('Too many attempts. Try again in 15 minutes.', 429);
    const u = db.get('select * from users where email=?', email);
    if (!(await checkPassword(String(b.password ?? '').trim().slice(0, 200), u?.pw))) throw bad('The email or password is wrong.', 401);
    return signIn(res, u.id);
  });
  on('any', 'POST', '/api/logout', ({ token, res }) => { db.run('delete from sessions where token=?', token); res.setHeader('Set-Cookie', cookie('', 0)); return { ok: true }; });

  on('any', 'GET', '/api/me', ({ u }) => {
    const w = wsOf(u), last = db.get('select * from runs where ws=? order by id desc limit 1', u.ws);
    const waiting = u.role === 'owner' ? db.get("select count(*) n from tasks where ws=? and state in ('suggested','submitted')", u.ws).n
      : db.get("select count(*) n from tasks where ws=? and state in ('approved','in_progress') and (assignee='' or assignee=? collate nocase)", u.ws, u.name).n;
    const base = { waiting, email: u.email, name: u.name, role: u.role, workspace: w.name, today: todayOf(u) };
    if (u.role !== 'owner') return base;
    return { ...base, running: isRunning(u.ws), last, missed: !!db.get('select 1 from clients where ws=?', u.ws) && schedule(db, w).missed, hasClients: !!db.get('select 1 from clients where ws=?', u.ws),
      settings: { tz: w.tz, run_time: w.run_time, date_order: w.date_order, stuck_days: w.stuck_days, use_ai: !!w.use_ai, sheet: w.sheet_id ? `https://docs.google.com/spreadsheets/d/${w.sheet_id}/edit#gid=${w.sheet_gid}` : '' },
      google: { ready: !!google, ...db.get('select email,last_sync,error from google where ws=?', u.ws) },
      ai: { ready: aiReady(), spent: monthSpend(db, u.ws, base.today), limit: AI_MONTHLY_LIMIT },
      team: db.all('select id,name,email,role from users where ws=? order by name', u.ws) };
  });

  // Why a task is on the list, in one word, so the page can sort and colour by it.
  const signal = (t, row, today) => t.kind === 'check' ? 'check' : t.key.startsWith('thread:') ? 'reply' : t.key.startsWith('msg:') ? 'new'
    : row?.due && row.due < today ? 'late' : row?.due === today ? 'today' : 'stuck';
  const view = (t, u, today, rows) => ({ ...t, signal: signal(t, rows.get(t.key), today), due: rows.get(t.key)?.due ?? null, steps: JSON.parse(t.steps), ticks: JSON.parse(t.ticks), sources: u.role === 'owner' ? JSON.parse(t.sources) : [], ws: undefined, run_id: undefined, key: undefined,
    check_note: u.role === 'owner' ? t.check_note : undefined });
  on('any', 'GET', '/api/tasks', ({ u }) => {
    // Assistants see only approved work that is theirs or nobody's.
    const rows = u.role === 'owner'
      ? db.all("select t.*,c.name client from tasks t join clients c on c.id=t.client_id where t.ws=? and (t.state not in ('done','rejected') or t.changed_on>=date('now','-7 day')) order by t.id", u.ws)
      : db.all("select t.*,c.name client from tasks t join clients c on c.id=t.client_id where t.ws=? and t.state in ('approved','in_progress','submitted') and (t.assignee='' or t.assignee=? collate nocase) order by t.id", u.ws, u.name);
    const tracker = new Map(db.all('select key,due from rows where ws=?', u.ws).map(r => ['row:' + r.key, r]));
    return rows.map(t => view(t, u, todayOf(u), tracker));
  });
  on('any', 'POST', '/api/tasks/:id/move', ({ u, b, id }) => {
    const t = mine('tasks', id, u);
    if (u.role !== 'owner' && t.assignee && t.assignee.toLowerCase() !== u.name.toLowerCase()) throw bad('Not found.', 404);
    const moves = { approve: ['suggested', 'approved', 'owner'], reject: ['suggested,approved', 'rejected', 'owner'], start: ['approved', 'in_progress', 'any'], submit: ['approved,in_progress', 'submitted', 'any'], accept: ['submitted', 'done', 'owner'], unapprove: ['approved', 'suggested', 'owner'], restore: ['rejected', 'suggested', 'owner'], unaccept: ['done', 'submitted', 'owner'], return: ['submitted', 'in_progress', 'owner'] };
    const m = Object.hasOwn(moves, b.move) ? moves[b.move] : null;
    if (!m) throw bad('Unknown action.');
    if (u.role !== 'owner' && (m[2] === 'owner' || t.state === 'suggested')) throw bad('Only the owner can do this.', 403);
    if (!m[0].split(',').includes(t.state)) throw bad('This task has already moved on. Refresh the page.', 409);
    if (['restore', 'unaccept'].includes(b.move) && db.get("select 1 from tasks where ws=? and client_id=? and key=? and state in ('suggested','approved','in_progress','submitted')", u.ws, t.client_id, t.key)) throw bad('A newer task for the same work is already on the list.', 409);
    const note = b.move === 'submit' ? text(b.note, 'What was delivered', 4000) : ['reject', 'return'].includes(b.move) ? text(b.note, 'The reason', 1000) : '';
    db.run('update tasks set state=?,changed_on=?,assignee=?,submission=?,check_note=?,reason=? where id=? and ws=? and state=?', m[1], todayOf(u),
      b.move === 'start' && !t.assignee ? u.name : t.assignee, b.move === 'submit' ? note : t.submission, b.move === 'submit' ? null : t.check_note,
      ['reject', 'return'].includes(b.move) ? note : b.move === 'restore' ? '' : t.reason, id, u.ws, t.state);
    return { ok: true };
  });
  on('any', 'POST', '/api/tasks/:id/tick', ({ u, b, id }) => {
    const t = mine('tasks', id, u);
    if (u.role !== 'owner' && (t.state === 'suggested' || (t.assignee && t.assignee.toLowerCase() !== u.name.toLowerCase()))) throw bad('Not found.', 404);
    if (!['approved', 'in_progress'].includes(t.state)) throw bad('This task has already moved on.', 409);
    if (!Number.isInteger(b.step) || b.step < 0 || b.step >= JSON.parse(t.steps).length) throw bad('That step does not exist.');
    const ticks = new Set(JSON.parse(t.ticks)); b.on ? ticks.add(b.step) : ticks.delete(b.step);
    db.run('update tasks set ticks=? where id=? and ws=?', JSON.stringify([...ticks].sort((x, y) => x - y)), id, u.ws);
    return { ok: true };
  });
  on('owner', 'POST', '/api/tasks/:id/assign', ({ u, b, id }) => {
    const t = mine('tasks', id, u);
    if (!['suggested', 'approved', 'in_progress'].includes(t.state)) throw bad('This task can no longer be changed.', 409);
    const name = b.assignee ? db.get('select name from users where ws=? and name=?', u.ws, String(b.assignee))?.name : '';
    if (name === undefined) throw bad('That person is not on your team.');
    db.run('update tasks set assignee=? where id=? and ws=?', name, id, u.ws);
    return { ok: true };
  });
  on('owner', 'POST', '/api/tasks/:id/edit', ({ u, b, id }) => {
    const t = mine('tasks', id, u);
    if (!['suggested', 'approved', 'in_progress'].includes(t.state)) throw bad('This task can no longer be changed.', 409);
    const steps = (Array.isArray(b.steps) ? b.steps : []).map(s => String(s).trim()).filter(Boolean).slice(0, 20);
    if (!steps.length) throw bad('Add at least one step.');
    const who = b.assignee ? db.get('select name from users where ws=? and name=?', u.ws, String(b.assignee))?.name ?? (b.assignee === t.assignee ? t.assignee : '') : '';
    if (JSON.stringify(steps) !== t.steps) db.run("update tasks set ticks='[]' where id=? and ws=?", id, u.ws);
    db.run('update tasks set title=?,steps=?,done_when=?,assignee=?,priority=? where id=? and ws=?', text(b.title, 'Title', 300), JSON.stringify(steps.map(s => s.slice(0, 1000))), text(b.done_when, 'Done when', 1000), who,
      ['high', 'normal', 'low'].includes(b.priority) ? b.priority : t.priority, id, u.ws);
    return { ok: true };
  });

  on('owner', 'POST', '/api/run', ({ u }) => {
    if (isRunning(u.ws)) throw bad('A run is already going.', 409);
    if (!db.get('select 1 from clients where ws=?', u.ws)) throw bad('Add a client or a tracker first.');
    runWorkspace(db, u.ws, 'manual', { google, ...opts.run }).catch(e => console.error(e));
    return { ok: true };
  });
  on('owner', 'GET', '/api/runs', ({ u }) => db.all('select id,local_date,trigger,state,started,finished,created,mode,warnings,cost,error from runs where ws=? order by id desc limit 60', u.ws).map(r => ({ ...r, warnings: JSON.parse(r.warnings) })));

  const factsOf = (u, id) => findFacts(db.all('select * from rows where ws=? and client_id=?', u.ws, id), db.all('select * from messages where ws=? and client_id=? and date>=?', u.ws, id, addDays(todayOf(u), -30)), todayOf(u), wsOf(u).stuck_days)
    .map(f => ({ type: f.type, detail: f.detail, title: (f.row ?? f.message).title }));
  on('owner', 'GET', '/api/clients', ({ u }) => db.all(`select c.id,c.name,c.notes,c.contacts,(select count(*) from rows r where r.client_id=c.id and r.state not in ('done','cancelled')) open_rows,
    (select count(*) from messages m where m.client_id=c.id) messages from clients c where c.ws=? order by c.name`, u.ws).map(c => ({ ...c, facts: factsOf(u, c.id) })));
  on('owner', 'POST', '/api/clients/:id/delete', ({ u, id }) => {
    mine('clients', id, u); if (isRunning(u.ws) || syncing.has(u.ws)) throw bad('Wait until the current run has finished.', 409);
    db.tx(() => { for (const t of ['tasks', 'rows', 'messages', 'skipped']) db.run(`delete from ${t} where client_id=? and ws=?`, id, u.ws); db.run('delete from clients where id=? and ws=?', id, u.ws); });
    return { ok: true };
  });
  on('owner', 'POST', '/api/clients', ({ u, b }) => {
    const name = text(b.name, 'Client name', 120);
    if (db.get('select 1 from clients where ws=? and name=?', u.ws, name)) throw bad('You already have a client with that name.');
    return { id: Number(db.run('insert into clients(ws,name) values(?,?)', u.ws, name).lastInsertRowid) };
  });
  on('owner', 'GET', '/api/clients/:id', ({ u, id }) => ({ ...mine('clients', id, u), ws: undefined, facts: factsOf(u, id),
    rows: db.all('select id,title,assignee,status,state,due,updated,requested,delivered from rows where client_id=? and ws=? order by due is null,due', id, u.ws),
    messages: db.all('select id,kind,title,sender,from_client,date,body,reviewed,ext_id is not null imported from messages where client_id=? and ws=? order by date desc,at desc,id desc limit 200', id, u.ws) }));
  on('owner', 'POST', '/api/clients/:id/notes', ({ u, b, id }) => { mine('clients', id, u); db.run('update clients set notes=? where id=? and ws=?', String(b.notes ?? '').trim().slice(0, 4000), id, u.ws); return { ok: true }; });
  on('owner', 'POST', '/api/clients/:id/messages', ({ u, b, id }) => {
    mine('clients', id, u);
    const kind = b.kind === 'meeting' ? 'meeting' : 'email', date = parseDate(b.date, 'mdy');
    if (!date) throw bad('Choose the date.');
    db.run('insert into messages(ws,client_id,kind,title,sender,from_client,date,body) values(?,?,?,?,?,?,?,?)', u.ws, id, kind, text(b.title, kind === 'email' ? 'Subject' : 'Title', 300),
      kind === 'email' ? text(b.sender, 'Sender', 200) : 'Meeting notes', kind === 'email' && b.from_client ? 1 : 0, date, text(b.body, 'Text', 300000));
    return { ok: true };
  });
  on('owner', 'POST', '/api/messages/:id/delete', ({ u, id }) => {
    const m = mine('messages', id, u);
    db.tx(() => { if (m.ext_id) db.run('insert or replace into skipped values(?,?,?,1)', u.ws, m.client_id, m.ext_id); db.run('delete from messages where id=? and ws=?', id, u.ws); });
    return { ok: true };
  });

  on('owner', 'POST', '/api/clients/:id/contacts', ({ u, b, id }) => {
    mine('clients', id, u);
    const own = [...db.all('select email from users where ws=?', u.ws), ...db.all('select email from google where ws=?', u.ws)].map(x => x.email);
    const list = parseContacts(b.contacts, own);
    for (const c of db.all('select name,contacts from clients where ws=? and id<>?', u.ws, id)) {
      const same = list.find(x => c.contacts.split('\n').includes(x)); if (same) throw bad(`${same} already belongs to ${c.name}.`);
    }
    db.run('update clients set contacts=? where id=? and ws=?', list.join('\n'), id, u.ws);
    db.run('delete from skipped where ws=? and client_id=? and deleted=0', u.ws, id); // these may belong now; emails the owner deleted stay out
    return { ok: true };
  });

  // Google sends people back from another site, so the Strict sign-in cookie is missing on that first request.
  // The page therefore posts the code itself, and it only counts for the person who started.
  const needGoogle = () => google ?? (() => { throw bad('Gmail is not set up on this server yet.'); })();
  on('owner', 'POST', '/api/google/start', ({ u }) => {
    const g = needGoogle(), state = newToken();
    db.run('delete from google_states where expires<? or user_id=?', Date.now(), u.id);
    db.run('insert into google_states values(?,?,?)', hashToken(state), u.id, Date.now() + 10 * 60e3);
    return { url: consentUrl(g, state) };
  });
  on('owner', 'POST', '/api/google/finish', async ({ u, b }) => {
    const g = needGoogle();
    const ok = db.run('delete from google_states where state=? and user_id=? and expires>?', hashToken(String(b.state ?? '')), u.id, Date.now()).changes;
    if (!ok) throw bad('This Google sign-in has expired. Start again from Settings.');
    return { email: await connect(db, g, u.ws, text(b.code, 'The Google code', 2000)) };
  });
  on('owner', 'POST', '/api/google/sync', async ({ u }) => {
    needGoogle(); if (!db.get('select 1 from google where ws=?', u.ws)) throw bad('Connect Gmail first.');
    if (syncing.has(u.ws) || isRunning(u.ws)) throw bad('Email is already being read.', 409);
    syncing.add(u.ws); try { return await syncGmail(db, google, u.ws); } finally { syncing.delete(u.ws); }
  });
  on('owner', 'POST', '/api/google/disconnect', async ({ u }) => ({ revoked: await disconnect(db, google, u.ws) }));

  const checked = fn => { try { return fn(); } catch (e) { throw bad(e.message); } };
  on('owner', 'POST', '/api/tracker', ({ u, b }) => {
    const parsed = checked(() => parseTracker(text(b.csv, 'The tracker file', 5e6), wsOf(u).date_order));
    return { count: saveTracker(db, u.ws, parsed, todayOf(u)), warnings: parsed.warnings.slice(0, 20) };
  });
  on('owner', 'POST', '/api/sheet', async ({ u, b }) => {
    if (!b.link) { db.run('update workspaces set sheet_id=null,sheet_gid=null where id=?', u.ws); return { ok: true }; }
    const ref = checked(() => parseSheetLink(b.link));
    let parsed;
    try { parsed = parseTracker(await fetchSheet(ref, opts.fetcher), wsOf(u).date_order); } catch (e) { throw bad(e instanceof TypeError || e.name === 'TimeoutError' ? 'Google could not be reached.' : e.message); }
    const count = saveTracker(db, u.ws, parsed, todayOf(u));
    db.run('update workspaces set sheet_id=?,sheet_gid=? where id=?', ref.id, ref.gid, u.ws);
    return { count, warnings: parsed.warnings.slice(0, 20) };
  });
  on('owner', 'POST', '/api/sample', ({ u }) => {
    if (db.get('select 1 from clients where ws=?', u.ws)) throw bad('Sample data can only be added to an empty workspace.');
    loadSample(db, u.ws, todayOf(u)); return { ok: true };
  });
  on('owner', 'POST', '/api/settings', ({ u, b }) => {
    if (!validTz(b.tz) || !b.tz) throw bad('Choose a time zone from the list.');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.run_time)) throw bad('Choose a time.');
    const days = Number(b.stuck_days); if (!Number.isInteger(days) || days < 1 || days > 60) throw bad('Stuck days must be between 1 and 60.');
    if (b.use_ai && !aiReady()) throw bad('Claude is not set up on this server yet.');
    db.run('update workspaces set tz=?,run_time=?,date_order=?,stuck_days=?,use_ai=? where id=?', b.tz, b.run_time, b.date_order === 'dmy' ? 'dmy' : 'mdy', days, b.use_ai ? 1 : 0, u.ws);
    return { ok: true };
  });
  on('owner', 'POST', '/api/invites', ({ u }) => { const t = newToken(); db.run('delete from invites where expires<?', Date.now()); db.run('insert into invites values(?,?,?)', hashToken(t), u.ws, Date.now() + WEEK); return { token: t }; });
  on('owner', 'POST', '/api/team/:id/remove', ({ u, id }) => {
    const m = mine('users', id, u); if (m.role === 'owner') throw bad('The owner cannot be removed.');
    db.tx(() => { db.run('delete from sessions where user_id=?', id); db.run("update tasks set assignee='' where ws=? and assignee=? and state in ('suggested','approved','in_progress')", u.ws, m.name); db.run('delete from users where id=? and ws=?', id, u.ws); });
    return { ok: true };
  });

  return http.createServer(async (req, res) => {
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('Cache-Control', 'no-store');
    try {
      const path = req.url.split('?')[0];
      if (req.method === 'GET' && Object.hasOwn(PAGES, path)) {
        const [file, type] = PAGES[path];
        if (type === 'font/woff2') res.setHeader('Cache-Control', 'public, max-age=604800');
        res.writeHead(200, { 'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type }); return res.end(readFileSync(join(HERE, 'public', file)));
      }
      if (path === '/health') { const ok = healthy(db); return send(ok ? 200 : 503, { ok }); }
      const hits = routes.filter(r => r.method === req.method).map(r => ({ r, m: path.match(r.re) })).find(x => x.m);
      if (!hits) throw bad('Not found.', 404);
      let b = {};
      if (req.method === 'POST') {
        // JSON only, plus SameSite cookies: another site cannot post on a signed-in person's behalf.
        if (!req.headers['content-type']?.startsWith('application/json')) throw bad('Send JSON.', 415);
        const parts = []; let size = 0;
        for await (const c of req) { if ((size += c.length) > 6e6) { res.setHeader('Connection', 'close'); throw bad('That is too large (at most 5 MB).', 413); } parts.push(c); }
        try { b = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch { throw bad('Unreadable request.'); }
        if (!b || typeof b !== 'object' || Array.isArray(b)) throw bad('Unreadable request.');
      }
      const token = hashToken(req.headers.cookie?.match(/(?:^|; )md=([\w-]+)/)?.[1] ?? '');
      const u = db.get('select u.* from sessions s join users u on u.id=s.user_id where s.token=? and s.expires>?', token, Date.now());
      if (hits.r.role !== 'public' && !u) throw bad('Please sign in.', 401);
      if (hits.r.role === 'owner' && u.role !== 'owner') throw bad('Only the owner can do this.', 403);
      const ip = (proxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;
      send(200, await hits.r.fn({ u, b, res, ip, token, id: Number(hits.m[1]) }));
    } catch (e) {
      if (!e.safe) console.error(e);
      if (!res.headersSent) send(e.safe ? e.status : 500, { error: e.safe ? e.message : 'Something went wrong. Please try again.' });
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // The app was called MorningDesk before v0.2.0. A database from then keeps its name, so nobody's data seems to vanish.
  const old = join(HERE, 'data', 'morningdesk.db');
  const file = process.env.DATABASE ?? (existsSync(old) ? old : join(HERE, 'data', 'agencynod.db'));
  mkdirSync(dirname(file), { recursive: true });
  const db = openDb(file), port = Number(process.env.PORT ?? 4880), google = googleFromEnv(dirname(file), port), host = process.env.HOST ?? '127.0.0.1';
  const server = createApp(db, { google });
  server.on('error', e => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use. AgencyNod may already be running: http://localhost:${port}. To use another port, set PORT.` : e);
    process.exit(1);
  });
  server.listen(port, host, () => console.log(`AgencyNod: http://localhost:${port}  (Claude ${aiReady() ? 'ready' : 'not set up, fixed rules only'}, Gmail ${google ? 'ready' : 'not set up'})`));
  let busy = false;
  const beat = async () => { if (busy) return; busy = true; try { await tick(db, new Date(), { google }); } catch (e) { console.error(e); } finally { busy = false; } };
  beat(); setInterval(beat, 60e3);
}
