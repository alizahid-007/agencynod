const $ = (s, el = document) => el.querySelector(s), app = $('#app'), dialog = $('#dialog'), palette = $('#palette');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const many = (n, w, more = w + 's') => `${n} ${n === 1 ? w : more}`;
const ICON = {
  today: '<path d="M4 18h16M7 14a5 5 0 0 1 10 0M12 4v2M4.5 8l1.5 1.2M19.5 8 18 9.2"/>', clients: '<circle cx="9" cy="8.5" r="3.5"/><path d="M3 19c.6-3.3 3-5 6-5s5.4 1.700 6 5M16 5.500a3.500 3.500 0 0 1 0 6M18 14.500c1.700.7 2.700 2.200 3 4.500"/>',
  activity: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7.500V12l3 2"/>', settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  search: '<circle cx="11" cy="11" r="6.500"/><path d="m16 16 4 4"/>', check: '<path d="m5 12.500 4.500 4.500L19 7.500"/>', mail: '<rect x="3.500" y="5.500" width="17" height="13" rx="2.500"/><path d="m4.500 8 7.500 5.500L19.500 8"/>',
  meeting: '<path d="M4 6.500A2.500 2.500 0 0 1 6.500 4h11A2.500 2.500 0 0 1 20 6.500v7a2.500 2.500 0 0 1-2.500 2.500H11l-4.500 4v-4A2.500 2.500 0 0 1 4 13.500z"/>', sheet: '<rect x="4" y="4" width="16" height="16" rx="2.500"/><path d="M4 10h16M4 15h16M10 10v10"/>',
  back: '<path d="M14.500 6 8.500 12l6 6"/>', go: '<path d="m9.500 6 6 6-6 6"/>', plus: '<path d="M12 5v14M5 12h14"/>', out: '<path d="M14 4.500H7A2.500 2.500 0 0 0 4.500 7v10A2.500 2.500 0 0 0 7 19.500h7M11 12h9M17 8.500l3.500 3.500-3.500 3.500"/>', run: '<path d="M19 12a7 7 0 1 1-2-5M19 4v4h-4"/>' };
const icon = (n, c = '') => `<svg class="${c}" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;
const mono = (name, id, c = '') => `<span class="mono m${id % 7} ${c}" aria-hidden="true">${esc(name.replace(/\(.*?\)/g, '').trim().split(/\s+/).slice(0, 2).map(w => [...w][0]).join('').toUpperCase())}</span>`;
const when = t => new Date(t).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const day = d => d && new Date(d + 'T12:00:00').toLocaleDateString([], { day: 'numeric', month: 'short' });
const dates = s => String(s).replace(/\b\d{4}-\d\d-\d\d\b/g, d => day(d)); // stored text uses 2026-12-24
const phone = matchMedia('(max-width:760px)');

let me = null, tasks = [], clients = [], lane = null, sel = null, mode = 'view', only = '', poll, undoFn, drawn = 0;
const owner = () => me.role === 'owner';

async function api(path, body) {
  let r; try { r = await fetch('/api/' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); } catch { throw new Error('MorningDesk cannot be reached. Check that it is running.'); }
  const out = await r.json();
  if (r.status === 401 && me) { me = null; gate('login'); }
  if (!r.ok) throw new Error(out.error);
  return out;
}
function say(text, undo) {
  const t = $('#toast'); undoFn = undo; t.innerHTML = `<span>${esc(text)}</span>${undo ? '<button data-do="undo">Undo</button>' : ''}`; t.classList.add('on');
  clearTimeout(say.t); say.t = setTimeout(() => { t.classList.remove('on'); undoFn = null; }, undo ? 8000 : 5000);
}
const fields = f => Object.fromEntries(new FormData(f));
function popup(title, body, button, fn, danger) {
  dialog.innerHTML = `<form data-form="popup"><h2>${esc(title)}</h2>${body}<div class="row"><button type="button" class="btn quiet" data-do="close">Cancel</button><button class="btn ${danger ? 'danger' : 'sun'}">${esc(button)}</button></div></form>`;
  popup.fn = fn; dialog.showModal();
}

// ---------- Sign in ----------
function gate(kind = 'signup') {
  clearTimeout(poll); if (palette.open) palette.close();
  const invite = location.hash.match(/^#join=([\w-]+)/)?.[1]; if (invite && kind === 'signup') kind = 'join';
  const login = kind === 'login', f = (name, label, attrs) => `<label class="field">${label}<input name="${name}" required ${attrs}></label>`;
  app.innerHTML = `<main class="gate"><section><div class="brand"><img src="/icon.svg" alt=""><span>MorningDesk</span></div>
    <form data-form="gate" data-kind="${kind}"><h1>${{ signup: 'Create your workspace', login: 'Welcome back', join: 'Join your team' }[kind]}</h1>
    ${kind === 'signup' ? f('workspace', 'Agency name', 'maxlength="80" autocomplete="organization"') : ''}${login ? '' : f('name', 'Your name', 'maxlength="80" autocomplete="name"')}
    ${f('email', 'Email', 'type="email" autocomplete="email"')}${f('password', 'Password', `type="password" ${login ? 'autocomplete="current-password"' : 'minlength="10" autocomplete="new-password"'}`)}
    ${login ? '' : '<p class="hint">At least 10 characters.</p>'}<button class="btn sun">${{ signup: 'Create workspace', login: 'Sign in', join: 'Join team' }[kind]}</button>
    <button type="button" class="btn quiet" data-do="gate" data-arg="${login ? 'signup' : 'login'}" ${login ? 'hidden' : ''}>${login ? 'Create a workspace' : 'I already have an account'}</button></form></section>
    <section class="scene" aria-hidden="true"><h2>Every client, sorted before your first coffee.</h2>
      <div class="bits"><div class="bit">${icon('sheet')}Storm damage page: due Monday, in progress</div><div class="bit">${icon('mail')}Dana: is the storm page live yet?</div><div class="bit">${icon('meeting')}Call notes: add free roof inspections</div></div>
      <div class="made"><span class="sig">3 days late</span><h3>Publish the storm page with the inspection offer</h3><p>Three steps for Sam, with the client's own words attached.</p><p class="ok">Done when the page is live and Dana has the link.</p></div></section></main>`;
  // Offered only when this server accepts new workspaces.
  if (login) api('signup').then(r => { const b = $('[data-do=gate][data-arg=signup]'); if (b) b.hidden = !r.open; }, () => {});
}

// ---------- Shell and routes ----------
const route = () => { const [p = 'today', id] = location.hash.replace(/^#\/?/, '').split('/'); return { p: ['today', 'clients', 'activity', 'settings'].includes(p) ? p : 'today', id: Number(id) || null }; };
const go = hash => { if (location.hash === hash) draw(); else location.hash = hash; };
async function boot() {
  try { me = await api('me'); } catch { return gate(location.hash.startsWith('#join=') ? 'signup' : 'login'); }
  if (location.pathname === '/google/callback') {
    const p = new URLSearchParams(location.search); history.replaceState(null, '', '/#/settings');
    if (!p.get('code')) say('Gmail was not connected.');
    else try { const { email } = await api('google/finish', { code: p.get('code'), state: p.get('state') }); say(`${email} is connected. Next, add each client's email address on their page.`); } catch (e) { say(e.message); }
  }
  await draw();
}
async function draw() {
  clearTimeout(poll); const turn = ++drawn, r = route(); let p = owner() ? r.p : 'today';
  try {
    me = await api('me');
    const html = await ({ today: desk, clients: r.id ? clientPage : clientsPage, activity: activityPage, settings: settingsPage }[p])(r.id);
    if (turn !== drawn || !me) return; // a newer screen was opened meanwhile
    paint(p, html);
  } catch (e) { if (me) { if (r.id && p === 'clients') go('#/clients'); say(e.message); } }
}
function paint(p, html) {
  const nav = owner() ? { today: 'Today', clients: 'Clients', activity: 'Activity', settings: 'Settings' } : { today: 'My tasks' };
  document.title = `${me.waiting ? `(${me.waiting}) ` : ''}${nav[p]} · MorningDesk`;
  app.innerHTML = `<div class="shell"><aside class="side"><div class="brand"><img src="/icon.svg" alt=""><span>MorningDesk</span></div>
    ${owner() ? `<button class="find" data-do="palette" aria-label="Search">${icon('search')}<span>Search</span><kbd>Ctrl K</kbd></button>` : ''}
    <nav aria-label="Main">${Object.entries(nav).map(([k, v]) => `<a href="#/${k}" title="${v}" ${k === p ? 'aria-current="page"' : ''}>${icon(k)}<span>${v}</span>${k === 'today' && me.waiting ? `<b>${me.waiting}<span class="sr"> waiting</span></b>` : ''}</a>`).join('')}</nav>
    <div class="who"><span class="mono me" aria-hidden="true">${esc([...me.name][0].toUpperCase())}</span><div class="grow"><div class="clip"><b>${esc(me.name)}</b></div><div class="clip soft small">${esc(me.workspace)}</div></div><button class="btn quiet" data-do="logout" aria-label="Sign out" title="Sign out">${icon('out')}</button></div></aside>
    <main class="main" id="main">${html}</main></div>`;
}

// ---------- Today ----------
const RANK = { late: 0, today: 1, reply: 2, check: 3, new: 4, stuck: 5 };
const LANES = () => owner() ? [['suggested', 'To approve', ['suggested']], ['submitted', 'To check', ['submitted']], ['approved', 'Ready', ['approved']], ['in_progress', 'In progress', ['in_progress']], ['done', 'Closed this week', ['done', 'rejected']]]
  : [['todo', 'To do', ['in_progress', 'approved']], ['submitted', 'Waiting for a check', ['submitted']]];
const inLane = k => tasks.filter(t => LANES().find(l => l[0] === k)?.[2].includes(t.state) && (!only || t.client_id == only)).sort((a, b) => (a.state !== 'in_progress') - (b.state !== 'in_progress') || RANK[a.signal] - RANK[b.signal] || (a.due ?? '9') .localeCompare(b.due ?? '9') || a.id - b.id);
const lateBy = t => Math.round((Date.parse(me.today) - Date.parse(t.due)) / 864e5);
const sigText = t => ({ late: () => `${many(lateBy(t), 'day')} late`, today: () => 'Due today', reply: () => 'Needs a reply', check: () => 'Check the work', new: () => 'New request', stuck: () => 'Stuck' })[t.signal]();
const tag = t => `<span class="sig ${t.signal}">${sigText(t)}</span>`;

async function desk(id) {
  tasks = await api('tasks');
  if (owner() && !me.hasClients) return startPage();
  if (id && id !== sel) { const t = tasks.find(t => t.id === id); if (t) { sel = id; mode = 'view'; lane = LANES().find(l => l[2].includes(t.state))[0]; } }
  if (!LANES().some(l => l[0] === lane) || (!id && !inLane(lane).length && !only)) lane = LANES().find(l => inLane(l[0]).length)?.[0] ?? LANES()[0][0];
  if (me.running) { clearTimeout(poll); poll = setTimeout(() => (mode === 'view' && !dialog.open ? draw() : draw.later = true), 1500); }
  return deskHtml(true);
}
function deskHtml(fresh) {
  const list = inLane(lane); if (!list.some(t => t.id === sel)) { sel = list[0]?.id ?? null; mode = 'view'; }
  const open = phone.matches && route().id === sel && sel, t = tasks.find(t => t.id === sel), names = [...new Map(tasks.map(t => [t.client_id, t.client]))].sort((a, b) => a[1].localeCompare(b[1]));
  return `<div class="desk ${open ? 'open' : ''}"><div class="brief">${me.running ? '<div class="wait" role="progressbar" aria-label="Preparing the list"></div>' : ''}<div class="top"><div>${briefing()}</div>
    ${owner() ? `<div class="row">${lane === 'suggested' && list.length > 1 ? `<button class="btn" data-do="all">Approve all ${list.length}</button>` : ''}<button class="btn" data-do="run" ${me.running ? 'disabled' : ''}>${icon('run')}${me.running ? 'Checking' : 'Check again'}</button></div>` : ''}</div>${alerts()}
    <div class="lanes" role="group" aria-label="Task stages">${LANES().map(([k, name]) => `<button data-do="lane" data-arg="${k}" ${k === lane ? 'aria-current="true"' : ''}>${name}<span>${inLane(k).length}</span></button>`).join('')}</div></div>
    <div class="split"><div class="list">${owner() && names.length > 1 ? `<select data-change="only" aria-label="Show one client"><option value="">All clients</option>${names.map(([i, n]) => `<option value="${i}" ${i == only ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>` : ''}
      <ul>${list.map(item).join('')}</ul>${!list.length && phone.matches ? '<p class="soft">Nothing here.</p>' : ''}</div>
      <section class="pane" aria-label="Task">${t ? pane(t, fresh) : `<div class="clear"><div class="sunrise"></div><h2>${lane === 'suggested' || lane === 'todo' ? 'All clear' : 'Nothing here'}</h2><p class="soft">${owner() ? `The next list is ready at ${esc(me.settings.run_time)}.` : 'New tasks appear here once they are approved.'}</p></div>`}</section></div></div>`;
}
function briefing() {
  const n = s => tasks.filter(t => t.state === s).length, live = tasks.filter(t => !['done', 'rejected'].includes(t.state)), by = s => live.filter(t => t.signal === s).length;
  const first = esc(me.name.split(' ')[0]), date = new Date(me.today + 'T12:00:00').toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  const bits = [by('late') && `${by('late')} late`, by('today') && `${by('today')} due today`, by('reply') && many(by('reply'), 'client waiting for a reply', 'clients waiting for a reply'), by('stuck') && `${by('stuck')} stuck`].filter(Boolean);
  const head = me.running ? 'Preparing your list' : !owner() ? (me.waiting ? `${many(me.waiting, 'task')} for you, ${first}` : `You're all caught up, ${first}`)
    : n('suggested') ? `${many(n('suggested'), 'task needs', 'tasks need')} your approval` : n('submitted') ? `${many(n('submitted'), 'finished task')} to check` : live.length ? `${many(live.length, 'task is', 'tasks are')} with your team` : `You're clear, ${first}`;
  return `<h1>${head}</h1><p class="soft">${date}${bits.length ? `. ${bits.join(', ')}.` : ''}</p>`;
}
function alerts() {
  if (!owner() || me.running) return ''; const last = me.last, notes = last ? JSON.parse(last.warnings) : [];
  return (me.missed ? `<div class="alert bad"><div class="grow">This morning's list was not prepared. Choose "Check again", or see Activity for the reason.</div></div>` : last?.state === 'failed' ? `<div class="alert bad"><div class="grow">The last check failed. ${esc(last.error)}</div></div>` : '')
    + (me.google.error ? `<div class="alert bad"><div class="grow">New email is not coming in. ${esc(me.google.error)}</div><a class="btn" href="#/settings">Fix it</a></div>` : '')
    + (notes.length ? `<details class="alert"><summary>${many(notes.length, 'note')} from the last check</summary><ul>${notes.map(w => `<li class="any">${esc(w)}</li>`).join('')}</ul></details>` : '');
}
const item = t => `<li><button class="item" data-do="open" data-arg="${t.id}" ${t.id === sel && !phone.matches ? 'aria-current="true"' : ''}>${mono(t.client, t.client_id)}<div class="grow"><h3>${esc(t.title)}</h3><div class="row wrap">${tag(t)}<span class="soft small clip">${esc(t.client)}</span></div>
  ${t.state === 'in_progress' || t.state === 'approved' ? `<div class="soft small">${t.assignee ? esc(t.assignee) : 'Nobody assigned'}${t.ticks.length ? `, ${t.ticks.length} of ${t.steps.length} steps` : ''}</div>` : t.state === 'rejected' ? '<div class="soft small">Rejected</div>' : ''}</div></button></li>`;

function pane(t, fresh) {
  const edit = ['suggested', 'approved', 'in_progress'].includes(t.state), tick = ['approved', 'in_progress'].includes(t.state), done = t.ticks;
  if (mode === 'edit') return `<form class="grow pane" data-form="edit"><div class="sheet"><div class="stack"><h1>Edit task</h1><label class="field">Title<input name="title" required maxlength="300" value="${esc(t.title)}"></label>
    <label class="field">Steps<textarea name="steps" rows="7" required>${esc(t.steps.join('\n'))}</textarea><span class="hint">One step on each line.</span></label><label class="field">Done when<textarea class="short" name="done_when" required maxlength="1000">${esc(t.done_when)}</textarea></label>
    <label class="field">Priority<select name="priority">${['high', 'normal', 'low'].map(p => `<option value="${p}" ${p === t.priority ? 'selected' : ''}>${p[0].toUpperCase() + p.slice(1)}</option>`).join('')}</select></label></div></div>
    <div class="acts"><button class="btn sun">Save changes</button><button type="button" class="btn quiet" data-do="mode" data-arg="view">Cancel</button></div></form>`;
  const people = owner() ? [...new Set(['', t.assignee, ...me.team.map(m => m.name)])] : [];
  return `<div class="sheet ${fresh === false ? '' : 'in'}" tabindex="-1"><button class="btn quiet back" data-do="back">${icon('back')}Back</button>
    <div class="row wrap">${tag(t)}${t.priority === 'high' && t.signal !== 'late' ? '<span class="sig stuck">High priority</span>' : ''}${owner() ? `<a class="soft" href="#/clients/${t.client_id}">${esc(t.client)}</a>` : `<span class="soft">${esc(t.client)}</span>`}</div>
    <h1>${esc(t.title)}</h1>${t.origin === 'rule' && ['late', 'today'].includes(t.signal) ? '' : `<p class="lead any">${esc(t.origin === 'rule' ? dates(t.why) : t.why)}</p>`}
    <div class="facts">${owner() && edit ? `<label>For <select data-change="assign">${people.map(n => `<option value="${esc(n)}" ${n === t.assignee ? 'selected' : ''}>${esc(n) || 'Nobody yet'}</option>`).join('')}</select></label>` : `<span class="soft">${t.assignee ? 'For ' + esc(t.assignee) : 'Nobody assigned'}</span>`}${t.due ? `<span class="soft">Due ${esc(day(t.due))}</span>` : ''}</div>
    ${t.reason ? `<section><div class="alert ${t.state === 'rejected' ? '' : 'bad'}"><div class="any"><b>${t.state === 'rejected' ? 'Rejected' : 'Sent back'}.</b> ${esc(t.reason)}</div></div></section>` : ''}
    ${t.submission ? `<section><h2>What was delivered</h2><p class="any">${esc(t.submission)}</p>${t.check_note ? `<div class="proof"><div class="row">Claude's check</div><p class="any">${esc(t.check_note)}</p></div>` : ''}</section>` : ''}
    <section><h2>Steps</h2><ol class="steps">${t.steps.map((s, i) => `<li>${tick ? `<button class="step" data-do="tick" data-arg="${i}" aria-pressed="${done.includes(i)}"><span class="dot">${icon('check')}</span><span>${esc(s)}</span></button>` : `<div class="step"><span class="dot"></span><span>${esc(s)}</span></div>`}</li>`).join('')}</ol>
      <div class="finish">${icon('check')}<div><b>Done when</b><p class="any">${esc(t.done_when)}</p></div></div></section>
    ${t.sources.length ? `<section><h2>Where this came from</h2>${t.sources.map(s => `<figure class="proof"><figcaption class="row">${icon(s.label.startsWith('Email') ? 'mail' : s.label.startsWith('Meeting') ? 'meeting' : 'sheet')}<span class="any">${esc(dates(s.label))}</span></figcaption>${s.label.endsWith(': ' + s.quote) ? '' : `<blockquote>${esc(s.quote)}</blockquote>`}</figure>`).join('')}<p class="hint">${t.origin === 'ai' ? 'Written by Claude. Each quote was matched to its source.' : 'Found by a fixed rule, without AI.'}</p></section>` : ''}</div>${acts(t)}`;
}
const NOTE = { submit: ['What did you deliver?', 'Add a link or file name, and anything the owner should know.', 'Finish task', []], reject: ['Why not?', 'Similar tasks are avoided when Claude is on.', 'Reject task', ['Already done', 'Not needed', 'Wrong client', 'Not our job']], return: ['What is missing?', '', 'Send back', []] };
function acts(t) {
  if (NOTE[mode]) { const [q, hint, label, chips] = NOTE[mode]; return `<div class="acts"><form data-form="note"><label class="field">${q}<textarea class="short" name="note" required maxlength="${mode === 'submit' ? 4000 : 1000}"></textarea>${hint ? `<span class="hint">${hint}</span>` : ''}</label>${chips.length ? `<div class="chips">${chips.map(c => `<button type="button" data-do="chip">${c}</button>`).join('')}</div>` : ''}
    <div class="row"><button class="btn sun">${label}</button><button type="button" class="btn quiet" data-do="mode" data-arg="view">Cancel</button></div></form></div>`; }
  const b = (what, label, key, c = '') => `<button class="btn ${c}" data-do="${NOTE[what] || what === 'edit' ? 'mode' : 'move'}" data-arg="${what}" data-key="${key.toLowerCase()}">${label}<kbd>${key}</kbd></button>`;
  const o = owner(), set = { suggested: o && b('approve', 'Approve', 'A', 'sun') + b('edit', 'Edit', 'E') + b('reject', 'Reject', 'R', 'quiet'), approved: b('start', 'Start', 'S', 'sun') + b('submit', 'Finish', 'F') + (o ? b('edit', 'Edit', 'E', 'quiet') + b('unapprove', 'Take back', 'U', 'quiet') : ''),
    in_progress: b('submit', 'Finish', 'F', 'sun') + (o ? b('edit', 'Edit', 'E') : ''), submitted: o && b('accept', 'Accept', 'A', 'sun') + b('return', 'Send back', 'R'), rejected: o && b('restore', 'Put back on the list', 'U') }[t.state];
  return set ? `<div class="acts">${set}</div>` : '';
}
/** Redraws the desk from what is already loaded, keeping the list where it was. */
function redraw(fresh = true) {
  const top = $('.list')?.scrollTop ?? 0, lanesLeft = $('.lanes')?.scrollLeft ?? 0, paneTop = fresh ? 0 : $('.sheet')?.scrollTop ?? 0;
  $('#main').innerHTML = deskHtml(fresh); $('.list').scrollTop = top; $('.lanes').scrollLeft = lanesLeft; if ($('.sheet')) $('.sheet').scrollTop = paneTop;
}
function pick(id, focus) {
  sel = id; mode = 'view';
  if (phone.matches) return go(id ? `#/today/${id}` : '#/today');
  history.replaceState(null, '', id ? `#/today/${id}` : '#/today'); redraw();
  if (focus) { const b = $('.item[aria-current]'); b?.focus({ preventScroll: true }); b?.scrollIntoView({ block: 'nearest' }); }
}
const DONE = { approve: ['Approved', 'unapprove'], reject: ['Rejected', 'restore'], accept: ['Accepted', 'unaccept'], submit: ['Finished. It is waiting for a check'], return: ['Sent back'], start: ['Started'], unapprove: ['Taken back'], restore: ['Back on the list'] };
async function move(what, note) {
  const id = sel, list = inLane(lane), at = list.findIndex(t => t.id === id), next = list[at + 1] ?? list[at - 1];
  await api(`tasks/${id}/move`, { move: what, note });
  if (!matchMedia('(prefers-reduced-motion:reduce)').matches && what !== 'start') { $('.item[aria-current]')?.classList.add('gone'); await new Promise(r => setTimeout(r, phone.matches ? 0 : 170)); }
  const [text, back] = DONE[what]; mode = 'view'; [tasks, me] = await Promise.all([api('tasks'), api('me')]);
  if (what === 'start') { lane = LANES().find(l => l[2].includes('in_progress'))[0]; sel = id; } else sel = next?.id ?? null;
  if (!inLane(lane).length) lane = LANES().find(l => inLane(l[0]).length && l[0] !== 'done')?.[0] ?? lane;
  history.replaceState(null, '', sel && !phone.matches ? `#/today/${sel}` : '#/today'); paint('today', deskHtml()); $('.item[aria-current]')?.focus({ preventScroll: true });
  say(text, back && (async () => { await api(`tasks/${id}/move`, { move: back }); sel = null; lane = null; location.hash = '#/today'; await draw(); pick(id, true); }));
}
const startPage = () => `<div class="page"><div class="top"><div><h1>Let's set up your first morning</h1><p class="soft">Pick one. You can add the rest later.</p></div></div><div class="start">
  <div class="panel"><h2>See it work first</h2><p>Three made-up clients with late work, an unanswered email and an unfinished job. Your first list is ready in seconds.</p><button class="btn sun" data-do="sample">Use sample clients</button></div>
  <div class="panel"><h2>Bring your tracker</h2><p class="soft">Link a Google Sheet or upload a CSV file. Your clients are added for you.</p><a class="btn" href="#/settings">Add my tracker</a></div>
  <div class="panel"><h2>Start with one client</h2><p class="soft">Add their emails and meeting notes by hand.</p><button class="btn" data-do="addclient">Add a client</button></div></div></div>`;

// ---------- Clients ----------
const FACT = { overdue: ['late', 'late'], due_today: ['today', 'due today'], unanswered: ['reply', 'to answer'], stuck: ['stuck', 'stuck'], no_proof: ['check', 'to confirm'] };
const factTags = facts => Object.entries(FACT).map(([k, [c, w]]) => { const n = facts.filter(f => f.type === k).length; return n ? `<span class="sig ${c}">${n} ${w}</span>` : ''; }).join('');
async function clientsPage() {
  clients = await api('clients'); const need = clients.filter(c => c.facts.length).length, weight = c => c.facts.reduce((n, f) => n + (f.type === 'overdue' ? 10 : 1), 0);
  return `<div class="page"><div class="top"><div><h1>Clients</h1><p class="soft">${!clients.length ? 'A tracker adds them for you, or add one yourself.' : need ? `${need} of ${clients.length} need attention.` : 'Nothing is late, stuck or unanswered.'}</p></div><button class="btn sun" data-do="addclient">${icon('plus')}Add client</button></div>
    ${clients.length ? `<div class="panel lines">${[...clients].sort((a, b) => weight(b) - weight(a) || a.name.localeCompare(b.name)).map(c => `<button data-do="client" data-arg="${c.id}">${mono(c.name, c.id)}<span class="grow"><b class="any">${esc(c.name)}</b><br><span class="soft small">${many(c.open_rows, 'open job')}, ${many(c.messages, 'message')}</span></span><span class="row wrap">${factTags(c.facts) || '<span class="sig new">On track</span>'}</span>${icon('go', 'go')}</button>`).join('')}</div>` : ''}</div>`;
}
async function clientPage(id) {
  const c = clientPage.c = await api('clients/' + id);
  return `<div class="page"><a class="btn quiet" href="#/clients">${icon('back')}Clients</a><div class="top"><div class="row">${mono(c.name, c.id, 'big')}<div><h1 class="any">${esc(c.name)}</h1><div class="row wrap">${factTags(c.facts) || '<span class="sig new">On track</span>'}</div></div></div>
    <div class="row wrap"><button class="btn" data-do="message" data-arg="email">${icon('mail')}Add email</button><button class="btn" data-do="message" data-arg="meeting">${icon('meeting')}Add meeting</button></div></div>
    <div class="cols"><div>${c.facts.length ? `<div class="bar"><h2>Needs attention</h2></div><div class="panel lines">${c.facts.map(f => `<div><span class="sig ${FACT[f.type][0]}">${{ overdue: 'Late', due_today: 'Today', unanswered: 'Reply', stuck: 'Stuck', no_proof: 'Confirm' }[f.type]}</span><span class="grow any"><b>${esc(f.title)}</b><br><span class="soft small">${esc(dates(f.detail))}</span></span></div>`).join('')}</div>` : ''}
      <div class="bar"><h2>Emails and meetings</h2><span class="soft small">${c.messages.length || ''}</span></div><div class="panel lines">${c.messages.map(m => `<details class="mail"><summary>${icon(m.kind === 'email' ? 'mail' : 'meeting')}<span class="grow"><b class="any">${esc(m.title)}</b><br><span class="soft small any">${m.kind === 'email' ? esc(m.sender) : 'Meeting notes'}${m.reviewed ? ', read by Claude' : ''}</span></span><span class="soft small">${esc(day(m.date))}</span></summary><div class="in"><pre>${esc(m.body)}</pre><button class="btn danger" data-do="delmsg" data-arg="${m.id}">Delete</button></div></details>`).join('') || '<div class="soft">Nothing yet. Connect Gmail in Settings, or add one by hand.</div>'}</div></div>
    <div><div class="bar"><h2>Setup</h2></div><form class="panel stack" data-form="contacts"><label class="field">Email addresses<textarea class="short" name="contacts" placeholder="dana@cedarroofing.com">${esc(c.contacts)}</textarea><span class="hint">One per line. A company domain covers everyone there. Only email to or from these is saved here.</span></label><button class="btn">Save addresses</button></form>
      <form class="panel stack" data-form="notes"><label class="field">Standing notes<textarea name="notes" maxlength="4000" placeholder="Dana approves all page text.">${esc(c.notes)}</textarea><span class="hint">Claude follows these every morning.</span></label><button class="btn">Save notes</button></form></div></div>
    <div class="bar"><h2>Tracker</h2><span class="soft small">${c.rows.length || ''}</span></div>${c.rows.length ? `<div class="panel lines"><div class="scroll"><table><thead><tr><th>Job</th><th>Who</th><th>Status</th><th>Due</th><th>Requested</th><th>Delivered</th></tr></thead><tbody>${c.rows.map(r => `<tr><td class="wide"><b>${esc(r.title)}</b></td><td>${esc(r.assignee)}</td><td>${esc(r.status)}</td><td>${esc(day(r.due))}</td><td class="wide">${esc(r.requested)}</td><td class="wide">${esc(r.delivered)}</td></tr>`).join('')}</tbody></table></div></div>` : '<p class="soft">This client is not in your tracker yet.</p>'}
    <div class="bar"></div><button class="btn danger" data-do="delclient">Delete this client</button></div>`;
}

// ---------- Activity and settings ----------
async function activityPage() {
  const runs = await api('runs');
  return `<div class="page"><div class="top"><div><h1>Activity</h1><p class="soft">Every check, and what it found.</p></div></div>${runs.length ? `<div class="panel lines">${runs.map(r => `<div><span class="sig ${{ ok: 'new', warnings: 'today', failed: 'late', running: 'reply' }[r.state]}">${{ ok: 'Finished', warnings: 'With notes', failed: 'Failed', running: 'Running' }[r.state]}</span><div class="grow"><b>${r.created ? many(r.created, 'new task') : 'Nothing new'}</b> <span class="soft">${r.trigger === 'schedule' ? 'Morning check' : 'Started by hand'}, ${r.mode === 'ai' ? `with Claude, about $${r.cost.toFixed(2)}` : 'fixed rules'}</span>${[r.error, ...r.warnings].filter(Boolean).map(w => `<div class="soft small any">${esc(w)}</div>`).join('')}</div><span class="soft small">${esc(when(r.started))}</span></div>`).join('')}</div>` : '<p class="soft">No checks yet.</p>'}</div>`;
}
function gmailPart() {
  const g = me.google;
  if (!g.ready && !g.email) return '<p>Gmail is not set up on this server yet. The steps are in GMAIL-SETUP.md. Until then, add emails by hand on each client\'s page.</p>';
  if (!g.email) return '<p>MorningDesk can only read. It cannot send, change or delete email. It saves only email to or from the client addresses you enter. If Claude is on, those emails are sent to Anthropic too.</p><div><button class="btn sun" data-do="gconnect">Connect Gmail</button></div>';
  return `<p><b>${esc(g.email)}</b><br><span class="soft">${g.last_sync ? `Last read ${esc(when(g.last_sync))}` : 'Not read yet'}</span></p>${g.error ? `<div class="alert bad">${esc(g.error)}</div>` : ''}<div class="row wrap">${g.ready ? '<button class="btn sun" data-do="gsync">Read new email</button><button class="btn" data-do="gconnect">Connect again</button>' : ''}<button class="btn danger" data-do="goff">Disconnect</button></div>`;
}
async function settingsPage() {
  const s = me.settings, zones = Intl.supportedValuesOf('timeZone'); if (!zones.includes(s.tz)) zones.unshift(s.tz);
  const part = (title, text, body) => `<section class="set"><div><h2>${title}</h2><p class="soft">${text}</p></div><div>${body}</div></section>`;
  return `<div class="page"><div class="top"><h1>Settings</h1></div>
    ${part('Morning check', 'When your list is prepared, and what counts as stuck.', `<form class="panel stack" data-form="settings"><div class="two"><label class="field">Ready at<input type="time" name="run_time" required value="${esc(s.run_time)}"></label><label class="field">Time zone<select name="tz">${zones.map(z => `<option value="${esc(z)}" ${z === s.tz ? 'selected' : ''}>${esc(z.replaceAll('_', ' '))}</option>`).join('')}</select></label>
      <label class="field">Stuck after (days)<input type="number" name="stuck_days" min="1" max="60" required value="${s.stuck_days}"></label><label class="field">03/04 means<select name="date_order"><option value="mdy">March 4</option><option value="dmy" ${s.date_order === 'dmy' ? 'selected' : ''}>3 April</option></select></label></div>
      <label class="switch"><input type="checkbox" role="switch" name="use_ai" ${s.use_ai ? 'checked' : ''} ${me.ai.ready ? '' : 'disabled'}><span><b>Use Claude</b><br><span class="soft small">Reads emails and meetings, and checks finished work. This sends the tracker, emails, meeting notes and team names to Anthropic, which keeps them for up to 30 days. ${me.ai.ready ? `About $${me.ai.spent.toFixed(2)} of $${me.ai.limit} used this month.` : 'Claude is not set up on this server yet, so fixed rules are used.'}</span></span></label><div><button class="btn sun">Save</button></div></form>`)}
    ${part('Tracker', 'Your list of client work. It is read again before every check.', `<form class="panel stack" data-form="sheet"><label class="field">Google Sheet link<input name="link" value="${esc(s.sheet)}" placeholder="https://docs.google.com/spreadsheets/d/..."><span class="hint">Share it as "Anyone with the link can view", so keep private details out of it. Clear the box to disconnect.</span></label><div><button class="btn sun">Save and read</button></div></form>
      <form class="panel stack" data-form="csv"><label class="field">Or upload a CSV file<input type="file" name="file" accept=".csv,.tsv,.txt" required><span class="hint">Needs Client, Task and Status columns. Also uses ID, Assignee, Due, Updated, Requested and Delivered. A new file replaces the last one.</span></label><div><button class="btn">Upload</button></div></form>`)}
    ${part('Gmail', 'Brings in client email before every check.', `<div class="panel stack">${gmailPart()}</div>`)}
    ${part('Team', 'Assistants see approved tasks that are theirs or nobody\'s. They never see emails, meetings or settings.', `<div class="panel lines">${me.team.map(t => `<div><span class="mono me" aria-hidden="true">${esc([...t.name][0].toUpperCase())}</span><span class="grow"><b>${esc(t.name)}</b><br><span class="soft small any">${esc(t.email)}</span></span>${t.role === 'owner' ? '<span class="soft">Owner</span>' : `<button class="btn quiet" data-do="removeuser" data-arg="${t.id}" data-name="${esc(t.name)}">Remove</button>`}</div>`).join('')}<div><span class="grow soft small">Use the same names as in your tracker, so work reaches the right person.</span><button class="btn" data-do="invite">Invite</button></div></div>`)}</div>`;
}

// ---------- Search ----------
async function openPalette() {
  if (!me || !owner() || palette.open || dialog.open) return;
  [clients, tasks] = await Promise.all([api('clients'), api('tasks')]);
  const all = [...tasks.filter(t => !['done', 'rejected'].includes(t.state)).map(t => ({ i: 'check', t: t.title, s: t.client, f: () => { lane = null; sel = null; go(`#/today/${t.id}`); } })), ...clients.map(c => ({ i: 'clients', t: c.name, s: 'Client', f: () => go(`#/clients/${c.id}`) })),
    ...[['today', 'Today'], ['clients', 'Clients'], ['activity', 'Activity'], ['settings', 'Settings']].map(([k, n]) => ({ i: k, t: `Go to ${n}`, s: '', f: () => go('#/' + k) })), { i: 'run', t: 'Check again now', s: '', f: () => DO.run() }, { i: 'plus', t: 'Add a client', s: '', f: () => DO.addclient() }, { i: 'plus', t: 'Invite an assistant', s: '', f: () => DO.invite() }];
  palette.innerHTML = '<input role="combobox" aria-expanded="true" aria-controls="hits" aria-label="Search tasks, clients and actions" placeholder="Search tasks, clients and actions" autocomplete="off"><ul id="hits" role="listbox"></ul>';
  const input = $('input', palette), ul = $('ul', palette); let hits = [], at = 0;
  const show = () => { const words = input.value.toLowerCase().split(/\s+/).filter(Boolean); hits = all.filter(x => words.every(w => `${x.t} ${x.s}`.toLowerCase().includes(w))).slice(0, 30); if (!words.length) hits = [...all.slice(-7), ...all.slice(0, -7)].slice(0, 12);
    at = Math.max(0, Math.min(at, hits.length - 1)); ul.innerHTML = hits.map((h, i) => `<li role="option" id="h${i}" data-i="${i}" aria-selected="${i === at}">${icon(h.i)}<span class="clip">${esc(h.t)}</span><span class="soft small clip">${esc(h.s)}</span></li>`).join('') || '<p class="soft">Nothing matches.</p>'; input.setAttribute('aria-activedescendant', 'h' + at); $('[aria-selected=true]', ul)?.scrollIntoView({ block: 'nearest' }); };
  const choose = () => { const h = hits[at]; if (h) { palette.close(); Promise.resolve(h.f()).catch(e => say(e.message)); } };
  input.oninput = () => { at = 0; show(); };
  input.onkeydown = e => { if (['ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % (hits.length || 1); show(); } else if (e.key === 'Enter') { e.preventDefault(); choose(); } };
  ul.onclick = e => { const li = e.target.closest('li'); if (li) { at = +li.dataset.i; choose(); } };
  show(); palette.showModal(); input.focus();
}

// ---------- Actions ----------
const read = r => say(`${many(r.count, 'row')} read.${r.warnings.length ? ' ' + r.warnings.slice(0, 2).join(' ') : ''}`);
const DO = {
  gate: arg => gate(arg), close: () => dialog.close(), palette: openPalette, undo: async () => { const f = undoFn; $('#toast').classList.remove('on'); undoFn = null; await f?.(); },
  logout: async () => { await api('logout', {}); me = null; lane = sel = null; only = ''; history.replaceState(null, '', '/'); gate('login'); },
  lane: arg => { lane = arg; sel = null; mode = 'view'; history.replaceState(null, '', '#/today'); redraw(); $('.lanes [aria-current]').focus(); }, open: arg => pick(+arg, true), back: () => go('#/today'),
  mode: arg => { mode = arg; redraw(false); (NOTE[mode] ? $('.acts textarea') : mode === 'edit' ? $('.pane input') : $('.acts .btn'))?.focus(); }, move: arg => move(arg),
  chip: (_, el) => { const t = $('.acts textarea'); t.value = el.textContent; t.focus(); },
  tick: async arg => { const t = tasks.find(t => t.id === sel), i = +arg, on = !t.ticks.includes(i); await api(`tasks/${t.id}/tick`, { step: i, on }); t.ticks = on ? [...t.ticks, i] : t.ticks.filter(x => x !== i); redraw(false); $(`[data-do=tick][data-arg="${i}"]`)?.focus(); },
  all: async () => { const ids = inLane('suggested').map(t => t.id); let n = 0; try { for (const id of ids) { await api(`tasks/${id}/move`, { move: 'approve' }); n++; } } finally { sel = null; lane = null; history.replaceState(null, '', '#/today'); await draw(); }
    say(`${many(n, 'task')} approved`, async () => { for (const id of ids) await api(`tasks/${id}/move`, { move: 'unapprove' }).catch(() => {}); lane = 'suggested'; sel = null; await draw(); }); },
  run: async () => { await api('run', {}); lane = sel = null; go('#/today'); }, sample: async () => { await api('sample', {}); await api('run', {}); await draw(); },
  addclient: () => popup('Add a client', '<label class="field">Client name<input name="name" required maxlength="120"></label>', 'Add client', async f => { const { id } = await api('clients', f); go(`#/clients/${id}`); }), client: arg => go(`#/clients/${arg}`),
  delclient: () => { const c = clientPage.c; popup(`Delete ${c.name}?`, '<p>This removes their tasks, emails, meetings and tracker rows from MorningDesk. It cannot be undone. If they are still in your Google Sheet, they come back at the next check.</p>', 'Delete client', async () => { await api(`clients/${c.id}/delete`, {}); only = ''; sel = null; go('#/clients'); say('Client deleted.'); }, true); },
  message: arg => { const email = arg === 'email'; popup(email ? 'Add an email' : 'Add a meeting', `<label class="field">${email ? 'Subject' : 'Title'}<input name="title" required maxlength="300">${email ? '<span class="hint">Use the same subject for replies.</span>' : ''}</label><div class="two">${email ? '<label class="field">From<input name="sender" required maxlength="200"></label>' : ''}<label class="field">Date<input type="date" name="date" required value="${esc(me.today)}"></label></div>
    ${email ? '<label class="switch"><input type="checkbox" role="switch" name="from_client" checked><span><b>The client sent this</b><br><span class="soft small">Turn off for your own replies.</span></span></label>' : ''}<label class="field">${email ? 'Message' : 'Notes or transcript'}<textarea name="body" required></textarea></label>`, email ? 'Add email' : 'Add meeting', async f => { await api(`clients/${clientPage.c.id}/messages`, { ...f, kind: arg }); await draw(); say('Added. It is used at the next check.'); }); },
  delmsg: arg => popup('Delete this message?', '<p>It is removed from MorningDesk only. This cannot be undone.</p>', 'Delete', async () => { await api(`messages/${arg}/delete`, {}); await draw(); }, true),
  gconnect: async () => { location.href = (await api('google/start', {})).url; }, gsync: async () => { const r = await api('google/sync', {}); await draw(); say(`${many(r.count, 'new email')} read. ${r.warnings.slice(0, 2).join(' ')}`); },
  goff: () => popup('Disconnect Gmail?', '<p>No new email will come in. Emails already saved here stay until you delete them.</p>', 'Disconnect', async () => { const { revoked } = await api('google/disconnect', {}); await draw(); say(revoked ? 'Gmail is disconnected.' : 'Disconnected here. Google could not be told, so also remove MorningDesk in your Google Account.'); }, true),
  invite: async () => { const { token } = await api('invites', {}), link = `${location.origin}/#join=${token}`; popup('Invite an assistant', `<label class="field">Send this link to one person<input readonly value="${esc(link)}"><span class="hint">It works once and expires in 7 days.</span></label>`, 'Copy link', async () => { await navigator.clipboard.writeText(link); say('Link copied.'); }); },
  removeuser: (arg, el) => popup(`Remove ${el.dataset.name}?`, '<p>They lose access straight away. Their open tasks go back to nobody.</p>', 'Remove', async () => { await api(`team/${arg}/remove`, {}); await draw(); }, true),
};
const FORM = {
  popup: async f => { await popup.fn(fields(f)); dialog.close(); },
  gate: async f => { const kind = f.dataset.kind; await api(kind, { ...fields(f), token: location.hash.match(/^#join=([\w-]+)/)?.[1], tz: Intl.DateTimeFormat().resolvedOptions().timeZone }); if (location.pathname !== '/google/callback') history.replaceState(null, '', '/'); await boot(); },
  note: async f => { const m = mode; await move(m, fields(f).note); },
  edit: async f => { const v = fields(f), t = tasks.find(t => t.id === sel); await api(`tasks/${sel}/edit`, { ...v, assignee: t.assignee, steps: v.steps.split('\n') }); tasks = await api('tasks'); mode = 'view'; redraw(); say('Saved.'); },
  contacts: async f => { await api(`clients/${clientPage.c.id}/contacts`, fields(f)); await draw(); say('Addresses saved.'); }, notes: async f => { await api(`clients/${clientPage.c.id}/notes`, fields(f)); say('Notes saved.'); },
  settings: async f => { await api('settings', fields(f)); await draw(); say('Settings saved.'); }, sheet: async f => { const r = await api('sheet', fields(f)); await draw(); r.count ? read(r) : say('Sheet disconnected.'); },
  csv: async f => { const r = await api('tracker', { csv: await f.file.files[0].text() }); await draw(); read(r); },
};
const CHANGE = {
  only: v => { only = v; sel = null; redraw(); $('[data-change=only]').focus(); },
  assign: async v => { const t = tasks.find(t => t.id === sel); try { await api(`tasks/${t.id}/assign`, { assignee: v }); t.assignee = v; say(v ? `Assigned to ${v}.` : 'Nobody is assigned.'); } finally { redraw(false); $('[data-change=assign]')?.focus(); } },
};
const busy = new Set();
async function act(key, el, fn) { if (busy.has(key)) return; busy.add(key); if (el) el.disabled = true; try { await fn(); } catch (e) { say(e.message); } finally { busy.delete(key); if (el) el.disabled = false; } }
document.addEventListener('click', e => { const el = e.target.closest('[data-do]'); if (el && !el.disabled) act('do', null, () => DO[el.dataset.do](el.dataset.arg, el)); });
document.addEventListener('submit', e => { e.preventDefault(); act('form', $('button:not([type=button])', e.target), () => FORM[e.target.dataset.form](e.target)); });
document.addEventListener('change', e => { const k = e.target.dataset.change; if (k) act('change', null, () => CHANGE[k](e.target.value)); });
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); return openPalette().catch(x => say(x.message)); }
  if (!me || dialog.open || palette.open || e.ctrlKey || e.metaKey || e.altKey || !$('.desk')) return;
  if (e.key === 'Escape' && mode !== 'view') return DO.mode('view');
  if (e.target.matches('input,textarea,select')) return;
  const k = e.key.toLowerCase();
  if (k === 'j' || k === 'k' || (e.target.matches('.item') && /^arrow(down|up)$/.test(k))) { e.preventDefault(); const l = inLane(lane), n = l[l.findIndex(t => t.id === sel) + (k === 'j' || k === 'arrowdown' ? 1 : -1)]; if (n) pick(n.id, true); return; }
  const b = mode === 'view' && $(`.acts [data-key="${CSS.escape(k)}"]`); if (b && !e.repeat) { e.preventDefault(); b.click(); }
});
addEventListener('hashchange', () => { if (location.hash.startsWith('#join=')) return me ? null : gate(); if (me) { mode = 'view'; draw(); } });
phone.addEventListener('change', () => { if (me && $('.desk')) draw(); });
boot();
