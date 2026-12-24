import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
create table if not exists workspaces(
  id integer primary key, name text not null, tz text not null default 'UTC',
  run_time text not null default '07:00', date_order text not null default 'mdy',
  stuck_days integer not null default 5, use_ai integer not null default 0,
  sheet_id text, sheet_gid text, created_at text not null);
create table if not exists users(
  id integer primary key, ws integer not null references workspaces(id), email text not null unique collate nocase,
  name text not null, role text not null check(role in ('owner','assistant')), pw text not null);
create table if not exists sessions(token text primary key, user_id integer not null references users(id), expires integer not null);
create table if not exists invites(token text primary key, ws integer not null references workspaces(id), expires integer not null);
create table if not exists clients(
  id integer primary key, ws integer not null references workspaces(id), name text not null collate nocase,
  notes text not null default '', contacts text not null default '',
  added integer not null default (unixepoch()), unique(ws,name));
create table if not exists rows(
  id integer primary key, ws integer not null, client_id integer not null references clients(id), key text not null,
  title text not null, assignee text not null, status text not null, state text not null, due text, updated text,
  requested text not null, delivered text not null, first_seen text not null, changed_at text, unique(ws,key));
create table if not exists messages(
  id integer primary key, ws integer not null, client_id integer not null references clients(id),
  kind text not null check(kind in ('email','meeting')), title text not null, sender text not null,
  from_client integer not null, date text not null, body text not null, reviewed integer not null default 0,
  other integer not null default 0, at integer, thread text, ext_id text);
create table if not exists skipped(ws integer not null, client_id integer not null, ext_id text not null, deleted integer not null, primary key(ws,client_id,ext_id)) without rowid;
create table if not exists google(ws integer primary key references workspaces(id), email text not null, token text not null, last_sync integer, error text);
create table if not exists google_states(state text primary key, user_id integer not null, expires integer not null);
create table if not exists tasks(
  id integer primary key, ws integer not null, client_id integer not null references clients(id), run_id integer,
  key text not null, title text not null, why text not null, steps text not null, done_when text not null,
  priority text not null, assignee text not null default '', state text not null default 'suggested',
  sources text not null, origin text not null, kind text not null default 'task',
  submission text not null default '', ticks text not null default '[]', reason text not null default '', check_note text,
  created_on text not null, changed_on text not null);
create table if not exists runs(
  id integer primary key, ws integer not null, local_date text not null, trigger text not null, state text not null,
  started integer not null, finished integer, created integer not null default 0, mode text not null default 'rules',
  warnings text not null default '[]', cost real not null default 0, error text);
create index if not exists tasks_ws on tasks(ws,state);
create index if not exists messages_client on messages(ws,client_id,date);
`;

export function openDb(file) {
  const raw = new DatabaseSync(file);
  raw.exec('pragma journal_mode=wal; pragma foreign_keys=on; pragma busy_timeout=5000;');
  raw.exec(SCHEMA);
  // Databases made by the first version lack these columns.
  const add = (table, column, type) => { if (!raw.prepare(`pragma table_info(${table})`).all().some(c => c.name === column)) raw.exec(`alter table ${table} add column ${column} ${type}`); };
  add('clients', 'contacts', "text not null default ''"); add('messages', 'other', 'integer not null default 0');
  add('tasks', 'ticks', "text not null default '[]'");
  add('messages', 'at', 'integer'); add('messages', 'thread', 'text'); add('messages', 'ext_id', 'text');
  raw.exec('create unique index if not exists messages_ext on messages(ws,client_id,ext_id) where ext_id is not null');
  // A run that was going when the app stopped can never finish.
  raw.exec("update runs set state='failed', error='The app stopped during this run', finished=started where state='running'");
  return {
    all: (sql, ...p) => raw.prepare(sql).all(...p),
    get: (sql, ...p) => raw.prepare(sql).get(...p),
    run: (sql, ...p) => raw.prepare(sql).run(...p),
    tx(fn) {
      raw.exec('begin immediate');
      try { const out = fn(); raw.exec('commit'); return out; } catch (e) { raw.exec('rollback'); throw e; }
    },
    close: () => raw.close(),
  };
}
