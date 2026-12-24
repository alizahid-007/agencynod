import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { addDays, localNow } from './dates.js';

const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const DAYS = 30, MAX_NEW = 200, MAX_BODY = 300_000;
const PUBLIC_MAIL = new Set('gmail.com googlemail.com outlook.com hotmail.com live.com msn.com yahoo.com ymail.com icloud.com me.com mac.com aol.com proton.me protonmail.com gmx.com gmx.net mail.com zoho.com yandex.com comcast.net att.net verizon.net'.split(' '));
const problem = message => Object.assign(new Error(message), { safe: true, status: 400 });
const domainOf = a => a.slice(a.lastIndexOf('@') + 1);

// ---------- Set-up and stored access ----------

/** null until the server owner adds a Google client ID and secret. */
export function googleFromEnv(dataDir, port) {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: secret } = process.env;
  if (!clientId || !secret) return null;
  let key;
  if (process.env.TOKEN_KEY) key = Buffer.from(process.env.TOKEN_KEY, 'base64');
  else {
    const file = `${dataDir}/token.key`;
    if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' });
    key = Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
  }
  if (key.length !== 32) throw new Error('TOKEN_KEY must be 32 random bytes in base64.');
  return { clientId, secret, key, appUrl: (process.env.APP_URL ?? `http://localhost:${port}`).replace(/\/+$/, ''), fetcher: fetch };
}
// The workspace number is tied into the encryption, so a stored token cannot be moved to another customer.
function seal(g, ws, text) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', g.key, iv).setAAD(Buffer.from(`ws:${ws}`));
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
function unseal(g, ws, sealed) {
  const b = Buffer.from(sealed, 'base64'), d = createDecipheriv('aes-256-gcm', g.key, b.subarray(0, 12)).setAAD(Buffer.from(`ws:${ws}`)).setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

const redirect = g => `${g.appUrl}/google/callback`;
export const consentUrl = (g, state) => (g.authUrl ?? 'https://accounts.google.com/o/oauth2/v2/auth') + '?' + new URLSearchParams({
  client_id: g.clientId, redirect_uri: redirect(g), response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', state });

const post = (g, url, form) => g.fetcher(url, { method: 'POST', body: new URLSearchParams(form), signal: AbortSignal.timeout(20000) });
async function token(g, form) {
  const r = await post(g, 'https://oauth2.googleapis.com/token', { client_id: g.clientId, client_secret: g.secret, ...form });
  const out = await r.json().catch(() => ({}));
  if (r.ok && out.access_token) return out;
  console.error('Google token request failed:', r.status, out.error ?? '');
  throw Object.assign(problem(out.error === 'invalid_grant' ? 'Google access has ended. Connect Gmail again in Settings.' : 'Google did not accept the request. Check the Google set-up on the server.'), { ended: out.error === 'invalid_grant' });
}
async function call(g, access, path) {
  for (let attempt = 0; ; attempt++) {
    const r = await g.fetcher(API + path, { headers: { authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(30000) });
    if (r.ok) return r.json();
    const text = await r.text();
    if (r.status === 404) return null; // deleted since it was listed
    const busy = r.status === 429 || r.status >= 500 || (r.status === 403 && /rateLimitExceeded/i.test(text));
    if (!busy || attempt >= 3) {
      console.error('Gmail request failed:', r.status);
      throw problem(busy ? 'Gmail is busy. The rest will be read next time.' : /accessNotConfigured|SERVICE_DISABLED/.test(text) ? 'The Gmail API is not turned on in the Google project.' : `Gmail refused the request (${r.status}).`);
    }
    await new Promise(ok => setTimeout(ok, (g.waitMs ?? 1000) * 2 ** attempt));
  }
}

export async function connect(db, g, ws, code) {
  const t = await token(g, { grant_type: 'authorization_code', code, redirect_uri: redirect(g) });
  // Google lets people untick a permission, so check what was really given.
  if (!(t.scope ?? '').split(' ').includes(SCOPE)) throw problem('Gmail access was not ticked on the Google page. Connect again and tick it.');
  if (!t.refresh_token) throw problem('Google did not give lasting access. Connect again.');
  const email = (await call(g, t.access_token, '/profile')).emailAddress.toLowerCase();
  db.run('insert or replace into google(ws,email,token,last_sync,error) values(?,?,?,null,null)', ws, email, seal(g, ws, t.refresh_token));
  return email;
}
export async function disconnect(db, g, ws) {
  const row = db.get('select token from google where ws=?', ws);
  db.run('delete from google where ws=?', ws); // stops here even if Google cannot be reached
  if (!row || !g) return !row;
  try { return (await post(g, 'https://oauth2.googleapis.com/revoke', { token: unseal(g, ws, row.token) })).ok; } catch { return false; }
}

// ---------- Which emails belong to which client ----------

export function parseContacts(text, ownAddresses = []) {
  const list = [...new Set(String(text ?? '').toLowerCase().split(/[\s,;]+/).map(s => s.replace(/^@/, '')).filter(Boolean))];
  if (list.length > 40) throw problem('Use at most 40 addresses for each client.');
  const own = new Set(ownAddresses.map(a => domainOf(a.toLowerCase())));
  for (const c of list) {
    if (!/^([a-z0-9._%+'-]+@)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(c)) throw problem(`"${c.slice(0, 80)}" is not an email address or a company domain.`);
    if (!c.includes('@') && PUBLIC_MAIL.has(c)) throw problem(`"${c}" is used by many people. Enter the client's full email address.`);
    if (ownAddresses.some(a => a.toLowerCase() === c) || (!c.includes('@') && own.has(c))) throw problem(`"${c}" is your own team. Enter the client's address.`);
  }
  return list;
}
const matches = (contacts, address) => contacts.includes(address) || contacts.some(c => !c.includes('@') && (domainOf(address) === c || domainOf(address).endsWith('.' + c)));
export const addresses = header => (String(header ?? '').slice(0, 20000).replace(/"(\\.|[^"\\])*"/g, '').match(/[\w.!#$%&'*+/=?^`{|}~-]{1,64}@[\w-]{1,63}(\.[\w-]{1,63}){1,8}/g) ?? []).map(a => a.toLowerCase());
/** The address in <...> is the real one. A name can be written to look like another address. */
const senderOf = header => addresses(String(header ?? '').match(/<([^<>]*)>\s*$/)?.[1] ?? header)[0] ?? '';

// ---------- Reading an email ----------

const header = (part, name) => part.headers?.find(h => h.name.toLowerCase() === name)?.value ?? '';
function decode(part) {
  const bytes = Buffer.from(part.body.data, 'base64url');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch {
    const charset = header(part, 'content-type').match(/charset="?([\w-]+)/i)?.[1] ?? 'windows-1252';
    try { return new TextDecoder(charset).decode(bytes); } catch { return bytes.toString('latin1'); }
  }
}
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c', ndash: '\u2013', mdash: '\u2014', hellip: '\u2026' };
// Anyone can send a hostile email, so every step here takes time in proportion to its length and no more.
function cut(html, open, close) {
  const low = html.toLowerCase(), out = []; let at = 0;
  for (;;) {
    const a = low.indexOf(open, at); if (a < 0) { out.push(html.slice(at)); break; }
    out.push(html.slice(at, a)); const b = low.indexOf(close, a + open.length); if (b < 0) break;
    at = b + close.length;
  }
  return out.join('');
}
export const htmlToText = html => [['<!--', '-->'], ['<head>', '</head>'], ['<style', '</style>'], ['<script', '</script>'], ['<title', '</title>']].reduce((h, [a, b]) => cut(h, a, b), html).replace(/\s+/g, ' ')
  .replace(/<li\b[^<>]*>/gi, '\n- ').replace(/<br\b[^<>]*>|<\/(p|div|tr|h\d|ul|ol|table|blockquote)\s*>/gi, '\n').replace(/<[^<>]*>/g, '')
  .replace(/&(#x[\da-f]{1,6}|#\d{1,7}|\w{1,10});/gi, (all, e) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : +e.slice(1); return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
/** Drops the copy of the earlier email only when nothing new was written below it. */
function trimQuote(text) {
  const lines = text.split('\n'); let end = lines.length, quoted = 0;
  while (end && (/^\s*>/.test(lines[end - 1]) || !lines[end - 1].trim())) { if (lines[end - 1].trim()) quoted++; end--; }
  if (!quoted) return text;
  for (let back = 1; back <= 3 && end - back >= 0; back++) if (/^On .*\bwrote:$/.test(lines.slice(end - back, end).join(' ').trim().slice(0, 1000))) { end -= back; break; }
  const kept = lines.slice(0, end).join('\n').trim();
  return kept || text;
}
export function readBody(payload) {
  const plain = [], html = [], files = []; let unread = false;
  (function walk(p) {
    if (p.filename) files.push(p.filename);
    else if (p.mimeType === 'text/plain' || p.mimeType === 'text/html') { if (p.body?.data) (p.mimeType === 'text/plain' ? plain : html).push(decode(p)); else if (p.body?.attachmentId) unread = true; }
    else p.parts?.forEach(walk);
  })(payload);
  const plainText = plain.join('\n').slice(0, 2e6).trim();
  let text = trimQuote((plainText || htmlToText(html.join('\n').slice(0, 2e6))).replace(/\r/g, '')).split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length > MAX_BODY || unread) text = text.slice(0, MAX_BODY) + '\n[Part of this email was too long to import.]';
  if (files.length) text += `\n[Attachments, not read: ${files.join(', ').slice(0, 1000)}]`;
  return text.trim() || '[This email has no text.]';
}

// ---------- Import ----------

export async function syncGmail(db, g, wsId, now = new Date()) {
  const conn = db.get('select * from google where ws=?', wsId), warnings = [];
  if (!conn) return { count: 0, warnings };
  let count = 0;
  try {
    if (!g) throw problem('Google is no longer set up on this server.');
    let refresh; try { refresh = unseal(g, wsId, conn.token); } catch { throw problem('The saved Google access cannot be opened. Connect Gmail again in Settings.'); }
    const access = (await token(g, { grant_type: 'refresh_token', refresh_token: refresh })).access_token;
    const tz = db.get('select tz from workspaces where id=?', wsId).tz;
    const team = new Set([conn.email, ...db.all('select email from users where ws=?', wsId).map(u => u.email.toLowerCase())]);
    const ownDomain = PUBLIC_MAIL.has(domainOf(conn.email)) ? null : domainOf(conn.email);
    const clients = db.all("select id,name,contacts from clients where ws=? and contacts<>'' order by name", wsId).map(c => ({ ...c, contacts: c.contacts.split('\n') }));
    if (!clients.length) warnings.push('Gmail is connected, but no client has an email address yet, so no email was read. Add them under Clients.');
    const after = Date.parse(addDays(localNow(tz, now).date, -DAYS)) / 1000;
    for (const client of clients) {
      const known = new Set([...db.all('select ext_id from messages where ws=? and client_id=? and ext_id is not null', wsId, client.id), ...db.all('select ext_id from skipped where ws=? and client_id=?', wsId, client.id)].map(m => m.ext_id));
      const fresh = []; let page = '';
      const q = `after:${after} {${client.contacts.flatMap(c => [`from:${c}`, `to:${c}`, `cc:${c}`]).join(' ')}}`;
      do {
        const list = await call(g, access, '/messages?' + new URLSearchParams({ q, maxResults: '500', ...(page && { pageToken: page }) }));
        fresh.push(...(list?.messages ?? []).map(m => m.id).filter(id => !known.has(id)));
        page = list?.nextPageToken ?? '';
      } while (page && fresh.length <= MAX_NEW);
      if (fresh.length > MAX_NEW) warnings.push(`${client.name}: only the newest ${MAX_NEW} new emails were read. The rest follow next time.`);
      const ids = fresh.slice(0, MAX_NEW), skip = id => db.run('insert or ignore into skipped values(?,?,?,0)', wsId, client.id, id);
      for (let i = 0; i < ids.length; i += 5) {
        const batch = await Promise.all(ids.slice(i, i + 5).map(id => call(g, access, `/messages/${encodeURIComponent(id)}?format=full`)));
        // Disconnecting or removing the client while this runs must stop the import.
        if (!db.get('select 1 from google where ws=? and token=?', wsId, conn.token)) return { count, warnings: ['Gmail was disconnected while email was being read.'] };
        for (const m of batch.filter(Boolean)) {
          const labels = m.labelIds ?? [], from = senderOf(header(m.payload, 'from')), auto = header(m.payload, 'auto-submitted').toLowerCase();
          const people = [from, ...addresses(header(m.payload, 'to')), ...addresses(header(m.payload, 'cc'))];
          if (labels.includes('DRAFT')) continue; // may still be sent later
          // Gmail's search is loose, so the addresses are checked again here. Automatic replies are not client requests.
          if (labels.some(l => l === 'SPAM' || l === 'TRASH') || !people.some(p => matches(client.contacts, p)) || (auto && auto !== 'no')) { skip(m.id); continue; }
          const ours = labels.includes('SENT') || team.has(from) || (ownDomain && domainOf(from) === ownDomain);
          const theirs = !ours && matches(client.contacts, from), at = Number(m.internalDate);
          count += Number(db.run(`insert or ignore into messages(ws,client_id,kind,title,sender,from_client,other,date,at,thread,ext_id,body) values(?,?,'email',?,?,?,?,?,?,?,?,?)`,
            wsId, client.id, header(m.payload, 'subject').trim().slice(0, 300) || '(no subject)', header(m.payload, 'from').slice(0, 200), theirs ? 1 : 0, ours || theirs ? 0 : 1,
            localNow(tz, new Date(at)).date, at, m.threadId, m.id, readBody(m.payload)).changes);
        }
      }
    }
    db.run('update google set last_sync=?, error=null where ws=? and token=?', now.getTime(), wsId, conn.token);
  } catch (e) {
    if (!e.safe) console.error('Gmail import failed:', e.name);
    const text = e.safe ? e.message : 'Gmail could not be reached.';
    db.run('update google set error=? where ws=? and token=?', text, wsId, conn.token);
    warnings.push(`New email could not be read. ${text}`);
    return { count, warnings, failed: true };
  }
  return { count, warnings };
}
