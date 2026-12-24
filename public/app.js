const $ = s => document.querySelector(s), app = $('#app'), dialog = $('#dialog');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const many = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
let me, tasks = [], page = 'today', clientId = null, poll;

async function api(path, body) {
  const r = await fetch('/api/' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const out = await r.json();
  if (r.status === 401 && me) { me = null; signPage(); }
  if (!r.ok) throw new Error(out.error);
  return out;
}
function say(text) { const t = $('#toast'); t.textContent = text; t.classList.add('on'); clearTimeout(say.t); say.t = setTimeout(() => t.classList.remove('on'), 5000); }
const fields = f => Object.fromEntries([...new FormData(f)]);
const act = (el, fn) => el?.addEventListener(el.tagName === 'FORM' ? 'submit' : 'click', async e => {
  e.preventDefault(); const b = el.tagName === 'FORM' ? el.querySelector('button.main') : el; if (b.disabled) return; b.disabled = true;
  try { await fn(el); } catch (x) { say(x.message); } finally { b.disabled = false; }
});
function ask(title, body, button, fn) {
  dialog.innerHTML = `<form><h2>${esc(title)}</h2>${body}<div class="row"><button class="main">${esc(button)}</button><button type="button" id="close">Cancel</button></div></form>`;
  $('#close').onclick = () => dialog.close();
  act(dialog.querySelector('form'), async f => { await fn(fields(f), f); dialog.close(); });
  dialog.showModal();
}

function signPage(mode = 'signup') {
  clearTimeout(poll);
  const invite = location.hash.match(/^#join=([\w-]+)/)?.[1]; if (invite && mode === 'signup') mode = 'join';
  const isLogin = mode === 'login';
  app.innerHTML = `<div class="sign"><section><strong>MorningDesk</strong><h1>Know what every client needs today.</h1>
    <p>Each morning it reads your task tracker, client emails and meeting notes. Your assistants get clear steps, and you approve them first.</p></section>
    <section><form><h2>${{ signup: 'Create your workspace', login: 'Sign in', join: 'Join your team' }[mode]}</h2>
    ${mode === 'signup' ? '<label>Agency name<input name="workspace" required maxlength="80" autocomplete="organization"></label>' : ''}
    ${isLogin ? '' : '<label>Your name<input name="name" required maxlength="80" autocomplete="name"></label>'}
    <label>Email<input name="email" type="email" required autocomplete="email"></label>
    <label>Password<input name="password" type="password" required ${isLogin ? 'autocomplete="current-password"' : 'minlength="10" autocomplete="new-password"'}></label>
    ${isLogin ? '' : '<p class="small soft">At least 10 characters.</p>'}
    <button class="main">${{ signup: 'Create workspace', login: 'Sign in', join: 'Join' }[mode]}</button>
    <button type="button" class="plain" id="swap">${isLogin ? 'Create a workspace' : 'I already have an account'}</button></form></section></div>`;
  $('#swap').onclick = () => signPage(isLogin ? 'signup' : 'login');
  act($('form'), async f => { await api(mode, { ...fields(f), token: invite, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }); history.replaceState(null, '', '/'); page = 'today'; await start(); });
}

async function finishGoogle() {
  const p = new URLSearchParams(location.search); history.replaceState(null, '', '/'); page = 'settings';
  if (!p.get('code')) return say('Gmail was not connected.');
  try { const { email } = await api('google/finish', { code: p.get('code'), state: p.get('state') }); say(`${email} is connected. Add each client's email address under Clients, then read new email.`); } catch (e) { say(e.message); }
}
async function start() { try { me = await api('me'); } catch { return signPage(location.hash.startsWith('#join=') ? 'signup' : 'login'); } if (location.pathname === '/google/callback') await finishGoogle(); await show(); }
async function show(to = page) {
  page = to; clearTimeout(poll);
  me = await api('me');
  const owner = me.role === 'owner', tabs = owner ? { today: 'Today', clients: 'Clients', runs: 'Runs', settings: 'Settings' } : { today: 'My tasks' };
  const html = await ({ today: todayPage, clients: clientsPage, client: clientPage, runs: runsPage, settings: settingsPage }[page])();
  app.innerHTML = `<header><strong>MorningDesk</strong><nav>${Object.entries(tabs).map(([k, v]) => `<button data-page="${k}" ${k === page || (page === 'client' && k === 'clients') ? 'aria-current="page"' : ''}>${v}</button>`).join('')}</nav>
    <span class="soft small">${esc(me.workspace)}</span><button class="plain" id="out">Sign out</button></header><main>${html}</main>`;
  document.querySelectorAll('[data-page]').forEach(b => b.onclick = () => show(b.dataset.page).catch(e => say(e.message)));
  act($('#out'), async () => { await api('logout', {}); me = null; signPage('login'); });
  wire[page]?.();
  if (me.running) poll = setTimeout(() => show().catch(() => {}), 2000);
}

const STATES = [['suggested', 'Waiting for your approval'], ['submitted', 'Finished, ready for you to check'], ['in_progress', 'In progress'], ['approved', 'Ready to start'], ['done', 'Done this week'], ['rejected', 'Rejected this week']];
function taskCard(t) {
  const owner = me.role === 'owner', b = (m, l, main) => `<button data-move="${m}" data-id="${t.id}" ${main ? 'class="main"' : ''}>${l}</button>`;
  const actions = { suggested: owner ? b('approve', 'Approve', 1) + `<button data-edit="${t.id}">Edit</button>` + b('reject', 'Reject') : '',
    approved: b('start', 'Start', 1) + b('submit', 'Finish') + (owner ? `<button data-edit="${t.id}">Edit</button>` + b('reject', 'Reject') : ''),
    in_progress: b('submit', 'Finish', 1) + (owner ? `<button data-edit="${t.id}">Edit</button>` : ''), submitted: owner ? b('accept', 'Accept', 1) + b('return', 'Send back') : '<span class="soft">Waiting for the owner to check it.</span>' }[t.state] ?? '';
  return `<details class="card task" data-task="${t.id}"><summary><div><h3>${esc(t.title)}</h3><span class="soft small">${esc(t.client)}${t.assignee ? ', ' + esc(t.assignee) : ', nobody assigned'}. ${esc(t.why)}</span></div>
    ${t.kind === 'check' ? '<span class="tag check">Check</span>' : ''}${t.priority === 'high' ? '<span class="tag high">High</span>' : ''}</summary>
    <ol>${t.steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol><div class="done"><b>Done when:</b> ${esc(t.done_when)}</div>
    ${t.submission ? `<p><b>Delivered:</b> ${esc(t.submission)}</p>` : ''}${t.check_note ? `<p class="notice"><b>Claude's check:</b> ${esc(t.check_note)}</p>` : ''}${t.reason ? `<p class="notice"><b>${t.state === 'rejected' ? 'Rejected' : 'Sent back'}:</b> ${esc(t.reason)}</p>` : ''}
    ${t.sources.map(s => `<div class="quote small"><b>${esc(s.label)}</b><br>${esc(s.quote)}</div>`).join('')}
    ${owner ? `<p class="soft small">${t.origin === 'ai' ? 'Written by Claude from the sources above.' : 'Made by the fixed rules.'}</p>` : ''}<div class="row">${actions}</div></details>`;
}
async function todayPage() {
  tasks = await api('tasks');
  const owner = me.role === 'owner', last = me.last;
  if (owner && !me.hasClients) return `<h1>Set up your first morning</h1><p>Try it with three made-up clients, or bring in your own.</p>
    <div class="row"><button class="main" id="sample">Use sample clients</button><button data-page="settings">Add my tracker</button><button data-page="clients">Add a client</button></div>`;
  const nice = new Date(me.today + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  const waiting = tasks.filter(t => t.state === 'suggested').length, warnings = last ? JSON.parse(last.warnings) : [];
  return `<div class="head"><div><h1>${esc(nice)}</h1>${owner ? `<span class="soft">${me.running ? 'Preparing the list now' : last ? `Last run ${esc(new Date(last.started).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}, ${last.mode === 'ai' ? 'with Claude' : 'fixed rules only'}` : `Next run at ${esc(me.settings.run_time)}`}</span>` : ''}</div>
    ${owner ? `<div class="row">${waiting > 1 ? `<button id="all">Approve all ${waiting}</button>` : ''}<button class="main" id="run" ${me.running ? 'disabled' : ''}>${me.running ? 'Running' : 'Run now'}</button></div>` : ''}</div>
    ${owner && me.missed ? '<div class="notice bad">This morning\'s run did not finish. Choose "Run now", or see Runs for the reason.</div>' : ''}
    ${owner && last?.state === 'failed' ? `<div class="notice bad">The last run failed. ${esc(last.error)}</div>` : ''}
    ${owner && me.google.error ? `<div class="notice bad">New email is not coming in. ${esc(me.google.error)} <button data-page="settings">Open Settings</button></div>` : ''}
    ${owner && !me.running && warnings.length ? `<details class="notice"><summary>${many(warnings.length, 'thing')} to know about the last run</summary>${warnings.map(w => `<p>${esc(w)}</p>`).join('')}</details>` : ''}
    ${STATES.map(([s, label]) => { const list = tasks.filter(t => t.state === s).sort((a, b) => (b.priority === 'high') - (a.priority === 'high') || (a.priority === 'low') - (b.priority === 'low')); return list.length ? `<div class="group"><h2>${label}</h2><span class="soft">${list.length}</span></div>${list.map(taskCard).join('')}` : ''; }).join('') || `<p>${owner ? 'Nothing needs attention. New tasks appear after the next run.' : 'You have no tasks right now.'}</p>`}`;
}
async function clientsPage() {
  const list = await api('clients');
  return `<div class="head"><h1>Clients</h1><button class="main" id="add">Add client</button></div>${list.length ? `<div class="scroll"><table><thead><tr><th>Name</th><th>Open tracker rows</th><th>Emails and meetings</th></tr></thead><tbody>${list.map(c => `<tr><td><button class="plain" data-client="${c.id}">${esc(c.name)}</button></td><td>${c.open_rows}</td><td>${c.messages}</td></tr>`).join('')}</tbody></table></div>` : '<p>No clients yet. A tracker adds them for you, or add one here.</p>'}`;
}
async function clientPage() {
  const c = await api('clients/' + clientId);
  return `<div class="head"><h1>${esc(c.name)}</h1><div class="row"><button data-add="email">Add email</button><button data-add="meeting">Add meeting notes</button></div></div>
    <form id="contacts" class="card"><label>Client's email addresses<textarea name="contacts" class="short" placeholder="dana@cedarroofing.com">${esc(c.contacts)}</textarea></label><p class="soft small">One per line. A company domain such as cedarroofing.com covers everyone there. Only email to or from these is saved here.</p><button class="main">Save addresses</button></form>
    <form id="notes" class="card"><label>Standing notes for this client<textarea name="notes" maxlength="4000">${esc(c.notes)}</textarea></label><p class="soft small">Claude follows these in every run. For example: "Dana approves all page text."</p><button class="main">Save notes</button></form>
    <div class="group"><h2>Emails and meetings</h2></div>${c.messages.map(m => `<details class="card task"><summary><div><h3>${esc(m.title)}</h3><span class="soft small">${m.kind === 'email' ? 'Email from ' + esc(m.sender) : 'Meeting notes'}, ${esc(m.date)}${m.imported ? ', from Gmail' : ''}${m.reviewed ? ', read by Claude' : ''}</span></div></summary><pre>${esc(m.body)}</pre><button data-del="${m.id}">Delete</button></details>`).join('') || '<p>None yet.</p>'}
    <div class="group"><h2>Tracker</h2></div>${c.rows.length ? `<div class="scroll"><table><thead><tr><th>Task</th><th>Who</th><th>Status</th><th>Due</th><th>Requested</th><th>Delivered</th></tr></thead><tbody>${c.rows.map(r => `<tr><td>${esc(r.title)}</td><td>${esc(r.assignee)}</td><td>${esc(r.status)}</td><td>${esc(r.due)}</td><td>${esc(r.requested)}</td><td>${esc(r.delivered)}</td></tr>`).join('')}</tbody></table></div>` : '<p>No tracker rows for this client.</p>'}`;
}
async function runsPage() {
  const runs = await api('runs');
  return `<div class="head"><h1>Runs</h1></div>${runs.length ? `<div class="scroll"><table><thead><tr><th>Started</th><th>Result</th><th>Tasks</th><th>Method</th><th>AI cost</th></tr></thead><tbody>${runs.map(r => `<tr><td>${esc(new Date(r.started).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}<br><span class="soft">${r.trigger === 'schedule' ? 'Morning run' : 'Started by hand'}</span></td>
    <td>${{ ok: 'Finished', warnings: 'Finished with notes', failed: 'Failed', running: 'Running' }[r.state]}${[r.error, ...r.warnings].filter(Boolean).map(w => `<br><span class="soft">${esc(w)}</span>`).join('')}</td><td>${r.created}</td><td>${r.mode === 'ai' ? 'Claude and rules' : 'Rules'}</td><td>$${r.cost.toFixed(3)}</td></tr>`).join('')}</tbody></table></div>` : '<p>No runs yet.</p>'}`;
}
function gmailCard() {
  const g = me.google;
  if (!g.ready && !g.email) return '<div class="card"><h2>Gmail</h2><p>Gmail is not set up on this server yet. Until then, add emails by hand on each client\'s page.</p></div>';
  if (!g.email) return `<div class="card"><h2>Gmail</h2><p>Read client emails from the last 30 days, and new ones before every run. MorningDesk can only read: it cannot send, change or delete email.</p><p class="soft small">Only email to or from the client addresses you enter is saved here. If Claude is turned on, those emails are sent to Anthropic too.</p><button class="main" id="gconnect">Connect Gmail</button></div>`;
  return `<div class="card"><h2>Gmail</h2><p>Connected to <b>${esc(g.email)}</b>. ${g.last_sync ? `Last read ${esc(new Date(g.last_sync).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}.` : 'Not read yet.'}</p>${g.error ? `<div class="notice bad">${esc(g.error)}</div>` : ''}
    <div class="row">${g.ready ? `<button class="main" id="gsync">Read new email</button><button id="gconnect">Connect again</button>` : ''}<button id="goff">Disconnect</button></div></div>`;
}
async function settingsPage() {
  const s = me.settings, zones = Intl.supportedValuesOf('timeZone'); if (!zones.includes(s.tz)) zones.unshift(s.tz);
  return `<h1>Settings</h1>
    <form id="set" class="card"><h2>Morning run</h2><div class="split"><label>Run at<input type="time" name="run_time" required value="${esc(s.run_time)}"></label><label>Time zone<select name="tz">${zones.map(z => `<option ${z === s.tz ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select></label>
      <label>Call work stuck after this many days<input type="number" name="stuck_days" min="1" max="60" required value="${s.stuck_days}"></label><label>Dates like 03/04 mean<select name="date_order"><option value="mdy">March 4</option><option value="dmy" ${s.date_order === 'dmy' ? 'selected' : ''}>3 April</option></select></label></div>
      <label class="tick"><input type="checkbox" name="use_ai" ${s.use_ai ? 'checked' : ''} ${me.ai.ready ? '' : 'disabled'}><span>Use Claude to read emails and meetings and to check finished work. This sends the tracker, emails, meeting notes and team names to Anthropic, which keeps them for up to 30 days.
      ${me.ai.ready ? `About $${me.ai.spent.toFixed(2)} of the $${me.ai.limit} monthly limit is used.` : '<b>Claude is not set up on this server, so the fixed rules are used.</b>'}</span></label><button class="main">Save</button></form>
    ${gmailCard()}
    <form id="sheet" class="card"><h2>Google Sheet</h2><label>Link to the tracker sheet<input name="link" value="${esc(s.sheet)}" placeholder="https://docs.google.com/spreadsheets/d/..."></label>
      <p class="soft small">The sheet must be set to "Anyone with the link can view", so do not keep private details in it. It is read again before every run. Clear the box to disconnect it.</p><button class="main">Save and read</button></form>
    <form id="csv" class="card"><h2>Or upload a tracker file</h2><label>CSV file<input type="file" name="file" accept=".csv,.tsv,.txt" required></label><p class="soft small">It needs Client, Task and Status columns. Assignee, Due, Updated, Requested, Delivered and ID are used when present. A new file replaces the last one.</p><button class="main">Upload</button></form>
    <div class="card"><div class="head"><h2>Team</h2><button id="invite">Invite an assistant</button></div><table><tbody>${me.team.map(t => `<tr><td>${esc(t.name)}<br><span class="soft small">${esc(t.email)}</span></td><td>${t.role === 'owner' ? 'Owner' : `Assistant <button class="plain" data-remove="${t.id}" data-name="${esc(t.name)}">Remove</button>`}</td></tr>`).join('')}</tbody></table>
      <p class="soft small">Assistants see approved tasks that are theirs or nobody's. They do not see emails, meetings or settings. Use the same names as in your tracker so work goes to the right person.</p></div>`;
}
const read = r => say(`${many(r.count, 'row')} read.${r.warnings.length ? ' ' + r.warnings.slice(0, 2).join(' ') : ''}`);
const wire = {
  today() {
    act($('#sample'), async () => { await api('sample', {}); await api('run', {}); await show(); });
    act($('#run'), async () => { await api('run', {}); await show(); });
    act($('#all'), async () => { for (const t of tasks.filter(t => t.state === 'suggested')) await api(`tasks/${t.id}/move`, { move: 'approve' }); await show(); });
    document.querySelectorAll('[data-move]').forEach(b => act(b, async () => {
      const { id, move } = b.dataset, go = async note => { await api(`tasks/${id}/move`, { move, note }); await show(); };
      const q = { submit: ['Finish this task', 'What did you deliver? Add a link or file name.', 'Finish'], reject: ['Reject this task', 'Why? Claude uses this to avoid similar tasks.', 'Reject'], return: ['Send it back', 'What is missing?', 'Send back'] }[move];
      if (q) ask(q[0], `<label>${q[1]}<textarea name="note" required maxlength="1000"></textarea></label>`, q[2], f => go(f.note)); else await go();
    }));
    document.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => {
      const t = tasks.find(t => t.id == b.dataset.edit), names = [...new Set(['', t.assignee, ...me.team.map(m => m.name)])];
      ask('Edit task', `<label>Title<input name="title" required maxlength="300" value="${esc(t.title)}"></label><label>Steps, one per line<textarea name="steps" required>${esc(t.steps.join('\n'))}</textarea></label><label>Done when<textarea name="done_when" required maxlength="1000">${esc(t.done_when)}</textarea></label>
        <div class="split"><label>Assigned to<select name="assignee">${names.map(n => `<option value="${esc(n)}" ${n === t.assignee ? 'selected' : ''}>${esc(n) || 'Nobody'}</option>`).join('')}</select></label><label>Priority<select name="priority">${['high', 'normal', 'low'].map(p => `<option ${p === t.priority ? 'selected' : ''}>${p}</option>`).join('')}</select></label></div>`, 'Save',
        async f => { await api(`tasks/${t.id}/edit`, { ...f, steps: f.steps.split('\n') }); await show(); });
    });
  },
  clients() {
    $('#add').onclick = () => ask('Add client', '<label>Name<input name="name" required maxlength="120"></label>', 'Add', async f => { clientId = (await api('clients', f)).id; await show('client'); });
    document.querySelectorAll('[data-client]').forEach(b => b.onclick = () => { clientId = b.dataset.client; show('client').catch(e => say(e.message)); });
  },
  client() {
    act($('#contacts'), async f => { await api(`clients/${clientId}/contacts`, fields(f)); await show(); say('Addresses saved.'); });
    act($('#notes'), async f => { await api(`clients/${clientId}/notes`, fields(f)); say('Notes saved.'); });
    document.querySelectorAll('[data-add]').forEach(b => b.onclick = () => {
      const email = b.dataset.add === 'email';
      ask(email ? 'Add email' : 'Add meeting notes', `<label>${email ? 'Subject' : 'Title'}<input name="title" required maxlength="300"></label>${email ? '<label>From<input name="sender" required maxlength="200"></label><label class="tick"><input type="checkbox" name="from_client" checked><span>The client sent this. Untick it for your own replies.</span></label>' : ''}
        <label>Date<input type="date" name="date" required value="${esc(me.today)}"></label><label>${email ? 'Message' : 'Notes or transcript'}<textarea name="body" required></textarea></label>${email ? '<p class="soft small">Keep the same subject for replies so they stay in one thread.</p>' : ''}`, 'Add',
        async f => { await api(`clients/${clientId}/messages`, { ...f, kind: b.dataset.add }); await show(); });
    });
    document.querySelectorAll('[data-del]').forEach(b => b.onclick = () => ask('Delete this?', '<p>This cannot be undone.</p>', 'Delete', async () => { await api(`messages/${b.dataset.del}/delete`, {}); await show(); }));
  },
  settings() {
    act($('#gconnect'), async () => { location.href = (await api('google/start', {})).url; });
    act($('#gsync'), async () => { const r = await api('google/sync', {}); await show(); say(`${many(r.count, 'new email')} read. ${r.warnings.slice(0, 2).join(' ')}`); });
    act($('#goff'), async () => ask('Disconnect Gmail?', '<p>No new email will be read. Emails already saved here stay until you delete them.</p>', 'Disconnect', async () => { const { revoked } = await api('google/disconnect', {}); await show(); say(revoked ? 'Gmail is disconnected.' : 'Disconnected here. Google could not be told, so also remove MorningDesk in your Google Account under third-party connections.'); }));
    act($('#set'), async f => { await api('settings', fields(f)); await show(); say('Settings saved.'); });
    act($('#sheet'), async f => { const r = await api('sheet', fields(f)); await show(); r.count ? read(r) : say('Sheet disconnected.'); });
    act($('#csv'), async f => { const r = await api('tracker', { csv: await f.file.files[0].text() }); await show(); read(r); });
    act($('#invite'), async () => { const { token } = await api('invites', {}); const link = `${location.origin}/#join=${token}`;
      ask('Invite an assistant', `<p>Send this link to one person. It works once and expires in 7 days.</p><label>Link<input readonly value="${esc(link)}"></label>`, 'Copy link', async () => { await navigator.clipboard.writeText(link); say('Link copied.'); }); });
    document.querySelectorAll('[data-remove]').forEach(b => b.onclick = () => ask(`Remove ${b.dataset.name}?`, '<p>They lose access straight away. Their open tasks go back to nobody.</p>', 'Remove', async () => { await api(`team/${b.dataset.remove}/remove`, {}); await show(); }));
  },
};
start();
