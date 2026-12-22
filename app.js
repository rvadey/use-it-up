// Use It Up: a shared food list. Data lives in Firebase, this page only shows it.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.0.0/firebase-app.js';
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut }
  from 'https://www.gstatic.com/firebasejs/13.0.0/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, query, where,
  onSnapshot, getDoc, getDocs, addDoc, setDoc, updateDoc, deleteDoc, writeBatch, arrayUnion, arrayRemove, deleteField,
  serverTimestamp, Timestamp } from 'https://www.gstatic.com/firebasejs/13.0.0/firebase-firestore.js';

// ---------- Settings ----------
// This config only identifies the project. The Firestore rules are what protect the data.
const firebaseConfig = {
  apiKey: 'AIzaSyCJGUNk2PNWhSaijdT9h3VDIIO4Fse0ocM',
  authDomain: 'use-it-up-7ca75.firebaseapp.com',
  projectId: 'use-it-up-7ca75',
  storageBucket: 'use-it-up-7ca75.firebasestorage.app',
  messagingSenderId: '383241968370',
  appId: '1:383241968370:web:c527e7ba13a92fdcf8ce6b'
};
const PERISHABLE_DAYS = 20; // good for this many days or less when added = Perishable
const SOON_DAYS = 3;
const PLACES = ['Fridge', 'Freezer', 'Pantry'];

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });

// ---------- Small helpers ----------
const root = document.getElementById('app');
const $ = s => root.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
const today = () => ymd(new Date());
const between = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
const daysLeft = i => between(today(), i.expires);
const plus = (days, months = 0) => {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  if (months) { const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + months);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); }
  else d.setDate(d.getDate() + days);
  return ymd(d);
};
const nice = s => { const d = parse(s), o = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== new Date().getFullYear()) o.year = 'numeric'; return d.toLocaleDateString('en-US', o); };
const typeFor = (added, expires) => between(added, expires) <= PERISHABLE_DAYS ? 'fresh' : 'long';
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const countdown = d => {
  const a = Math.abs(d);
  const [n, unit] = a < 60 ? [a, 'day'] : a < 365 ? [Math.round(a / 30.4), 'month'] : [Math.floor(a / 365), 'year'];
  return { n, unit: unit + (n === 1 ? '' : 's') + (d < 0 ? ' ago' : '') };
};
const problem = e => ({
  'permission-denied': 'Firebase refused that. You may not have access, or the database rules need updating.',
  'unavailable': 'No connection. Try again when you are online.'
}[e?.code] || 'Something went wrong. Please try again.');

let toastTimer;
function toast(text, undo) {
  const t = document.getElementById('toast'), b = t.querySelector('button');
  t.querySelector('span').textContent = text; b.hidden = !undo; t.hidden = false;
  b.onclick = () => { t.hidden = true; undo(); };
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 6000);
}
// Saves show on screen at once and sync by themselves, also after being offline.
const save = promise => promise.catch(e => toast(problem(e)));

// ---------- State ----------
let user = null, house = null, invite = null, items = [], loaded = false, filter = 'all';
let screen = 'loading', stops = [], stopItems = null, sentInvites = [], stats = null, signInError = '';
const email = () => (user?.email || '').toLowerCase();
const isOwner = () => house?.ownerUid === user?.uid;
const itemsRef = () => collection(db, 'households', house.id, 'items');
const itemRef = id => doc(db, 'households', house.id, 'items', id);

onAuthStateChanged(auth, u => {
  stops.forEach(f => f()); stops = []; stopItems?.(); stopItems = null;
  document.getElementById('toast').hidden = true;
  user = u; house = invite = stats = null; items = []; sentInvites = []; loaded = false;
  if (!u) { if (location.hash) history.replaceState(null, '', location.pathname); return go('signin'); }
  go('loading');
  stops.push(onSnapshot(query(collection(db, 'households'), where('members', 'array-contains', u.uid)),
    { includeMetadataChanges: true }, snap => {
      const d = snap.docs[0];
      if (d) {
        // Wait until Firebase has confirmed a brand new household before reading its list.
        if (!house && d.metadata.hasPendingWrites) return;
        const first = !house;
        house = { id: d.id, ...d.data() };
        if (first) { go('house'); watchItems(); } else render(true);
      } else if (!snap.metadata.fromCache) {
        house = null; items = []; stopItems?.(); stopItems = null;
        findInvite();
      }
    }, e => fail(e)));
});

function fail(e) { console.error(e); screen = 'error'; root.className = ''; root.innerHTML =
  `<main class="pad"><h1>Could not open your list</h1><p>${esc(problem(e))}</p>
   <button class="btn wide" data-do="reload">Try again</button><button class="btn line wide" data-do="signout">Sign out</button></main>`; }

async function findInvite() {
  try {
    const s = await getDoc(doc(db, 'invites', email()));
    if (house) return;
    if (s.exists()) { invite = s.data(); return go('join'); }
    // Only the one account named in the Firestore rules may read this path, so it tells us who can create.
    const canCreate = await getDoc(doc(db, 'config', 'admin')).then(() => true, e => {
      if (e.code === 'permission-denied') return false; throw e; });
    if (!house) go(canCreate ? 'create' : 'noinvite');
  } catch (e) { if (!house) fail(e); }
}

function watchItems() {
  stopItems = onSnapshot(query(itemsRef(), where('status', '==', 'active')), snap => {
    items = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(i => isDate(i.expires));
    items.sort((a, b) => a.expires.localeCompare(b.expires) || a.name.localeCompare(b.name));
    loaded = true; render(true);
  }, e => { if (house) fail(e); });
}

// ---------- Screens ----------
function go(s) { screen = s; render(); }
const route = () => location.hash.slice(1);
const home = () => { if (location.hash) location.hash = ''; else render(); };
addEventListener('hashchange', () => { document.getElementById('toast').hidden = true; render(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) render(true); });

// background = true when new data arrived, so an open form must not be wiped.
function render(background) {
  if (screen === 'error' && background) return;
  root.className = screen === 'signin' ? 'signin' : '';
  if (screen !== 'house') { if (!background) root.innerHTML = VIEWS[screen](); return; }
  const r = route();
  if (r === 'add') { if (!background) root.innerHTML = VIEWS.choose(); return; }
  if (r === 'add-one') { if (!background) openAdd(); return; }
  if (r === 'add-many') { if (!background) openMany(); return; }
  if (r === 'household') { if (background && root.contains(document.activeElement) && document.activeElement.matches('input')) return;
    if (!background) loadHousehold(); root.innerHTML = VIEWS.household(); return; }
  if (r.startsWith('item-')) {
    const it = items.find(i => i.id === r.slice(5));
    if (!it) { if (loaded) home(); return; }
    if (background && root.contains(document.activeElement) && document.activeElement.matches('input,select')) return;
    root.innerHTML = VIEWS.item(it); return;
  }
  const top = $('main')?.scrollTop || 0;
  root.innerHTML = VIEWS.home();
  if (background) $('main').scrollTop = top;
}

const VIEWS = {
  loading: () => '<p class="loading">Opening your list…</p>',

  signin: () => `<svg role="img" aria-label="Kitchen shelves with milk, a jar, apples, a can, rice and eggs" viewBox="0 0 390 420" preserveAspectRatio="xMidYMax slice">
<rect width="390" height="420" fill="#F6EBD3"/><rect y="196" width="390" height="14" fill="#C99A55"/><rect y="384" width="390" height="14" fill="#C99A55"/>
<path d="M46 92l14-28h44l14 28v104H46z" fill="#fff"/><path d="M46 92h72v14H46z" fill="#2F7A4A"/><rect x="58" y="126" width="48" height="40" rx="6" fill="#2F7A4A"/><rect x="60" y="54" width="44" height="12" fill="#DDE7DE"/>
<rect x="150" y="104" width="72" height="92" rx="14" fill="#E5482D"/><rect x="156" y="88" width="60" height="18" rx="5" fill="#1D4D2F"/><rect x="150" y="130" width="72" height="34" fill="#FFD98A"/>
<circle cx="272" cy="170" r="26" fill="#C4371C"/><circle cx="322" cy="170" r="26" fill="#E5482D"/><circle cx="297" cy="130" r="26" fill="#D9451F"/><path d="M297 106q2-12 12-16" stroke="#1D4D2F" stroke-width="5" fill="none" stroke-linecap="round"/>
<rect x="44" y="300" width="66" height="84" rx="6" fill="#8FB59A"/><rect x="44" y="318" width="66" height="44" fill="#fff"/><circle cx="77" cy="340" r="13" fill="#2F7A4A"/>
<path d="M142 268q50-14 100 0l8 116H134z" fill="#fff"/><path d="M146 256h92v16h-92z" fill="#C99A55"/><rect x="160" y="304" width="64" height="44" rx="8" fill="#FFD98A"/>
<path d="M282 340a12 15 0 0 1 24 0zM304 340a12 15 0 0 1 24 0zM326 340a12 15 0 0 1 24 0z" fill="#E9C9A3"/><rect x="276" y="338" width="78" height="46" rx="8" fill="#FFD98A"/></svg>
<section><h1>Use It Up</h1><p>See what is in the kitchen and what to eat first.</p>
<p class="err" role="alert">${esc(signInError)}</p>
<button class="btn" data-do="signin">Sign in with Google</button>
<small>Only people in your household can see your list.</small></section>`,

  create: () => `<header class="green tall"><h1>Name your household</h1><p>Everyone in it shares one food list.</p></header>
<main class="pad"><form id="create" class="field"><label for="hn">Household name</label>
<input class="in" id="hn" maxlength="40" value="Our kitchen" autocomplete="off" required><p class="err" role="alert"></p></form>
<button class="link under" data-do="signout">Use a different Google account</button></main>
<footer><button class="btn" form="create">Create household</button></footer>`,

  join: () => `<header class="amber tall"><p style="margin:0 0 8px;font-weight:600">You are invited to join</p><h1 style="font-size:44px">${esc(invite.houseName)}</h1></header>
<main class="pad"><p style="font-size:18px"><b>${esc(invite.invitedByName)}</b> invited you. You will both see the same food list and can both change it.</p>
<p class="note">Signed in as ${esc(email())}</p><p class="err" role="alert"></p>
<button class="link under" data-do="signout">Use a different Google account</button></main>
<footer><button class="btn" data-do="join">Join household</button></footer>`,

  noinvite: () => `<header class="green tall"><h1>No invitation yet</h1></header>
<main class="pad"><p style="font-size:18px">Ask the person who runs your household to invite this exact address:</p>
<div class="box"><b>${esc(email())}</b></div>
<button class="btn wide" data-do="recheck">Check again</button>
<button class="btn line wide" data-do="signout">Use a different Google account</button></main>`,

  choose: () => `<header><a class="link" style="color:var(--green)" href="#">Cancel</a><h1>Add items</h1></header>
<main class="pad" style="padding-top:8px;gap:14px">
<a class="choice" href="#add-one"><b>One item</b><span>Name, place and date on one screen.</span></a>
<a class="choice" href="#add-many"><b>Several items</b><span>Type a whole list, then add it all at once.</span></a></main>`,

  home() {
    const left = items.map(i => ({ ...i, d: daysLeft(i) }));
    const soon = left.filter(i => i.d >= 0 && i.d <= SOON_DAYS).length, gone = left.filter(i => i.d < 0).length;
    const show = left.filter(i => filter === 'all' || i.type === filter);
    const groups = [['Expired', d => d < 0], [`Use in the next ${SOON_DAYS} days`, d => d >= 0 && d <= SOON_DAYS],
      ['This week', d => d > SOON_DAYS && d <= 7], ['Later', d => d > 7]];
    let list = groups.map(([title, f], g) => {
      const rows = show.filter(i => f(i.d));
      return rows.length ? `<h2${g ? '' : ' style="color:var(--red)"'}>${title}</h2>` + rows.map(i => {
        const c = countdown(i.d);
        return `<div class="row"><div class="tile t${g}">${i.d === 0 ? '<small>today</small>' : `<b>${c.n}</b><small>${c.unit}</small>`}</div>
<a class="name" href="#item-${esc(i.id)}"><b>${esc(i.name)}${i.qty > 1 ? ` × ${Number(i.qty)}` : ''}</b><span>${esc(i.place)}, ${nice(i.expires)}</span></a>
<button class="pill" data-do="used" data-id="${esc(i.id)}" aria-label="Mark ${esc(i.name)} as used">Used</button></div>`; }).join('') : '';
    }).join('');
    if (!loaded) list = '<p class="empty">Loading…</p>';
    else if (!items.length) list = '<div class="empty"><b>Nothing here yet</b>Add the food you have now, starting with the fridge.</div>';
    else if (!show.length) list = '<div class="empty"><b>Nothing in this group</b>Tap All to see everything.</div>';
    return `<header class="green"><div class="bar"><h1>Use It Up</h1><a class="link under" href="#household">${esc(house.name)}</a></div>
<div class="sum"><div class="big">${loaded ? soon : '–'}</div><div><b>to use in the next ${SOON_DAYS} days</b><span>${gone} expired, ${items.length} in the kitchen</span></div></div></header>
<div class="tabs">${[['all', 'All'], ['fresh', 'Perishable'], ['long', 'Long shelf life']].map(([k, l]) =>
      `<button data-do="filter" data-k="${k}" aria-pressed="${filter === k}">${l}</button>`).join('')}</div>
<main>${list}</main><footer><a class="btn" href="#add">Add items</a></footer>`;
  },

  item(i) {
    const d = daysLeft(i), c = countdown(d);
    return `<header class="${d < 0 ? 'red' : d <= SOON_DAYS ? 'amber' : 'green'}"><a class="link" href="#">Back</a>
<h1 style="font-size:34px;margin-top:10px">${esc(i.name)}</h1>
<div class="sum" style="margin-top:16px"><div class="big" style="font-size:${d === 0 ? 48 : 80}px">${d === 0 ? 'Today' : c.n}</div><div><b>${d === 0 ? 'last day' : d < 0 ? c.unit : c.unit + ' left'}</b><span>${nice(i.expires)}</span></div></div></header>
<main data-item="${esc(i.id)}">
<label class="edit"><span>Name</span><input type="text" data-f="name" maxlength="80" value="${esc(i.name)}" autocomplete="off"></label>
<label class="edit"><span>Expires</span><input type="date" data-f="expires" value="${esc(i.expires)}"></label>
<label class="edit"><span>Kept in</span><select data-f="place">${PLACES.map(p => `<option${p === i.place ? ' selected' : ''}>${p}</option>`).join('')}</select></label>
<label class="edit"><span>Quantity</span><input type="number" data-f="qty" min="1" max="99" inputmode="numeric" value="${Number(i.qty) || 1}"></label>
<div class="edit"><span>Added</span><b style="font-weight:600">${nice(i.addedOn)}${i.addedBy ? ' by ' + esc(i.addedBy) : ''}</b></div>
<p class="note" style="margin-top:10px">${i.type === 'fresh' ? 'Perishable' : 'Long shelf life'}. Tap a line to change it.</p>
<button class="plain" data-do="delete" data-id="${esc(i.id)}">Added by mistake? Delete it</button></main>
<footer><button class="btn" style="flex:1.5" data-do="used" data-id="${esc(i.id)}">We used it</button><button class="btn line danger" data-do="tossed" data-id="${esc(i.id)}">Tossed it</button></footer>`;
  },

  household: () => `<header class="green"><a class="link" href="#">Back</a><h1 style="margin-top:2px">${esc(house.name)}</h1></header>
<main class="pad"><div><p class="label">People</p>${house.members.map(id => { const p = house.people?.[id] || {};
      return `<div class="row" style="min-height:64px"><div class="name"><b>${esc(p.name || p.email || 'Member')}</b><span>${id === house.ownerUid ? 'Created this household' : esc(p.email)}</span></div>
${isOwner() && id !== user.uid ? `<button class="plain" data-do="remove" data-id="${esc(id)}">Remove</button>` : ''}</div>`; }).join('')}
${sentInvites.map(e => `<div class="row" style="min-height:64px"><div class="name"><b>${esc(e)}</b><span>Invited, not joined yet</span></div><button class="plain" data-do="cancel" data-id="${esc(e)}">Cancel</button></div>`).join('')}</div>
${isOwner() ? `<form id="invite" class="field"><label for="em">Invite someone</label>
<input class="in" id="em" type="email" placeholder="Their Google email" autocomplete="off" autocapitalize="none" required>
<p class="err" role="alert"></p><button class="btn wide">Invite</button>
<p class="note">Then text them the link. Only that email can join.</p>
<button type="button" class="btn line wide" data-do="copy">Copy the link</button></form>` : ''}
<div class="box"><b>Last 30 days</b><br>${stats ? `${plural(stats.used, 'item')} used, ${stats.tossed} tossed` : 'Counting…'}</div></main>
<footer><button class="btn line" data-do="signout">Sign out</button></footer>`
};

// ---------- Add an item ----------
const QUICK = [['3 days', 3], ['1 week', 7], ['2 weeks', 14], ['1 month', 0, 1], ['6 months', 0, 6], ['1 year', 0, 12]];
function openAdd() {
  root.innerHTML = `<header><a class="link" style="color:var(--green)" href="#add">Back</a><h1>Add one item</h1></header>
<main class="pad" style="padding-top:8px"><form id="add" style="display:contents">
<div class="field"><label for="nm">What is it?</label><input class="in" id="nm" maxlength="80" placeholder="e.g. Paneer" autocomplete="off" required></div>
<div class="field"><span class="label">Where does it go?</span><div class="grid">${PLACES.map((p, k) => `<button type="button" data-do="place" data-k="${p}" aria-pressed="${!k}">${p}</button>`).join('')}</div></div>
<div class="field"><label for="ex">When does it expire?</label><div class="grid">${QUICK.map(([l, d, m], k) => `<button type="button" data-do="quick" data-k="${plus(d, m)}" aria-pressed="${k === 1}">${l}</button>`).join('')}</div>
<input class="in" id="ex" type="date" value="${plus(7)}" required></div>
<p class="box" id="kind"></p><p class="err" role="alert"></p></form></main>
<footer><button class="btn" form="add">Add to our list</button></footer>`;
  showKind();
}
function showKind() {
  const v = $('#ex').value;
  root.querySelectorAll('[data-do=quick]').forEach(b => b.setAttribute('aria-pressed', b.dataset.k === v));
  $('#kind').innerHTML = isDate(v) ? `This goes under <b>${typeFor(today(), v) === 'fresh' ? 'Perishable' : 'Long shelf life'}</b>. Anything good for ${PERISHABLE_DAYS} days or less counts as perishable.` : 'Pick the date on the package.';
}

// ---------- Add several items ----------
function openMany() {
  root.innerHTML = `<header><a class="link" style="color:var(--green)" href="#add">Back</a><h1>Add several items</h1></header>
<main style="padding-top:4px"><form id="many"><p class="note">Empty lines are skipped. A new line copies the place and date from the one before it.</p>
<div id="lines"></div><button type="button" class="btn line wide" data-do="line" style="margin-top:16px">Add another line</button>
<p class="err" role="alert" style="margin-top:12px"></p></form></main>
<footer><button class="btn" form="many" disabled>Add items</button></footer>`;
  for (let k = 0; k < 3; k++) addLine();
}
function addLine() {
  const box = $('#lines'), prev = box.lastElementChild, n = box.children.length + 1;
  const place = prev?.querySelector('[data-m=place]').value || 'Fridge', when = prev?.querySelector('[data-m=when]').value || '1 week';
  const date = prev?.querySelector('[data-m=date]').value || '';
  box.insertAdjacentHTML('beforeend', `<div class="lineitem">
<input class="in" data-m="name" maxlength="80" placeholder="Item ${n}" aria-label="Item ${n} name" autocomplete="off" enterkeyhint="next">
<div class="two"><select class="in" data-m="place" aria-label="Item ${n} place">${PLACES.map(p => `<option${p === place ? ' selected' : ''}>${p}</option>`).join('')}</select>
<select class="in" data-m="when" aria-label="Item ${n} expires in">${[...QUICK.map(q => q[0]), 'Pick a date'].map(q => `<option${q === when ? ' selected' : ''}>${q}</option>`).join('')}</select></div>
<input class="in" type="date" data-m="date" aria-label="Item ${n} expiry date" value="${esc(date)}"${when === 'Pick a date' ? '' : ' hidden'}></div>`);
  return box.lastElementChild;
}
const lines = () => [...root.querySelectorAll('.lineitem')].map(el => {
  const get = m => el.querySelector(`[data-m=${m}]`).value.trim(), q = QUICK.find(x => x[0] === get('when'));
  return { el, name: get('name'), place: get('place'), expires: q ? plus(q[1], q[2]) : get('date') };
}).filter(l => l.name);
function countLines() { const n = lines().length, b = root.querySelector('[form=many]'); b.disabled = !n; b.textContent = n ? `Add ${plural(n, 'item')}` : 'Add items'; }
const addItem = (name, place, expires) => save(addDoc(itemsRef(), { name, place, expires, qty: 1, type: typeFor(today(), expires),
  status: 'active', source: 'manual', addedOn: today(), addedBy: firstName(), addedAt: serverTimestamp(), doneAt: null }));

const firstName = () => (user.displayName || email()).split(/[ @]/)[0];

// ---------- Household ----------
async function loadHousehold() {
  const jobs = [getDocs(query(itemsRef(), where('doneAt', '>=', Timestamp.fromMillis(Date.now() - 30 * 864e5)))).then(s => {
    stats = { used: 0, tossed: 0 }; s.forEach(d => { const k = d.data().status; if (k in stats) stats[k]++; }); })];
  if (isOwner()) jobs.push(getDocs(query(collection(db, 'invites'), where('invitedByUid', '==', user.uid))).then(s => { sentInvites = s.docs.map(d => d.id); }));
  await Promise.all(jobs).catch(e => toast(problem(e)));
  if (route() === 'household') render(true);
}

function finish(id, status) {
  const it = items.find(i => i.id === id); if (!it) return;
  save(updateDoc(itemRef(id), { status, doneAt: serverTimestamp() }));
  if (route()) home();
  toast(`${it.name}: ${status}`, () => save(updateDoc(itemRef(id), { status: 'active', doneAt: null })));
}

// ---------- Taps ----------
const DO = {
  reload: () => location.reload(),
  async signin(b) {
    b.disabled = true; signInError = '';
    const provider = new GoogleAuthProvider(); provider.setCustomParameters({ prompt: 'select_account' });
    try { await signInWithPopup(auth, provider); }
    catch (e) {
      console.error(e);
      signInError = { 'auth/popup-closed-by-user': '', 'auth/cancelled-popup-request': '',
        'auth/popup-blocked': 'The Google window was blocked. Allow pop-ups for this page and try again.',
        'auth/unauthorized-domain': 'This web address is not on the Authorized Domains list in Firebase yet.',
        'auth/operation-not-allowed': 'Google sign-in is not turned on in Firebase yet.' }[e.code] ?? `Could not sign in (${e.code || 'unknown'}). Please try again.`;
      if (screen === 'signin') render();
    }
  },
  signout: () => signOut(auth),
  recheck() { go('loading'); findInvite(); },
  async join(b) {
    b.disabled = true;
    try {
      const w = writeBatch(db);
      w.update(doc(db, 'households', invite.householdId), { members: arrayUnion(user.uid),
        [`people.${user.uid}`]: { name: user.displayName || email(), email: email() } });
      w.delete(doc(db, 'invites', email()));
      await w.commit();
    } catch (e) { console.error(e); b.disabled = false; if ($('.err')) $('.err').textContent = problem(e); }
  },
  filter(b) { filter = b.dataset.k; render(); },
  used: b => finish(b.dataset.id, 'used'),
  tossed: b => finish(b.dataset.id, 'tossed'),
  delete(b) {
    if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Tap again to delete'; return; }
    save(deleteDoc(itemRef(b.dataset.id))); home(); toast('Deleted');
  },
  place(b) { root.querySelectorAll('[data-do=place]').forEach(x => x.setAttribute('aria-pressed', x === b)); },
  quick(b) { $('#ex').value = b.dataset.k; showKind(); },
  line() { addLine().querySelector('input').focus(); },
  async cancel(b) { b.disabled = true; try { await deleteDoc(doc(db, 'invites', b.dataset.id)); sentInvites = sentInvites.filter(e => e !== b.dataset.id); render(true); } catch (e) { b.disabled = false; toast(problem(e)); } },
  async remove(b) {
    if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Tap again'; return; }
    b.disabled = true;
    try { await updateDoc(doc(db, 'households', house.id), { members: arrayRemove(b.dataset.id), [`people.${b.dataset.id}`]: deleteField() }); }
    catch (e) { b.disabled = false; toast(problem(e)); }
  },
  async copy() { const url = location.origin + location.pathname;
    try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { toast(url); } }
};
root.addEventListener('click', e => { const b = e.target.closest('[data-do]'); if (b) DO[b.dataset.do](b); });
root.addEventListener('input', e => { if (e.target.id === 'ex') showKind(); if (e.target.dataset.m) countLines(); });
root.addEventListener('change', e => {
  if (e.target.dataset.m !== 'when') return;
  const d = e.target.closest('.lineitem').querySelector('[data-m=date]'); d.hidden = e.target.value !== 'Pick a date';
});
// Return jumps to the next line instead of submitting a half-typed list.
root.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.target.dataset.m !== 'name') return;
  e.preventDefault(); if (!e.target.value.trim()) return;
  (e.target.closest('.lineitem').nextElementSibling || addLine()).querySelector('input').focus();
});

// Item details save as soon as a line is changed.
root.addEventListener('change', e => {
  const f = e.target.dataset.f, id = $('main')?.dataset.item; if (!f || !id) return;
  const it = items.find(i => i.id === id); if (!it) return;
  let v = e.target.value.trim();
  if (f === 'qty') v = Math.min(99, Math.max(1, parseInt(v) || 1));
  if ((f === 'name' && !v) || (f === 'expires' && !isDate(v))) { e.target.value = it[f]; return; }
  const change = { [f]: v };
  if (f === 'expires') change.type = typeFor(it.addedOn, v);
  save(updateDoc(itemRef(id), change));
  if (f === 'place' && v === 'Freezer') toast('Moved to the freezer. Give it a new date too.');
  else toast('Saved');
  if (e.target.matches('select')) e.target.blur();
  if (f !== 'expires') render(true);
});
root.addEventListener('focusout', () => setTimeout(() => { if (screen === 'house' && route().startsWith('item-')) render(true); }, 0));

root.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, err = form.querySelector('.err'), btn = root.querySelector(`[form=${form.id}]`) || form.querySelector('.btn');
  err.textContent = '';
  if (form.id === 'add') {
    const name = $('#nm').value.trim(), expires = $('#ex').value;
    if (!name) { err.textContent = 'Type a name first.'; return; }
    if (!isDate(expires)) { err.textContent = 'Pick an expiry date.'; return; }
    addItem(name, $('[data-do=place][aria-pressed=true]').dataset.k, expires);
    home(); toast('Added ' + name); return;
  }
  if (form.id === 'many') {
    const all = lines(), bad = all.find(l => !isDate(l.expires));
    if (!all.length) return;
    if (bad) { err.textContent = `Pick a date for ${bad.name}.`; bad.el.querySelector('[data-m=date]').focus(); return; }
    all.forEach(l => addItem(l.name, l.place, l.expires));
    home(); toast(`Added ${plural(all.length, 'item')}`); return;
  }
  btn.disabled = true;
  try {
    if (form.id === 'create') {
      const name = $('#hn').value.trim(); if (!name) { err.textContent = 'Type a name first.'; btn.disabled = false; return; }
      await addDoc(collection(db, 'households'), { name, ownerUid: user.uid, members: [user.uid],
        people: { [user.uid]: { name: user.displayName || email(), email: email() } }, createdAt: serverTimestamp() });
    } else if (form.id === 'invite') {
      const to = $('#em').value.trim().toLowerCase();
      if (Object.values(house.people || {}).some(p => p.email === to)) { err.textContent = 'That person is already in the household.'; btn.disabled = false; return; }
      await setDoc(doc(db, 'invites', to), { householdId: house.id, houseName: house.name, invitedByUid: user.uid,
        invitedByName: user.displayName || email(), createdAt: serverTimestamp() });
      if (!sentInvites.includes(to)) sentInvites.push(to);
      document.activeElement?.blur(); render(true); toast('Invited. Now text them the link.');
    }
  } catch (x) { console.error(x); err.textContent = problem(x); btn.disabled = false; }
});
