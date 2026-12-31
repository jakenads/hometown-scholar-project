// Backend for the tutor area (/tutors/). Everything else on the site is static.
//
// Who can do what:
//   Tutor: add students, and see/edit only the students assigned to them.
//   Admin: all of that for every student, plus manage tutors.
//
// Passwords: the browser stretches the password (PBKDF2, see tutors/app.js) and
// sends the result; we store only a salted hash of that. Session cookies and
// setup links are random tokens, also stored only as hashes.

import { subject, text as inviteText } from '../tutors/invite-email.js';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS tutors (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
    salt TEXT, hash TEXT, admin INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
    invite_hash TEXT, invite_expires INTEGER)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, tutor_id INTEGER NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS students (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, grade TEXT NOT NULL,
    tutor_id INTEGER, active INTEGER NOT NULL DEFAULT 1)`,
  // One row per time a lesson was worked on. A lesson's status is its newest row.
  `CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT, student_id INTEGER NOT NULL, lesson TEXT NOT NULL,
    status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', date TEXT NOT NULL, tutor_id INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS entries_student ON entries (student_id, lesson)`,
  `CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset INTEGER NOT NULL)`,
];

const HOUR = 3600e3;
const SESSION_MS = 12 * HOUR;
const INVITE_MS = 7 * 24 * HOUR;
const GRADES = ['K', '1', '2', '3', '4', '5'];
const STATUSES = ['working', 'mastered'];
const LESSON = /^[A-Za-z0-9-]{1,40}$/; // ids come from tutors/lessons.js
const MAIL_FROM = 'info@hometownscholarsproject.org';
const COOKIE = '__Host-hsp';

class Fail extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

let ready; // tables are checked once each time the Worker starts up

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      ready ||= env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
      await ready.catch((e) => { ready = null; throw e; });
      return await api(req, env, url);
    } catch (e) {
      if (e instanceof Fail) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  },
};

async function api(req, env, url) {
  const db = env.DB;
  const one = (sql, ...a) => db.prepare(sql).bind(...a).first();
  const all = async (sql, ...a) => (await db.prepare(sql).bind(...a).all()).results;
  const run = (sql, ...a) => db.prepare(sql).bind(...a).run();
  const route = `${req.method} ${url.pathname.slice(4)}`;

  let body = {};
  if (req.method === 'POST') {
    // Blocks other websites from sending requests as a signed-in tutor.
    if (req.headers.get('Origin') !== url.origin) throw new Fail(403, 'Request blocked.');
    body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') throw new Fail(400, 'Bad request.');
  }

  async function limit(key, max) {
    const now = Date.now();
    const row = await one(
      `INSERT INTO attempts VALUES (?1, 1, ?2) ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset < ?3 THEN 1 ELSE count + 1 END,
       reset = CASE WHEN reset < ?3 THEN ?2 ELSE reset END RETURNING count`,
      key, now + HOUR / 4, now);
    if (row.count > max) throw new Fail(429, 'Too many tries. Please wait 15 minutes.');
  }

  async function startSession(tutorId) {
    const token = randomHex(32);
    await db.batch([
      db.prepare('DELETE FROM sessions WHERE expires < ?').bind(Date.now()),
      db.prepare('DELETE FROM attempts WHERE reset < ?').bind(Date.now()),
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').bind(await sha(token), tutorId, Date.now() + SESSION_MS),
    ]);
    return json({ ok: true }, 200, cookie(token, SESSION_MS / 1000));
  }

  // ---------- Signed-out routes ----------
  const ip = req.headers.get('CF-Connecting-IP') || 'local';

  if (route === 'POST /login') {
    const email = cleanEmail(body.email);
    await limit(`ip:${ip}:${email}`, 10);
    await limit(`email:${email}`, 60);
    const t = await one('SELECT * FROM tutors WHERE email = ? AND active = 1', email);
    const hash = await sha((t?.salt || 'none') + cleanKey(body.key));
    if (!t?.hash || !same(hash, t.hash)) throw new Fail(401, 'That email and password don’t match.');
    await run('DELETE FROM attempts WHERE key = ?', `ip:${ip}:${email}`);
    return startSession(t.id);
  }

  // Look up a setup link: tells the page whose password is being set.
  if (route === 'POST /invite') {
    await limit(`invite:${ip}`, 40);
    return json(await findInvite(String(body.token || '')));
  }

  if (route === 'POST /setup') {
    await limit(`invite:${ip}`, 40);
    const token = String(body.token || '');
    const invite = await findInvite(token);
    const salt = randomHex(16);
    const hash = await sha(salt + cleanKey(body.key));
    if (invite.first) {
      const t = await one(
        `INSERT INTO tutors (name, email, salt, hash, admin)
         SELECT ?, ?, ?, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM tutors) RETURNING id`,
        cleanText(body.name, 80, 'a name'), cleanEmail(body.email), salt, hash);
      if (!t) throw new Fail(400, 'This link has already been used.');
      return startSession(t.id);
    }
    const t = await one(
      `UPDATE tutors SET salt = ?, hash = ?, invite_hash = NULL, invite_expires = NULL
       WHERE invite_hash = ? AND active = 1 RETURNING id`, salt, hash, await sha(token));
    if (!t) throw new Fail(400, 'This link has already been used.');
    await run('DELETE FROM sessions WHERE tutor_id = ?', t.id);
    return startSession(t.id);
  }

  async function findInvite(token) {
    const h = await sha(token);
    if (env.SETUP_HASH && same(h, env.SETUP_HASH) && !(await one('SELECT 1 FROM tutors LIMIT 1'))) return { first: true };
    const t = await one('SELECT name, email FROM tutors WHERE invite_hash = ? AND invite_expires > ? AND active = 1', h, Date.now());
    if (!t) throw new Fail(400, 'This link has expired or was already used. Ask for a new one.');
    return t;
  }

  // ---------- Everything below needs a signed-in tutor ----------
  const token = (req.headers.get('Cookie') || '').match(new RegExp(`${COOKIE}=([0-9a-f]{64})`))?.[1];
  const tokenHash = token && await sha(token);
  const me = token && await one(
    `SELECT t.id, t.name, t.email, t.admin FROM sessions s JOIN tutors t ON t.id = s.tutor_id
     WHERE s.token_hash = ? AND s.expires > ? AND t.active = 1`, tokenHash, Date.now());
  if (!me) throw new Fail(401, 'Please sign in.');

  if (route === 'POST /logout') {
    await run('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
    return json({ ok: true }, 200, cookie('', 0));
  }

  // Loads a student only if this person may see them.
  async function student(id) {
    const s = await one('SELECT * FROM students WHERE id = ?', Number(id) || 0);
    if (!s || (!me.admin && (s.tutor_id !== me.id || !s.active))) throw new Fail(404, 'Student not found.');
    return s;
  }
  const activeTutor = async (id) => {
    const t = await one('SELECT id FROM tutors WHERE id = ? AND active = 1', Number(id) || 0);
    if (!t) throw new Fail(400, 'Choose a tutor.');
    return t.id;
  };

  if (route === 'GET /home') {
    const mine = me.admin ? '1 = 1' : `s.active = 1 AND s.tutor_id = ${me.id}`;
    const [students, latest, tutors] = await Promise.all([
      all(`SELECT s.*, t.name AS tutor FROM students s LEFT JOIN tutors t ON t.id = s.tutor_id WHERE ${mine} ORDER BY s.name COLLATE NOCASE`),
      all(`SELECT e.student_id, e.lesson, e.status, e.date FROM (
             SELECT *, ROW_NUMBER() OVER (PARTITION BY student_id, lesson ORDER BY date DESC, id DESC) AS n FROM entries
           ) e JOIN students s ON s.id = e.student_id WHERE e.n = 1 AND ${mine}`),
      me.admin ? all('SELECT id, name, email, admin, active, hash IS NOT NULL AS ready FROM tutors ORDER BY name COLLATE NOCASE') : [],
    ]);
    return json({ me, students, latest, tutors, canEmail: !!(me.admin && env.RESEND_API_KEY) });
  }

  if (route === 'GET /student') {
    const s = await student(url.searchParams.get('id'));
    const entries = await all(
      `SELECT e.id, e.lesson, e.status, e.note, e.date, e.tutor_id, t.name AS tutor FROM entries e
       LEFT JOIN tutors t ON t.id = e.tutor_id WHERE e.student_id = ? ORDER BY e.date DESC, e.id DESC`, s.id);
    return json({ student: s, entries });
  }

  // Add (no id) or edit a student. Only admins choose the tutor.
  if (route === 'POST /student') {
    const name = cleanText(body.name, 60, 'a name');
    const grade = pick(body.grade, GRADES, 'a grade');
    if (body.id) {
      const s = await student(body.id);
      let tutor = s.tutor_id;
      if (me.admin && body.tutor_id !== undefined) tutor = body.tutor_id ? await activeTutor(body.tutor_id) : null;
      await run('UPDATE students SET name = ?, grade = ?, tutor_id = ? WHERE id = ?', name, grade, tutor, s.id);
      return json({ id: s.id });
    }
    const tutor = me.admin && body.tutor_id ? await activeTutor(body.tutor_id) : me.id;
    return json(await one('INSERT INTO students (name, grade, tutor_id) VALUES (?, ?, ?) RETURNING id', name, grade, tutor));
  }

  if (route === 'POST /entry') {
    const s = await student(body.student_id);
    if (!LESSON.test(body.lesson)) throw new Fail(400, 'Unknown lesson.');
    const date = String(body.date);
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || isNaN(Date.parse(date))) throw new Fail(400, 'Choose a date.');
    if (Date.parse(date) > Date.now() + 24 * HOUR) throw new Fail(400, 'That date is in the future.');
    await run('INSERT INTO entries (student_id, lesson, status, note, date, tutor_id) VALUES (?, ?, ?, ?, ?, ?)',
      s.id, body.lesson, pick(body.status, STATUSES, 'how it went'), String(body.note || '').trim().slice(0, 1000), date, me.id);
    return json({ ok: true });
  }

  if (route === 'POST /entry/delete') {
    const e = await one('SELECT * FROM entries WHERE id = ?', Number(body.id) || 0);
    if (!e) throw new Fail(404, 'Already deleted.');
    await student(e.student_id);
    if (!me.admin && e.tutor_id !== me.id) throw new Fail(403, 'Only the tutor who saved this can delete it.');
    await run('DELETE FROM entries WHERE id = ?', e.id);
    return json({ ok: true });
  }

  // ---------- Admin only ----------
  if (!me.admin) throw new Fail(404, 'Not found.');

  if (route === 'POST /student/archive') {
    const s = await student(body.id);
    await run('UPDATE students SET active = ? WHERE id = ?', body.archived ? 0 : 1, s.id);
    return json({ ok: true });
  }
  if (route === 'POST /student/delete') {
    const s = await student(body.id);
    await db.batch([
      db.prepare('DELETE FROM entries WHERE student_id = ?').bind(s.id),
      db.prepare('DELETE FROM students WHERE id = ?').bind(s.id),
    ]);
    return json({ ok: true });
  }

  const invite = async () => { const t = randomHex(24); return [t, await sha(t), Date.now() + INVITE_MS]; };

  // Adding someone who was removed before brings their account back.
  if (route === 'POST /tutor') {
    const name = cleanText(body.name, 80, 'a name');
    const email = cleanEmail(body.email);
    if (await one('SELECT 1 FROM tutors WHERE email = ? AND active = 1', email)) throw new Fail(400, 'That email already has an account.');
    const [t, h, exp] = await invite();
    await run(
      `INSERT INTO tutors (name, email, admin, invite_hash, invite_expires) VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(email) DO UPDATE SET name = ?1, admin = ?3, invite_hash = ?4, invite_expires = ?5, active = 1, salt = NULL, hash = NULL`,
      name, email, body.admin ? 1 : 0, h, exp);
    return json({ token: t });
  }
  // New link for someone who lost theirs or forgot their password.
  if (route === 'POST /tutor/link') {
    const id = await activeTutor(body.id);
    const [t, h, exp] = await invite();
    await run('UPDATE tutors SET invite_hash = ?, invite_expires = ? WHERE id = ?', h, exp, id);
    return json({ token: t });
  }
  // Emails a setup link that was just made. Replies go to the admin who sent it.
  if (route === 'POST /tutor/email') {
    if (!env.RESEND_API_KEY) throw new Fail(400, 'Email isn’t set up yet. Copy the link instead.');
    await limit(`mail:${me.id}`, 20);
    const token = String(body.token || '');
    const t = await one('SELECT name, email FROM tutors WHERE invite_hash = ? AND invite_expires > ? AND active = 1', await sha(token), Date.now());
    if (!t) throw new Fail(400, 'That link was already used or replaced. Make a new one.');
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: `${me.name.replace(/[^\p{L}\p{N} .'-]/gu, '')} at Hometown Scholars <${MAIL_FROM}>`,
        to: [t.email], reply_to: me.email, subject,
        text: inviteText(t.name, `${url.origin}/tutors/#setup=${token}`, url.origin, me.name),
      }),
    });
    if (!res.ok) {
      console.error('Resend', res.status, await res.text());
      throw new Fail(502, 'The email didn’t send. Copy the link and send it yourself.');
    }
    return json({ ok: true });
  }
  // Removing a tutor signs them out right away. Their students' progress stays.
  if (route === 'POST /tutor/remove') {
    const id = await activeTutor(body.id);
    if (id === me.id) throw new Fail(400, 'You can’t remove yourself.');
    await db.batch([
      db.prepare('UPDATE tutors SET active = 0, admin = 0, salt = NULL, hash = NULL, invite_hash = NULL WHERE id = ?').bind(id),
      db.prepare('DELETE FROM sessions WHERE tutor_id = ?').bind(id),
      db.prepare('UPDATE students SET tutor_id = NULL WHERE tutor_id = ?').bind(id),
    ]);
    return json({ ok: true });
  }

  throw new Fail(404, 'Not found.');
}

// ---------- Helpers ----------
function json(data, status = 200, setCookie) {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  if (setCookie) headers['Set-Cookie'] = setCookie;
  return new Response(JSON.stringify(data), { status, headers });
}
const cookie = (v, age) => `${COOKIE}=${v}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function cleanText(v, max, what) {
  const s = String(v || '').trim();
  if (!s || s.length > max) throw new Fail(400, `Enter ${what}.`);
  return s;
}
function cleanEmail(v) {
  const s = String(v || '').trim().toLowerCase();
  if (s.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new Fail(400, 'Enter a valid email.');
  return s;
}
function cleanKey(v) {
  if (!/^[0-9a-f]{64}$/.test(v)) throw new Fail(400, 'Enter a password.');
  return v;
}
function pick(v, list, what) {
  if (!list.includes(v)) throw new Fail(400, `Choose ${what}.`);
  return v;
}
