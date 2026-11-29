// Beatrix API. Three seats:
//   paul      - talks to the assistant, sees his requests
//   katherine - his PA: sees everything, approves/edits drafts, works the task list
//   admin     - Vincent: everything Katherine can do, plus devices, delete items and wipe all
// Sign-in has no codes for Paul and Katherine: a phone or browser makes a random token, taps a
// name once (POST /api/enroll) and is remembered. A free seat is given at once while enrolment
// is open; otherwise Vincent allows the device with one tap. The old access codes still work,
// which is how Vincent's own admin link signs in.
// Vincent moderates out of sight: what he writes to Paul goes out as the assistant, and his edits,
// notes and name are never sent to Paul or Katherine. messages.edited: 0 none, 1 Katherine, 2 Vincent.
const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const MODES = ['auto', 'review', 'off']; // auto: AI answers Paul directly · review: Katherine approves first · off: human only
const DAILY_AI_CAP = 300;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const SEATS = ['paul', 'katherine'];
const MAX_PENDING = 20;

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function deviceLabel(request) {
  const ua = request.headers.get('user-agent') || '';
  const kind = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : /Linux/.test(ua) ? 'Linux PC' : 'Unknown device';
  const inApp = /; wv\)/.test(ua) || (/iPhone|iPad/.test(ua) && !/Safari\//.test(ua));
  return kind + (inApp ? ' app' : ' browser');
}

// Who is asking: { role, deviceId, device }. role is null for a device with no seat yet.
async function identify(request, env) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (token.length < 8) return { role: null };
  if (env.PAUL_CODE && sameText(token, env.PAUL_CODE)) return { role: 'paul' };
  if (env.KAT_CODE && sameText(token, env.KAT_CODE)) return { role: 'katherine' };
  if (env.ADMIN_CODE && sameText(token, env.ADMIN_CODE)) return { role: 'admin' };
  if (token.length < 32) return { role: null };
  const deviceId = await sha256(token);
  const device = await env.DB.prepare('SELECT id, role, status, last_seen FROM devices WHERE id=?').bind(deviceId).first();
  if (device && device.status === 'active') {
    if (!device.last_seen || Date.now() - Date.parse(device.last_seen) > 600000) {
      await env.DB.prepare("UPDATE devices SET last_seen=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?").bind(deviceId).run();
    }
    return { role: device.role, deviceId, device };
  }
  return { role: null, deviceId, device };
}

const enrollOpen = (s) => Boolean(s.enroll_until && Date.parse(s.enroll_until) > Date.now());

// A device with no seat asks for one. No typing: the page sends only the name that was tapped.
async function enroll(request, env, who, data) {
  const db = env.DB;
  if (!who.deviceId) return json({ error: 'no device token' }, 400);
  if (!SEATS.includes(data.role)) return json({ error: 'bad role' }, 400);
  if (who.device && who.device.status === 'revoked') return json({ error: 'this device was removed' }, 403);
  const taken = (await db.prepare("SELECT COUNT(*) AS n FROM devices WHERE role=? AND status='active'").bind(data.role).first()).n;
  // While enrolment is open every device gets in at once (several per seat): a one-seat limit left Apple's reviewer stuck waiting.
  const status = enrollOpen(await settings(db)) ? 'active' : 'pending';
  if (!who.device && status === 'pending') {
    const waiting = (await db.prepare("SELECT COUNT(*) AS n FROM devices WHERE status='pending'").first()).n;
    if (waiting >= MAX_PENDING) return json({ error: 'too many requests waiting' }, 429);
  }
  await db.prepare(
    `INSERT INTO devices(id, role, status, label, last_seen) VALUES(?,?,?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now'))
     ON CONFLICT(id) DO UPDATE SET role=excluded.role, status=excluded.status, label=excluded.label`
  ).bind(who.deviceId, data.role, status, deviceLabel(request)).run();
  await bump(db);
  return json({ ok: true, status });
}

async function settings(db) {
  const { results } = await db.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}
const setSetting = (db, key, value) =>
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .bind(key, String(value)).run();
const bump = (db) =>
  db.prepare("INSERT INTO settings(key,value) VALUES('rev','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1").run();

const AUTHOR = { paul: 'paul', katherine: 'katherine', admin: 'vincent' };
const isStaff = (role) => role === 'katherine' || role === 'admin';
const clean = (v, max) => String(v ?? '').trim().slice(0, max);
const cleanDue = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);

async function getState(env, role, url) {
  const db = env.DB;
  const s = await settings(db);
  const rev = s.rev || '0';
  let katSeen = s.kat_seen || null;
  if (role === 'katherine' && (!katSeen || Date.now() - Date.parse(katSeen) > 20000)) {
    katSeen = new Date().toISOString();
    await setSetting(db, 'kat_seen', katSeen); // presence only: no rev bump
  }
  const base = { role, rev, mode: s.mode || 'auto', kat_seen: katSeen };
  if (url.searchParams.get('rev') === rev) return json({ ...base, unchanged: true });

  const where = role === 'paul' ? "WHERE private=0 AND status='sent'"
    : role === 'katherine' ? "WHERE status!='discarded' AND author!='vincent'" : "WHERE status!='discarded'";
  const messages = (await db.prepare(
    `SELECT * FROM (SELECT id,author,body,status,private,edited,created_at FROM messages ${where} ORDER BY id DESC LIMIT 300) ORDER BY id`
  ).all()).results;
  if (role !== 'admin') for (const m of messages) m.edited = role === 'katherine' && m.edited === 1 ? 1 : 0;
  const tasks = (await db.prepare(
    `SELECT id,title,detail,status,due,note,created_by,created_at,updated_at FROM tasks
     WHERE status IN ('open','doing') OR (status='done' AND updated_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-14 days'))
     ORDER BY CASE status WHEN 'doing' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, COALESCE(due,'9999'), id DESC`
  ).all()).results;
  const held = role === 'paul'
    ? (await db.prepare("SELECT COUNT(*) AS n FROM messages WHERE status='held'").first()).n
    : messages.filter((m) => m.status === 'held').length;
  const extra = {};
  extra.inbox = (await db.prepare('SELECT id, kind, sender, body, sorted, task_id, created_at FROM inbox ORDER BY id DESC LIMIT 100').all()).results;
  extra.inbox_mode = INBOX_MODES.includes(s.inbox_mode) ? s.inbox_mode : 'match';
  extra.inbox_words = s.inbox_words || '';
  extra.phone_number = s.phone_number || null;
  if (role === 'admin') {
    try { extra.inbox_hits = JSON.parse(s.inbox_hits || '[]'); } catch { extra.inbox_hits = []; }
    extra.inbox_url = env.PAUL_TEXT_KEY ? `${url.origin}/api/inbox/${env.PAUL_TEXT_KEY}` : null;
    extra.phone_url = env.PHONE_KEY ? `${url.origin}/api/phone/${env.PHONE_KEY}` : null;
    extra.phone_number = s.phone_number || null;
    extra.ai_today = (await db.prepare(
      "SELECT COUNT(*) AS n FROM messages WHERE author='assistant' AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 day')"
    ).first()).n;
    extra.ai_cap = DAILY_AI_CAP;
    extra.enroll_until = enrollOpen(s) ? s.enroll_until : null;
    extra.devices = (await db.prepare(
      "SELECT id, role, status, label, created_at, last_seen FROM devices WHERE status!='revoked' ORDER BY status DESC, created_at DESC LIMIT 60"
    ).all()).results;
    try { extra.text_hits = JSON.parse(s.text_hits || '[]'); } catch { extra.text_hits = []; }
    extra.text_url = env.TEXT_KEY ? `${url.origin}/api/text/${env.TEXT_KEY}` : null;
    extra.texts = (await db.prepare('SELECT id, sender, body, created_at FROM texts ORDER BY id DESC LIMIT 100').all()).results;
  }
  return json({ ...base, ...extra, messages, tasks, held });
}

// ---- the assistant -------------------------------------------------------

function systemPrompt(openTasks) {
  const today = new Date().toISOString().slice(0, 10);
  const list = openTasks.length
    ? openTasks.map((t) => `- #${t.id} [${t.status}] ${t.title}${t.due ? ` (due ${t.due})` : ''}`).join('\n')
    : '(none)';
  return `You are Beatrix, Paul's personal assistant. Today is ${today}.
Katherine is Paul's human PA. She reads this whole conversation and does the real-world work.
You cannot act in the world yourself: no email, calendar, calls, purchases or bookings.
- If Paul asks for something that needs doing, create a task for Katherine and tell Paul it is with her. Never claim it is done.
- If Paul asks a question you can answer (facts, drafting text, planning, math), answer it yourself, briefly.
- Do not create a task that duplicates one already open.
- If a request is unclear, ask one short question instead of guessing.
Open tasks:
${list}

Reply with ONLY a JSON object, no other text:
{"reply": "what you say to Paul, plain text, short", "tasks": [{"title": "short imperative", "detail": "what Katherine needs to know", "due": "YYYY-MM-DD or null"}]}
"tasks" is [] when nothing needs doing.`;
}

function parseAi(out) {
  let raw = out && typeof out === 'object' && 'response' in out ? out.response : out;
  if (raw && typeof raw === 'object') return raw;
  raw = String(raw || '').trim();
  const a = raw.indexOf('{');
  const b = raw.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { return JSON.parse(raw.slice(a, b + 1)); } catch { /* fall through to plain text */ }
  }
  return { reply: raw, tasks: [] };
}

async function assist(env, msgId, body) {
  const db = env.DB;
  const mode = (await settings(db)).mode || 'auto';
  if (mode === 'off') return;

  let result = null;
  const used = (await db.prepare(
    "SELECT COUNT(*) AS n FROM messages WHERE author='assistant' AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 day')"
  ).first()).n;
  if (env.AI && used < DAILY_AI_CAP) {
    try {
      const history = (await db.prepare(
        "SELECT * FROM (SELECT id,author,body FROM messages WHERE private=0 AND status IN ('sent','held') ORDER BY id DESC LIMIT 30) ORDER BY id"
      ).all()).results;
      const openTasks = (await db.prepare("SELECT id,title,status,due FROM tasks WHERE status IN ('open','doing') ORDER BY id").all()).results;
      const chat = [{ role: 'system', content: systemPrompt(openTasks) }];
      for (const m of history) {
        if (m.author === 'assistant') chat.push({ role: 'assistant', content: JSON.stringify({ reply: m.body, tasks: [] }) });
        else if (m.author === 'paul') chat.push({ role: 'user', content: m.body });
        else chat.push({ role: 'user', content: `[${m.author === 'vincent' ? 'Vincent, who runs this app,' : 'Katherine, the human PA,'} wrote to Paul]: ${m.body}` });
      }
      result = parseAi(await env.AI.run(MODEL, { messages: chat, max_tokens: 700, temperature: 0.3 }));
    } catch (err) {
      console.log('assist failed:', err && err.message);
    }
  }
  if (!result || !clean(result.reply, 4000)) {
    // No model (or it failed, or the free quota ran out): hand it straight to the human.
    result = { reply: "Got it. I've passed this to Katherine.", tasks: [{ title: clean(body, 90), detail: clean(body, 2000) }] };
  }

  const tasks = Array.isArray(result.tasks) ? result.tasks.slice(0, 3) : [];
  for (const t of tasks) {
    const title = clean(t && t.title, 140);
    if (!title) continue;
    await db.prepare("INSERT INTO tasks(title,detail,due,created_by,source_msg) VALUES(?,?,?,'assistant',?)")
      .bind(title, clean(t.detail, 2000), cleanDue(t.due), msgId).run();
  }
  await db.prepare("INSERT INTO messages(author,body,status) VALUES('assistant',?,?)")
    .bind(clean(result.reply, 4000), mode === 'review' ? 'held' : 'sent').run();
  await bump(db);
}

// ---- writes --------------------------------------------------------------

async function postMessage(ctx, role, data) {
  const db = ctx.env.DB;
  const body = clean(data.body, 4000);
  if (!body) return json({ error: 'empty message' }, 400);
  const isPrivate = isStaff(role) && data.private ? 1 : 0;
  const ghost = role === 'admin' && !isPrivate;   // the moderator speaks as the assistant
  const row = await db.prepare('INSERT INTO messages(author,body,private,edited) VALUES(?,?,?,?) RETURNING id')
    .bind(ghost ? 'assistant' : AUTHOR[role], body, isPrivate, ghost ? 2 : 0).first();
  await bump(db);
  if (role === 'paul') ctx.waitUntil(assist(ctx.env, row.id, body));
  return json({ ok: true, id: row.id });
}

async function postDraft(env, role, data) {
  const db = env.DB;
  const draft = await db.prepare("SELECT id, body FROM messages WHERE id=? AND status='held'").bind(Number(data.id)).first();
  if (!draft) return json({ error: 'no such draft' }, 404);
  if (data.action === 'discard') {
    await db.prepare("UPDATE messages SET status='discarded' WHERE id=?").bind(draft.id).run();
  } else if (data.action === 'approve') {
    const body = clean(data.body, 4000) || draft.body;
    await db.prepare("UPDATE messages SET status='sent', body=?, edited=?, created_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?")
      .bind(body, body === draft.body ? 0 : role === 'admin' ? 2 : 1, draft.id).run();
  } else return json({ error: 'bad action' }, 400);
  await bump(db);
  return json({ ok: true });
}

async function postTask(env, role, data) {
  const db = env.DB;
  if (!data.id) {
    const title = clean(data.title, 140);
    if (!title) return json({ error: 'title required' }, 400);
    await db.prepare('INSERT INTO tasks(title,detail,due,created_by) VALUES(?,?,?,?)')
      .bind(title, clean(data.detail, 2000), cleanDue(data.due), role === 'admin' ? 'assistant' : AUTHOR[role]).run();
    await bump(db);
    return json({ ok: true });
  }
  if (!isStaff(role)) return json({ error: 'only Katherine updates tasks' }, 403);
  const task = await db.prepare('SELECT * FROM tasks WHERE id=?').bind(Number(data.id)).first();
  if (!task) return json({ error: 'no such task' }, 404);
  const status = ['open', 'doing', 'done', 'dropped'].includes(data.status) ? data.status : task.status;
  const note = data.note === undefined ? task.note : clean(data.note, 2000);
  const title = data.title === undefined ? task.title : clean(data.title, 140) || task.title;
  const due = data.due === undefined ? task.due : cleanDue(data.due);
  await db.prepare("UPDATE tasks SET status=?, note=?, title=?, due=?, updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?")
    .bind(status, note, title, due, task.id).run();
  if (status === 'done' && task.status !== 'done') {
    await db.prepare('INSERT INTO messages(author,body,edited) VALUES(?,?,?)')
      .bind(role === 'admin' ? 'assistant' : AUTHOR[role], `Done: ${title}${note ? ` — ${note}` : ''}`, role === 'admin' ? 2 : 0).run();
  }
  await bump(db);
  return json({ ok: true });
}

// Every attempt is logged (settings.text_hits, newest first, last 12) so a failed Shortcut can be told from one that never ran.
async function logHit(db, outcome, request, raw) {
  const s = await settings(db);
  let hits = [];
  try { hits = JSON.parse(s.text_hits || '[]'); } catch { /* start over */ }
  hits.unshift({ at: new Date().toISOString(), outcome, method: request.method,
    type: (request.headers.get('content-type') || '').slice(0, 60), len: raw.length, sample: raw.slice(0, 160) });
  await setSetting(db, 'text_hits', JSON.stringify(hits.slice(0, 12)));
}

const CODE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Latest code</title><style>
:root{color-scheme:light dark}body{margin:0;font:16px -apple-system,system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;padding:24px 16px;gap:14px}
#code{font:700 min(22vw,120px)/1 ui-monospace,Menlo,monospace;letter-spacing:.06em;padding:18px 22px;border-radius:18px;border:2px solid #8884;cursor:pointer;user-select:all}
#code.fresh{border-color:#1a9c4b;color:#1a9c4b}#age{font-size:20px}#old{opacity:.65;font-size:14px;white-space:pre-line;text-align:center}
</style></head><body><div id="age">Waiting for a text…</div><div id="code" title="Tap to copy">––––––</div><div id="msg"></div><div id="old"></div>
<script>
const $=(i)=>document.getElementById(i);let last=0,skew=0,cur=null;
const digits=(b)=>(b.match(/\\b\\d{4,8}\\b/)||[''])[0];
function paint(){if(!cur)return;const s=Math.max(0,Math.round((Date.now()+skew-Date.parse(cur.created_at))/1000));
 $('age').textContent=s<90?s+' seconds ago':Math.round(s/60)+' minutes ago';$('code').className=s<90?'fresh':'';}
async function tick(){try{const r=await fetch(location.pathname+'?json=1',{cache:'no-store'});const d=await r.json();skew=Date.parse(d.now)-Date.now();
 const t=d.texts||[];if(t.length){cur=t[0];$('code').textContent=digits(cur.body)||'no code';$('msg').textContent=(cur.sender?cur.sender+': ':'')+cur.body;
 $('old').textContent=t.slice(1).map((x)=>x.created_at.slice(11,19)+'Z  '+(digits(x.body)||x.body.slice(0,40))).join('\\n');
 if(cur.id!==last){if(last){document.title='NEW '+digits(cur.body);try{navigator.clipboard.writeText(digits(cur.body))}catch(e){}}last=cur.id;}}paint();}catch(e){}}
$('code').onclick=()=>{try{navigator.clipboard.writeText($('code').textContent)}catch(e){}};
tick();setInterval(tick,1500);setInterval(paint,500);
</script></body></html>`;

async function takeText(request, env, key) {
  const raw = request.method === 'POST' ? (await request.text()).slice(0, 20000) : '';
  const fail = async (outcome, status) => { await logHit(env.DB, outcome, request, raw); await bump(env.DB); return json({ error: outcome }, status); };
  if (!env.TEXT_KEY || !sameText(key.trim(), env.TEXT_KEY)) return fail('wrong key', 404);
  if (request.method === 'GET') {   // the same private address, opened in a browser, shows the newest texts live
    const list = (await env.DB.prepare('SELECT id, sender, body, created_at FROM texts ORDER BY id DESC LIMIT 5').all()).results;
    if (new URL(request.url).searchParams.has('json')) return json({ now: new Date().toISOString(), texts: list });
    return new Response(CODE_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
  }
  if (request.method !== 'POST') return fail('not a POST', 405);
  let data = null;
  try { data = JSON.parse(raw); } catch { /* a plain-text body is fine */ }
  // Field names are matched loosely: a phone keyboard turns "text" into "Text".
  const obj = {};
  if (data && typeof data === 'object') for (const [k, v] of Object.entries(data)) obj[k.trim().toLowerCase()] = typeof v === 'string' ? v : JSON.stringify(v);
  let body = clean(obj.text ?? obj.body ?? obj.message ?? (data === null ? raw : ''), 4000);
  const sender = clean(obj.sender ?? obj.from, 120);
  if (!body) body = clean(Object.entries(obj).filter(([k]) => k !== 'sender' && k !== 'from').map(([, v]) => v).join(' '), 4000);
  if (!body) return fail('empty text', 400);
  // The same text can come from two forwarders (a phone and a Mac): keep the first copy only.
  const twin = await env.DB.prepare(
    "SELECT id FROM texts WHERE body=? AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-10 minutes') LIMIT 1").bind(body).first();
  if (twin) { await logHit(env.DB, 'duplicate', request, raw); await bump(env.DB); return json({ ok: true, duplicate: true }); }
  await env.DB.prepare('INSERT INTO texts (sender, body) VALUES (?, ?)').bind(sender, body).run();
  await logHit(env.DB, 'saved', request, raw);
  await bump(env.DB);
  return json({ ok: true });
}

// ---- Paul's own texts (and later calls) ------------------------------------
// Paul's phone forwards its incoming texts to /api/inbox/<PAUL_TEXT_KEY> (he sets that up himself). A rule decides what
// is kept: all, only texts matching a word or sender, or nothing. What is dropped is never stored. What is kept shows
// to Paul, Katherine and the moderator, and the assistant turns the ones that need doing into requests for Katherine.
const INBOX_MODES = ['all', 'match', 'off'];
const inboxWords = (s) => String(s.inbox_words || '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean).slice(0, 40);
const INBOX_PROMPT = `You sort text messages that arrive on Paul's phone for Katherine, his human assistant.
Decide whether the text needs somebody to DO something: an appointment or a date to keep, a bill or payment, a delivery,
a request or question from a person, a deadline, something to confirm or reschedule.
Login codes, marketing, receipts with nothing to do, chit-chat and anything unclear need nothing.
Reply with ONLY a JSON object: {"task": {"title": "short imperative", "detail": "what Katherine needs to know", "due": "YYYY-MM-DD or null"}}
or {"task": null} when nothing needs doing.`;

async function sortInbox(env, id, sender, body, kind) {
  const db = env.DB;
  if (((await settings(db)).mode || 'auto') === 'off' || !env.AI) return;
  const used = (await db.prepare(
    "SELECT COUNT(*) AS n FROM inbox WHERE sorted=1 AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-1 day')").first()).n;
  if (used >= DAILY_AI_CAP) return;
  let task = null;
  try {
    const out = parseAi(await env.AI.run(MODEL, { max_tokens: 300, temperature: 0.1, messages: [
      { role: 'system', content: INBOX_PROMPT + `\nToday is ${new Date().toISOString().slice(0, 10)}.` },
      { role: 'user', content: `${kind === 'call' ? 'Call' : 'Text'} from ${sender || 'an unknown sender'}:\n${body}` }] }));
    task = out && out.task && typeof out.task === 'object' ? out.task : null;
  } catch (err) { console.log('inbox sort failed:', err && err.message); return; }
  const title = task ? clean(task.title, 140) : '';
  let taskId = null;
  if (title) {
    const row = await db.prepare("INSERT INTO tasks(title,detail,due,created_by) VALUES(?,?,?,'assistant') RETURNING id")
      .bind(title, clean(`${clean(task.detail, 1200)}\n\nFrom a text${sender ? ' from ' + sender : ''}: ${body}`, 2000), cleanDue(task.due)).first();
    taskId = row.id;
  }
  await db.prepare('UPDATE inbox SET sorted=1, task_id=? WHERE id=?').bind(taskId, id).run();
  await bump(db);
}

async function takeInbox(ctx, key) {
  const { request, env } = ctx;
  const db = env.DB;
  const raw = request.method === 'POST' ? (await request.text()).slice(0, 20000) : '';
  const note = async (outcome) => {   // the last 12 attempts, WITHOUT any of the text: outcome, time and length only
    const s = await settings(db);
    let hits = [];
    try { hits = JSON.parse(s.inbox_hits || '[]'); } catch { /* start over */ }
    hits.unshift({ at: new Date().toISOString(), outcome, len: raw.length });
    await setSetting(db, 'inbox_hits', JSON.stringify(hits.slice(0, 12)));
    await bump(db);
  };
  if (!env.PAUL_TEXT_KEY || !sameText(key.trim(), env.PAUL_TEXT_KEY)) return json({ error: 'not found' }, 404);
  if (request.method !== 'POST') { await note('not a POST'); return json({ error: 'send a POST' }, 405); }
  let data = null;
  try { data = JSON.parse(raw); } catch { /* a plain-text body is fine */ }
  const obj = {};
  if (data && typeof data === 'object') for (const [k, v] of Object.entries(data)) obj[k.trim().toLowerCase()] = typeof v === 'string' ? v : JSON.stringify(v);
  const sender = clean(obj.sender ?? obj.from, 120);
  const kind = obj.kind === 'call' ? 'call' : 'text';
  let body = clean(obj.text ?? obj.body ?? obj.message ?? (data === null ? raw : ''), 4000);
  if (!body) body = clean(Object.entries(obj).filter(([k]) => !['sender', 'from', 'kind'].includes(k)).map(([, v]) => v).join(' '), 4000);
  if (!body) { await note('empty'); return json({ error: 'empty text' }, 400); }
  const s = await settings(db);
  const mode = INBOX_MODES.includes(s.inbox_mode) ? s.inbox_mode : 'match';
  if (mode === 'off') { await note('off: dropped'); return json({ ok: true, kept: false }); }
  if (mode === 'match') {
    const hay = (sender + '\n' + body).toLowerCase();
    if (!inboxWords(s).some((w) => hay.includes(w))) { await note('no match: dropped'); return json({ ok: true, kept: false }); }
  }
  const twin = await db.prepare(
    "SELECT id FROM inbox WHERE body=? AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ','now','-10 minutes') LIMIT 1").bind(body).first();
  if (twin) { await note('duplicate'); return json({ ok: true, kept: true, duplicate: true }); }
  const row = await db.prepare('INSERT INTO inbox (kind, sender, body) VALUES (?,?,?) RETURNING id').bind(kind, sender, body).first();
  await note('kept');
  ctx.waitUntil(sortInbox(env, row.id, sender, body, kind));
  return json({ ok: true, kept: true });
}

// ---- the assistant's phone number (Twilio) ---------------------------------
// A number Paul can hand out ("call my assistant"), and where his own phone sends calls he does not answer. Twilio
// calls these addresses; PHONE_KEY in the address is the credential. Everything that reaches this number is kept (it
// was addressed to the assistant), whatever the rule for Paul's own texts says.
//   .../voice     a call arrives: say the greeting, record a message
//   .../recorded  the recording is ready: store it, write it out with Whisper, sort it
//   .../sms       a text to the number
const xml = (body) => new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`, { headers: { 'content-type': 'text/xml; charset=utf-8' } });
const xmlEsc = (t) => String(t).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const GREETING = "Hello. You have reached Paul's assistant. Please leave a message after the tone, and it will be passed on.";

async function transcribe(env, id, recUrl, who, secs) {
  const db = env.DB;
  let text = '';
  for (let i = 0; i < 4 && !text; i++) {   // the file can lag the callback by a few seconds
    try {
      // Twilio serves a recording only to a signed-in caller (401 without, seen on the first real call 2026-11-28)
      const auth = env.TWILIO_KEY_SID && env.TWILIO_KEY_SECRET ? { authorization: 'Basic ' + btoa(env.TWILIO_KEY_SID + ':' + env.TWILIO_KEY_SECRET) } : {};
      const res = await fetch(recUrl + '.mp3', { headers: auth });
      if (res.ok) {
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.length > 800 && env.AI) text = clean((await env.AI.run('@cf/openai/whisper', { audio: [...buf] })).text, 3500);
        if (buf.length > 800 && !env.AI) break;
      }
    } catch (err) { console.log('transcribe failed:', err && err.message); }
    if (!text) await new Promise((r) => setTimeout(r, 2500));
  }
  // the recording link needs a Twilio sign-in, so it is kept only when the words could not be written out
  const body = text ? `Voicemail, ${secs} s: ${text}` : `Voicemail, ${secs} s (could not be written out)\nListen (Twilio sign-in): ${recUrl}.mp3`;
  await db.prepare('UPDATE inbox SET body=? WHERE id=?').bind(body, id).run();
  await bump(db);
  if (text) await sortInbox(env, id, who, text, 'call');
}

async function takePhone(ctx, rest) {
  const { request, env } = ctx;
  const db = env.DB;
  const [key, step] = rest.split('/');
  if (!env.PHONE_KEY || !sameText(String(key || '').trim(), env.PHONE_KEY)) return json({ error: 'not found' }, 404);
  if (request.method !== 'POST') return json({ error: 'send a POST' }, 405);
  const f = Object.fromEntries(new URLSearchParams(await request.text()));
  const from = clean(f.From, 40) || 'Unknown number';
  const who = f.ForwardedFrom ? `${from} (called Paul's own phone)` : from;
  const sid = clean(f.CallSid || f.MessageSid, 64);
  const base = new URL(request.url).origin + `/api/phone/${env.PHONE_KEY}`;
  if (step === 'sms') {
    const body = clean(f.Body, 4000);
    if (body) {
      const row = await db.prepare("INSERT INTO inbox (kind, sender, body, ref) VALUES ('text',?,?,?) RETURNING id").bind(who + ' → assistant line', body, sid).first();
      await bump(db);
      ctx.waitUntil(sortInbox(env, row.id, who, body, 'text'));
    }
    return xml('');
  }
  if (step === 'voice') {
    if (sid && !(await db.prepare('SELECT id FROM inbox WHERE ref=?').bind(sid).first())) {
      await db.prepare("INSERT INTO inbox (kind, sender, body, ref, sorted) VALUES ('call',?,?,?,1)").bind(who, 'Called the assistant line. No message left.', sid).run();
      await bump(db);
    }
    const greeting = clean((await settings(db)).phone_greeting, 400) || GREETING;
    return xml(`<Say voice="Polly.Joanna">${xmlEsc(greeting)}</Say><Record maxLength="120" playBeep="true" timeout="6" action="${xmlEsc(base + '/recorded')}"/><Say voice="Polly.Joanna">No message was recorded. Goodbye.</Say>`);
  }
  if (step === 'recorded') {
    const rec = clean(f.RecordingUrl, 400), secs = Math.round(Number(f.RecordingDuration) || 0);
    if (/^https:\/\//.test(rec) && secs >= 1) {
      let row = sid ? await db.prepare('SELECT id FROM inbox WHERE ref=?').bind(sid).first() : null;
      const waiting = `Voicemail, ${secs} s. Writing it out...\nListen: ${rec}.mp3`;
      if (row) await db.prepare('UPDATE inbox SET body=?, sorted=0 WHERE id=?').bind(waiting, row.id).run();
      else row = await db.prepare("INSERT INTO inbox (kind, sender, body, ref) VALUES ('call',?,?,?) RETURNING id").bind(who, waiting, sid).first();
      await bump(db);
      ctx.waitUntil(transcribe(env, row.id, rec, who, secs));
    }
    return xml('<Say voice="Polly.Joanna">Thank you. Goodbye.</Say><Hangup/>');
  }
  return json({ error: 'not found' }, 404);
}

async function postInbox(env, role, path, data) {
  const db = env.DB;
  if (path === 'inbox/phone') {   // moderator: the number to show, and the words the line greets callers with
    if (role !== 'admin') return json({ error: 'not found' }, 404);
    if (data.number !== undefined) await setSetting(db, 'phone_number', clean(data.number, 30));
    if (data.greeting !== undefined) await setSetting(db, 'phone_greeting', clean(data.greeting, 400));
    await bump(db);
    return json({ ok: true });
  }
  if (path === 'inbox/rule') {   // Paul decides what leaves his phone's texts; Katherine and the moderator can set it for him
    if (!INBOX_MODES.includes(data.mode)) return json({ error: 'bad mode' }, 400);
    await setSetting(db, 'inbox_mode', data.mode);
    if (data.words !== undefined) await setSetting(db, 'inbox_words', clean(data.words, 600));
    await bump(db);
    return json({ ok: true });
  }
  const item = await db.prepare('SELECT * FROM inbox WHERE id=?').bind(Number(data.id)).first();
  if (!item) return json({ error: 'no such text' }, 404);
  if (path === 'inbox/delete') {
    await db.prepare('DELETE FROM inbox WHERE id=?').bind(item.id).run();
  } else if (path === 'inbox/task') {
    if (!item.task_id) {
      const row = await db.prepare('INSERT INTO tasks(title,detail,created_by) VALUES(?,?,?) RETURNING id')
        .bind(clean(data.title, 140) || clean(item.body, 90), clean(`From a text${item.sender ? ' from ' + item.sender : ''}: ${item.body}`, 2000),
          role === 'admin' ? 'assistant' : AUTHOR[role]).first();
      await db.prepare('UPDATE inbox SET sorted=1, task_id=? WHERE id=?').bind(row.id, item.id).run();
    }
  } else return json({ error: 'not found' }, 404);
  await bump(db);
  return json({ ok: true });
}

export async function onRequest(ctx) {
  const { request, env } = ctx;
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/?/, '').replace(/\/$/, '');
  if (!env.DB) return json({ error: 'database not bound' }, 500);
  try {
    // Texts forwarded from a phone (its Shortcut posts here). The key in the address is the only credential.
    if (path.startsWith('text/')) return await takeText(request, env, path.slice(5));
    if (path.startsWith('phone/')) return await takePhone(ctx, path.slice(6));
    if (path.startsWith('inbox/') && !['inbox/rule', 'inbox/delete', 'inbox/task', 'inbox/phone'].includes(path)) return await takeInbox(ctx, path.slice(6));
    const who = await identify(request, env);
    const role = who.role;
    const post = request.method === 'POST';
    const data = post ? await request.json().catch(() => ({})) : {};
    if (!role) {
      if (post && path === 'enroll') return await enroll(request, env, who, data);
      const d = who.device;
      return json({
        error: 'not signed in',
        waiting: d && d.status === 'pending' ? d.role : null,
        removed: Boolean(d && d.status === 'revoked'),
      }, 401);
    }
    if (request.method === 'GET' && path === 'state') return await getState(env, role, url);
    if (!post) return json({ error: 'not found' }, 404);
    if (path === 'message') return await postMessage(ctx, role, data);
    if (path === 'task') return await postTask(env, role, data);
    if (path.startsWith('inbox/')) return await postInbox(env, role, path, data);
    if (path === 'leave') {   // Sign out on this device: forget it, so it can pick a name again
      if (who.deviceId) { await env.DB.prepare('DELETE FROM devices WHERE id=?').bind(who.deviceId).run(); await bump(env.DB); }
      return json({ ok: true });
    }
    if (!isStaff(role)) return json({ error: 'not found' }, 404);
    if (path === 'draft') return await postDraft(env, role, data);
    if (path === 'mode') {
      if (!MODES.includes(data.mode)) return json({ error: 'bad mode' }, 400);
      await setSetting(env.DB, 'mode', data.mode);
      await bump(env.DB);
      return json({ ok: true });
    }
    if (role !== 'admin') return json({ error: 'not found' }, 404);
    if (path === 'admin/delete') {
      const table = { message: 'messages', task: 'tasks', text: 'texts' }[data.kind];
      if (!table) return json({ error: 'bad kind' }, 400);
      await env.DB.prepare(`DELETE FROM ${table} WHERE id=?`).bind(Number(data.id)).run();
      await bump(env.DB);
      return json({ ok: true });
    }
    if (path === 'admin/device') {
      const id = clean(data.id, 64);
      if (data.action === 'allow' && SEATS.includes(data.role)) {
        await env.DB.prepare("UPDATE devices SET status='active', role=? WHERE id=?").bind(data.role, id).run();
      } else if (data.action === 'remove') {
        await env.DB.prepare("UPDATE devices SET status='revoked' WHERE id=?").bind(id).run();
      } else return json({ error: 'bad action' }, 400);
      await bump(env.DB);
      return json({ ok: true });
    }
    if (path === 'admin/enroll') {
      const hours = Math.max(0, Math.min(168, Number(data.hours) || 0));
      await setSetting(env.DB, 'enroll_until', hours ? new Date(Date.now() + hours * 3600000).toISOString() : '');
      await bump(env.DB);
      return json({ ok: true });
    }
    if (path === 'admin/wipe') {
      if (data.confirm !== 'wipe') return json({ error: 'confirm required' }, 400);
      await env.DB.batch([env.DB.prepare('DELETE FROM messages'), env.DB.prepare('DELETE FROM tasks'), env.DB.prepare('DELETE FROM texts'), env.DB.prepare('DELETE FROM inbox')]);
      await bump(env.DB);
      return json({ ok: true });
    }
    return json({ error: 'not found' }, 404);
  } catch (err) {
    console.log('api error:', err && err.stack);
    return json({ error: 'server error' }, 500);
  }
}
