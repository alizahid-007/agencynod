/** A stand-in for Google's sign-in and Gmail. Tests never contact Google. */
const b64 = s => Buffer.from(s).toString('base64url');
export function mail(id, from, to, subject, body, at, more = {}) {
  const { headers = [], thread = id, labels = ['INBOX'], payload } = more;
  return { id, threadId: thread, labelIds: labels, internalDate: String(Date.parse(at)), payload: {
    mimeType: 'text/plain', filename: '', body: { data: b64(body) }, ...payload,
    headers: [['From', from], ['To', to], ['Subject', subject], ...headers].map(([name, value]) => ({ name, value })) } };
}
export function fakeGoogle(mails = []) {
  const g = { clientId: 'id', secret: 'shh', key: Buffer.alloc(32, 7), appUrl: 'http://localhost:4880', waitMs: 1, mails, calls: [], ended: false, scope: 'https://www.googleapis.com/auth/gmail.readonly', fail: [] };
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
  g.fetcher = async (url, o = {}) => {
    const u = new URL(url), form = Object.fromEntries(o.body ?? []); g.calls.push({ path: u.pathname, form, q: u.searchParams.get('q') });
    if (u.pathname === '/token') {
      if (g.ended || (form.grant_type === 'authorization_code' && form.code !== 'good')) return json({ error: 'invalid_grant' }, 400);
      return json({ access_token: 'access', scope: g.scope, ...(form.code && { refresh_token: 'refresh-secret' }) });
    }
    if (u.pathname === '/revoke') return json({});
    if (o.headers.authorization !== 'Bearer access') return json({}, 401);
    if (g.fail.length) return json({ error: 'x' }, g.fail.shift());
    if (u.pathname.endsWith('/profile')) return json({ emailAddress: 'Team@Agency.test' });
    const id = u.pathname.match(/messages\/(.+)$/)?.[1];
    if (id) { const m = g.mails.find(m => m.id === id); return m ? json(m) : json({}, 404); }
    // Pages of 3, newest first. Like the real search it is loose, so it may return mail from other people.
    const start = +(u.searchParams.get('pageToken') ?? 0), all = [...g.mails].sort((a, b) => b.internalDate - a.internalDate), size = Math.min(+u.searchParams.get('maxResults'), g.pageSize ?? 3);
    return json({ messages: all.slice(start, start + size).map(m => ({ id: m.id, threadId: m.threadId })), ...(start + size < all.length && { nextPageToken: String(start + size) }) });
  };
  return g;
}
