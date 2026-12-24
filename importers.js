import { createHash } from 'node:crypto';
import { parseDate } from './dates.js';

export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0];
  const sep = first.includes('\t') ? '\t' : first.split(';').length > first.split(',').length ? ';' : ',';
  const out = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); out.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (quoted) throw new Error('A quoted cell is never closed. The file may be cut short.');
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); out.push(row); }
  return out.filter(r => r.some(c => c.trim()));
}

const COLUMNS = {
  id: ['id', 'task id', 'ref', '#'],
  client: ['client', 'client name', 'customer', 'account'],
  title: ['task', 'task name', 'title', 'item', 'to do', 'todo'],
  assignee: ['assignee', 'assigned to', 'owner', 'va', 'who', 'responsible'],
  status: ['status', 'state', 'progress'],
  due: ['due', 'due date', 'deadline', 'due by'],
  updated: ['updated', 'last updated', 'last update', 'last touched', 'modified'],
  requested: ['requested', 'request', 'brief', 'what was asked', 'description', 'details', 'scope'],
  delivered: ['delivered', 'delivery', 'result', 'what was done', 'proof', 'outcome', 'completion notes'],
};
export function rowState(status) {
  const s = status.trim().toLowerCase();
  if (/^(not|in)[ -](done|complete|completed|finished)|^incomplete/.test(s)) return 'open';
  if (/^(done|completed?|finished|closed|delivered|shipped)\b/.test(s)) return 'done';
  if (/^(cancel|dropped|n\/a|archived)/.test(s)) return 'cancelled';
  if (/^(blocked|stuck|waiting|on hold|paused)/.test(s)) return 'blocked';
  return 'open';
}

export function parseTracker(text, order) {
  const [head, ...body] = parseCsv(text);
  if (!head) throw new Error('The tracker is empty.');
  const names = head.map(h => h.trim().toLowerCase());
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([k, list]) => [k, names.findIndex(n => list.includes(n))]));
  const missing = ['client', 'title', 'status'].filter(k => at[k] < 0).map(k => (k === 'title' ? 'Task' : k[0].toUpperCase() + k.slice(1)));
  if (missing.length) throw new Error(`The tracker needs these columns: ${missing.join(', ')}. Found: ${head.join(', ').slice(0, 200)}`);
  const warnings = [], rows = [], seen = new Map();
  body.forEach((r, i) => {
    const v = k => (at[k] < 0 ? '' : (r[at[k]] ?? '').trim());
    if (!v('client') || !v('title')) { warnings.push(`Row ${i + 2} was skipped because it has no client or task.`); return; }
    const date = k => {
      const d = parseDate(v(k), order);
      if (d === null) warnings.push(`Row ${i + 2}: the ${k} date "${v(k).slice(0, 40)}" could not be read.`);
      return d || null;
    };
    let key = v('id') ? 'id:' + v('id') : 'h:' + createHash('sha256').update(`${v('client')}\n${v('title')}`.toLowerCase()).digest('hex').slice(0, 20);
    const n = (seen.get(key) ?? 0) + 1; seen.set(key, n);
    if (n > 1) { warnings.push(`Row ${i + 2} repeats an earlier ${v('id') ? 'ID' : 'client and task name'}.`); key += `#${n}`; }
    rows.push({ key, client: v('client'), title: v('title'), assignee: v('assignee'), status: v('status'), state: rowState(v('status')),
      due: date('due'), updated: date('updated'), requested: v('requested'), delivered: v('delivered') });
  });
  // An empty sheet is more likely a mistake than a finished workload, so the last good copy is kept.
  if (!rows.length) throw new Error('The tracker has headings but no usable rows, so the last copy was kept.');
  return { rows, warnings };
}

export function saveTracker(db, ws, { rows }, today) {
  return db.tx(() => {
    const old = new Map(db.all('select * from rows where ws=?', ws).map(r => [r.key, r]));
    for (const r of rows) {
      db.run('insert or ignore into clients(ws,name) values(?,?)', ws, r.client);
      const client = db.get('select id from clients where ws=? and name=?', ws, r.client).id;
      const o = old.get(r.key); old.delete(r.key);
      const changed = o && ['title', 'assignee', 'status', 'due', 'updated', 'requested', 'delivered'].some(k => o[k] !== r[k]);
      if (!o) db.run(`insert into rows(ws,client_id,key,title,assignee,status,state,due,updated,requested,delivered,first_seen) values(?,?,?,?,?,?,?,?,?,?,?,?)`,
        ws, client, r.key, r.title, r.assignee, r.status, r.state, r.due, r.updated, r.requested, r.delivered, today);
      else db.run('update rows set client_id=?,title=?,assignee=?,status=?,state=?,due=?,updated=?,requested=?,delivered=?,changed_at=? where id=? and ws=?',
        client, r.title, r.assignee, r.status, r.state, r.due, r.updated, r.requested, r.delivered, changed ? today : o.changed_at, o.id, ws);
    }
    for (const r of old.values()) db.run('delete from rows where id=? and ws=?', r.id, ws);
    return rows.length;
  });
}

/** Only the sheet's ID is kept. The address is always built here, so a customer cannot make the server call another site. */
export function parseSheetLink(link) {
  const m = String(link).match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]{20,100})(?:[/?#]|$)/);
  if (!m) throw new Error('That is not a Google Sheets link.');
  return { id: m[1], gid: link.match(/[#?&]gid=(\d{1,12})/)?.[1] ?? '0' };
}
export async function fetchSheet({ id, gid }, fetcher = fetch) {
  const res = await fetcher(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`, { signal: AbortSignal.timeout(20000) });
  if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/csv')) {
    await res.body?.cancel();
    throw new Error('Google did not share this sheet. Set it to "Anyone with the link can view" and check the link.');
  }
  const parts = []; let size = 0;
  for await (const chunk of res.body) {
    if ((size += chunk.length) > 5e6) throw new Error('The sheet is larger than 5 MB.');
    parts.push(chunk);
  }
  return Buffer.concat(parts).toString('utf8');
}
