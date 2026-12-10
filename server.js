// 靠北KauBei (@www539833) 匿名投稿公開站 — 後端 v2
// 免登入版：沒有 IG 登入、沒有 Meta 開發者 App、沒有 OAuth。
// 任何人打開連結就能直接投稿，限流靠裝置 ID + IP 雜湊。
// 流程：投稿（待審核）→ 管理員用 ADMIN_TOKEN 登入審核 → 通過才公開編號
// 隱私：原始 IP 絕不存入資料庫，只存 SHA-256(IP + 鹽值)；裝置 ID 也只存雜湊。
require('dotenv').config();
const express = require('express');
const session = require('express-session');
// Node 22.5+ 內建 node:sqlite，不需原生編譯。
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const crypto = require('crypto');

const app = express();
app.set('trust proxy', true); // 部署在 Render / 反向代理後面時，才能正確取得客戶 IP

const PORT = process.env.PORT || 3000;
const ADMIN_TOKEN = (process.env.ADMIN_TOKEN || '').trim();
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-only-change-me-in-production';
const IP_HASH_SALT = process.env.IP_HASH_SALT || `${SESSION_SECRET}:ip-salt`;
const DATABASE_PATH = process.env.DATABASE_PATH || path.join(__dirname, 'data.db');

const DEVICE_DAILY_LIMIT = 3;  // 1 裝置每天最多 3 篇（台北時間）
const IP_DAILY_LIMIT = 10;     // 1 IP 每天最多 10 篇（防共用 IP 被誤鎖，學校/宿舍/手機 CGNAT）

if (!process.env.SESSION_SECRET) {
  console.warn('[警告] 未設定 SESSION_SECRET，使用開發用預設值，正式環境務必設定隨機長字串。');
}
if (!ADMIN_TOKEN) {
  console.warn('[提示] 未設定 ADMIN_TOKEN，管理員審核頁會顯示設定未完成訊息，無法登入審核。');
}
if (!process.env.IP_HASH_SALT) {
  console.warn('[提示] 未設定 IP_HASH_SALT，暫用 SESSION_SECRET 衍生，建議另外設定。');
}

// ---------- 台北日期 ----------
// 每日上限以 Asia/Taipei 的日期計算，不是 UTC。
function taipeiDate(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}

// ---------- 雜湊 ----------
// IP 與裝置 ID 都只存雜湊，資料庫裡沒有任何原始 IP。
function sha256(value, salt) {
  return crypto.createHash('sha256').update(`${salt}:${value}`).digest('hex');
}
function deviceHash(deviceId) {
  return sha256(deviceId, `${SESSION_SECRET}:device`);
}
function ipHash(ip) {
  return sha256(ip, IP_HASH_SALT);
}

// 取得客戶 IP：優先 X-Forwarded-For 第一筆，否則用連線 IP；去掉 ::ffff: 前綴。
function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  let ip = '';
  if (typeof xff === 'string' && xff.length > 0) ip = xff.split(',')[0].trim();
  else if (Array.isArray(xff) && xff.length > 0) ip = String(xff[0]).split(',')[0].trim();
  if (!ip) ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isValidDeviceId(v) {
  return typeof v === 'string' && UUID_RE.test(v.trim());
}

// ---------- 資料庫 ----------
// submissions：投稿，status = pending / approved / rejected
//   device_hash / ip_hash 只存雜湊；public_seq 只有 approved 才有，rejected 永遠 NULL
// blocked：被管理員封鎖的雜湊，kind = device | ip
const db = new DatabaseSync(DATABASE_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
  CREATE TABLE IF NOT EXISTS submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_hash TEXT NOT NULL,
    ip_hash TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    public_seq INTEGER NULL,
    taipei_date TEXT NOT NULL,
    created_at TEXT NOT NULL,
    reviewed_at TEXT NULL
  );
  CREATE TABLE IF NOT EXISTS blocked (
    hash TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_submissions_status_created ON submissions(status, created_at);
  CREATE INDEX IF NOT EXISTS idx_submissions_seq ON submissions(public_seq);
  CREATE INDEX IF NOT EXISTS idx_submissions_device_date ON submissions(device_hash, taipei_date);
  CREATE INDEX IF NOT EXISTS idx_submissions_ip_date ON submissions(ip_hash, taipei_date);
`);

function countDeviceToday(hash, dateStr) {
  const row = db.prepare(
    'SELECT COUNT(*) AS c FROM submissions WHERE device_hash = ? AND taipei_date = ?'
  ).get(hash, dateStr);
  return row ? row.c : 0;
}
function countIpToday(hash, dateStr) {
  const row = db.prepare(
    'SELECT COUNT(*) AS c FROM submissions WHERE ip_hash = ? AND taipei_date = ?'
  ).get(hash, dateStr);
  return row ? row.c : 0;
}
function isBlocked(hash) {
  return !!db.prepare('SELECT 1 FROM blocked WHERE hash = ?').get(hash);
}

// ---------- Express ----------

app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: false }));
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 天
  },
}));
app.use(express.static(path.join(__dirname, 'public')));

function requireAdmin(req, res, next) {
  if (!req.session.isAdmin) {
    return res.status(401).json({ ok: false, error: '請先用管理員 Token 登入' });
  }
  next();
}

// ---------- 公開設定與額度 ----------

app.get('/api/config', (req, res) => {
  res.json({
    ok: true,
    adminConfigured: Boolean(ADMIN_TOKEN),
    deviceDailyLimit: DEVICE_DAILY_LIMIT,
    ipDailyLimit: IP_DAILY_LIMIT,
  });
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, adminConfigured: Boolean(ADMIN_TOKEN) });
});

// 查詢今日剩餘篇數（裝置 + IP），前端投稿頁用來顯示「今天還可以投幾篇」
app.get('/api/quota', (req, res) => {
  const today = taipeiDate();
  const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId.trim() : '';
  const ip = getClientIp(req);
  const ipH = ipHash(ip);
  const ipUsed = countIpToday(ipH, today);
  let deviceUsed = null;
  let deviceRemaining = null;
  let deviceBlocked = false;
  if (isValidDeviceId(deviceId)) {
    const devH = deviceHash(deviceId);
    deviceUsed = countDeviceToday(devH, today);
    deviceRemaining = Math.max(0, DEVICE_DAILY_LIMIT - deviceUsed);
    deviceBlocked = isBlocked(devH);
  }
  res.json({
    ok: true,
    date: today,
    device: { used: deviceUsed, limit: DEVICE_DAILY_LIMIT, remaining: deviceRemaining, blocked: deviceBlocked },
    ip: { used: ipUsed, limit: IP_DAILY_LIMIT, remaining: Math.max(0, IP_DAILY_LIMIT - ipUsed), blocked: isBlocked(ipH) },
  });
});

// ---------- 公開清單（只顯示已通過的編號 + 內容，不含投稿人資訊） ----------

app.get('/api/public', (req, res) => {
  const rows = db.prepare(`
    SELECT public_seq AS seq, content, created_at
    FROM submissions
    WHERE status = 'approved' AND public_seq IS NOT NULL
    ORDER BY public_seq ASC
  `).all();
  res.json({ ok: true, posts: rows });
});

// ---------- 投稿（免登入，進待審核，不立即公開） ----------

app.post('/api/submit', (req, res) => {
  const content = typeof req.body.content === 'string' ? req.body.content.trim() : '';
  if (!content) return res.status(400).json({ ok: false, error: '請輸入投稿內容' });
  if (content.length > 2000) return res.status(400).json({ ok: false, error: '投稿內容最多 2000 字' });

  const deviceId = typeof req.body.deviceId === 'string' ? req.body.deviceId.trim() : '';
  if (!isValidDeviceId(deviceId)) {
    return res.status(400).json({ ok: false, error: '裝置識別無效，請重新整理頁面再試一次' });
  }

  const today = taipeiDate();
  const devH = deviceHash(deviceId);
  const ip = getClientIp(req);
  const ipH = ipHash(ip);

  if (isBlocked(devH)) {
    return res.status(403).json({ ok: false, error: '此裝置已被封鎖，無法投稿' });
  }
  if (isBlocked(ipH)) {
    return res.status(403).json({ ok: false, error: '此 IP 已被封鎖，無法投稿' });
  }

  // 管理員（已用 ADMIN_TOKEN 登入的同一個瀏覽器 Session）不受每日上限限制。
  const isAdmin = !!req.session.isAdmin;
  if (!isAdmin) {
    const deviceUsed = countDeviceToday(devH, today);
    if (deviceUsed >= DEVICE_DAILY_LIMIT) {
      return res.status(429).json({
        ok: false, error: '今天已經投稿 3 篇了，明天再來',
        today: { date: today, deviceUsed, deviceLimit: DEVICE_DAILY_LIMIT, remaining: 0 },
      });
    }
    const ipUsed = countIpToday(ipH, today);
    if (ipUsed >= IP_DAILY_LIMIT) {
      return res.status(429).json({
        ok: false, error: '今天這個 IP 已經投稿 10 篇了，明天再來',
        today: { date: today, ipUsed, ipLimit: IP_DAILY_LIMIT, remaining: 0 },
      });
    }
  }

  const now = new Date().toISOString();
  const info = db.prepare(`
    INSERT INTO submissions (device_hash, ip_hash, content, status, public_seq, taipei_date, created_at)
    VALUES (?, ?, ?, 'pending', NULL, ?, ?)
  `).run(devH, ipH, content, today, now);

  const usedAfter = countDeviceToday(devH, today);
  res.json({
    ok: true,
    id: info.lastInsertRowid,
    status: 'pending',
    message: '已送出，等待管理員審核，通過後才會公開編號。',
    today: {
      date: today,
      deviceUsed: usedAfter,
      deviceLimit: DEVICE_DAILY_LIMIT,
      remaining: isAdmin ? null : Math.max(0, DEVICE_DAILY_LIMIT - usedAfter),
    },
  });
});

// 自己的投稿紀錄（用同一裝置 ID 查詢，只看得到自己的，含狀態與已公開編號）
app.get('/api/me/submissions', (req, res) => {
  const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId.trim() : '';
  if (!isValidDeviceId(deviceId)) {
    return res.status(400).json({ ok: false, error: '裝置識別無效，請重新整理頁面再試一次' });
  }
  const rows = db.prepare(`
    SELECT id, content, status, public_seq AS seq, taipei_date, created_at, reviewed_at
    FROM submissions WHERE device_hash = ? ORDER BY created_at DESC LIMIT 50
  `).all(deviceHash(deviceId));
  res.json({ ok: true, submissions: rows });
});

// ---------- 管理員登入（ADMIN_TOKEN，存在 Session） ----------

app.post('/api/admin/login', (req, res) => {
  if (!ADMIN_TOKEN) {
    return res.status(503).json({ ok: false, error: '管理員尚未設定完成：站長還沒設定 ADMIN_TOKEN，請先依 README 設定環境變數。' });
  }
  const token = typeof req.body.token === 'string' ? req.body.token : '';
  // 定長比較，避免時序攻擊；長度不同時直接拒絕
  let ok = false;
  try {
    const a = Buffer.from(token);
    const b = Buffer.from(ADMIN_TOKEN);
    ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch (_) { ok = false; }
  if (!ok) return res.status(401).json({ ok: false, error: 'Token 不正確' });
  req.session.isAdmin = true;
  res.json({ ok: true, message: '已登入管理員' });
});

app.post('/api/admin/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/admin/me', (req, res) => {
  res.json({ ok: true, isAdmin: !!req.session.isAdmin, adminConfigured: Boolean(ADMIN_TOKEN) });
});

// ---------- 管理員審核 ----------
// 佇列依投稿順序（最舊在前）排列，建議依序審核，這樣公開編號就會等於投稿順序。
// 管理員投稿不受每日上限限制：同一瀏覽器先用 ADMIN_TOKEN 登入（Session isAdmin），
// 再用投稿頁投稿時，/api/submit 會跳過裝置/IP 每日上限檢查。

app.get('/api/admin/queue', requireAdmin, (req, res) => {
  const pending = db.prepare(`
    SELECT id, device_hash AS deviceHash, ip_hash AS ipHash, content, status,
           public_seq AS seq, taipei_date AS date, created_at
    FROM submissions WHERE status = 'pending' ORDER BY created_at ASC, id ASC
  `).all();
  const decided = db.prepare(`
    SELECT id, device_hash AS deviceHash, ip_hash AS ipHash, content, status,
           public_seq AS seq, taipei_date AS date, created_at, reviewed_at
    FROM submissions WHERE status != 'pending' ORDER BY reviewed_at DESC, id DESC LIMIT 100
  `).all();
  const blocked = db.prepare('SELECT hash, kind, created_at FROM blocked ORDER BY created_at DESC').all();
  res.json({ ok: true, pending, decided, blocked });
});

// 通過審核要在交易內完成（取最大編號 +1 並寫入），避免兩篇同時通過拿到同一編號。
// node:sqlite 沒有 db.transaction()，改用 BEGIN IMMEDIATE / COMMIT / ROLLBACK。
function approveTx(id) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
    if (!row) { db.exec('ROLLBACK'); return { error: '找不到這篇投稿', status: 404 }; }
    if (row.status === 'approved') { db.exec('ROLLBACK'); return { already: true, seq: row.public_seq }; }
    if (row.status !== 'pending') { db.exec('ROLLBACK'); return { error: '這篇已經處理過了', status: 400 }; }
    const maxRow = db.prepare('SELECT MAX(public_seq) AS m FROM submissions WHERE status = \'approved\'').get();
    const nextSeq = (maxRow && maxRow.m ? maxRow.m : 0) + 1;
    db.prepare(`
      UPDATE submissions SET status = 'approved', public_seq = ?, reviewed_at = ?
      WHERE id = ?
    `).run(nextSeq, new Date().toISOString(), id);
    db.exec('COMMIT');
    return { seq: nextSeq };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) {}
    throw e;
  }
}

app.post('/api/admin/approve/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ ok: false, error: 'ID 不正確' });
  const r = approveTx(id);
  if (r.error) return res.status(r.status || 400).json({ ok: false, error: r.error });
  res.json({ ok: true, seq: r.seq, message: r.already ? '這篇已經通過了' : `已通過，公開編號 #${r.seq}` });
});

app.post('/api/admin/reject/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ ok: false, error: 'ID 不正確' });
  const row = db.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ ok: false, error: '找不到這篇投稿' });
  if (row.status !== 'pending') return res.status(400).json({ ok: false, error: '這篇已經處理過了' });
  // 拒絕不佔編號：public_seq 保持 NULL
  db.prepare(`UPDATE submissions SET status = 'rejected', reviewed_at = ? WHERE id = ?`)
    .run(new Date().toISOString(), id);
  res.json({ ok: true, message: '已拒絕，不會公開，也不會佔編號。' });
});

// 封鎖裝置 / IP（用雜湊封鎖，管理員頁面傳完整雜湊，畫面只顯示前 8 碼）
app.post('/api/admin/block', requireAdmin, (req, res) => {
  const kind = req.body.kind;
  const hash = typeof req.body.hash === 'string' ? req.body.hash.trim().toLowerCase() : '';
  if (kind !== 'device' && kind !== 'ip') return res.status(400).json({ ok: false, error: 'kind 必須是 device 或 ip' });
  if (!/^[0-9a-f]{64}$/.test(hash)) return res.status(400).json({ ok: false, error: '雜湊格式不正確' });
  db.prepare('INSERT OR IGNORE INTO blocked (hash, kind, created_at) VALUES (?, ?, ?)')
    .run(hash, kind, new Date().toISOString());
  res.json({ ok: true, message: `已封鎖 ${kind === 'device' ? '裝置' : 'IP'}（雜湊 ${hash.slice(0, 8)}…）` });
});

app.post('/api/admin/unblock', requireAdmin, (req, res) => {
  const hash = typeof req.body.hash === 'string' ? req.body.hash.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(hash)) return res.status(400).json({ ok: false, error: '雜湊格式不正確' });
  db.prepare('DELETE FROM blocked WHERE hash = ?').run(hash);
  res.json({ ok: true, message: '已解除封鎖' });
});

app.listen(PORT, () => {
  console.log(`靠北KauBei 匿名投稿站啟動：http://localhost:${PORT}`);
  console.log(`裝置上限：${DEVICE_DAILY_LIMIT} 篇/天，IP 上限：${IP_DAILY_LIMIT} 篇/天（台北時間）`);
  console.log(`管理員已設定：${Boolean(ADMIN_TOKEN)}，資料庫：${DATABASE_PATH}`);
});
