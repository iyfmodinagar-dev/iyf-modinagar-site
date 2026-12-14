'use strict';

const root = document.getElementById('root');
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const dateInput = (days = 0) => { const d = new Date(); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10); };

let currentUser = null;
let page = 'home';
let tab = '';
let message = '';
let publicEvents = [];
let publicTop = [];
let period = 'week';

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { throw new Error('The server returned an invalid response.'); }
  if (!response.ok) throw new Error(data.error?.message || 'Request failed.');
  return data;
}

async function rawApi(path, file, extraHeaders = {}) {
  const response = await fetch(path, { method: 'PUT', headers: { 'Content-Type': file.type, ...extraHeaders }, body: file });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { throw new Error('The server returned an invalid response.'); }
  if (!response.ok) throw new Error(data.error?.message || 'Upload failed.');
  return data;
}

function avatar(user) {
  const initial = esc((user.name || user.id || '?')[0]);
  return `<span class="av">${initial}</span>`;
}

function table(headers, rows) {
  return `<div class="sc"><table><tr>${headers.map((header) => `<th>${esc(header)}</th>`).join('')}</tr>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table></div>`;
}

async function loadPublic() {
  const [eventsResult, leaderboardResult] = await Promise.all([
    api('/api/events'),
    api(`/api/leaderboard?period=${period}`),
  ]);
  publicEvents = eventsResult.events || [];
  publicTop = leaderboardResult.top || [];
}

async function loadSession() {
  try {
    const result = await api('/api/auth/me');
    currentUser = result.user;
    tab = currentUser.role === 'admin' ? 'Overview' : 'Sadhana';
    page = 'app';
  } catch {
    currentUser = null;
    page = 'home';
  }
}

async function login() {
  const id = document.getElementById('login-id').value.trim().toLowerCase();
  const password = document.getElementById('login-password').value;
  try {
    const result = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ id, password }) });
    currentUser = result.user;
    tab = currentUser.role === 'admin' ? 'Overview' : 'Sadhana';
    page = 'app';
    message = result.mustChange ? 'Welcome. Set a new password before using the platform.' : '';
    if (result.mustChange) openPasswordModal(true);
    await draw();
  } catch (error) {
    message = error.message;
    await draw();
  }
}

async function logout() {
  try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch {}
  currentUser = null;
  page = 'home';
  message = '';
  await draw();
}

async function changePassword() {
  const current = document.getElementById('password-current').value;
  const next = document.getElementById('password-next').value;
  const confirm = document.getElementById('password-confirm').value;
  if (next !== confirm) { message = 'The two new passwords do not match.'; await draw(); return; }
  try {
    await api('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ current, next }) });
    message = 'Password changed.';
    passwordModal = false;
    if (currentUser) {
      currentUser.mustChange = false;
      const session = await api('/api/auth/me');
      currentUser = session.user;
    }
    await draw();
  } catch (error) { message = error.message; await draw(); }
}

let passwordModal = false;
function openPasswordModal(value) { passwordModal = value; }

async function renderHome() {
  await loadPublic();
  const eventCards = publicEvents.map((event) => `
    <div class="evc">
      <div class="evi" ${event.photoUrl ? `style="background-image:url('${esc(event.photoUrl)}')"` : ''}></div>
      <div class="evb"><h3>${esc(event.name)}</h3>
        <small>${esc(event.date)} ${esc(event.time)} · ${esc(event.place)}</small>
        <p><span class="badge">${event.fee ? `₹${event.fee} per person` : 'Free'}</span></p>
        <p><button class="b" onclick="openGuestRegistration(${event.id})">Register</button></p>
      </div>
    </div>`).join('');
  root.innerHTML = `
    <div class="hero"><nav><span class="logo">ISKCON</span><button class="pill" onclick="showLogin()">LOGIN</button></nav>
      <div class="copy"><h1>ISKCON</h1><p class="sub">Sadhana Platform</p></div>
    </div>
    <section class="sec" id="events"><h2>Upcoming events</h2><div class="evg">${eventCards || '<p>No upcoming events right now.</p>'}</div></section>
    <div class="band"><section class="sec"><h2>Top sadhana</h2>
      <div class="seg">${[['week','This week'],['month','This month'],['all','All time']].map(([key, label]) => `<button class="${period === key ? 'on' : ''}" onclick="setPeriod('${key}')">${label}</button>`).join('')}</div>
      ${table(['#', 'Devotee', 'Points'], publicTop.map((person) => [person.rank, esc(person.name), person.points]))}
    </section></div>
    ${guestEventId ? `<div class="mdl"><div class="card"><button class="mdx" onclick="guestEventId=null;guestResult='';guestPayment=null;guestAccessCode='';guestPaymentRegistrationId=null;paymentProofFile=null;draw()" aria-label="Close">×</button><h3>Register</h3>${guestResult ? `<div class="msg">${guestResult}</div>` : ''}${guestPayment?.qrUrl ? `<img src="${esc(guestPayment.qrUrl)}" alt="UPI QR code" style="max-width:220px;width:100%;height:auto"><p><b>Amount: ₹${guestPayment.amount}</b></p><label>Payment screenshot<input type="file" accept="image/jpeg,image/png,image/webp" onchange="setGuestPaymentProof(this)"></label><label>UPI/UTR reference (optional)<input id="guest-utr"></label><button class="b" onclick="submitGuestPayment()">Submit payment</button>` : `<label>Your name<input id="guest-name"></label><label>Phone<input id="guest-phone" type="tel"></label><label>Number of people<input id="guest-people" type="number" min="1" max="10" value="1"></label><button class="b" onclick="guestRegister()">Register</button>`}</div></div>` : ''}
    <footer>ISKCON Sadhana Platform</footer>`;
}

async function setPeriod(next) { period = next; await draw(); }

function setGuestPaymentProof(input) { paymentProofFile = input.files?.[0] || null; }

async function submitGuestPayment() {
  if (!paymentProofFile) { guestResult = 'Please select a payment screenshot.'; await draw(); return; }
  try {
    await rawApi(`/api/guest/registrations/${guestPaymentRegistrationId}/screenshot`, paymentProofFile, { 'X-Registration-Code': guestAccessCode });
    const utr = document.getElementById('guest-utr')?.value.trim() || '';
    await api(`/api/guest/registrations/${guestPaymentRegistrationId}/payment`, { method: 'POST', body: JSON.stringify({ code: guestAccessCode, method: 'scan', utr }) });
    guestResult = 'Payment screenshot submitted for admin approval.';
    guestPayment = null;
    paymentProofFile = null;
  } catch (error) { guestResult = error.message; }
  await draw();
}

async function setDevoteePaymentProof(input) { paymentProofFile = input.files?.[0] || null; }

async function submitDevoteePayment() {
  if (!paymentModal || !paymentProofFile) { message = 'Please select a payment screenshot.'; await draw(); return; }
  try {
    await rawApi(`/api/events/${paymentModal.id}/screenshot`, paymentProofFile);
    const utr = document.getElementById('devotee-utr')?.value.trim() || '';
    await api(`/api/events/${paymentModal.id}/payment`, { method: 'POST', body: JSON.stringify({ method: 'scan', utr }) });
    paymentModal = null;
    paymentProofFile = null;
    message = 'Payment screenshot submitted for admin approval.';
  } catch (error) { message = error.message; }
  await draw();
}
function showLogin() { page = 'login'; message = ''; draw(); }

async function openGuestRegistration(eventId) {
  guestEventId = eventId;
  guestResult = '';
  await draw();
}
let guestEventId = null;
let guestResult = '';
let guestPayment = null;
let guestAccessCode = '';
let guestPaymentRegistrationId = null;
let paymentModal = null;
let paymentProofFile = null;

async function guestRegister() {
  const name = document.getElementById('guest-name').value.trim();
  const phone = document.getElementById('guest-phone').value.trim();
  const people = Number(document.getElementById('guest-people').value || 1);
  try {
    const result = await api(`/api/events/${guestEventId}/guest-registrations`, { method: 'POST', body: JSON.stringify({ name, phone, people }) });
    guestAccessCode = result.accessCode;
    guestPaymentRegistrationId = result.registration.id;
    guestPayment = result.payment;
    guestResult = `Registration created. Keep this access code secure: <b>${esc(result.accessCode)}</b>. Use it with your phone number to check or update the registration.`;
    if (result.payment?.qrUrl) guestResult += '<br><b>Payment required.</b> Scan the QR below and upload your screenshot.';
  } catch (error) { guestResult = esc(error.message); }
  await draw();
}

async function renderLogin() {
  root.innerHTML = `<div class="lg"><div class="lgf"><div class="card"><h2>Login</h2>${message ? `<div class="msg">${esc(message)}</div>` : ''}
    <label>ID<input id="login-id" autocomplete="username"></label>
    <label>Password<input id="login-password" type="password" autocomplete="current-password"></label>
    <button class="b" onclick="login()">Login</button> <button class="b2" onclick="page='home';draw()">Back</button></div></div></div>`;
}

async function renderApp() {
  if (!currentUser) { await renderLogin(); return; }
  const admin = currentUser.role === 'admin';
  const names = admin ? ['Overview', 'Devotees', 'Chain', 'Classes', 'Seva', 'Events', 'Payment', 'Approvals'] : ['Sadhana', 'Attendance', 'Points', 'Seva', 'Events', 'My registrations', 'Profile'];
  root.innerHTML = `<div class="bar"><span class="logo" style="font-size:1.5rem">ISKCON</span><span class="who">${avatar(currentUser)}${esc(currentUser.name)} <button class="b2" onclick="setPasswordModal(true);draw()">Change password</button> <button class="b2" onclick="logout()">Logout</button></span></div>
    <div class="shell"><div class="tabs">${names.map((name) => `<button class="${tab === name ? 'on' : ''}" onclick="setTab('${name}')">${name}</button>`).join('')}</div>
    <div class="wrap">${message ? `<div class="msg">${esc(message)}</div>` : ''}<div id="view"></div></div></div>
    ${passwordModal ? `<div class="mdl"><div class="card"><h3>Change password</h3><label>Current password<input id="password-current" type="password"></label><label>New password<input id="password-next" type="password"></label><label>Confirm password<input id="password-confirm" type="password"></label><button class="b" onclick="changePassword()">Save password</button></div></div>` : ''}
    ${paymentModal ? `<div class="mdl"><div class="card"><button class="mdx" onclick="paymentModal=null;paymentProofFile=null;draw()" aria-label="Close">×</button><h3>Complete payment</h3>${paymentModal.qrUrl ? `<img src="${esc(paymentModal.qrUrl)}" alt="UPI QR code" style="max-width:220px;width:100%;height:auto"><p><b>Amount: ₹${paymentModal.amount || 0}</b></p>` : '<p>No QR has been added by the admin.</p>'}<label>Payment screenshot<input type="file" accept="image/jpeg,image/png,image/webp" onchange="setDevoteePaymentProof(this)"></label><label>UPI/UTR reference (optional)<input id="devotee-utr"></label><button class="b" onclick="submitDevoteePayment()">Submit payment</button></div></div>` : ''}`;

  const view = document.getElementById('view');
  if (!view) return;
  try {
    if (tab === 'Sadhana') view.innerHTML = await sadhanaView();
    else if (tab === 'Attendance') view.innerHTML = await attendanceView();
    else if (tab === 'Points') view.innerHTML = await pointsView();
    else if (tab === 'Seva') view.innerHTML = await sevaView(currentUser.role === 'admin');
    else if (tab === 'Events') view.innerHTML = await eventsView();
    else if (tab === 'My registrations') view.innerHTML = await registrationsView();
    else if (tab === 'Profile') view.innerHTML = profileView();
    else if (tab === 'Overview') view.innerHTML = await overviewView();
    else if (tab === 'Devotees') view.innerHTML = await devoteesView();
    else if (tab === 'Chain') view.innerHTML = await chainView();
    else if (tab === 'Classes') view.innerHTML = await classesView();
    else if (tab === 'Payment') view.innerHTML = await paymentView();
    else if (tab === 'Approvals') view.innerHTML = await approvalsView();
  } catch (error) {
    view.innerHTML = `<div class="msg">${esc(error.message)}</div>`;
  }
}

async function setTab(name) { tab = name; message = ''; await draw(); }

async function sadhanaView() {
  const points = await api('/api/points/me');
  return `<h2>Daily sadhana</h2><div class="card"><label>Date<select id="sadhana-date"><option value="${dateInput()}">Today</option><option value="${dateInput(-1)}">Yesterday</option></select></label>
    <label>Japa rounds<input id="rounds" type="number" min="0" max="64" value="16"></label>
    <label class="ck"><input id="wake" type="checkbox"> Mangala arati</label>
    <label>Reading (minutes)<input id="reading" type="number" min="0" max="1440" value="20"></label>
    <label>Hearing (minutes)<input id="hearing" type="number" min="0" max="1440" value="15"></label>
    <label class="ck"><input id="seva" type="checkbox"> Seva done</label>
    <button class="b" onclick="saveSadhana()">Save sadhana</button></div>
    <div class="stats"><div class="st"><b>${points.totals.today}</b><span>Today</span></div><div class="st"><b>${points.totals.week}</b><span>This week</span></div><div class="st"><b>${points.totals.month}</b><span>This month</span></div></div>`;
}

async function saveSadhana() {
  const date = document.getElementById('sadhana-date').value;
  try {
    const result = await api(`/api/sadhana/${date}`, { method: 'PUT', body: JSON.stringify({
      rounds: Number(document.getElementById('rounds').value), wake: document.getElementById('wake').checked,
      reading: Number(document.getElementById('reading').value), hearing: Number(document.getElementById('hearing').value), seva: document.getElementById('seva').checked,
    }) });
    message = `Sadhana saved. ${result.points > 0 ? '+' : ''}${result.points} points.`;
  } catch (error) { message = error.message; }
  await draw();
}

async function pointsView() {
  const points = await api('/api/points/me');
  return `<h2>My sadhana points</h2><div class="stats"><div class="st"><b>${points.totals.today}</b><span>Today</span></div><div class="st"><b>${points.totals.week}</b><span>Week</span></div><div class="st"><b>${points.totals.month}</b><span>Month</span></div><div class="st"><b>${points.totals.all}</b><span>All time</span></div></div>
    ${table(['Date', 'Reason', 'Points'], (points.history || []).slice(0, 30).map((row) => [row.date, esc(row.reason), row.points]))}`;
}

async function attendanceView() {
  const result = await api('/api/attendance/me');
  return `<h2>My attendance</h2><p class="big">${result.percent ?? 0}% attendance in the last 30 days</p>${table(['Date', 'Class', 'Status'], result.classes.map((row) => [row.date, esc(row.name), row.present ? 'Present' : 'Absent']))}`;
}

async function sevaView(admin) {
  if (admin) {
    const result = await api('/api/admin/seva');
    const users = await api('/api/users');
    const options = users.users.filter((user) => user.role !== 'admin' && user.active).map((user) => `<option value="${esc(user.id)}">${esc(user.name)}</option>`).join('');
    return `<h2>Assign seva</h2><div class="card"><label>Devotee<select id="seva-user">${options}</select></label><label>Seva<input id="seva-text"></label><label>Due date<input id="seva-due" type="date" value="${dateInput()}"></label><button class="b" onclick="assignSeva()">Assign</button></div>
      ${table(['Devotee', 'Seva', 'Due', 'Status'], result.seva.map((row) => [esc(row.name), esc(row.text), row.due, row.done ? 'Done' : row.overdue ? 'Overdue' : 'Pending']))}`;
  }
  const result = await api('/api/seva/me');
  return `<h2>My seva</h2>${table(['Due', 'Seva', 'Status', ''], result.seva.map((row) => [row.due, esc(row.text), row.done ? 'Done' : row.overdue ? 'Overdue' : 'Pending', row.done ? '' : `<button class="b2" onclick="doneSeva(${row.id})">Mark done</button>`]))}`;
}

async function assignSeva() {
  try {
    await api('/api/admin/seva', { method: 'POST', body: JSON.stringify({ userId: document.getElementById('seva-user').value, text: document.getElementById('seva-text').value, due: document.getElementById('seva-due').value }) });
    message = 'Seva assigned.';
  } catch (error) { message = error.message; }
  await draw();
}

async function doneSeva(id) {
  try { await api(`/api/seva/${id}/done`, { method: 'POST', body: '{}' }); message = 'Seva marked done.'; } catch (error) { message = error.message; }
  await draw();
}

async function eventsView() {
  const result = await api('/api/events');
  if (currentUser.role === 'admin') {
    const resultAdmin = await api('/api/admin/events');
    return `<h2>Events</h2><div class="card"><h3>Create event</h3><label>Name<input id="event-name" maxlength="100"></label><label>Date<input id="event-date" type="date" value="${dateInput(1)}"></label><label>Time<input id="event-time" value="6:00 PM"></label><label>Place<input id="event-place"></label><label>Points<input id="event-points" type="number" min="0" max="10000" value="10"></label><label>Fee ₹<input id="event-fee" type="number" min="0" max="100000" value="0"></label><label>Seats (0 unlimited)<input id="event-seats" type="number" min="0" max="100000" value="0"></label><label>Payment instructions<textarea id="event-info"></textarea></label><button class="b" onclick="createAdminEvent()">Create event</button></div>
      ${table(['Date', 'Event', 'Place', 'Time', 'Fee', 'Seats', 'Status'], resultAdmin.events.map((row) => [row.date, esc(row.name), esc(row.place || '-'), esc(row.time || '-'), row.fee ? `₹${row.fee}` : 'Free', row.seats || 'Unlimited', row.closed ? 'Closed' : 'Open']))}`;
  }
  return `<h2>Events</h2>${table(['Date', 'Event', 'Place', 'Fee', 'Status', ''], result.events.map((row) => [row.date, esc(row.name), esc(row.place), row.fee ? `₹${row.fee}` : 'Free', row.mine ? esc(row.mine.status) : 'Not registered', row.mine ? (row.mine.canPay ? `<button class="b2" onclick="openDevoteePayment(${row.id})">Pay</button>` : '') : `<button class="b2" onclick="registerDevoteeEvent(${row.id})">Register</button>`]))}`;
}

async function registerDevoteeEvent(eventId) {
  try {
    const result = await api(`/api/events/${eventId}/register`, { method: 'POST', body: '{}' });
    if (result.payment?.qrUrl) {
      paymentModal = { id: eventId, ...result.payment };
    } else {
      message = 'Registered successfully.';
    }
  } catch (error) { message = error.message; }
  await draw();
}

async function openDevoteePayment(eventId) {
  try {
    const info = await api('/api/payment-info');
    const event = (await api('/api/events')).events.find((row) => row.id === eventId);
    paymentModal = { id: eventId, ...info, fee: event?.fee, amount: event?.mine?.amount || event?.fee || 0 };
  } catch (error) { message = error.message; }
  await draw();
}

async function createAdminEvent() {
  const name = document.getElementById('event-name').value.trim();
  if (!name) { message = 'Enter an event name.'; await draw(); return; }
  try {
    await api('/api/admin/events', { method: 'POST', body: JSON.stringify({ name, date: document.getElementById('event-date').value, time: document.getElementById('event-time').value, place: document.getElementById('event-place').value, points: Number(document.getElementById('event-points').value), fee: Number(document.getElementById('event-fee').value), seats: Number(document.getElementById('event-seats').value), info: document.getElementById('event-info').value }) });
    message = 'Event created successfully.';
  } catch (error) { message = error.message; }
  await draw();
}

async function registrationsView() {
  const result = await api('/api/registrations/me');
  return `<h2>My registrations</h2>${table(['Event', 'Date', 'Payment', 'Status'], result.registrations.map((row) => [esc(row.event.name), row.event.date, row.amount ? `₹${row.amount}` : 'Free', esc(row.status)]))}`;
}

function profileView() {
  return `<h2>My profile</h2><div class="card"><h3>${avatar(currentUser)}${esc(currentUser.name)}</h3><p>ID: <b>${esc(currentUser.id)}</b></p><p>Position: ${esc(currentUser.position)}</p><p>Temple: ${esc(currentUser.centre)}</p></div>`;
}

async function overviewView() {
  const result = await api('/api/admin/overview');
  return `<h2>Overview</h2><div class="stats"><div class="st"><b>${result.counts.devotees}</b><span>Devotees</span></div><div class="st"><b>${result.counts.facilitators}</b><span>Facilitators</span></div><div class="st"><b>${result.counts.filledToday}</b><span>Filled today</span></div><div class="st"><b>${result.counts.openEvents}</b><span>Open events</span></div><div class="st"><b>${result.counts.toApprove}</b><span>To approve</span></div></div>
    <h3>Needs attention</h3>${table(['Devotee', 'Facilitator', 'Week points', 'Yesterday'], result.needsAttention.map((row) => [esc(row.name), esc(row.facilitator || '-'), row.weekPoints, row.filledYesterday ? 'Filled' : 'Missed']))}`;
}

async function devoteesView() {
  const result = await api('/api/users');
  const users = result.users.filter((user) => user.role !== 'admin');
  const userMap = new Map(result.users.map((user) => [user.id, user.name]));
  const options = result.users.filter((user) => user.active && user.role !== 'mem').map((user) => `<option value="${esc(user.id)}">${esc(user.name)}</option>`).join('');
  const activeCount = users.filter((user) => user.active).length;
  return `<h2>Devotees</h2><p><small>${activeCount} active · ${users.length - activeCount} deactivated · ${users.length} total</small></p>
    <label>Search devotees<input id="devotee-search" type="search" oninput="filterDevotees(this.value)"></label>
    <div class="card"><h3>Create devotee ID</h3><label>Name<input id="user-name"></label><label>Phone<input id="user-phone"></label><label>Temple or centre<input id="user-centre" value="Main Temple"></label><label>Position<select id="user-position"><option>Visitor</option><option>Bhakta</option><option>Aspiring devotee</option><option>Shraddhavan</option><option>Bhakta-vriksha member</option><option>Initiated devotee</option></select></label><label>Facilitator<select id="user-facilitator">${options}</select></label><button class="b" onclick="createUser()">Create ID</button></div>
    <div id="devotee-list">${table(['Name', 'ID', 'Phone', 'Position', 'Centre', 'Role', 'Facilitator', 'Status', 'Actions'], users.map((user) => [esc(user.name), esc(user.id), esc(user.phone || '-'), esc(user.position || '-'), esc(user.centre || '-'), `<select onchange="setUserRole('${esc(user.id)}',this.value)"><option value="mem"${user.role === 'mem' ? ' selected' : ''}>Member</option><option value="fac"${user.role === 'fac' ? ' selected' : ''}>Facilitator</option></select>`, `<select onchange="setUserFacilitator('${esc(user.id)}',this.value)">${result.users.filter((option) => option.active && option.role !== 'mem' && option.id !== user.id).map((option) => `<option value="${esc(option.id)}"${option.id === user.facilitatorId ? ' selected' : ''}>${esc(option.name)}</option>`).join('')}</select>`, user.active ? 'Active' : 'Deactivated', `<button class="b2" onclick="toggleUser('${esc(user.id)}',${user.active})">${user.active ? 'Deactivate' : 'Activate'}</button> <button class="b2" onclick="resetUserPassword('${esc(user.id)}')">Reset password</button>`]))}</div>`;
}

async function chainView() {
  const result = await api('/api/users');
  const people = result.users;
  const byId = new Map(people.map((user) => [user.id, user]));
  const children = (id) => people.filter((user) => user.facilitatorId === id);
  const renderNode = (user, depth = 0) => {
    const kids = children(user.id);
    return `<li><div class="card" style="margin-left:${Math.min(depth * 18, 72)}px"><b>${esc(user.name)}</b> <small>${esc(user.role === 'admin' ? 'Admin' : user.role === 'fac' ? 'Facilitator' : 'Member')} · ${esc(user.position || '-')}</small></div>${kids.length ? `<ul>${kids.map((child) => renderNode(child, depth + 1)).join('')}</ul>` : ''}</li>`;
  };
  const roots = people.filter((user) => user.role === 'admin' || !byId.get(user.facilitatorId));
  return `<h2>Facilitator chain</h2><p><small>The chain shows who guides each devotee.</small></p><ul class="tree">${roots.map((root) => renderNode(root)).join('')}</ul>`;
}

async function setUserRole(id, role) {
  try { await api(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ role }) }); message = 'User role updated.'; }
  catch (error) { message = error.message; }
  await draw();
}

async function setUserFacilitator(id, facilitatorId) {
  try { await api(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ facilitatorId }) }); message = 'Facilitator updated.'; }
  catch (error) { message = error.message; }
  await draw();
}

function filterDevotees(query) {
  const value = query.trim().toLowerCase();
  document.querySelectorAll('#devotee-list tbody tr').forEach((row) => {
    row.style.display = row.textContent.toLowerCase().includes(value) ? '' : 'none';
  });
}

async function createUser() {
  try {
    const result = await api('/api/admin/users', { method: 'POST', body: JSON.stringify({ name: document.getElementById('user-name').value, phone: document.getElementById('user-phone').value, centre: document.getElementById('user-centre').value, position: document.getElementById('user-position').value, facilitatorId: document.getElementById('user-facilitator').value }) });
    message = `Created ${result.user.id}. Temporary password: ${result.temporaryPassword}`;
  } catch (error) { message = error.message; }
  await draw();
}

async function toggleUser(id, active) {
  try { await api(`/api/admin/users/${encodeURIComponent(id)}/${active ? 'deactivate' : 'activate'}`, { method: 'POST', body: '{}' }); message = 'User status updated.'; } catch (error) { message = error.message; }
  await draw();
}

async function resetUserPassword(id) {
  try { const result = await api(`/api/admin/users/${encodeURIComponent(id)}/reset-password`, { method: 'POST', body: '{}' }); message = `Temporary password: ${result.temporaryPassword}`; } catch (error) { message = error.message; }
  await draw();
}

async function classesView() {
  const result = await api('/api/admin/classes');
  return `<h2>Classes</h2><div class="card"><label>Name<input id="class-name"></label><label>Date<input id="class-date" type="date" value="${dateInput()}"></label><button class="b" onclick="createClass()">Create class</button></div>
    ${table(['Date', 'Class', 'Marked', 'Present'], result.classes.map((row) => [row.date, esc(row.name), row.marked, row.present]))}`;
}

async function createClass() {
  try {
    await api('/api/admin/classes', { method: 'POST', body: JSON.stringify({ name: document.getElementById('class-name').value, date: document.getElementById('class-date').value }) });
    message = 'Class created.';
  } catch (error) { message = error.message; }
  await draw();
}

async function paymentView() {
  const info = await api('/api/payment-info');
  return `<h2>UPI payment scanner</h2><div class="card"><p>Upload the temple UPI QR used for paid event registrations.</p>${info.qrUrl ? `<img src="${esc(info.qrUrl)}" alt="Temple UPI QR" style="max-width:260px;width:100%;height:auto"><p><button class="b2" onclick="removePaymentQr()">Remove QR</button></p>` : '<p>No payment QR added.</p>'}<label>QR image<input type="file" accept="image/jpeg,image/png,image/webp" onchange="uploadPaymentQr(this)"></label></div>`;
}

async function uploadPaymentQr(input) {
  const file = input.files?.[0];
  if (!file) return;
  try {
    await rawApi('/api/admin/payment-qr', file);
    message = 'Payment QR uploaded.';
  } catch (error) { message = error.message; }
  await draw();
}

async function removePaymentQr() {
  try { await api('/api/admin/payment-qr', { method: 'DELETE', body: '{}' }); message = 'Payment QR removed.'; }
  catch (error) { message = error.message; }
  await draw();
}

async function approvalsView() {
  const result = await api('/api/admin/approvals');
  return `<h2>Payment approvals</h2>${table(['Event', 'Payer', 'Amount', 'UTR', 'Action'], result.approvals.map((row) => [esc(row.eventName), esc(row.name), `₹${row.amount}`, esc(row.utr || '-'), `<button class="b2" onclick="approveRegistration(${row.id})">Approve</button>`]))}`;
}

async function approveRegistration(id) {
  try { await api(`/api/admin/registrations/${id}/approve`, { method: 'POST', body: '{}' }); message = 'Registration approved.'; } catch (error) { message = error.message; }
  await draw();
}

async function draw() {
  if (page === 'home') await renderHome();
  else if (page === 'login') await renderLogin();
  else await renderApp();
}

window.showLogin = showLogin;
window.setPeriod = setPeriod;
window.openGuestRegistration = openGuestRegistration;
window.guestRegister = guestRegister;
window.login = login;
window.logout = logout;
window.setPasswordModal = (value) => { openPasswordModal(value); draw(); };
window.changePassword = changePassword;
window.setTab = setTab;
window.saveSadhana = saveSadhana;
window.doneSeva = doneSeva;
window.assignSeva = assignSeva;
window.createAdminEvent = createAdminEvent;
window.createUser = createUser;
window.filterDevotees = filterDevotees;
window.toggleUser = toggleUser;
window.resetUserPassword = resetUserPassword;
window.setUserRole = setUserRole;
window.setUserFacilitator = setUserFacilitator;
window.createClass = createClass;
window.approveRegistration = approveRegistration;
window.setGuestPaymentProof = setGuestPaymentProof;
window.submitGuestPayment = submitGuestPayment;
window.setDevoteePaymentProof = setDevoteePaymentProof;
window.submitDevoteePayment = submitDevoteePayment;
window.registerDevoteeEvent = registerDevoteeEvent;
window.openDevoteePayment = openDevoteePayment;
window.uploadPaymentQr = uploadPaymentQr;
window.removePaymentQr = removePaymentQr;

(async () => {
  await loadSession();
  await draw();
})();
