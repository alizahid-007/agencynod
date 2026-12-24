import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../db.js';
import { createApp } from '../server.js';
import { runWorkspace } from '../engine.js';
import { addresses, connect, htmlToText, parseContacts, readBody, syncGmail } from '../gmail.js';
import { fakeGoogle, mail } from './fake-google.js';

const NOW = new Date('2026-12-24T12:00:00Z'), DAY = '2026-12-24';
async function linked(mails, contacts = 'cedar.test') {
  const db = openDb(':memory:'), g = fakeGoogle(mails);
  db.run("insert into workspaces(id,name,created_at) values(1,'A','x'),(2,'B','x')");
  db.run("insert into clients(id,ws,name,contacts) values(1,1,'Cedar',?)", contacts);
  await connect(db, g, 1, 'good');
  return { db, g, sync: () => syncGmail(db, g, 1, NOW), saved: () => db.all('select * from messages order by at') };
}
const DANA = 'Dana <dana@cedar.test>', US = 'Team <team@agency.test>';

test('contacts: shared mail domains, your own team and bad text are refused', () => {
  assert.deepEqual(parseContacts('Dana@Cedar.test, cedar.test\n@roof.co.uk', ['me@agency.test']), ['dana@cedar.test', 'cedar.test', 'roof.co.uk']);
  for (const x of ['gmail.com', 'agency.test', 'me@agency.test', 'x} OR in:anywhere', 'cedar', 'a@b@c.test']) assert.throws(() => parseContacts(x, ['me@agency.test']), x);
  assert.deepEqual(parseContacts('lee@gmail.com'), ['lee@gmail.com']);
});
test('addresses: names that look like addresses are ignored', () => {
  assert.deepEqual(addresses('"x@fake.test, Bob" <Bob@Real.test>, al@b.test'), ['bob@real.test', 'al@b.test']);
});
test('import: right people only, nothing twice, automatic replies and drafts left out', async () => {
  const { sync, saved, g } = await linked([
    mail('1', DANA, US, 'Hello', 'Hi there', '2026-12-20T10:00:00Z'), mail('2', US, DANA, 'Re: Hello', 'Hi Dana', '2026-12-21T10:00:00Z', { labels: ['SENT'] }),
    mail('3', 'Bank <no@bank.test>', US, 'Private', 'secret', '2026-12-21T11:00:00Z'), mail('4', '"dana@cedar.test" <x@evil.test>', US, 'Fake', 'pay me', '2026-12-21T12:00:00Z'),
    mail('5', DANA, US, 'Out of office', 'away', '2026-12-22T10:00:00Z', { headers: [['Auto-Submitted', 'auto-replied']] }), mail('6', US, DANA, 'Draft', 'x', '2026-12-22T11:00:00Z', { labels: ['DRAFT'] }),
    mail('7', DANA, US, 'Trash', 'x', '2026-12-22T11:00:00Z', { labels: ['TRASH'] }), mail('8', 'Eve <eve@notcedar.test>', US, 'Close name', 'x', '2026-12-22T11:00:00Z')]);
  assert.equal((await sync()).count, 2); assert.equal((await sync()).count, 0);
  assert.deepEqual(saved().map(m => [m.title, m.from_client, m.other]), [['Hello', 1, 0], ['Re: Hello', 0, 0]]);
  assert.match(g.calls.find(c => c.q).q, /^after:\d+ \{from:cedar\.test to:cedar\.test cc:cedar\.test\}$/);
});
test('waiting for a reply: same day order, and a third party does not count as an answer', async () => {
  const run = async mails => { const { db, g } = await linked(mails); await runWorkspace(db, 1, 'manual', { today: DAY, google: g, now: NOW }); return db.all('select title from tasks').map(t => t.title); };
  const q = mail('1', DANA, US, 'Question', 'When?', '2026-12-22T10:00:00Z', { thread: 't' });
  assert.deepEqual(await run([q]), ['Reply to "Question"']);
  assert.deepEqual(await run([mail('2', US, DANA, 'Other subject', 'Now', '2026-12-22T10:05:00Z', { thread: 't' }), q]), []);
  assert.deepEqual(await run([q, mail('2', 'Vendor <v@vendor.test>', DANA, 'Re: Question', 'I can help', '2026-12-22T10:05:00Z', { thread: 't' })]), ['Reply to "Question"']);
  assert.deepEqual(await run([q, mail('2', 'Colleague <c@agency.test>', DANA, 'Re: Question', 'Friday', '2026-12-22T10:05:00Z', { thread: 't' })]), []);
});
test('a big mailbox is read in parts and nothing is lost', async () => {
  const { sync, saved, g } = await linked(Array.from({ length: 230 }, (_, i) => mail('m' + i, DANA, US, 'S' + i, 'b', new Date(Date.parse('2026-12-01T00:00:00Z') + i * 60e3).toISOString())));
  g.pageSize = 500;
  const first = await sync(); assert.equal(first.count, 200); assert.match(first.warnings[0], /newest 200/); assert.equal(saved()[0].title, 'S30');
  assert.equal((await sync()).count, 30); assert.equal(saved().length, 230);
});
test('trouble: busy is retried; ended access is shown and never stops the morning run', async () => {
  const { db, g, sync } = await linked([mail('1', DANA, US, 'Hello', 'Hi', '2026-12-20T10:00:00Z')]);
  g.fail = [429, 503]; assert.equal((await sync()).count, 1);
  g.ended = true; const run = await runWorkspace(db, 1, 'manual', { today: DAY, google: g, now: NOW });
  assert.equal(run.state, 'warnings'); assert.equal(run.created, 1); assert.match(run.warnings, /Connect Gmail again/); assert.match(db.get('select error from google').error, /has ended/);
  g.ended = false; await sync(); assert.equal(db.get('select error from google').error, null);
});
test('stored access is encrypted and useless to another customer', async () => {
  const { db, g } = await linked([]); const row = db.get('select * from google');
  assert.ok(!JSON.stringify(row).includes('refresh-secret')); assert.equal(row.email, 'team@agency.test');
  db.run('insert into google(ws,email,token) values(2,?,?)', row.email, row.token);
  assert.match((await syncGmail(db, g, 2, NOW)).warnings[0], /cannot be opened/);
});
test('email text: plain first, web pages, old letters, quotes and attachments', () => {
  const part = (mimeType, text, more) => ({ mimeType, filename: '', body: { data: Buffer.from(text, more?.enc ?? 'utf8').toString('base64url') }, headers: more?.headers });
  assert.equal(readBody({ mimeType: 'multipart/mixed', filename: '', parts: [{ mimeType: 'multipart/alternative', filename: '', parts: [part('text/plain', 'Plain é'), part('text/html', '<b>Web</b>')] }, { mimeType: 'application/pdf', filename: 'plan.pdf', body: {} }] }), 'Plain é\n\n[Attachments, not read: plan.pdf]'.replace('\n\n', '\n'));
  assert.equal(readBody(part('text/html', '<style>p{}</style><p>Hi&nbsp;Dana &amp; co</p><script>x</script><ul><li>One<li>Two</ul>')).trim(), 'Hi Dana & co\n\n- One\n- Two');
  assert.equal(readBody(part('text/plain', 'caf\xe9', { enc: 'latin1', headers: [{ name: 'Content-Type', value: 'text/plain; charset=iso-8859-1' }] })), 'café');
  assert.equal(readBody(part('text/plain', 'Yes please\n\nOn Mon, Dec 21, 2026 at 9:00 AM Team <t@a.test>\nwrote:\n> Shall we?\n> Bye\n')), 'Yes please');
  assert.equal(readBody(part('text/plain', '> Shall we?\nYes\n> When?\nFriday')), '> Shall we?\nYes\n> When?\nFriday', 'answers between quotes are kept');
});
test('hostile emails cannot freeze the app', () => {
  const t = Date.now();
  for (const s of ['<', '<!--', '<style', '<br ', '&#', ' ', '\n>', 'On wrote: ', '<li']) { htmlToText(s.repeat(3e5)); for (const mimeType of ['text/plain', 'text/html']) readBody({ mimeType, filename: '', body: { data: Buffer.from(s.repeat(3e5)).toString('base64url') } }); }
  for (const s of ['a', '"', '"\\', 'a@', 'a.']) addresses(s.repeat(1e5));
  assert.ok(Date.now() - t < 8000, `took ${Date.now() - t} ms`);
});
test('a database from the first version is upgraded', () => {
  const dir = mkdtempSync(join(tmpdir(), 'md-')), file = join(dir, 'a.db'), old = new DatabaseSync(file);
  old.exec(`create table clients(id integer primary key, ws integer, name text, notes text, added integer); insert into clients values(1,1,'Cedar','',0);
    create table messages(id integer primary key, ws integer, client_id integer, kind text, title text, sender text, from_client integer, date text, body text, reviewed integer); insert into messages values(1,1,1,'email','T','S',1,'2026-12-20','B',0);`); old.close();
  for (let i = 0; i < 2; i++) { const db = openDb(file); assert.equal(db.get('select contacts from clients').contacts, ''); assert.equal(db.get('select other from messages').other, 0); db.close(); }
  rmSync(dir, { recursive: true });
});
test('web: only the person who started can finish, once; other customers and assistants are kept out', async () => {
  const g = fakeGoogle([mail('1', DANA, US, 'Hello', 'Hi', new Date(Date.now() - 2 * 864e5).toISOString())]), db = openDb(':memory:'), srv = createApp(db, { google: g });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const person = async (email, path = 'signup', more = {}) => { let c = ''; const go = async (p, body) => { const r = await fetch(base + '/api/' + p, body === undefined ? { headers: { cookie: c } } : { method: 'POST', headers: { cookie: c, 'content-type': 'application/json' }, body: JSON.stringify(body) }); c = r.headers.get('set-cookie')?.split(';')[0] ?? c; return { s: r.status, b: await r.json() }; };
    assert.equal((await go(path, { email, name: email[0], password: 'long password 1', workspace: 'W', tz: 'UTC', ...more })).s, 200); return go; };
  const a = await person('a@agency.test'), b = await person('b@other.test'), va = await person('v@agency.test', 'join', { token: (await a('invites', {})).b.token });
  for (const p of ['start', 'finish', 'sync', 'disconnect']) assert.equal((await va('google/' + p, {})).s, 403, p);
  const url = new URL((await a('google/start', {})).b.url), state = url.searchParams.get('state');
  assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.readonly'); assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:4880/google/callback');
  assert.equal((await b('google/finish', { state, code: 'good' })).s, 400, 'someone else cannot use the link');
  g.scope = 'openid'; assert.match((await a('google/finish', { state, code: 'good' })).b.error, /not ticked/); g.scope = 'https://www.googleapis.com/auth/gmail.readonly';
  assert.equal((await a('google/finish', { state, code: 'good' })).s, 400, 'a link works once');
  const again = new URL((await a('google/start', {})).b.url).searchParams.get('state'); assert.equal((await a('google/finish', { state: again, code: 'good' })).s, 200);
  assert.equal((await fetch(base + '/google/callback?code=x&state=y')).status, 200);
  const { id } = (await a('clients', { name: 'Cedar' })).b, other = (await a('clients', { name: 'Two' })).b.id;
  assert.equal((await b(`clients/${id}/contacts`, { contacts: 'x.test' })).s, 404); assert.equal((await a(`clients/${id}/contacts`, { contacts: 'cedar.test' })).s, 200);
  assert.match((await a(`clients/${other}/contacts`, { contacts: 'cedar.test' })).b.error, /already belongs to Cedar/); assert.equal((await a(`clients/${other}/contacts`, { contacts: 'agency.test' })).s, 400);
  assert.equal((await a('google/sync', {})).b.count, 1); assert.equal((await b('google/sync', {})).s, 400); assert.equal((await b('me')).b.google.email, undefined);
  const me = JSON.stringify((await a('me')).b); assert.ok(!/token|refresh/.test(me));
  const m = (await a('clients/' + id)).b.messages[0]; await a(`messages/${m.id}/delete`, {}); await a(`clients/${id}/contacts`, { contacts: 'cedar.test\nroof.test' });
  assert.equal((await a('google/sync', {})).b.count, 0, 'a deleted email does not come back');
  assert.equal((await a('google/disconnect', {})).b.revoked, true); assert.equal(g.calls.at(-1).form.token, 'refresh-secret'); assert.equal((await a('me')).b.google.email, undefined);
  srv.close(); srv.closeAllConnections();
});
