/* ==========================================================
   GameOn – BINUS Sports Facility Booking System
   Implements pseudocode 2.1–2.5 and business rules BR1–BR9.

   Storage:
   • Online mode  – config.js has Supabase URL + key → data is shared
                    by every device (PostgreSQL via Supabase REST API).
   • Demo mode    – no config → data stays in this browser (localStorage).
   ========================================================== */
'use strict';

/* ---------- configuration ---------- */
const CFG = window.GAMEON_CONFIG || {};
const REMOTE = !!(CFG.supabaseUrl && CFG.supabaseAnonKey);
const API = REMOTE ? CFG.supabaseUrl.replace(/\/+$/, '') + '/rest/v1/' : '';
const POLL_MS = (CFG.refreshSeconds || 8) * 1000;

/* ---------- constants (see pseudocode "global constants") ---------- */
const DB_KEY = REMOTE ? 'sfbs_cache_online_v1' : 'sfbs_db_v1';
const SESSION_KEY = 'sfbs_session_v1';
const MAX_ATTEMPTS = 3;          // login attempts before lock
const BOOKING_WINDOW = 14;       // days ahead (today + 13)
const GRACE_MIN = 15;            // check-in grace period
const BOOKER_ROLES = ['Student', 'Lecturer', 'Staff'];   // BR4
const ADMIN_ROLES = ['Administrator', 'Facility Manager'];
const ACTIVE = ['Confirmed', 'CheckedIn'];               // occupies a slot
const USED = ['Confirmed', 'CheckedIn', 'Completed'];    // counts as utilisation

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const pad = n => String(n).padStart(2, '0');
const dstr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const pdate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = pdate(s); d.setDate(d.getDate() + n); return dstr(d); };
const today = () => dstr(new Date());
const slotStart = (date, slot) => { const d = pdate(date); d.setHours(slot, 0, 0, 0); return d; };
const slotEnd = (date, slot) => new Date(slotStart(date, slot).getTime() + 3600e3);
const slotLabel = s => `${pad(s)}:00–${pad(s + 1)}:00`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = s => pdate(s).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
const fmtDT = iso => iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–';
const daysInMonth = ym => { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate(); };
const statusLabel = s => s === 'CheckedIn' ? 'Checked In' : s;
const badge = s => `<span class="st ${esc(s)}">${esc(statusLabel(s))}</span>`;
const hash = s => { let h = 5381; for (const c of s) h = ((h << 5) + h + c.charCodeAt(0)) >>> 0; return 'h' + h.toString(16); }; // demo hash only
const enc = encodeURIComponent;
const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/* ---------- state ---------- */
let db, user = null;
const ui = {
  view: 'book',
  date: today(),
  reportDate: today(),
  reportMonth: today().slice(0, 7),
  filter: { date: '', facility: '', status: '', q: '' },
  fac: null, slot: null, tab: 'up',
};

/* ==========================================================
   DEMO DATA
   ========================================================== */
function rng(seed) { return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; }
function seedId(d, date) { d.seq += 1; return `BK${date.replace(/-/g, '').slice(2)}-${String(d.seq).padStart(4, '0')}`; }
function newBookingId(date) {
  const r = (Date.now().toString(36) + Math.random().toString(36).slice(2)).toUpperCase();
  return `BK${date.replace(/-/g, '').slice(2)}-${r.slice(-6)}`;
}
const emptyDB = () => ({ users: [], facilities: [], bookings: [], blocks: [], hours: { open: 6, close: 19 }, seq: 0, log: [] });

function seedDB() {
  const users = [
    { id: '2702001001', name: 'Andi Pratama', role: 'Student', email: 'andi.pratama@binus.ac.id', pw: 'student123' },
    { id: '2702001002', name: 'Siti Rahmawati', role: 'Student', email: 'siti.rahmawati@binus.ac.id', pw: 'student123' },
    { id: '2702001003', name: 'Kevin Wijaya', role: 'Student', email: 'kevin.wijaya@binus.ac.id', pw: 'student123' },
    { id: '2702001004', name: 'Putri Lestari', role: 'Student', email: 'putri.lestari@binus.ac.id', pw: 'student123' },
    { id: 'D1234', name: 'Dr. Budi Santoso', role: 'Lecturer', email: 'budi.santoso@binus.edu', pw: 'lecturer123' },
    { id: 'S5678', name: 'Rina Wulandari', role: 'Staff', email: 'rina.wulandari@binus.edu', pw: 'staff123' },
    { id: 'ADM01', name: 'Hall Administrator', role: 'Administrator', email: 'sports.admin@binus.edu', pw: 'admin123' },
    { id: 'MGR01', name: 'Facility Manager', role: 'Facility Manager', email: 'facility.manager@binus.edu', pw: 'manager123' },
  ].map(u => ({ id: u.id, name: u.name, role: u.role, email: u.email, passwordHash: hash(u.pw), failed: 0, locked: false }));

  const facilities = [
    { id: 'F01', name: 'Basketball Court', type: 'Basketball', location: 'Hall A – Ground Floor', status: 'Active' },
    { id: 'F02', name: 'Futsal Court', type: 'Futsal', location: 'Hall A – Ground Floor', status: 'Active' },
    { id: 'F03', name: 'Volleyball Court', type: 'Volleyball', location: 'Hall B – 1st Floor', status: 'Active' },
    { id: 'F04', name: 'Badminton Court', type: 'Badminton', location: 'Hall B – 1st Floor', status: 'Active' },
  ];
  const d = { ...emptyDB(), users, facilities };

  // sample history so the reports have data: last 35 days + next 3 days
  const r = rng(20261210), now = new Date(), t = today();
  const bookers = users.filter(u => BOOKER_ROLES.includes(u.role) && u.id !== '2702001001');
  for (let off = -35; off <= 3; off++) {
    const date = addDays(t, off);
    for (let slot = 6; slot < 19; slot++) {
      const taken = new Set();                         // BR5 in seed data
      for (const f of facilities) {
        const p = slot >= 15 ? 0.6 : slot <= 7 ? 0.3 : 0.18;
        if (r() > p) continue;
        const cands = bookers.filter(u => !taken.has(u.id));
        if (!cands.length) continue;
        const u = cands[Math.floor(r() * cands.length)];
        taken.add(u.id);
        const start = slotStart(date, slot), end = slotEnd(date, slot), x = r();
        let status = 'Confirmed';
        if (end <= now) status = x < 0.1 ? 'Cancelled' : x < 0.18 ? 'Expired' : 'Completed';
        else if (start <= now) status = 'CheckedIn';
        else if (x < 0.08) status = 'Cancelled';
        const created = new Date(start.getTime() - 3600e3 * (5 + Math.floor(r() * 60)));
        d.bookings.push({
          id: seedId(d, date), userId: u.id, facilityId: f.id, date, slot, status,
          createdAt: created.toISOString(),
          checkedInAt: ['Completed', 'CheckedIn'].includes(status) ? new Date(start.getTime() + 3 * 60e3).toISOString() : null,
          cancelledAt: status === 'Cancelled' ? new Date(Math.min(start.getTime() - 3600e3, now.getTime())).toISOString() : null,
          cancelReason: status === 'Cancelled' ? 'Cancelled by user' : null,
        });
      }
    }
  }
  d.blocks.push({ facilityId: 'F03', date: addDays(t, 2), slot: 6, reason: 'Floor cleaning' });
  d.blocks.push({ facilityId: 'F03', date: addDays(t, 2), slot: 7, reason: 'Floor cleaning' });
  return d;
}

/* ==========================================================
   STORAGE – local cache
   ========================================================== */
function load() {
  try { db = JSON.parse(localStorage.getItem(DB_KEY)); } catch { db = null; }
  if (!db || !db.users) {
    db = REMOTE ? emptyDB() : seedDB();   // online mode waits for the server
    save();
  }
  db.log = db.log || [];
}
function save() { try { localStorage.setItem(DB_KEY, JSON.stringify(db)); } catch { /* quota – ignore */ } }
function log(action, detail) { db.log.unshift({ at: new Date().toISOString(), by: user?.id || '-', action, detail }); db.log = db.log.slice(0, 300); }

/* ==========================================================
   STORAGE – online (Supabase REST / PostgREST)
   ========================================================== */
async function api(path, { method = 'GET', body, prefer } = {}) {
  const headers = { apikey: CFG.supabaseAnonKey };
  if (CFG.supabaseAnonKey.startsWith('eyJ')) headers.Authorization = 'Bearer ' + CFG.supabaseAnonKey; // legacy JWT anon key
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(API + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store' });
  if (!r.ok) {
    let e = {}; try { e = await r.json(); } catch { /* not json */ }
    const err = new Error(e.message || `${r.status} ${r.statusText}`);
    err.code = e.code; err.status = r.status; err.details = e.details || '';
    throw err;
  }
  const txt = await r.text();
  return txt ? JSON.parse(txt) : null;
}
async function getAll(table, order) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const rows = await api(`${table}?select=*&order=${order}&limit=1000&offset=${from}`);
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}
const insertRows = (table, rows, prefer = 'return=minimal') =>
  chunk(rows, 400).reduce((p, c) => p.then(() => api(table, { method: 'POST', body: c, prefer })), Promise.resolve());

async function seedRemote() {
  const s = seedDB(), ignore = 'resolution=ignore-duplicates,return=minimal';
  await insertRows('settings', [{ id: 1, ...s.hours }], ignore);
  await insertRows('users', s.users, ignore);
  await insertRows('facilities', s.facilities, ignore);
  await insertRows('bookings', s.bookings, ignore);
  await insertRows('blocks?on_conflict=facilityId,date,slot', s.blocks, ignore);
}

const snapshot = d => JSON.stringify([d.users, d.facilities, d.bookings, d.blocks, d.hours]);
async function pull() {
  const get = () => Promise.all([getAll('users', 'id'), getAll('facilities', 'id'), getAll('bookings', 'id'), getAll('blocks', 'date'), getAll('settings', 'id')]);
  let [users, facilities, bookings, blocks, settings] = await get();
  if (!users.length && !facilities.length) { await seedRemote(); [users, facilities, bookings, blocks, settings] = await get(); }
  const next = {
    users, facilities,
    bookings: bookings.map(b => ({ ...b, slot: +b.slot })),
    blocks: blocks.map(b => ({ ...b, slot: +b.slot })),
    hours: settings[0] ? { open: +settings[0].open, close: +settings[0].close } : { open: 6, close: 19 },
    seq: 0, log: db?.log || [],
  };
  const changed = !db || snapshot(next) !== snapshot(db);
  db = next; save();
  return changed;
}

let syncing = null, syncStatus = REMOTE ? 'syncing' : 'local';
function setSync(s) {
  syncStatus = s;
  const txt = { local: '📱 Demo mode · this device only', syncing: '⟳ Syncing…', live: '● Live · all devices', error: '⚠ Offline · retrying' }[s];
  document.querySelectorAll('[data-sync]').forEach(el => { el.className = 'sync-pill ' + s; el.textContent = txt; });
}
function syncNow() {
  if (!REMOTE) return Promise.resolve(false);
  if (syncing) return syncing;
  setSync(syncStatus === 'live' ? 'live' : 'syncing');
  syncing = pull()
    .then(ch => { setSync('live'); return ch; })
    .catch(e => { console.warn('Sync failed:', e); setSync('error'); return false; })
    .finally(() => { syncing = null; });
  return syncing;
}

/** Saves the local cache, then runs the server write. On failure re-syncs and returns an error message. */
async function write(fn) {
  save();
  if (!REMOTE) return null;
  try { await fn(); setSync('live'); return null; }
  catch (e) { console.warn(e); await syncNow(); return 'Could not save to the server: ' + e.message; }
}

/* ==========================================================
   LOOKUPS + state machine
   ========================================================== */
const fac = id => db.facilities.find(f => f.id === id);
const usr = id => db.users.find(u => u.id === id);
const isAdmin = () => user && ADMIN_ROLES.includes(user.role);
const isSysAdmin = () => user && user.role === 'Administrator';
const isBlocked = (fid, date, slot) => db.blocks.find(b => b.facilityId === fid && b.date === date && b.slot === slot);

/* State machine: automatic transitions (Expired / Completed) – BR7 */
function refreshStatuses() {
  const now = Date.now(), changes = [];
  for (const b of db.bookings) {
    const st = slotStart(b.date, b.slot).getTime(), en = st + 3600e3;
    if (b.status === 'Confirmed' && now > st + GRACE_MIN * 60e3) changes.push([b, 'Expired']);
    else if (b.status === 'CheckedIn' && now >= en) changes.push([b, 'Completed']);
  }
  if (!changes.length) return;
  for (const [b, to] of changes) {
    const from = b.status; b.status = to;
    if (REMOTE) api(`bookings?id=eq.${enc(b.id)}&status=eq.${from}`, { method: 'PATCH', body: { status: to }, prefer: 'return=minimal' }).catch(() => {});
  }
  save();
}

/* ==========================================================
   2.1 USER LOGIN
   ========================================================== */
async function login(id, pw) {
  id = id.trim();
  if (!id || !pw) return 'User ID and password are required.';
  if (REMOTE) { await syncNow(); if (!db.users.length) return 'Cannot reach the server. Check your internet connection and try again.'; }
  const u = db.users.find(x => x.id.toLowerCase() === id.toLowerCase());
  if (!u) return 'User is not registered.';                                   // BR4
  if (u.locked) return 'Account is locked after 3 failed attempts. Please contact the administrator.';
  if (hash(pw) !== u.passwordHash) {
    u.failed += 1;
    if (u.failed >= MAX_ATTEMPTS) u.locked = true;
    await write(() => api(`users?id=eq.${enc(u.id)}`, { method: 'PATCH', body: { failed: u.failed, locked: u.locked }, prefer: 'return=minimal' }));
    return u.locked ? 'Too many failed attempts. Your account is now locked.' : `Wrong password. Remaining attempts: ${MAX_ATTEMPTS - u.failed}.`;
  }
  user = u;
  sessionStorage.setItem(SESSION_KEY, u.id);
  log('LOGIN', `${u.name} logged in`);
  if (u.failed) { u.failed = 0; await write(() => api(`users?id=eq.${enc(u.id)}`, { method: 'PATCH', body: { failed: 0 }, prefer: 'return=minimal' })); }
  else save();
  return null;
}

/* ==========================================================
   2.2 FACILITY AVAILABILITY CHECKING
   ========================================================== */
function checkAvailability(facilityId, date) {
  const f = fac(facilityId); const now = new Date(); const list = [];
  if (!f) return list;
  for (let s = db.hours.open; s < db.hours.close; s++) {           // loop every 1-hour slot
    const booking = db.bookings.find(b => b.facilityId === f.id && b.date === date && b.slot === s && USED.includes(b.status));
    const block = isBlocked(f.id, date, s);
    let status;
    if (booking) status = 'Booked';                                  // BR3
    else if (f.status !== 'Active') status = 'Maintenance';
    else if (block) status = 'Blocked';
    else if (slotStart(date, s) <= now) status = 'Passed';
    else status = 'Available';
    list.push({ slot: s, status, booking, block });
  }
  return list;
}

/* ==========================================================
   2.3 SPORTS FACILITY BOOKING – validation + creation
   ========================================================== */
function validateBooking(u, facilityId, date, slot) {
  if (!u || !BOOKER_ROLES.includes(u.role)) return 'Only registered students, lecturers and staff can make a reservation (BR4).';
  const f = fac(facilityId);
  if (!f) return 'Facility not found.';
  if (f.status !== 'Active') return `${f.name} is currently under maintenance.`;
  if (date < today() || date > addDays(today(), BOOKING_WINDOW - 1)) return `Bookings can only be made from today up to ${BOOKING_WINDOW - 1} days ahead.`;
  if (slot < db.hours.open || slot >= db.hours.close) return `Time is outside operating hours (${pad(db.hours.open)}:00–${pad(db.hours.close)}:00).`;
  if (slotStart(date, slot) <= new Date()) return 'This time slot has already started or passed.';
  if (isBlocked(facilityId, date, slot)) return 'This slot is closed by the administrator.';
  if (db.bookings.some(b => b.facilityId === facilityId && b.date === date && b.slot === slot && USED.includes(b.status)))
    return 'Sorry, this slot was just booked by another player. Please pick another time.';
  const clash = db.bookings.find(b => b.userId === u.id && b.date === date && b.slot === slot && USED.includes(b.status));
  if (clash) return `You already have a booking at ${slotLabel(slot)} (${fac(clash.facilityId)?.name}). You can book only one court per time slot.`;
  return null;
}

async function createBooking(facilityId, date, slot) {
  if (REMOTE) await syncNow(); else load();          // read the latest data first
  refreshStatuses();
  user = usr(user.id) || user;
  const err = validateBooking(user, facilityId, date, slot);
  if (err) return { err };
  const b = { id: newBookingId(date), userId: user.id, facilityId, date, slot, status: 'Confirmed', createdAt: new Date().toISOString(), checkedInAt: null, cancelledAt: null, cancelReason: null };
  if (REMOTE) {
    try { await api('bookings', { method: 'POST', body: b, prefer: 'return=minimal' }); }   // DB unique indexes enforce BR3 + BR5
    catch (e) {
      await syncNow();
      if (e.code === '23505') return { err: /one_court_per_user/.test(e.message + e.details) ? 'You already have a booking at this time. You can book only one court per time slot.' : 'Sorry, someone just booked this slot. Please pick another time.' };
      return { err: 'Could not save the booking: ' + e.message };
    }
  }
  db.bookings.push(b);                               // availability is derived → updated automatically (BR7)
  log('BOOK', `${b.id} ${fac(facilityId).name} ${date} ${slotLabel(slot)}`);
  save();
  return { booking: b };
}

/* ==========================================================
   2.4 BOOKING CANCELLATION  (+ check-in)
   ========================================================== */
async function changeBookingStatus(b, fromStatus, fields) {
  if (!REMOTE) { Object.assign(b, fields); save(); return null; }
  try {
    const rows = await api(`bookings?id=eq.${enc(b.id)}&status=eq.${fromStatus}`, { method: 'PATCH', body: fields, prefer: 'return=representation' });
    if (!rows || !rows.length) { await syncNow(); return 'This booking was changed on another device. Please check again.'; }
    Object.assign(b, fields); save(); return null;
  } catch (e) { await syncNow(); return 'Could not save to the server: ' + e.message; }
}

async function cancelBooking(id, reason = '') {
  const b = db.bookings.find(x => x.id === id);
  if (!b) return 'Booking not found.';
  if (b.userId !== user.id && !isSysAdmin()) return 'You can only cancel your own booking.';
  if (b.status !== 'Confirmed') return `Booking cannot be cancelled. Status: ${statusLabel(b.status)}.`;
  if (new Date() >= slotStart(b.date, b.slot)) return 'Cancellation is only allowed before the playing time.';
  const err = await changeBookingStatus(b, 'Confirmed', { status: 'Cancelled', cancelledAt: new Date().toISOString(), cancelReason: reason || (b.userId === user.id ? 'Cancelled by user' : 'Cancelled by administrator') });
  if (!err) log('CANCEL', b.id);
  return err;
}

async function checkIn(id) {
  const b = db.bookings.find(x => x.id === id);
  if (!b || b.userId !== user.id) return 'Booking not found.';
  if (b.status !== 'Confirmed') return `Cannot check in. Status: ${statusLabel(b.status)}.`;
  const st = slotStart(b.date, b.slot).getTime(), now = Date.now();
  if (now < st - GRACE_MIN * 60e3) return `Check-in opens ${GRACE_MIN} minutes before the start time.`;
  if (now > st + GRACE_MIN * 60e3) return 'Grace period has passed. The reservation expired.';
  const err = await changeBookingStatus(b, 'Confirmed', { status: 'CheckedIn', checkedInAt: new Date().toISOString() });
  if (!err) log('CHECKIN', b.id);
  return err;
}

/* ==========================================================
   2.5 REPORTS
   ========================================================== */
function dailyReport(date) {
  const slots = db.hours.close - db.hours.open;
  const rows = db.facilities.map(f => {
    const bs = db.bookings.filter(b => b.facilityId === f.id && b.date === date);
    const used = bs.filter(b => USED.includes(b.status)).length;
    return { f, used, cancelled: bs.filter(b => b.status === 'Cancelled').length, expired: bs.filter(b => b.status === 'Expired').length, util: used / slots * 100 };
  });
  const list = db.bookings.filter(b => b.date === date).sort((a, b) => a.slot - b.slot || a.facilityId.localeCompare(b.facilityId));
  const used = rows.reduce((s, r) => s + r.used, 0);
  return {
    rows, list, slots, total: list.length, used,
    completed: list.filter(b => b.status === 'Completed').length,
    cancelled: list.filter(b => b.status === 'Cancelled').length,
    expired: list.filter(b => b.status === 'Expired').length,
    util: db.facilities.length ? used / (slots * db.facilities.length) * 100 : 0,
  };
}

function monthlyReport(ym) {
  const days = daysInMonth(ym), slots = db.hours.close - db.hours.open;
  const bs = db.bookings.filter(b => b.date.startsWith(ym));
  const rows = db.facilities.map(f => {
    const fb = bs.filter(b => b.facilityId === f.id);
    const used = fb.filter(b => USED.includes(b.status)).length;
    return { f, total: fb.length, used, completed: fb.filter(b => b.status === 'Completed').length, cancelled: fb.filter(b => b.status === 'Cancelled').length, expired: fb.filter(b => b.status === 'Expired').length, util: used / (days * slots) * 100 };
  });
  const perDay = Array.from({ length: days }, (_, i) => bs.filter(b => USED.includes(b.status) && +b.date.slice(8) === i + 1).length);
  const perHour = {};
  for (let s = db.hours.open; s < db.hours.close; s++) perHour[s] = bs.filter(b => USED.includes(b.status) && b.slot === s).length;
  const peak = Object.entries(perHour).sort((a, b) => b[1] - a[1])[0];
  const roleCount = {};
  bs.filter(b => USED.includes(b.status)).forEach(b => { const r = usr(b.userId)?.role || '?'; roleCount[r] = (roleCount[r] || 0) + 1; });
  const used = rows.reduce((s, r) => s + r.used, 0);
  return { rows, perDay, perHour, peak, roleCount, days, slots, total: bs.length, used, cancelled: rows.reduce((s, r) => s + r.cancelled, 0), expired: rows.reduce((s, r) => s + r.expired, 0), util: db.facilities.length ? used / (days * slots * db.facilities.length) * 100 : 0 };
}

/* ==========================================================
   UI – sporty theme
   ========================================================== */
const SPORT = {
  Basketball: { e: '🏀', c: '#ff7a1a', c2: '#e2470c' },
  Futsal:     { e: '⚽', c: '#22c55e', c2: '#0f8a43' },
  Volleyball: { e: '🏐', c: '#3b82f6', c2: '#1d4fc4' },
  Badminton:  { e: '🏸', c: '#a855f7', c2: '#6d28d9' },
  Other:      { e: '🏟️', c: '#475569', c2: '#1e293b' },
};
const sp = f => SPORT[f?.type] || SPORT.Other;
const spVars = f => `--c:${sp(f).c};--c2:${sp(f).c2}`;
const initials = n => n.replace(/^(Dr\.|Prof\.)\s*/, '').split(' ').map(x => x[0]).slice(0, 2).join('').toUpperCase();
const dayLabel = s => s === today() ? 'Today' : s === addDays(today(), 1) ? 'Tomorrow' : pdate(s).toLocaleDateString('en-GB', { weekday: 'short' });
function relTime(date, slot) {
  const diff = slotStart(date, slot) - new Date(), h = Math.round(diff / 3600e3);
  if (diff < 0) return 'now';
  if (h < 1) return `in ${Math.max(1, Math.round(diff / 60e3))} min`;
  if (h < 24) return `in ${h} hour${h > 1 ? 's' : ''}`;
  const d = Math.round(h / 24); return `in ${d} day${d > 1 ? 's' : ''}`;
}

function toast(msg, type = '') {
  const el = document.createElement('div'); el.className = 'toast ' + type; el.textContent = msg;
  $('#toasts').appendChild(el); setTimeout(() => el.remove(), 4200);
}
function openModal(html) { $('#modalBox').innerHTML = html; $('#modal').classList.remove('hidden'); }
function closeModal() { $('#modal').classList.add('hidden'); }
const modalOpen = () => !$('#modal').classList.contains('hidden');

const NAV = [
  { v: 'book', label: 'Book a Court', ico: '🏀', roles: BOOKER_ROLES },
  { v: 'mybookings', label: 'My Bookings', ico: '🎟️', roles: BOOKER_ROLES },
  { v: 'schedule', label: 'Schedule', ico: '📅', roles: ADMIN_ROLES },
  { v: 'records', label: 'Bookings', ico: '📋', roles: ADMIN_ROLES },
  { v: 'facilities', label: 'Courts', ico: '🏟️', roles: ['Administrator'] },
  { v: 'users', label: 'Users', ico: '👥', roles: ['Administrator'] },
  { v: 'reports', label: 'Reports', ico: '📊', roles: ADMIN_ROLES },
];
const allowed = n => n.roles.includes(user.role);

function renderShell() {
  $('#loginView').classList.toggle('hidden', !!user);
  $('#appView').classList.toggle('hidden', !user);
  setSync(syncStatus);
  if (!user) { setTimeout(() => $('#lgId').focus(), 0); return; }
  const navs = NAV.filter(allowed);
  if (!navs.some(n => n.v === ui.view)) ui.view = navs[0].v;
  $('#nav').innerHTML = navs.map(n => `<button data-act="nav" data-v="${n.v}" class="${ui.view === n.v ? 'active' : ''}"><span>${n.ico}</span>${n.label}</button>`).join('');
  $('#bottomNav').innerHTML = navs.map(n => `<button data-act="nav" data-v="${n.v}" class="${ui.view === n.v ? 'active' : ''}"><i>${n.ico}</i>${n.label.replace('Book a Court', 'Book')}</button>`).join('');
  $('#avatar').textContent = initials(user.name);
  $('#whoName').textContent = user.name;
  $('#whoRole').textContent = user.role;
  $('#resetLink').classList.toggle('hidden', REMOTE && !isSysAdmin());
  render();
}

function render() {
  if (!user) return;
  refreshStatuses();
  const views = { book: vBook, mybookings: vMyBookings, schedule: vSchedule, records: vRecords, facilities: vFacilities, users: vUsers, reports: vReports };
  const strip = $('.date-strip'), sx = strip ? strip.scrollLeft : 0;   // keep horizontal scroll on re-render
  $('#main').innerHTML = views[ui.view]();
  const s2 = $('.date-strip'); if (s2) s2.scrollLeft = sx;
}

/* ---------------- BOOK (3 easy steps) ---------------- */
function vBook() {
  if (REMOTE && !db.facilities.length) return '<div class="card empty"><span class="big-e">⟳</span>Loading courts…</div>';
  const active = db.facilities.filter(f => f.status === 'Active');
  if (!fac(ui.fac) || fac(ui.fac).status !== 'Active') ui.fac = active[0]?.id || null;
  const f = fac(ui.fac);
  const slots = f ? checkAvailability(f.id, ui.date) : [];
  const selSlot = slots.find(s => s.slot === ui.slot && s.status === 'Available');
  if (!selSlot) ui.slot = null;

  const next = db.bookings.filter(b => b.userId === user.id && ACTIVE.includes(b.status))
    .sort((a, b) => (a.date + pad(a.slot)).localeCompare(b.date + pad(b.slot)))[0];
  const first = user.name.replace(/^(Dr\.|Prof\.)\s*/, '').split(' ')[0];

  const cards = db.facilities.map(x => {
    const free = x.status === 'Active' ? checkAvailability(x.id, ui.date).filter(s => s.status === 'Available').length : 0;
    const off = x.status !== 'Active';
    return `<button class="sport-card ${x.id === ui.fac ? 'sel' : ''} ${off ? 'off' : ''}" style="${spVars(x)}" ${off ? 'disabled' : `data-act="pickFac" data-id="${x.id}"`}>
      <span class="bg-emo">${sp(x).e}</span><span class="emo">${sp(x).e}</span>
      <span class="nm">${esc(x.name)}</span>
      <span class="fr">${off ? '🔧 Under maintenance' : free ? `${free} slot${free > 1 ? 's' : ''} free` : 'Fully booked'}</span></button>`;
  }).join('');

  const dates = Array.from({ length: BOOKING_WINDOW }, (_, i) => addDays(today(), i)).map(d => {
    const free = f ? checkAvailability(f.id, d).filter(s => s.status === 'Available').length : 0;
    const dot = free === 0 ? 'none' : free <= 3 ? 'low' : '';
    const dd = pdate(d);
    return `<button class="date-chip ${d === ui.date ? 'sel' : ''}" data-act="pickDate" data-d="${d}" title="${free} free slots">
      <div class="d1">${dayLabel(d)}</div><div class="d2">${dd.getDate()}</div><div class="d3">${dd.toLocaleDateString('en-GB', { month: 'short' })}</div><span class="dot ${dot}"></span></button>`;
  }).join('');

  const groups = [['🌅 Morning', s => s < 12], ['☀️ Afternoon', s => s >= 12 && s < 16], ['🌇 Evening', s => s >= 16]];
  const slotHtml = groups.map(([title, fn]) => {
    const items = slots.filter(s => fn(s.slot));
    if (!items.length) return '';
    return `<div class="slot-group"><div class="gt">${title}</div><div class="slots">${items.map(s => {
      const mine = s.booking && s.booking.userId === user.id;
      let cls, sub, attr = '';
      if (mine) { cls = 'mine'; sub = 'Your booking'; attr = `data-act="nav" data-v="mybookings"`; }
      else if (s.status === 'Available') { cls = s.slot === ui.slot ? 'free sel' : 'free'; sub = s.slot === ui.slot ? '✓ Selected' : 'Available'; attr = `data-act="pickSlot" data-s="${s.slot}"`; }
      else if (s.status === 'Booked') { cls = 'taken'; sub = 'Booked'; }
      else if (s.status === 'Blocked') { cls = 'blocked'; sub = 'Closed'; }
      else { cls = 'past'; sub = 'Passed'; }
      return `<button class="slot ${cls}" ${attr} ${attr ? '' : 'disabled'}><div class="t">${pad(s.slot)}:00</div><div class="s">${sub}</div></button>`;
    }).join('')}</div></div>`;
  }).join('');

  const summary = ui.slot != null && f
    ? `<div class="summary"><span class="emo">${sp(f).e}</span><div class="info"><b>${esc(f.name)}</b><span>${fmtDate(ui.date)} · ${slotLabel(ui.slot)}</span></div><button class="btn lime big" data-act="bookSlot">Book now →</button></div>`
    : `<div class="summary empty">👆 Pick a time slot to continue</div>`;

  return `
  <div class="banner">
    <div><h2>Hi ${esc(first)}, <span>ready to play?</span></h2><p>Grab a court in 3 quick steps: choose the sport, pick a day, tap a time.</p></div>
    ${next ? `<div class="next-card"><div class="lbl">⏱ Next game ${relTime(next.date, next.slot)}</div><div class="ttl">${sp(fac(next.facilityId)).e} ${esc(fac(next.facilityId)?.name)}</div><div class="sub">${fmtDate(next.date)} · ${slotLabel(next.slot)}</div></div>`
      : `<div class="next-card"><div class="lbl">No upcoming game</div><div class="ttl">Let's change that 💪</div><div class="sub">Courts open ${pad(db.hours.open)}:00–${pad(db.hours.close)}:00 daily</div></div>`}
  </div>

  <div class="step"><div class="step-h"><div class="step-n">1</div><h3>Choose your sport</h3></div><div class="sport-grid">${cards}</div></div>

  <div class="step"><div class="step-h"><div class="step-n">2</div><h3>Pick a day</h3><span class="hint">Up to ${BOOKING_WINDOW - 1} days ahead</span></div>
    <div class="date-strip">${dates}</div>
    <div class="legend" style="margin-top:2px"><span><i style="background:var(--green);border:0;border-radius:50%;width:8px;height:8px"></i>Plenty free</span><span><i style="background:var(--amber);border:0;border-radius:50%;width:8px;height:8px"></i>Almost full</span><span><i style="background:#cbd1dc;border:0;border-radius:50%;width:8px;height:8px"></i>Full</span></div>
  </div>

  <div class="step card"><div class="step-h"><div class="step-n">3</div><h3>Tap a time</h3><span class="hint">${f ? `${esc(f.name)} · ${fmtDate(ui.date)}` : ''}</span></div>
    ${f ? slotHtml : '<div class="empty"><span class="big-e">🔧</span>No courts available right now.</div>'}
    <div class="legend"><span><i></i>Available</span><span><i style="background:var(--lime);border-color:var(--ink)"></i>Selected</span><span><i style="background:var(--blue);border-color:var(--blue)"></i>Yours</span><span><i style="background:#f6f7fa"></i>Booked / passed</span><span><i style="background:#fff3df"></i>Closed by admin</span></div>
    ${summary}
  </div>`;
}

/* ---------------- MY BOOKINGS (tickets) ---------------- */
function ticket(b) {
  const f = fac(b.facilityId), now = new Date(), st = slotStart(b.date, b.slot);
  const canCancel = b.status === 'Confirmed' && now < st;
  const canCheck = b.status === 'Confirmed' && now >= st - GRACE_MIN * 60e3 && now <= st.getTime() + GRACE_MIN * 60e3;
  const dim = !ACTIVE.includes(b.status);
  return `<div class="ticket ${dim ? 'dim' : ''}">
    <div class="side" style="${spVars(f)}"><span class="e">${sp(f).e}</span><span class="tm">${pad(b.slot)}:00</span></div>
    <div class="body">
      <div class="top"><div class="nm">${esc(f?.name || b.facilityId)}</div>${badge(b.status)}</div>
      <div class="meta">📅 <b>${fmtDate(b.date)}</b> · ⏰ <b>${slotLabel(b.slot)}</b>${ACTIVE.includes(b.status) ? `<br>Starts ${relTime(b.date, b.slot)}` : ''}${b.cancelReason ? `<br>${esc(b.cancelReason)}` : ''}</div>
      <div class="act">
        ${canCheck ? `<button class="btn green sm" data-act="checkIn" data-id="${b.id}">✓ Check in</button>` : ''}
        ${canCancel ? `<button class="btn red sm" data-act="cancelAsk" data-id="${b.id}">Cancel</button>` : ''}
        <span class="id">${b.id}</span>
      </div>
    </div></div>`;
}

function vMyBookings() {
  const mine = db.bookings.filter(b => b.userId === user.id);
  const key = b => b.date + pad(b.slot);
  const up = mine.filter(b => ACTIVE.includes(b.status)).sort((a, b) => key(a).localeCompare(key(b)));
  const hist = mine.filter(b => !ACTIVE.includes(b.status)).sort((a, b) => key(b).localeCompare(key(a)));
  const c = s => mine.filter(b => b.status === s).length;
  const list = ui.tab === 'up' ? up : hist;
  return `
  <div class="page-title"><div><h2>My Bookings</h2><p>Check in at the hall up to ${GRACE_MIN} min after start, or the slot is released.</p></div>
    <button class="btn lime" data-act="nav" data-v="book">+ Book a court</button></div>
  <div class="stats">
    <div class="stat l"><div class="v">${up.length}</div><div class="l">Upcoming</div></div>
    <div class="stat g"><div class="v">${c('Completed')}</div><div class="l">Games played</div></div>
    <div class="stat"><div class="v">${c('Cancelled')}</div><div class="l">Cancelled</div></div>
    <div class="stat r"><div class="v">${c('Expired')}</div><div class="l">No-shows</div></div>
  </div>
  <div class="tabs"><button class="${ui.tab === 'up' ? 'active' : ''}" data-act="tab" data-t="up">Upcoming (${up.length})</button><button class="${ui.tab === 'hist' ? 'active' : ''}" data-act="tab" data-t="hist">History (${hist.length})</button></div>
  ${list.length ? `<div class="tickets">${list.map(ticket).join('')}</div>`
    : `<div class="card empty"><span class="big-e">${ui.tab === 'up' ? '🏸' : '📭'}</span>${ui.tab === 'up' ? 'No upcoming games yet.<br><br><button class="btn lime" data-act="nav" data-v="book">Book your first court</button>' : 'No booking history yet.'}</div>`}`;
}

/* ---------------- ADMIN: schedule grid ---------------- */
function dateNav(key) {
  return `<div class="date-nav no-print">
    <button class="icon-btn" data-act="shiftDate" data-key="${key}" data-n="-1">‹</button>
    <input type="date" data-change="setDate" data-key="${key}" value="${ui[key]}">
    <button class="icon-btn" data-act="shiftDate" data-key="${key}" data-n="1">›</button>
    <button class="btn ghost sm" data-act="setToday" data-key="${key}">Today</button></div>`;
}

function grid(date) {
  const head = Array.from({ length: db.hours.close - db.hours.open }, (_, i) => `<th>${pad(db.hours.open + i)}:00</th>`).join('');
  let free = 0;
  const rows = db.facilities.map(f => {
    const cells = checkAvailability(f.id, date).map(c => {
      const b = c.booking; let cls = '', txt = '', attrs = '';
      if (c.status === 'Booked') {
        cls = b.status === 'Completed' ? 'passed clickable' : 'booked clickable';
        txt = esc(usr(b.userId)?.name.replace(/^(Dr\.|Prof\.)\s*/, '').split(' ')[0] || 'Booked') + (b.status === 'CheckedIn' ? '<br>✓ in' : '');
        attrs = `data-act="bookingInfo" data-id="${b.id}"`;
      } else if (c.status === 'Available') {
        free++; cls = 'available'; txt = 'Free';
        if (isSysAdmin()) { cls += ' clickable'; attrs = `data-act="blockSlot" data-f="${f.id}" data-s="${c.slot}"`; }
      } else if (c.status === 'Blocked') {
        cls = 'blocked'; txt = esc(c.block.reason || 'Closed');
        if (isSysAdmin()) { cls += ' clickable'; attrs = `data-act="unblockSlot" data-f="${f.id}" data-s="${c.slot}"`; }
      } else if (c.status === 'Maintenance') { cls = 'maint'; txt = '🔧'; }
      else { cls = 'passed'; txt = '—'; }
      return `<td><div class="cell ${cls}" ${attrs} title="${esc(f.name)} · ${slotLabel(c.slot)} · ${c.status}">${txt}</div></td>`;
    }).join('');
    return `<tr><td class="fac">${sp(f).e} ${esc(f.name)}<small>${esc(f.location)}</small></td>${cells}</tr>`;
  }).join('');
  return { html: `<div class="tbl-wrap"><table class="avail"><thead><tr><th class="fac-h"></th>${head}</tr></thead><tbody>${rows}</tbody></table></div>`, free };
}

function vSchedule() {
  const g = grid(ui.date), r = dailyReport(ui.date);
  return `
  <div class="page-title"><div><h2>Daily Schedule</h2><p>${fmtDate(ui.date)}${isSysAdmin() ? ' · tap a free slot to close it, a closed slot to reopen, a booking for details' : ''}</p></div>
    <button class="btn ghost no-print" onclick="print()">🖨 Print</button></div>
  <div class="stats">
    <div class="stat"><div class="v">${r.used}</div><div class="l">Booked slots</div></div>
    <div class="stat g"><div class="v">${g.free}</div><div class="l">Free slots left</div></div>
    <div class="stat o"><div class="v">${db.blocks.filter(b => b.date === ui.date).length}</div><div class="l">Closed slots</div></div>
    <div class="stat l"><div class="v">${r.util.toFixed(0)}%</div><div class="l">Utilisation</div></div>
  </div>
  <div class="card">${dateNav('date')}<div style="margin-top:16px">${g.html}</div>
    <div class="legend"><span><i style="background:var(--green-l)"></i>Free</span><span><i style="background:var(--ink)"></i>Booked</span><span><i style="background:#ffe6c2"></i>Closed</span><span><i style="background:#eef0f4"></i>Passed / played</span></div></div>`;
}

/* ---------------- ADMIN: records ---------------- */
function recordsTable(list) {
  if (!list.length) return '<div class="empty"><span class="big-e">🔍</span>No bookings match the filter.</div>';
  const now = new Date();
  return `<div class="tbl-wrap"><table><thead><tr><th>Booking</th><th>Player</th><th>Court</th><th>Date</th><th>Time</th><th>Status</th><th class="no-print"></th></tr></thead><tbody>
  ${list.map(b => {
    const u = usr(b.userId), f = fac(b.facilityId);
    const canCancel = isSysAdmin() && b.status === 'Confirmed' && now < slotStart(b.date, b.slot);
    return `<tr><td><code>${b.id}</code></td><td><b>${esc(u?.name)}</b><br><span class="small muted">${esc(u?.role)} · ${esc(b.userId)}</span></td>
      <td>${sp(f).e} ${esc(f?.name || b.facilityId)}</td><td>${fmtDate(b.date)}</td><td>${slotLabel(b.slot)}</td><td>${badge(b.status)}</td>
      <td class="no-print">${canCancel ? `<button class="btn red sm" data-act="cancelAsk" data-id="${b.id}">Cancel</button>` : ''}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}

function vRecords() {
  const F = ui.filter;
  let list = db.bookings.slice();
  if (F.date) list = list.filter(b => b.date === F.date);
  if (F.facility) list = list.filter(b => b.facilityId === F.facility);
  if (F.status) list = list.filter(b => b.status === F.status);
  if (F.q) { const q = F.q.toLowerCase(); list = list.filter(b => b.id.toLowerCase().includes(q) || b.userId.toLowerCase().includes(q) || (usr(b.userId)?.name || '').toLowerCase().includes(q)); }
  list.sort((a, b) => (b.date + pad(b.slot)).localeCompare(a.date + pad(a.slot)));
  return `
  <div class="page-title"><div><h2>Booking Records</h2><p>${list.length} booking(s)${list.length > 150 ? ', showing the latest 150' : ''}</p></div></div>
  <div class="card">
    <div class="form-row no-print" style="margin-bottom:16px">
      <div><label>Search</label><input placeholder="Booking ID or player" data-change="filter" data-k="q" value="${esc(F.q)}"></div>
      <div><label>Date</label><input type="date" data-change="filter" data-k="date" value="${F.date}"></div>
      <div><label>Court</label><select data-change="filter" data-k="facility"><option value="">All courts</option>${db.facilities.map(f => `<option value="${f.id}" ${F.facility === f.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div>
      <div><label>Status</label><select data-change="filter" data-k="status"><option value="">All</option>${['Confirmed', 'CheckedIn', 'Completed', 'Cancelled', 'Expired'].map(s => `<option value="${s}" ${F.status === s ? 'selected' : ''}>${statusLabel(s)}</option>`).join('')}</select></div>
      <div class="auto"><button class="btn ghost" data-act="clearFilter">Clear</button></div>
    </div>
    ${recordsTable(list.slice(0, 150))}
  </div>`;
}

/* ---------------- ADMIN: facilities ---------------- */
function vFacilities() {
  const hoursOpt = (sel, from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i).map(h => `<option value="${h}" ${h === sel ? 'selected' : ''}>${pad(h)}:00</option>`).join('');
  const bl = db.blocks.filter(b => b.date >= today()).sort((a, b) => (a.date + pad(a.slot)).localeCompare(b.date + pad(b.slot)));
  return `
  <div class="page-title"><div><h2>Courts &amp; Hours</h2><p>Manage sports facilities, operating hours and closed slots.</p></div></div>
  <div class="sport-grid" style="margin-bottom:22px">
    ${db.facilities.map(f => {
      const up = db.bookings.filter(b => b.facilityId === f.id && b.status === 'Confirmed').length;
      return `<div class="sport-card ${f.status !== 'Active' ? 'off' : ''}" style="${spVars(f)};cursor:default;min-height:190px">
        <span class="bg-emo">${sp(f).e}</span><span class="emo">${sp(f).e}</span>
        <span class="nm">${esc(f.name)}</span><span class="fr">${esc(f.location)} · ${up} upcoming</span>
        <div class="actions" style="margin-top:12px;position:relative">
          <button class="btn sm ghost-dark" style="background:rgba(0,0,0,.22)" data-act="editFac" data-id="${f.id}">✏️ Edit</button>
          <button class="btn sm ghost-dark" style="background:rgba(0,0,0,.22)" data-act="toggleFac" data-id="${f.id}">${f.status === 'Active' ? '🔧 Maintenance' : '✅ Activate'}</button>
          <button class="btn sm ghost-dark" style="background:rgba(0,0,0,.22)" data-act="delFac" data-id="${f.id}">🗑</button>
        </div></div>`;
    }).join('')}
  </div>
  <div class="grid2">
    <div class="card"><h3>Add a court</h3>
      <form class="form-row" data-form="addFac">
        <div style="min-width:100%"><label>Name</label><input name="name" required placeholder="e.g. Badminton Court B"></div>
        <div><label>Sport</label><select name="type"><option>Basketball</option><option>Futsal</option><option>Volleyball</option><option>Badminton</option><option>Other</option></select></div>
        <div><label>Location</label><input name="location" placeholder="Hall / floor"></div>
        <div class="auto"><button class="btn lime">+ Add</button></div>
      </form></div>
    <div class="card"><h3>Operating hours</h3>
      <p class="small muted" style="margin-top:0">Default 06:00–19:00, one-hour slots.</p>
      <form class="form-row" data-form="hours">
        <div><label>Open</label><select name="open">${hoursOpt(db.hours.open, 0, 22)}</select></div>
        <div><label>Close</label><select name="close">${hoursOpt(db.hours.close, 1, 23)}</select></div>
        <div class="auto"><button class="btn">Save</button></div>
      </form></div>
  </div>
  <div class="card"><h3>Closed slots (upcoming)</h3>
    ${bl.length ? `<div class="tbl-wrap"><table><thead><tr><th>Court</th><th>Date</th><th>Time</th><th>Reason</th><th></th></tr></thead><tbody>${bl.map(b => `<tr><td>${sp(fac(b.facilityId)).e} ${esc(fac(b.facilityId)?.name)}</td><td>${fmtDate(b.date)}</td><td>${slotLabel(b.slot)}</td><td>${esc(b.reason)}</td><td><button class="btn ghost sm" data-act="unblockSlot" data-f="${b.facilityId}" data-s="${b.slot}" data-d="${b.date}">Reopen</button></td></tr>`).join('')}</tbody></table></div>`
      : '<div class="empty">No closed slots. Close one from the <a href="#" data-act="nav" data-v="schedule">Schedule</a> page.</div>'}
  </div>`;
}

/* ---------------- ADMIN: users ---------------- */
function vUsers() {
  return `
  <div class="page-title"><div><h2>Users</h2><p>Only registered users can book a court.</p></div></div>
  <div class="card">
    <div class="tbl-wrap"><table><thead><tr><th>User</th><th>ID</th><th>Role</th><th>Bookings</th><th>Status</th><th></th></tr></thead><tbody>
    ${db.users.map(u => `<tr><td><div style="display:flex;align-items:center;gap:10px"><div class="avatar" style="width:34px;height:34px;font-size:.78rem">${initials(u.name)}</div><div><b>${esc(u.name)}</b><br><span class="small muted">${esc(u.email)}</span></div></div></td>
      <td><code>${esc(u.id)}</code></td><td>${esc(u.role)}</td><td>${db.bookings.filter(b => b.userId === u.id).length}</td>
      <td>${u.locked ? badge('Locked') : '<span class="st Active">Active</span>'}</td>
      <td>${u.locked ? `<button class="btn green sm" data-act="unlock" data-id="${esc(u.id)}">Unlock</button>` : ''}</td></tr>`).join('')}
    </tbody></table></div>
  </div>
  <div class="card"><h3>Register new user</h3>
    ${REMOTE ? '<p class="note" style="margin-top:0">Demo prototype: do not use a real password here.</p>' : ''}
    <form class="form-row" data-form="addUser">
      <div><label>User ID</label><input name="id" required placeholder="NIM / code"></div>
      <div><label>Name</label><input name="name" required></div>
      <div><label>Role</label><select name="role">${[...BOOKER_ROLES, ...ADMIN_ROLES].map(r => `<option>${r}</option>`).join('')}</select></div>
      <div><label>Email</label><input name="email" type="email" required></div>
      <div><label>Password</label><input name="pw" required minlength="6"></div>
      <div class="auto"><button class="btn lime">+ Register</button></div>
    </form></div>`;
}

/* ---------------- ADMIN: reports ---------------- */
function vReports() {
  const d = dailyReport(ui.reportDate), m = monthlyReport(ui.reportMonth);
  const maxDay = Math.max(1, ...m.perDay), maxHour = Math.max(1, ...Object.values(m.perHour));
  const monthName = pdate(ui.reportMonth + '-01').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const utilRow = r => `<div style="display:flex;gap:10px;align-items:center"><div class="bar" style="flex:1"><span style="width:${Math.min(100, r.util)}%"></span></div><b style="width:48px;text-align:right">${r.util.toFixed(1)}%</b></div>`;
  return `
  <div class="page-title"><div><h2>Reports</h2><p>Daily and monthly reservation reports.</p></div><button class="btn ghost no-print" onclick="print()">🖨 Print</button></div>

  <div class="card">
    <div class="page-title" style="margin-bottom:14px"><div><h3 style="margin:0">Daily Reservation Report</h3><p>${fmtDate(ui.reportDate)}</p></div>${dateNav('reportDate')}</div>
    <div class="stats">
      <div class="stat"><div class="v">${d.total}</div><div class="l">Reservations</div></div>
      <div class="stat g"><div class="v">${d.used}</div><div class="l">Used / active</div></div>
      <div class="stat"><div class="v">${d.cancelled}</div><div class="l">Cancelled</div></div>
      <div class="stat r"><div class="v">${d.expired}</div><div class="l">No-shows</div></div>
      <div class="stat l"><div class="v">${d.util.toFixed(0)}%</div><div class="l">Utilisation</div></div>
    </div>
    <div class="tbl-wrap"><table><thead><tr><th>Court</th><th>Used</th><th>Cancelled</th><th>No-show</th><th style="width:40%">Utilisation (of ${d.slots} slots)</th></tr></thead><tbody>
      ${d.rows.map(r => `<tr><td>${sp(r.f).e} <b>${esc(r.f.name)}</b></td><td>${r.used}</td><td>${r.cancelled}</td><td>${r.expired}</td><td>${utilRow(r)}</td></tr>`).join('')}
    </tbody></table></div>
    <h4>Reservation list</h4>
    ${d.list.length ? `<div class="tbl-wrap"><table><thead><tr><th>Time</th><th>Court</th><th>Booking</th><th>Player</th><th>Role</th><th>Status</th></tr></thead><tbody>
      ${d.list.map(b => `<tr><td>${slotLabel(b.slot)}</td><td>${sp(fac(b.facilityId)).e} ${esc(fac(b.facilityId)?.name)}</td><td><code>${b.id}</code></td><td>${esc(usr(b.userId)?.name)}</td><td>${esc(usr(b.userId)?.role)}</td><td>${badge(b.status)}</td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">No reservations on this date.</div>'}
  </div>

  <div class="card">
    <div class="page-title" style="margin-bottom:14px"><div><h3 style="margin:0">Monthly Utilisation Report</h3><p>${monthName}</p></div>
      <div class="no-print"><input type="month" data-change="setMonth" value="${ui.reportMonth}" style="width:auto"></div></div>
    <div class="stats">
      <div class="stat"><div class="v">${m.total}</div><div class="l">Reservations</div></div>
      <div class="stat g"><div class="v">${m.used}</div><div class="l">Used slots</div></div>
      <div class="stat"><div class="v">${m.cancelled}</div><div class="l">Cancelled</div></div>
      <div class="stat r"><div class="v">${m.expired}</div><div class="l">No-shows</div></div>
      <div class="stat l"><div class="v">${m.util.toFixed(0)}%</div><div class="l">Utilisation</div></div>
      <div class="stat o"><div class="v">${m.peak && m.peak[1] ? pad(+m.peak[0]) + ':00' : '–'}</div><div class="l">Peak hour</div></div>
    </div>
    <div class="tbl-wrap"><table><thead><tr><th>Court</th><th>Total</th><th>Played</th><th>Cancelled</th><th>No-show</th><th style="width:36%">Utilisation (of ${m.days * m.slots} slots)</th></tr></thead><tbody>
      ${m.rows.map(r => `<tr><td>${sp(r.f).e} <b>${esc(r.f.name)}</b></td><td>${r.total}</td><td>${r.completed}</td><td>${r.cancelled}</td><td>${r.expired}</td><td>${utilRow(r)}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="grid2" style="margin-top:22px">
      <div><h4 style="margin-top:0">Used slots per day</h4>
        <div class="daybars">${m.perDay.map((v, i) => `<div style="height:${v / maxDay * 100}%" title="Day ${i + 1}: ${v}"></div>`).join('')}</div>
        <div class="daylabels">${m.perDay.map((_, i) => `<span>${(i + 1) % 5 === 0 || i === 0 ? i + 1 : ''}</span>`).join('')}</div></div>
      <div><h4 style="margin-top:0">Bookings per hour</h4>
        ${Object.entries(m.perHour).map(([h, v]) => `<div style="display:flex;gap:10px;align-items:center;font-size:.8rem;margin-bottom:4px"><span style="width:42px;font-weight:600">${pad(+h)}:00</span><div class="bar" style="flex:1;height:9px"><span style="width:${v / maxHour * 100}%"></span></div><span style="width:24px;text-align:right">${v}</span></div>`).join('')}
        <p class="small muted">By role: ${Object.entries(m.roleCount).map(([r, v]) => `${esc(r)} ${v}`).join(' · ') || '–'}</p></div>
    </div>
  </div>`;
}

/* ==========================================================
   EVENTS
   ========================================================== */
function modalHead(f, small, title) {
  return `<div class="m-head" style="${spVars(f)}"><span class="bg-emo">${sp(f).e}</span><small>${small}</small><h3>${title}</h3></div>`;
}
/** Shows a toast for the result of a write, then re-renders. */
function done(err, okMsg) { render(); toast(err || okMsg, err ? 'err' : ''); }

const actions = {
  nav: d => { ui.view = d.v; renderShell(); scrollTo(0, 0); },
  tab: d => { ui.tab = d.t; render(); },
  logout: () => { user = null; sessionStorage.removeItem(SESSION_KEY); renderShell(); },
  resetDemo: async () => {
    if (!REMOTE) {
      if (!confirm('Reset all demo data? Every booking you made will be removed.')) return;
      localStorage.removeItem(DB_KEY); load(); user = usr(user.id) || null; renderShell(); return toast('Demo data reset');
    }
    if (!isSysAdmin() || !confirm('Reset ALL data for EVERY device?\nAll bookings, users and courts go back to the demo data. This cannot be undone.')) return;
    try {
      setSync('syncing');
      for (const p of ['bookings?id=not.is.null', 'blocks?slot=gte.0', 'facilities?id=not.is.null', 'users?id=not.is.null', 'settings?id=gte.0']) await api(p, { method: 'DELETE', prefer: 'return=minimal' });
      db = emptyDB(); await syncNow();
      user = usr(user.id) || null; renderShell(); toast('All data reset to demo data');
    } catch (e) { await syncNow(); toast('Reset failed: ' + e.message, 'err'); }
  },
  shiftDate: d => { ui[d.key] = addDays(ui[d.key], +d.n); render(); },
  setToday: d => { ui[d.key] = today(); render(); },
  closeModal,

  pickFac: d => { ui.fac = d.id; ui.slot = null; render(); },
  pickDate: d => { ui.date = d.d; ui.slot = null; render(); },
  pickSlot: d => { ui.slot = +d.s; render(); },

  bookSlot: () => {
    const f = fac(ui.fac), slot = ui.slot;
    const err = validateBooking(user, f?.id, ui.date, slot);
    if (err) return toast(err, 'err');
    openModal(`${modalHead(f, 'Confirm your booking', esc(f.name))}
      <div class="m-body"><dl><dt>📅 Date</dt><dd>${fmtDate(ui.date)}</dd><dt>⏰ Time</dt><dd>${slotLabel(slot)}</dd><dt>📍 Location</dt><dd>${esc(f.location)}</dd><dt>👤 Player</dt><dd>${esc(user.name)}</dd></dl>
      <div class="note">Check in at the hall within ${GRACE_MIN} min of the start time. You can cancel any time before the game starts.</div>
      <div class="m-actions"><button class="btn ghost" data-act="closeModal">Back</button><button class="btn lime" data-act="bookConfirm">Confirm booking</button></div></div>`);
  },
  bookConfirm: async (d, el) => {
    el.disabled = true; el.textContent = 'Booking…';
    const r = await createBooking(ui.fac, ui.date, ui.slot);
    if (r.err) { closeModal(); ui.slot = null; render(); return toast(r.err, 'err'); }
    const b = r.booking, f = fac(b.facilityId);
    ui.slot = null;
    openModal(`<div class="m-body" style="text-align:center;padding-top:28px">
      <div class="success-ico" style="margin:0 auto 10px">✓</div>
      <h3 style="font-size:2rem;font-style:italic;font-weight:900">You're booked!</h3>
      <p class="muted" style="margin-top:0">See you on the court ${sp(f).e}</p>
      <div style="text-align:left;margin-top:16px">${ticket(b)}</div>
      <div class="m-actions"><button class="btn ghost" data-act="nav" data-v="mybookings">My bookings</button><button class="btn lime" data-act="closeModal">Done</button></div></div>`);
    render();
  },
  bookingInfo: d => {
    const b = db.bookings.find(x => x.id === d.id); if (!b) return;
    const u = usr(b.userId), f = fac(b.facilityId);
    const canCancel = isSysAdmin() && b.status === 'Confirmed' && new Date() < slotStart(b.date, b.slot);
    openModal(`${modalHead(f, b.id, esc(f?.name))}<div class="m-body">
      <dl><dt>Player</dt><dd>${esc(u?.name)}</dd><dt>Role</dt><dd>${esc(u?.role)}</dd><dt>Date</dt><dd>${fmtDate(b.date)}</dd><dt>Time</dt><dd>${slotLabel(b.slot)}</dd>
      <dt>Status</dt><dd>${badge(b.status)}</dd><dt>Booked at</dt><dd>${fmtDT(b.createdAt)}</dd>${b.checkedInAt ? `<dt>Checked in</dt><dd>${fmtDT(b.checkedInAt)}</dd>` : ''}</dl>
      <div class="m-actions">${canCancel ? `<button class="btn red" data-act="cancelAsk" data-id="${b.id}">Cancel booking</button>` : ''}<button class="btn" data-act="closeModal">Close</button></div></div>`);
  },
  cancelAsk: d => {
    const b = db.bookings.find(x => x.id === d.id); if (!b) return;
    const f = fac(b.facilityId);
    openModal(`${modalHead(f, 'Cancel booking?', esc(f?.name))}<div class="m-body">
      <dl><dt>Date</dt><dd>${fmtDate(b.date)}</dd><dt>Time</dt><dd>${slotLabel(b.slot)}</dd><dt>Booking</dt><dd><code>${b.id}</code></dd></dl>
      <p class="small muted">The court will be free again for other players.</p>
      <div class="m-actions"><button class="btn ghost" data-act="closeModal">Keep it</button><button class="btn red" data-act="cancelDo" data-id="${b.id}">Yes, cancel</button></div></div>`);
  },
  cancelDo: async (d, el) => { el.disabled = true; const err = await cancelBooking(d.id); closeModal(); done(err, 'Booking cancelled. The court is free again.'); },
  checkIn: async (d, el) => { el.disabled = true; done(await checkIn(d.id), 'Checked in. Have a great game! 🔥'); },

  blockSlot: async d => {
    const reason = prompt(`Close ${fac(d.f).name} on ${fmtDate(ui.date)} ${slotLabel(+d.s)}.\nReason:`, 'Maintenance');
    if (reason === null) return;
    await syncNow();
    if (db.bookings.some(b => b.facilityId === d.f && b.date === ui.date && b.slot === +d.s && USED.includes(b.status))) return done('This slot is already booked, so it cannot be closed.');
    const row = { facilityId: d.f, date: ui.date, slot: +d.s, reason: reason.trim() || 'Closed' };
    db.blocks.push(row);
    done(await write(() => api('blocks?on_conflict=facilityId,date,slot', { method: 'POST', body: row, prefer: 'resolution=merge-duplicates,return=minimal' })), 'Slot closed');
  },
  unblockSlot: async d => {
    const date = d.d || ui.date, s = +d.s;
    db.blocks = db.blocks.filter(b => !(b.facilityId === d.f && b.date === date && b.slot === s));
    done(await write(() => api(`blocks?facilityId=eq.${enc(d.f)}&date=eq.${date}&slot=eq.${s}`, { method: 'DELETE', prefer: 'return=minimal' })), 'Slot reopened');
  },
  clearFilter: () => { ui.filter = { date: '', facility: '', status: '', q: '' }; render(); },

  editFac: async d => {
    const f = fac(d.id);
    const name = prompt('Court name:', f.name); if (name === null) return;
    if (!name.trim()) return toast('Name is required', 'err');
    if (db.facilities.some(x => x.id !== f.id && x.name.toLowerCase() === name.trim().toLowerCase())) return toast('Name already used', 'err');
    const loc = prompt('Location:', f.location); if (loc === null) return;
    f.name = name.trim(); f.location = loc.trim();
    done(await write(() => api(`facilities?id=eq.${enc(f.id)}`, { method: 'PATCH', body: { name: f.name, location: f.location }, prefer: 'return=minimal' })), 'Court updated');
  },
  toggleFac: async d => {
    const f = fac(d.id); let affected = [];
    if (f.status === 'Active') {
      affected = db.bookings.filter(b => b.facilityId === f.id && b.status === 'Confirmed' && slotStart(b.date, b.slot) > new Date());
      if (!confirm(`Set ${f.name} to maintenance?` + (affected.length ? `\n${affected.length} upcoming booking(s) will be cancelled.` : ''))) return;
      const now = new Date().toISOString();
      affected.forEach(b => Object.assign(b, { status: 'Cancelled', cancelledAt: now, cancelReason: 'Court under maintenance' }));
      f.status = 'Maintenance';
    } else f.status = 'Active';
    done(await write(async () => {
      await api(`facilities?id=eq.${enc(f.id)}`, { method: 'PATCH', body: { status: f.status }, prefer: 'return=minimal' });
      if (affected.length) await api(`bookings?id=in.(${affected.map(b => enc(b.id)).join(',')})&status=eq.Confirmed`, { method: 'PATCH', body: { status: 'Cancelled', cancelledAt: affected[0].cancelledAt, cancelReason: 'Court under maintenance' }, prefer: 'return=minimal' });
    }), `${f.name}: ${f.status}`);
  },
  delFac: async d => {
    const f = fac(d.id);
    if (db.bookings.some(b => b.facilityId === f.id)) return toast('This court has booking records. Set it to maintenance instead.', 'err');
    if (!confirm(`Delete ${f.name}?`)) return;
    db.facilities = db.facilities.filter(x => x.id !== f.id); db.blocks = db.blocks.filter(b => b.facilityId !== f.id);
    done(await write(() => api(`facilities?id=eq.${enc(f.id)}`, { method: 'DELETE', prefer: 'return=minimal' })), 'Court deleted');
  },
  unlock: async d => {
    const u = usr(d.id); u.locked = false; u.failed = 0;
    done(await write(() => api(`users?id=eq.${enc(u.id)}`, { method: 'PATCH', body: { locked: false, failed: 0 }, prefer: 'return=minimal' })), `${u.name} unlocked`);
  },
};

const forms = {
  addFac: async fd => {
    const name = fd.get('name').trim();
    if (db.facilities.some(f => f.name.toLowerCase() === name.toLowerCase())) return toast('Court name already exists', 'err');
    const n = Math.max(0, ...db.facilities.map(f => +f.id.slice(1) || 0)) + 1;
    const row = { id: 'F' + pad(n), name, type: fd.get('type'), location: fd.get('location').trim() || '-', status: 'Active' };
    db.facilities.push(row);
    done(await write(() => api('facilities', { method: 'POST', body: row, prefer: 'return=minimal' })), 'Court added');
  },
  hours: async fd => {
    const o = +fd.get('open'), c = +fd.get('close');
    if (o >= c) return toast('Opening hour must be before closing hour', 'err');
    db.hours = { open: o, close: c };
    done(await write(() => api('settings', { method: 'POST', body: { id: 1, open: o, close: c }, prefer: 'resolution=merge-duplicates,return=minimal' })), `Open ${pad(o)}:00–${pad(c)}:00`);
  },
  addUser: async fd => {
    const id = fd.get('id').trim();
    await syncNow();
    if (usr(id)) return toast('User ID already registered', 'err');
    const row = { id, name: fd.get('name').trim(), role: fd.get('role'), email: fd.get('email').trim(), passwordHash: hash(fd.get('pw')), failed: 0, locked: false };
    db.users.push(row);
    done(await write(() => api('users', { method: 'POST', body: row, prefer: 'return=minimal' })), 'User registered');
  },
};

const changes = {
  setDate: el => { if (el.value) { ui[el.dataset.key] = el.value; render(); } },
  setMonth: el => { if (el.value) { ui.reportMonth = el.value; render(); } },
  filter: el => { ui.filter[el.dataset.k] = el.value; render(); },
};

document.addEventListener('click', e => {
  const fill = e.target.closest('[data-fill]');
  if (fill) { e.preventDefault(); const [i, p] = fill.dataset.fill.split('|'); $('#lgId').value = i; $('#lgPw').value = p; $('#lgMsg').textContent = ''; $('#loginForm').requestSubmit(); return; }
  const el = e.target.closest('[data-act]');
  if (!el) { if (e.target.id === 'modal') closeModal(); return; }
  e.preventDefault();
  if (el.dataset.act === 'nav') closeModal();
  actions[el.dataset.act]?.(el.dataset, el);
});
document.addEventListener('change', e => { const el = e.target.closest('[data-change]'); if (el) changes[el.dataset.change](el); });
document.addEventListener('submit', async e => {
  if (e.target.id === 'loginForm') {
    e.preventDefault();
    const btn = e.target.querySelector('button.btn');
    btn.disabled = true; btn.textContent = REMOTE ? 'Connecting…' : 'Logging in…';
    if (!REMOTE) load();
    const err = await login($('#lgId').value, $('#lgPw').value);
    btn.disabled = false; btn.textContent = "Let's play →";
    $('#lgMsg').textContent = err || '';
    if (!err) { $('#lgPw').value = ''; ui.view = ADMIN_ROLES.includes(user.role) ? 'schedule' : 'book'; renderShell(); toast(`Welcome, ${user.name}! 🏆`); }
    return;
  }
  const f = e.target.closest('[data-form]');
  if (f) { e.preventDefault(); forms[f.dataset.form](new FormData(f)); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

/* ---------- live updates (BR7) ---------- */
function liveRefresh() {
  if (!user || modalOpen() || document.activeElement?.matches('input,select')) return;
  if (REMOTE) {
    syncNow().then(ch => { if (ch && user && !modalOpen()) { user = usr(user.id) || user; render(); } });
  } else {
    const before = JSON.stringify(db.bookings.map(b => b.status)); refreshStatuses();
    if (JSON.stringify(db.bookings.map(b => b.status)) !== before) render();
  }
}
// demo mode: other tabs of this browser
window.addEventListener('storage', e => { if (!REMOTE && e.key === DB_KEY && user) { load(); user = usr(user.id); render(); } });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') liveRefresh(); });

function tick() { const c = $('#clock'); if (c) c.textContent = new Date().toLocaleString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
setInterval(tick, 30000);
setInterval(() => { if (document.visibilityState === 'visible') liveRefresh(); }, REMOTE ? POLL_MS : 30000);

/* ---------- boot ---------- */
load();
const sid = sessionStorage.getItem(SESSION_KEY);
user = sid ? usr(sid) || null : null;
if (user) ui.view = ADMIN_ROLES.includes(user.role) ? 'schedule' : 'book';
tick();
renderShell();
if (REMOTE) syncNow().then(() => {
  if (sid) { user = usr(sid) || null; if (user) ui.view = ADMIN_ROLES.includes(user.role) ? 'schedule' : 'book'; }
  renderShell();
});
