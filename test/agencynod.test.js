import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Anthropic from '@anthropic-ai/sdk';
import { openDb } from '../db.js';
import { createApp } from '../server.js';
import { parseDate, addDays } from '../dates.js';
import { fetchSheet, parseCsv, parseSheetLink, parseTracker, rowState, saveTracker } from '../importers.js';
import { healthy, runWorkspace, schedule, tick } from '../engine.js';
import { askClaude } from '../ai.js';
import { loadSample } from '../sample.js';

const DAY = '2026-12-24';
function workspace(ai = 0) {
  const db = openDb(':memory:');
  db.run("insert into workspaces(id,name,use_ai,created_at) values(1,'A',?,'x')", ai);
  db.run("insert into users(ws,email,name,role,pw) values(1,'o@a.test','Olga','owner','x'),(1,'m@a.test','Mia','assistant','x')");
  loadSample(db, 1, DAY);
  return db;
}
const titles = db => db.all('select title from tasks order by id').map(t => t.title);
const nothing = async () => ({ tasks: [], checks: [], cost: 0.01 });
const task = (title, source, quote, more) => ({ title, why: 'w', steps: ['s'], done_when: 'd', priority: 'normal', assignee: null, evidence: [{ source, quote }], ...more });
const find = (input, word) => input.sources.find(s => JSON.stringify(s).includes(word));

test('dates: unclear ones are reported, never guessed', () => {
  assert.equal(parseDate('03/04/2026', 'mdy'), '2026-03-04'); assert.equal(parseDate('03/04/2026', 'dmy'), '2026-04-03');
  assert.equal(parseDate('24 Dec 2026'), DAY); assert.equal(parseDate('Dec 24, 2026'), DAY); assert.equal(parseDate(''), '');
  for (const x of ['next Friday', '31/12/2026', '2026-02-30']) assert.equal(parseDate(x, 'mdy'), null, x);
});
test('csv: quotes, line breaks, and a cut-off file', () => {
  assert.deepEqual(parseCsv('a,b\r\n"x, ""y""\nz",2\r\n'), [['a', 'b'], ['x, "y"\nz', '2']]);
  assert.throws(() => parseCsv('a,b\n"x,2'));
});
test('status words', () => {
  for (const [s, want] of [['Done', 'done'], ['Not done', 'open'], ['Not complete', 'open'], ['Incomplete', 'open'], ['Waiting on client', 'blocked'], ['Cancelled', 'cancelled'], ['In progress', 'open']]) assert.equal(rowState(s), want, s);
});
test('tracker: missing columns and empty sheets are refused; bad dates are reported', () => {
  assert.throws(() => parseTracker('Foo,Bar\n1,2', 'mdy'), /Client, Task, Status/);
  assert.throws(() => parseTracker('Client,Task,Status\n', 'mdy'), /no usable rows/);
  assert.match(parseTracker('Client,Task,Status,Due\nA,B,Open,soon', 'mdy').warnings[0], /"soon"/);
});
test('sheet links: only Google Sheets', () => {
  assert.equal(parseSheetLink('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=5').gid, '5');
  for (const l of ['http://169.254.169.254/', 'https://docs.google.com.evil.test/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/', 'https://evil.test/?https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/']) assert.throws(() => parseSheetLink(l), l);
});
test('rules find every planted date problem and nothing extra', async () => {
  const db = workspace(), run = await runWorkspace(db, 1, 'manual', { today: DAY });
  assert.equal(run.state, 'ok');
  assert.deepEqual(titles(db).sort(), ['Confirm what was delivered: Set up call tracking', 'Finish: Publish storm damage landing page', 'Finish: Weekly ranking report', 'Reply to "Re: New office number"', 'Reply to "Storm page?"', 'Unblock: Fix wrong phone number on Google profile']);
});
test('a second run adds nothing; finished work returns only if something changes', async () => {
  const db = workspace(); await runWorkspace(db, 1, 'manual', { today: DAY });
  assert.equal((await runWorkspace(db, 1, 'manual', { today: DAY })).created, 0);
  db.run("update tasks set state='done', changed_on=?", DAY);
  assert.equal((await runWorkspace(db, 1, 'manual', { today: addDays(DAY, 1) })).created, 0);
  db.run("insert into messages(ws,client_id,kind,title,sender,from_client,date,body) select 1,client_id,'email','Re: Storm page?','Dana',1,?,'Any news?' from messages where title='Storm page?'", addDays(DAY, 1));
  assert.equal((await runWorkspace(db, 1, 'manual', { today: addDays(DAY, 2) })).created, 1);
});
test('Claude: unproven, repeated and unprompted suggestions are dropped; misses are covered', async () => {
  const db = workspace(1);
  const ask = async input => {
    if (!input.client.startsWith('Cedar')) return nothing();
    const mail = find(input, 'free roof inspections'), blog = find(input, 'winter roof'), reviews = find(input, '2-star');
    assert.equal(reviews.check, true); assert.match(input.standing_notes, /Dana approves/);
    return { cost: 0.02, checks: [{ source: reviews.source, verdict: 'mismatch', explanation: 'The 2-star review has no reply', evidence: [{ source: reviews.source, quote: 'Left the 2-star review for later' }] }], tasks: [
      task('Add free inspections to the storm page', mail.source, 'free roof inspections until the end of the month', { assignee: 'mia' }),
      task('Invented quote', mail.source, 'please send an invoice'), task('Invented source', 'M999', 'free roof inspections'),
      task('Not due and nothing new', blog.source, '900-word post')] };
  };
  const run = await runWorkspace(db, 1, 'manual', { today: DAY, ask });
  const t = titles(db);
  assert.ok(t.includes('Add free inspections to the storm page')); assert.ok(t.includes('Finished work does not match the request: Reply to new Google reviews'));
  assert.ok(t.includes('Finish: Publish storm damage landing page'), 'rule covers what Claude missed');
  assert.ok(!t.some(x => /Invented|Not due/.test(x)));
  assert.match(run.warnings, /3 suggestions/); assert.equal(run.mode, 'ai'); assert.ok(Math.abs(run.cost - 0.04) < 1e-9);
  assert.equal(db.get('select assignee from tasks where title like ?', 'Add free%').assignee, 'Mia');
});
test('Claude down: rules still run, and unread messages stay unread', async () => {
  const db = workspace(1), run = await runWorkspace(db, 1, 'manual', { today: DAY, ask: async () => { throw new Error('down'); } });
  assert.equal(run.state, 'warnings'); assert.equal(run.created, 6); assert.equal(db.get('select sum(reviewed) n from messages').n, 0);
  await runWorkspace(db, 1, 'manual', { today: DAY, ask: nothing }); assert.equal(db.get('select min(reviewed) n from messages').n, 1);
});
test('Claude is never called when the owner has it off, or past the limit', async () => {
  let calls = 0; const ask = async () => { calls++; return nothing(); };
  await runWorkspace(workspace(0), 1, 'manual', { today: DAY, ask }); assert.equal(calls, 0);
  const db = workspace(1); db.run("insert into runs(ws,local_date,trigger,state,started,cost) values(1,?,'manual','ok',1,10)", DAY);
  assert.match((await runWorkspace(db, 1, 'manual', { today: DAY, ask })).warnings, /limit/); assert.equal(calls, 0);
});
test('a broken sheet keeps the last copy and says so', async () => {
  const db = workspace(); db.run("update workspaces set sheet_id='x',sheet_gid='0'");
  const run = await runWorkspace(db, 1, 'manual', { today: DAY, fetcher: async () => new Response('<html>', { headers: { 'content-type': 'text/html' } }) });
  assert.match(run.warnings, /last copy was used/); assert.equal(run.created, 6);
});
test('schedule: time zone, once a day, catch-up, retries and the missed alarm', async () => {
  const db = workspace(); db.run("update workspaces set tz='America/New_York'"); db.run('update clients set added=0'); const ws = () => db.get('select * from workspaces');
  const at = t => new Date(`${DAY}T${t}:00Z`); // New York is 5 hours behind
  assert.equal(schedule(db, ws(), at('11:59')).due, false); assert.equal(schedule(db, ws(), at('12:00')).due, true);
  assert.equal(healthy(db, at('12:30')), true); assert.equal(healthy(db, at('12:46')), false);
  await tick(db, at('15:00')); assert.equal(healthy(db, at('15:01')), true); assert.equal(schedule(db, ws(), at('16:00')).due, false);
  db.run("update runs set state='failed',started=?", at('15:00').getTime());
  assert.equal(schedule(db, ws(), at('15:05')).due, false); assert.equal(schedule(db, ws(), at('15:11')).due, true);
});

test('a new customer sees no false alarm, and a run by hand counts', () => {
  const db = workspace(), now = new Date(`${DAY}T12:00:00Z`), ws = db.get('select * from workspaces');
  db.run('update clients set added=?', now.getTime() / 1000 - 60); assert.equal(schedule(db, ws, now).missed, false);
  db.run('update clients set added=0'); assert.equal(schedule(db, ws, now).missed, true);
  const byHand = t => db.run("insert into runs(ws,local_date,trigger,state,started) values(1,?,'manual','ok',?)", DAY, Date.parse(`${DAY}T${t}:00Z`));
  byHand('05:00'); assert.equal(schedule(db, ws, now).due, true, 'too early to replace the morning run');
  byHand('11:00'); assert.deepEqual(schedule(db, ws, now), { due: false, missed: false });
});

test('Claude request and answer through the real library', async () => {
  let sent, headers, reason = 'end_turn';
  const srv = http.createServer(async (q, r) => {
    let s = ''; for await (const c of q) s += c; sent = JSON.parse(s); headers = q.headers;
    r.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = (type, d) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
    ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: sent.model, content: [], stop_reason: null, usage: { input_tokens: 1000, output_tokens: 1 } } });
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '{"tasks":[],"checks":[]}' } });
    ev('content_block_stop', { index: 0 }); ev('message_delta', { delta: { stop_reason: reason }, usage: { output_tokens: 100 } }); ev('message_stop', {}); r.end();
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const client = new Anthropic({ apiKey: 'test', baseURL: `http://127.0.0.1:${srv.address().port}`, maxRetries: 0 });
  const out = await askClaude({ a: 1 }, client);
  assert.deepEqual(out.tasks, []); assert.ok(Math.abs(out.cost - 0.006) < 1e-9);
  assert.equal(sent.model, 'claude-opus-5-6'); assert.equal(sent.fallbacks, 'default'); assert.match(headers['anthropic-beta'], /server-side-fallback-2026-07-01/); assert.equal(sent.output_config.format.type, 'json_schema');
  for (reason of ['refusal', 'max_tokens', 'schema_enforcement_failed']) await assert.rejects(askClaude({}, client), e => e.cost > 0);
  srv.close();
});

test('sign-up can be turned off', async () => {
  const db = openDb(':memory:'), srv = createApp(db, { signup: false, joinMax: 50 });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}/api/`;
  const post = (path, body, cookie = '') => fetch(base + path, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const isOpen = async () => (await (await fetch(base + 'signup')).json()).open;
  const user = n => ({ email: `${n}@x.test`, name: n, password: 'long password 1', workspace: n + ' Co' });
  assert.equal(await isOpen(), true, 'a new server lets its owner in');
  // Two people race for the first workspace: only one may get it.
  const race = await Promise.all([post('signup', user('ann')), post('signup', user('bob'))]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 403]); assert.equal(db.get('select count(*) n from workspaces').n, 1);
  assert.equal(await isOpen(), false); assert.equal((await post('signup', user('cat'))).status, 403);
  const cookie = race.find(r => r.status === 200).headers.get('set-cookie').split(';')[0];
  const { token } = await (await post('invites', {}, cookie)).json();
  assert.equal((await post('join', { ...user('mia'), token })).status, 200, 'invited people can still join');
  srv.close(); srv.closeAllConnections();
  for (const [value, want] of [['0', false], ['off', false], [' False ', false], ['1', true], ['', true]]) {
    process.env.ALLOW_SIGNUP = value; const s = createApp(db); await new Promise(r => s.listen(0, '127.0.0.1', r));
    assert.equal((await (await fetch(`http://127.0.0.1:${s.address().port}/api/signup`)).json()).open, want, `ALLOW_SIGNUP="${value}"`); s.close(); s.closeAllConnections();
  }
  delete process.env.ALLOW_SIGNUP;
});

test('accounts: customers and roles are kept apart', async () => {
  const db = openDb(':memory:'), srv = createApp(db, { joinMax: 50, loginMax: 4 });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const person = () => { let c = ''; return async (path, body) => {
    const r = await fetch(base + '/api/' + path, body === undefined ? { headers: { cookie: c } } : { method: 'POST', headers: { cookie: c, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (r.headers.get('set-cookie')) c = r.headers.get('set-cookie').split(';')[0]; return { s: r.status, b: await r.json() }; }; };
  const a = person(), b = person(), va = person(), out = person();
  const user = (email, name) => ({ email, name, password: 'long password 1', workspace: name + ' Co', tz: 'UTC' });
  assert.equal((await a('signup', user('a@x.test', 'Ann'))).s, 200); assert.equal((await b('signup', user('b@x.test', 'Bob'))).s, 200);
  assert.equal((await out('signup', { ...user('c@x.test', 'C'), password: 'short' })).s, 400);
  assert.equal((await out('signup', user('A@x.test', 'Copy'))).s, 400); assert.equal(db.get('select count(*) n from workspaces').n, 2, 'a refused sign-up leaves nothing behind');
  await a('sample', {}); await a('run', {}); for (let i = 0; i < 50 && (await a('me')).b.running; i++) await new Promise(r => setTimeout(r, 20));
  const list = (await a('tasks')).b, cl = (await a('clients')).b; assert.equal(list.length, 6);
  const msg = (await a('clients/' + cl[0].id)).b.messages[0].id;

  // Bob is another customer and must not read or change anything of Ann's.
  assert.deepEqual((await b('tasks')).b, []); assert.deepEqual((await b('clients')).b, []); assert.deepEqual((await b('runs')).b, []);
  for (const [p, body] of [[`clients/${cl[0].id}`], [`clients/${cl[0].id}/notes`, { notes: 'x' }], [`clients/${cl[0].id}/messages`, { title: 'x' }], [`messages/${msg}/delete`, {}], [`tasks/${list[0].id}/move`, { move: 'approve' }], [`tasks/${list[0].id}/edit`, {}], ['team/1/remove', {}], [`tasks/${list[0].id}/tick`, { step: 0, on: true }], [`tasks/${list[0].id}/assign`, { assignee: '' }], [`clients/${cl[0].id}/delete`, {}]]) assert.equal((await b(p, body)).s, 404, p);
  for (const p of ['me', 'tasks', 'clients', 'runs']) assert.equal((await out(p)).s, 401, p);

  // Mia is Ann's assistant.
  const { token } = (await a('invites', {})).b; assert.equal((await va('join', { ...user('m@x.test', 'mia'), token })).s, 200);
  assert.equal((await out('join', { ...user('z@x.test', 'Zed'), token })).s, 400, 'an invitation works once');
  assert.deepEqual((await va('tasks')).b, []);
  for (const p of ['clients', 'runs', `clients/${cl[0].id}`]) assert.equal((await va(p)).s, 403, p);
  assert.equal((await va('run', {})).s, 403); assert.equal((await va('me')).b.settings, undefined);
  const hers = list.find(t => t.assignee === 'Mia'), sams = list.find(t => t.assignee === 'Sam');
  assert.equal((await va(`tasks/${hers.id}/move`, { move: 'approve' })).s, 403);
  for (const t of [hers, sams]) assert.equal((await a(`tasks/${t.id}/move`, { move: 'approve' })).s, 200);
  const seen = (await va('tasks')).b; assert.deepEqual(seen.map(t => t.id), [hers.id]); assert.deepEqual(seen[0].sources, []);
  assert.equal((await va(`tasks/${sams.id}/move`, { move: 'start' })).s, 404);
  assert.deepEqual(list.map(t => t.signal).sort(), ['check', 'late', 'reply', 'reply', 'stuck', 'today']);
  assert.deepEqual(cl.find(c => c.name.startsWith('Cedar')).facts.map(f => f.type).sort(), ['overdue', 'unanswered']);
  assert.equal((await va(`tasks/${sams.id}/tick`, { step: 0, on: true })).s, 404); assert.equal((await va(`tasks/${hers.id}/tick`, { step: 9, on: true })).s, 400);
  assert.equal((await va(`tasks/${hers.id}/tick`, { step: 0, on: true })).s, 200); assert.deepEqual((await va('tasks')).b[0].ticks, [0]);
  for (const p of ['assign', 'edit']) assert.equal((await va(`tasks/${hers.id}/${p}`, {})).s, 403, p);
  assert.equal((await a(`tasks/${sams.id}/assign`, { assignee: 'Stranger' })).s, 400); assert.equal((await a(`tasks/${sams.id}/assign`, { assignee: 'Ann' })).s, 200);
  assert.equal((await va(`tasks/${hers.id}/move`, { move: 'unapprove' })).s, 403);
  for (const [move, note, want] of [['unapprove', '', 'suggested'], ['reject', 'no', 'rejected'], ['restore', '', 'suggested'], ['approve', '', 'approved']]) { assert.equal((await a(`tasks/${sams.id}/move`, { move, note })).s, 200, move); assert.equal((await a('tasks')).b.find(t => t.id === sams.id).state, want); }
  assert.equal((await va(`tasks/${hers.id}/move`, { move: 'submit' })).s, 400, 'finishing needs a delivery note');
  assert.equal((await va(`tasks/${hers.id}/move`, { move: 'submit', note: 'Done, see file' })).s, 200);
  assert.equal((await va(`tasks/${hers.id}/move`, { move: 'accept' })).s, 403); assert.equal((await a(`tasks/${hers.id}/move`, { move: 'accept' })).s, 200);
  assert.equal((await a(`tasks/${hers.id}/move`, { move: 'constructor' })).s, 400);
  assert.equal((await a(`clients/${cl[0].id}/delete`, {})).s, 200); assert.equal((await a('clients')).b.length, 2); assert.ok(!(await a('tasks')).b.some(t => t.client_id === cl[0].id));
  const mia = (await a('me')).b.team.find(t => t.name === 'mia'); await a(`team/${mia.id}/remove`, {}); assert.equal((await va('tasks')).s, 401);

  assert.equal((await fetch(base + '/api/logout', { method: 'POST', body: '{}' })).status, 415);
  const codes = []; for (let i = 0; i < 5; i++) codes.push((await out('login', { email: 'a@x.test', password: 'wrong' })).s);
  assert.deepEqual(codes, [401, 401, 401, 401, 429]);
  srv.close(); srv.closeAllConnections();
});
