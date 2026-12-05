require('dotenv').config();
const express = require('express'), helmet = require('helmet'), rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken'), Database = require('better-sqlite3');
const { Connection, Keypair, PublicKey } = require('@solana/web3.js');
const { getOrCreateAssociatedTokenAccount, transfer, getMint } = require('@solana/spl-token');

const { JWT_SECRET, MINT_ADDRESS, TREASURY_SECRET } = process.env;
if (!JWT_SECRET || JWT_SECRET.length < 32) throw new Error('Set JWT_SECRET (32+ chars) in .env');

// ---- Config (amounts are integers in micro-APEX: 1 APEX = 1,000,000) ----
const U = 1e6, CYCLE_MS = 24 * 3600e3, CYCLE_REWARD = 6 * U, TASK_REWARD = 0.5 * U;
const MIN_WITHDRAW = 1 * U;

const db = new Database('apex.db');
db.pragma('journal_mode = WAL'); db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE,
  email TEXT UNIQUE NOT NULL COLLATE NOCASE, hash TEXT NOT NULL, display_name TEXT, wallet TEXT,
  balance INTEGER NOT NULL DEFAULT 0 CHECK(balance >= 0), mine_start INTEGER, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL, tag TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS ledger(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, kind TEXT NOT NULL,
  amount INTEGER NOT NULL, note TEXT, status TEXT DEFAULT 'ok', ts INTEGER NOT NULL);`);

const conn = new Connection(process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com', 'confirmed');
const mint = new PublicKey(MINT_ADDRESS);
const treasury = TREASURY_SECRET ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(TREASURY_SECRET))) : null;

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"],
  styleSrc: ["'self'", 'https://fonts.googleapis.com'], fontSrc: ['https://fonts.gstatic.com'], imgSrc: ["'self'", 'data:'] } } }));
app.use(express.json({ limit: '10kb' }));
app.use(express.static('public'));
app.use('/api/auth', rateLimit({ windowMs: 15 * 60e3, limit: 30 }));
app.use('/api', rateLimit({ windowMs: 60e3, limit: 120 }));

// ---- Auth helpers: JWT in httpOnly SameSite=Strict cookie (CSRF-safe with JSON-only API) ----
const cookie = (req, n) => (req.headers.cookie || '').split(';').map(s => s.trim().split('=')).find(p => p[0] === n)?.[1];
const setSession = (res, id) => res.cookie('sid', jwt.sign({ id }, JWT_SECRET, { expiresIn: '7d' }),
  { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 864e5 });
const auth = (req, res, next) => {
  try { req.uid = jwt.verify(cookie(req, 'sid'), JWT_SECRET).id; next(); }
  catch { res.status(401).json({ error: 'Please log in.' }); }
};
const json = (req, res, next) => req.is('application/json') || req.method === 'GET' ? next() : res.status(415).json({ error: 'JSON only' });
app.use('/api', json);
const bad = (res, m, c = 400) => res.status(c).json({ error: m });
const str = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const now = () => Date.now();
const log = (uid, kind, amount, note, status = 'ok') =>
  db.prepare('INSERT INTO ledger(user_id,kind,amount,note,status,ts) VALUES(?,?,?,?,?,?)').run(uid, kind, amount, note, status, now());

const view = u => {
  const active = u.mine_start && now() < u.mine_start + CYCLE_MS;
  const ready = u.mine_start && !active;
  const elapsed = u.mine_start ? Math.min(now() - u.mine_start, CYCLE_MS) : 0;
  return { username: u.username, email: u.email, displayName: u.display_name || u.username, wallet: u.wallet,
    balance: u.balance / U, mining: { active: !!active, claimable: !!ready, endsAt: active ? u.mine_start + CYCLE_MS : null,
    accrued: u.mine_start ? Math.floor(CYCLE_REWARD * elapsed / CYCLE_MS) / U : 0, reward: CYCLE_REWARD / U }, mint: MINT_ADDRESS };
};
const getUser = id => db.prepare('SELECT * FROM users WHERE id=?').get(id);

// ---- Auth ----
app.post('/api/auth/signup', (req, res) => {
  const username = str(req.body.username, 20), email = str(req.body.email, 100), pw = req.body.password;
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) return bad(res, 'Username: 3–20 letters, numbers or underscores.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad(res, 'Enter a valid email.');
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 72) return bad(res, 'Password must be 8–72 characters.');
  try {
    const r = db.prepare('INSERT INTO users(username,email,hash,created) VALUES(?,?,?,?)')
      .run(username, email, bcrypt.hashSync(pw, 12), now());
    setSession(res, r.lastInsertRowid); res.json({ ok: true });
  } catch { bad(res, 'Username or email is already taken.', 409); }
});
app.post('/api/auth/login', (req, res) => {
  const id = str(req.body.id, 100), u = db.prepare('SELECT * FROM users WHERE username=? OR email=?').get(id, id);
  const ok = bcrypt.compareSync(String(req.body.password || ''), u ? u.hash : '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali');
  if (!u || !ok) return bad(res, 'Wrong username/email or password.', 401);
  setSession(res, u.id); res.json({ ok: true });
});
app.post('/api/auth/logout', (req, res) => { res.clearCookie('sid'); res.json({ ok: true }); });

// ---- Profile ----
app.get('/api/me', auth, (req, res) => {
  const u = getUser(req.uid); if (!u) return bad(res, 'Session expired.', 401);
  res.json({ ...view(u),
    tasks: db.prepare('SELECT id,title,tag,done FROM tasks WHERE user_id=? ORDER BY id DESC LIMIT 100').all(u.id),
    history: db.prepare('SELECT kind,amount,note,status,ts FROM ledger WHERE user_id=? ORDER BY id DESC LIMIT 30').all(u.id)
      .map(h => ({ ...h, amount: h.amount / U })) });
});
app.patch('/api/profile', auth, (req, res) => {
  const name = str(req.body.displayName, 30); let w = str(req.body.wallet, 60) || null;
  if (w) { try { w = new PublicKey(w).toBase58(); } catch { return bad(res, 'That is not a valid Solana address.'); } }
  db.prepare('UPDATE users SET display_name=?, wallet=? WHERE id=?').run(name || null, w, req.uid); res.json({ ok: true });
});

// ---- Mining (server-authoritative 24h cycle) ----
app.post('/api/mine/start', auth, (req, res) => {
  const u = getUser(req.uid);
  if (u.mine_start && now() < u.mine_start + CYCLE_MS) return bad(res, 'A cycle is already running.', 409);
  if (u.mine_start) return bad(res, 'Claim your last cycle first.', 409);
  db.prepare('UPDATE users SET mine_start=? WHERE id=?').run(now(), u.id); res.json({ ok: true });
});
app.post("/api/mine/claim", auth, (req, res) => {
  const r = db.transaction(() => {
    const u = getUser(req.uid);
    if (!u.mine_start || now() < u.mine_start + CYCLE_MS) return false;
    db.prepare('UPDATE users SET balance=balance+?, mine_start=NULL WHERE id=?').run(CYCLE_REWARD, u.id);
    log(u.id, 'mining', CYCLE_REWARD, '24h cycle'); return true;
  })();
  r ? res.json({ ok: true }) : bad(res, 'Cycle is not finished yet.', 409);
});

// ---- Tasks & tags ----
app.post('/api/tasks', auth, (req, res) => {
  const title = str(req.body.title, 80), tag = str(req.body.tag, 15).toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'general';
  if (!title) return bad(res, 'Give the task a title.');
  if (db.prepare('SELECT COUNT(*) c FROM tasks WHERE user_id=?').get(req.uid).c >= 100) return bad(res, 'Task limit reached.');
  db.prepare('INSERT INTO tasks(user_id,title,tag) VALUES(?,?,?)').run(req.uid, title, tag); res.json({ ok: true });
});
app.post('/api/tasks/:id/done', auth, (req, res) => {
  const ok = db.transaction(() => {
    const r = db.prepare('UPDATE tasks SET done=1 WHERE id=? AND user_id=? AND done=0').run(req.params.id, req.uid);
    if (!r.changes) return false;
    db.prepare('UPDATE users SET balance=balance+? WHERE id=?').run(TASK_REWARD, req.uid);
    log(req.uid, 'task', TASK_REWARD, 'Task completed'); return true;
  })();
  ok ? res.json({ ok: true }) : bad(res, 'Task not found or already done.', 404);
});
app.delete('/api/tasks/:id', auth, (req, res) => {
  db.prepare('DELETE FROM tasks WHERE id=? AND user_id=?').run(req.params.id, req.uid); res.json({ ok: true });
});

// ---- Transfers ----
const parseAmt = v => { const n = Math.round(Number(v) * U); return Number.isFinite(n) && n > 0 && n <= 1e12 ? n : 0; };

// Internal send: instant, between APEX users (the "receive" side shows in the receiver's history).
app.post('/api/transfer', auth, (req, res) => {
  const amt = parseAmt(req.body.amount), to = str(req.body.to, 20);
  const r = db.transaction(() => {
    const t = db.prepare('SELECT id,username FROM users WHERE username=?').get(to);
    if (!t) return 'Recipient not found.'; if (t.id === req.uid) return 'You cannot send to yourself.';
    if (!amt) return 'Enter a valid amount.';
    const d = db.prepare('UPDATE users SET balance=balance-? WHERE id=? AND balance>=?').run(amt, req.uid, amt);
    if (!d.changes) return 'Insufficient balance.';
    db.prepare('UPDATE users SET balance=balance+? WHERE id=?').run(amt, t.id);
    log(req.uid, 'sent', -amt, `to @${t.username}`); log(t.id, 'received', amt, `from @${getUser(req.uid).username}`); return null;
  })();
  r ? bad(res, r) : res.json({ ok: true });
});

// On-chain withdrawal: pays SPL tokens (your mint) from the treasury to the user's Solana wallet.
const busy = new Set();
app.post('/api/withdraw', auth, async (req, res) => {
  if (!treasury) return bad(res, 'Withdrawals are not enabled on this server.', 503);
  const amt = parseAmt(req.body.amount), u = getUser(req.uid);
  if (!u.wallet) return bad(res, 'Add your Solana wallet in Profile first.');
  if (amt < MIN_WITHDRAW) return bad(res, `Minimum withdrawal is ${MIN_WITHDRAW / U} APEX.`);
  if (busy.has(u.id)) return bad(res, 'A withdrawal is already in progress.', 429);
  const d = db.prepare('UPDATE users SET balance=balance-? WHERE id=? AND balance>=?').run(amt, u.id, amt);
  if (!d.changes) return bad(res, 'Insufficient balance.');
  busy.add(u.id);
  const entry = log(u.id, 'withdraw', -amt, u.wallet, 'pending').lastInsertRowid;
  try {
    const { decimals } = await getMint(conn, mint);
    const raw = BigInt(amt) * 10n ** BigInt(decimals) / 1000000n;
    const src = await getOrCreateAssociatedTokenAccount(conn, treasury, mint, treasury.publicKey);
    const dst = await getOrCreateAssociatedTokenAccount(conn, treasury, mint, new PublicKey(u.wallet));
    const sig = await transfer(conn, treasury, src.address, dst.address, treasury, raw);
    db.prepare("UPDATE ledger SET status='ok', note=? WHERE id=?").run('tx ' + sig, entry);
    res.json({ ok: true, signature: sig });
  } catch (e) {
    console.error('withdraw failed', e.message);
    db.transaction(() => { // refund on failure
      db.prepare('UPDATE users SET balance=balance+? WHERE id=?').run(amt, u.id);
      db.prepare("UPDATE ledger SET status='failed' WHERE id=?").run(entry);
    })();
    bad(res, 'Transfer failed and your balance was restored. Try again later.', 502);
  } finally { busy.delete(u.id); }
});

app.use((e, req, res, next) => { console.error(e); bad(res, 'Server error.', 500); });
app.listen(process.env.PORT || 3000, () => console.log('APEX running'));
