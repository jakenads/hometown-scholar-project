import { LESSONS, PLACEHOLDER } from './lessons.js';
import { subject, text as inviteText } from './invite-email.js';

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const STATUS = { working: 'Still working on it', mastered: 'Got it' };
const GRADES = [['K', 'Kindergarten'], ['1', '1st grade'], ['2', '2nd grade'], ['3', '3rd grade'], ['4', '4th grade'], ['5', '5th grade']];
const lessonName = (id) => LESSONS.find((l) => l.id === id)?.name || id;
const gradeName = (g) => GRADES.find((x) => x[0] === g)[1];
let home; // { me, students, latest, tutors }

// ---------- Small helpers ----------
// h('p', {class: 'x'}, 'text', node) builds an element. Text is never treated as HTML.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((k) => k != null && k !== false && k !== 0));
  return el;
}
const show = (...nodes) => { main.replaceChildren(...nodes.flat().filter(Boolean)); };

async function api(path, body) {
  const res = await fetch('/api' + path, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : {}).catch(() => { throw new Error('No connection. Check your internet and try again.'); });
  const data = await res.json().catch(() => ({ error: 'Something went wrong. Please try again.' }));
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}

// The password itself never leaves this device; only this slow-to-guess key does.
async function passwordKey(email, password) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: enc.encode('hometownscholars:' + email.trim().toLowerCase()) }, base, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const field = (label, props, hint) => h('label', {}, label, hint && h('small', {}, hint), h('input', { required: true, ...props }));
const select = (label, name, options, value) => h('label', {}, label,
  h('select', { name }, options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value ?? '') }, t))));

// A form that disables its button while saving and shows errors in place.
function form(cls, button, onSave, ...fields) {
  const err = h('p', { class: 'error', role: 'alert' });
  const btn = h('button', { class: 'btn btn-red' }, button);
  return h('form', { class: cls, onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = '';
    btn.disabled = true;
    try { await onSave(Object.fromEntries(new FormData(e.target))); } catch (x) { err.textContent = x.message; }
    btn.disabled = false;
  } }, fields, err, btn);
}

function popup(title, ...content) {
  const d = h('dialog', { 'aria-label': title, onclose: () => d.remove() },
    h('h2', {}, title), content, h('button', { class: 'text-btn', type: 'button', onclick: () => d.close() }, 'Close'));
  document.body.append(d);
  d.showModal();
  return d;
}
async function act(fn) {
  try { await fn(); await route(); } catch (e) { popup('That didn’t work', h('p', {}, e.message)); }
}
function today() {
  const d = new Date();
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
const niceDate = (s) => new Date(s + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

function progress(studentId) {
  const ids = LESSONS.map((l) => l.id);
  const done = home.latest.filter((l) => l.student_id === studentId && l.status === 'mastered' && ids.includes(l.lesson)).length;
  const fill = h('i');
  fill.style.width = (100 * done / ids.length) + '%';
  return h('div', {}, h('div', { class: 'bar', 'aria-hidden': 'true' }, fill), h('span', { class: 'muted' }, `${done} of ${ids.length} lessons done`));
}

// ---------- Signed out ----------
function loginPage() {
  nav.replaceChildren();
  show(h('div', { class: 'narrow' }, h('h1', {}, 'Tutor login'),
    form('', 'Log in', async (f) => {
      await api('/login', { email: f.email, key: await passwordKey(f.email, f.password) });
      await route();
    },
    field('Email', { name: 'email', type: 'email', autocomplete: 'username' }),
    field('Password', { name: 'password', type: 'password', autocomplete: 'current-password' })),
    h('p', { class: 'muted' }, 'Forgot your password, or need an account? Ask Jacob or William for a setup link.')));
}

async function setupPage(token) {
  nav.replaceChildren();
  let who;
  try { who = await api('/invite', { token }); } catch (e) {
    return show(h('div', { class: 'narrow' }, h('h1', {}, 'This link doesn’t work'), h('p', {}, e.message), h('a', { href: '#/' }, 'Go to sign in')));
  }
  show(h('div', { class: 'narrow' },
    h('h1', {}, who.first ? 'Create the first admin' : `Welcome, ${who.name}`),
    h('p', {}, who.first ? 'This account can add tutors and see every student.' : 'Choose a password for your tutor account.'),
    form('', 'Save and sign in', async (f) => {
      if (f.password !== f.again) throw new Error('Those passwords don’t match.');
      const email = who.first ? f.email : who.email;
      await api('/setup', { token, name: f.name, email, key: await passwordKey(email, f.password) });
      history.replaceState(null, '', '#/');
      await route();
    },
    who.first && field('Your name', { name: 'name', autocomplete: 'name', maxlength: 80 }),
    field('Email', { name: 'email', type: 'email', autocomplete: 'username', value: who.email, readonly: !who.first }),
    field('Password', { name: 'password', type: 'password', autocomplete: 'new-password', minlength: 10 }, 'At least 10 characters'),
    field('Password again', { name: 'again', type: 'password', autocomplete: 'new-password' }))));
}

// ---------- Students ----------
const tutorOptions = () => [['', 'No tutor yet'], ...home.tutors.filter((t) => t.active).map((t) => [t.id, t.name])];

function studentForm(s) {
  const d = popup(s ? 'Edit student' : 'Add a student', form('', s ? 'Save' : 'Add student', async (f) => {
    const r = await api('/student', { id: s?.id, name: f.name, grade: f.grade, tutor_id: f.tutor_id });
    d.close();
    if (s) await route(); else location.hash = `#/student/${r.id}`;
  },
  field('Student’s name', { name: 'name', value: s?.name, maxlength: 60, autocomplete: 'off' }, 'First name and last initial only, like “Maya R.”'),
  select('Grade', 'grade', GRADES, s?.grade || 'K'),
  home.me.admin && select('Tutor', 'tutor_id', s ? tutorOptions() : tutorOptions().slice(1), s ? s.tutor_id : home.me.id)));
}

function studentRow(s) {
  const last = home.latest.filter((l) => l.student_id === s.id).map((l) => l.date).sort().pop();
  return h('li', {}, h('a', { class: 'row', href: `#/student/${s.id}` },
    h('div', {}, h('strong', {}, s.name), h('p', { class: 'muted' }, gradeName(s.grade))),
    h('div', { class: 'muted' }, home.me.admin && h('p', {}, s.tutor || 'No tutor yet'), h('p', {}, last ? `Last lesson ${niceDate(last)}` : 'No lessons yet')),
    progress(s.id)));
}

function studentsPage() {
  const active = home.students.filter((s) => s.active);
  const archived = home.students.filter((s) => !s.active);
  show(h('div', { class: 'top' }, h('h1', {}, home.me.admin ? 'All students' : 'My students'),
    h('button', { class: 'btn btn-red', onclick: () => studentForm() }, 'Add a student')),
  active.length ? h('ul', { class: 'rows' }, active.map(studentRow))
    : h('div', { class: 'empty' }, h('p', {}, 'No students yet. Add one to start tracking their lessons.')),
  archived.length && h('details', {}, h('summary', {}, `Archived (${archived.length})`), h('ul', { class: 'rows' }, archived.map(studentRow))));
}

async function studentPage(id) {
  const { student: s, entries } = await api(`/student?id=${id}`);
  const admin = home.me.admin;
  const tutor = home.tutors.find((t) => t.id === s.tutor_id);
  const latest = (l) => entries.find((e) => e.lesson === l); // entries come newest first

  const entryItem = (e, withName) => h('li', {},
    h('p', {}, h('strong', {}, withName ? lessonName(e.lesson) : STATUS[e.status]), withName && ` · ${STATUS[e.status]}`),
    e.note && h('p', {}, e.note),
    h('div', { class: 'actions muted' }, h('span', {}, `${niceDate(e.date)} · ${e.tutor || 'Former tutor'}`),
      (admin || e.tutor_id === home.me.id) && h('button', { class: 'text-btn danger', onclick: (ev) => {
        if (!confirm('Delete this record? This can’t be undone.')) return;
        ev.target.closest('dialog')?.close();
        act(() => api('/entry/delete', { id: e.id }));
      } }, 'Delete')));

  function lessonPopup({ id: l, link }) {
    const past = entries.filter((e) => e.lesson === l);
    const choice = (v) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'status', value: v, required: true }), STATUS[v]);
    const d = popup(lessonName(l),
      link && h('p', {}, h('a', { href: link, target: '_blank', rel: 'noopener' }, 'Open the lesson plan')),
      form('', 'Save', async (f) => {
        await api('/entry', { student_id: s.id, lesson: l, ...f });
        d.close();
        await route();
      },
      h('fieldset', {}, h('legend', {}, 'How did it go?'), choice('working'), choice('mastered')),
      field('Date', { name: 'date', type: 'date', value: today(), max: today() }),
      h('label', {}, 'Notes', h('small', {}, 'Optional. Stick to reading progress.'), h('textarea', { name: 'note', rows: 3, maxlength: 1000 }))),
      past.length && [h('h2', {}, 'Earlier'), h('ul', { class: 'log' }, past.map((e) => entryItem(e)))]);
  }

  const lessonBtn = (l) => {
    const e = latest(l.id);
    return h('button', { class: `lesson ${e?.status || ''}`, onclick: () => lessonPopup(l) },
      h('b', {}, l.name), e ? `${STATUS[e.status]}, ${niceDate(e.date)}` : 'Not started');
  };

  show(h('p', {}, h('a', { href: '#/' }, '← Students')),
    h('div', { class: 'top' }, h('h1', {}, s.name), h('div', { class: 'actions' },
      h('button', { class: 'text-btn', onclick: () => studentForm(s) }, 'Edit'),
      admin && h('button', { class: 'text-btn', onclick: () => act(() => api('/student/archive', { id: s.id, archived: !!s.active })) }, s.active ? 'Archive' : 'Bring back'),
      admin && h('button', { class: 'text-btn danger', onclick: () => {
        if (confirm(`Permanently delete ${s.name} and all of their progress? This can’t be undone.`)) act(async () => { await api('/student/delete', { id: s.id }); location.hash = '#/'; });
      } }, 'Delete'))),
    h('p', { class: 'muted' }, gradeName(s.grade), admin && ` · Tutor: ${tutor ? tutor.name : 'none yet'}`, !s.active && ' · Archived'),
    progress(s.id),
    PLACEHOLDER && h('p', { class: 'notice' }, 'These are placeholder lessons. The real lessons are being revised and will replace them.'),
    h('p', { class: 'muted' }, 'Tap a lesson to record how it went.'),
    h('div', { class: 'lessons' }, LESSONS.map(lessonBtn)),
    h('h2', {}, 'History'),
    entries.length ? h('ul', { class: 'log' }, entries.map((e) => entryItem(e, true))) : h('p', { class: 'muted' }, 'Nothing recorded yet.'));
}

// ---------- Tutors (admins) ----------
function linkPopup(name, email, token) {
  const link = `${location.origin}/tutors/#setup=${token}`;
  const copy = h('button', { class: 'btn btn-red', type: 'button', onclick: async () => {
    try { await navigator.clipboard.writeText(link); copy.textContent = 'Copied'; } catch { box.select(); }
  } }, 'Copy link');
  // Sends right from the site once email is set up (see README). Until then, opens a written draft.
  const status = h('p', { class: 'muted', role: 'status' });
  const send = h('div', {}, h('button', { class: 'btn btn-blue wide', type: 'button', onclick: async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    status.textContent = 'Sending…';
    try { await api('/tutor/email', { token }); btn.textContent = 'Email sent'; status.textContent = `Sent to ${email}. If they don’t see it, have them check spam.`; }
    catch (x) { btn.disabled = false; status.textContent = x.message; }
  } }, 'Send the email'), status);
  const q = encodeURIComponent, body = q(inviteText(name, link, location.origin, home.me.name));
  const phone = matchMedia('(pointer: coarse)').matches; // phones have a mail app; computers often don't
  const write = h('a', { class: 'btn btn-blue center', target: '_blank', rel: 'noopener', href: phone
    ? `mailto:${q(email)}?subject=${q(subject)}&body=${body}`
    : `https://mail.google.com/mail/?view=cm&fs=1&to=${q(email)}&su=${q(subject)}&body=${body}` }, phone ? 'Write the email' : 'Write the email in Gmail');
  const box = h('input', { readonly: true, value: link, 'aria-label': 'Setup link', onfocus: (e) => e.target.select() });
  popup(`Setup link for ${name}`,
    h('p', {}, `Send this only to ${name}. They’ll use it to choose a password. It works once and expires in 7 days.`),
    h('form', { onsubmit: (e) => e.preventDefault() }, box, copy,
      home.canEmail ? send : write));
}

function tutorsPage() {
  if (!home.me.admin) return studentsPage();
  const list = home.tutors.filter((t) => t.active);
  const add = () => {
    const d = popup('Add a tutor', form('', 'Create account', async (f) => {
      const r = await api('/tutor', { name: f.name, email: f.email, admin: !!f.admin });
      d.close();
      await route();
      linkPopup(f.name, f.email, r.token);
    },
    field('Name', { name: 'name', maxlength: 80, autocomplete: 'off' }),
    field('Email', { name: 'email', type: 'email', autocomplete: 'off' }),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'admin' }), h('span', {}, 'Make this person an admin', h('br'), h('small', {}, 'Admins see every student and manage tutors.')))));
  };
  show(h('div', { class: 'top' }, h('h1', {}, 'Tutors'), h('button', { class: 'btn btn-red', onclick: add }, 'Add a tutor')),
    h('p', { class: 'muted' }, 'Only add volunteers who have passed their background check.'),
    h('ul', { class: 'rows' }, list.map((t) => {
      const n = home.students.filter((s) => s.active && s.tutor_id === t.id).length;
      return h('li', {}, h('div', { class: 'row' },
        h('div', {}, h('strong', {}, t.name), h('p', { class: 'muted' }, t.email)),
        h('div', { class: 'muted' }, h('p', {}, `${n} student${n === 1 ? '' : 's'}${t.admin ? ' · Admin' : ''}`), !t.ready && h('p', {}, 'Hasn’t set a password yet')),
        t.id !== home.me.id && h('div', { class: 'actions' },
          h('button', { class: 'text-btn', onclick: () => act(async () => linkPopup(t.name, t.email, (await api('/tutor/link', { id: t.id })).token)) }, t.ready ? 'Reset password' : 'New setup link'),
          h('button', { class: 'text-btn danger', onclick: () => {
            if (confirm(`Remove ${t.name}? They’ll be signed out, and their students will need a new tutor. Student progress is kept.`)) act(() => api('/tutor/remove', { id: t.id }));
          } }, 'Remove'))));
    })));
}

// ---------- Which page to show ----------
async function route() {
  const hash = location.hash;
  if (hash.startsWith('#setup=')) return setupPage(hash.slice(7));
  try {
    home = await api('/home');
    const here = hash.startsWith('#/tutors') ? 'tutors' : 'students';
    nav.replaceChildren(
      ...(home.me.admin ? [h('a', { href: '#/', 'aria-current': here === 'students' && 'page' }, 'Students'), h('a', { href: '#/tutors', 'aria-current': here === 'tutors' && 'page' }, 'Tutors')] : []),
      h('button', { class: 'text-btn', onclick: () => act(() => api('/logout', {})) }, 'Sign out'));
    const m = hash.match(/^#\/student\/(\d+)/);
    if (m) await studentPage(m[1]);
    else if (here === 'tutors') tutorsPage();
    else studentsPage();
  } catch (e) {
    if (e.status === 401) return loginPage();
    show(h('h1', {}, 'Something’s not right'), h('p', {}, e.message), h('a', { href: '#/' }, 'Back to students'));
  }
}
window.addEventListener('hashchange', () => { document.querySelectorAll('dialog').forEach((d) => d.close()); window.scrollTo(0, 0); route(); });
route();
