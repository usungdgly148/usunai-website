// 本地 SQLite 版 KV —— 替代文件版 kv-local.js（usun_kv）
// 接口与 node-functions/api/_kv.js 完全一致（kvGet/kvPut/kvDelete/kvList/kvAvailable），
// 这样前端 store.jsx 调用的 /api/data/* 与 /api/single-key/* 路由无需任何改动。
//
// 实现：SQLite 单文件数据库（USUN_DATA_DIR/usun.db），kv(key, value) 表，value 存 JSON 文本。
// - WAL 模式：读不阻塞写，并发友好（100 并发打字机 / 工作流场景绰绰有余）。
// - 原子写入：每条 kvPut 是单语句 INSERT OR REPLACE（事务保证），比文件 rename 更稳，
//   彻底杜绝旧文件 KV 的「部分写损坏」与「多写互相覆盖」问题（曾导致 7-30 uses/资产丢写）。
// - 自动迁移：首次启动若 db 为空且旧 data/kv/*.json 存在，单事务全量导入；旧 json 保留作备份，不删除。
// - JSON1 扩展：提供 kvAdjustJSON 原子增减（供算力/余额等并发敏感字段，本次未接调用方，预留）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
// 键派生只保留 identityStorageKeys 这一个实现：归并命中时要用「真实 userId」重算用户索引键，
// 若在本地再复制一份迟早会漂移（历史上 unionKey 就因为两处算法不一致而永远命中不了）。
// 依赖方向 miniapp-auth → miniapp-api → wechat-*，都不回头 import 本文件，无循环。
import { identityStorageKeys } from './miniapp-auth.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.USUN_DATA_DIR
  ? path.resolve(process.env.USUN_DATA_DIR)
  : path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'usun.db');
const LEGACY_KV_DIR = path.join(DATA_DIR, 'kv');

// EdgeOne KV key 仅允许 [a-zA-Z0-9_]，这里同样 sanitize 以防异常跨目录
const safeKey = (k) =>
  String(k == null ? '' : k).replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 200);

// LIKE 通配符转义：prefix 里的 _ / % 当作字面量（否则 'user_' 的 _ 会匹配任意字符）
const likeEscape = (s) => s.replace(/[\\%_]/g, '\\$&');

// 记录型 key（order_/compute_/hist_）的归属 userId 存在 value 里（key 只含记录 id）。
// 用部分表达式索引按 userId 直接列举 key，替代全表 kvGet 反查；查询表达式必须与索引定义逐字一致，
// 否则 SQLite 不会选用该索引。CAST(... AS TEXT) 兼容 userId 存成数字的旧记录。
const RECORD_KEY_PREFIXES = new Set(['order_', 'compute_', 'hist_', 'imagegen_']);
const RECORD_USER_EXPR =
  "CAST(json_extract(CASE WHEN json_valid(value) THEN value ELSE '{}' END, '$.userId') AS TEXT)";

function recordKeysByUserSync(prefix, uid, maxTotal = 0) {
  if (!RECORD_KEY_PREFIXES.has(prefix) || !uid) return [];
  const limit = maxTotal > 0 ? maxTotal : -1;
  return db
    .prepare(
      `SELECT key FROM kv WHERE ${RECORD_USER_EXPR} = ? AND key GLOB '${prefix}*' ORDER BY key ASC LIMIT ?`
    )
    .all(String(uid), limit)
    .map((r) => r.key);
}

// ===== AI全能设计生成记录（imagegen_*）全文索引 =====
// 提示词是 2000 字中文长文本，普通 B-tree 索引无法做子串检索；这里用 FTS5 trigram 索引做全文检索。
// trigram 对 ≥3 字的子串命中（中文 3 字以上即走索引）；1~2 字短词仍由 SQL LIKE 兜底（见 kvImageGenQuery）。
// 索引由 kv 表的触发器自动维护（写入/替换/删除 imagegen_* 时同步），启动时若数量不一致则整表重建。
let imageGenFtsReady = false;

function imageGenValueExpr(column) {
  return `CASE WHEN json_valid(${column}) THEN ${column} ELSE '{}' END`;
}

function syncImageGenFts(db) {
  const rows = db.prepare("SELECT key, value FROM kv WHERE key GLOB 'imagegen_*'").all();
  const ins = db.prepare(
    'INSERT INTO imagegen_fts(recordKey, prompt, userName, userPhone, errorMessage, model, userId) VALUES (?,?,?,?,?,?,?)'
  );
  const tx = db.transaction(() => {
    db.exec('DELETE FROM imagegen_fts');
    for (const row of rows) {
      let rec;
      try { rec = JSON.parse(row.value); } catch { rec = {}; }
      if (!rec || typeof rec !== 'object') rec = {};
      ins.run(
        row.key,
        String(rec.prompt || ''),
        String(rec.userName || ''),
        String(rec.userPhone || ''),
        String(rec.errorMessage || ''),
        String(rec.model || ''),
        String(rec.userId || '')
      );
    }
  });
  tx();
}

function initImageGenFts(db) {
  try {
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS imagegen_fts USING fts5(
      recordKey UNINDEXED,
      prompt,
      userName,
      userPhone,
      errorMessage,
      model,
      userId,
      tokenize='trigram'
    )`);
    const col = (name) => `COALESCE(json_extract(${imageGenValueExpr('NEW.value')}, '$.${name}'), '')`;
    db.exec(`
      DROP TRIGGER IF EXISTS trg_imagegen_fts_ai;
      DROP TRIGGER IF EXISTS trg_imagegen_fts_au;
      DROP TRIGGER IF EXISTS trg_imagegen_fts_ad;
      CREATE TRIGGER trg_imagegen_fts_ai AFTER INSERT ON kv
      WHEN NEW.key GLOB 'imagegen_*'
      BEGIN
        DELETE FROM imagegen_fts WHERE recordKey = NEW.key;
        INSERT INTO imagegen_fts(recordKey, prompt, userName, userPhone, errorMessage, model, userId)
        VALUES (NEW.key, ${col('prompt')}, ${col('userName')}, ${col('userPhone')}, ${col('errorMessage')}, ${col('model')}, ${col('userId')});
      END;
      CREATE TRIGGER trg_imagegen_fts_au AFTER UPDATE OF value ON kv
      WHEN NEW.key GLOB 'imagegen_*'
      BEGIN
        DELETE FROM imagegen_fts WHERE recordKey = NEW.key;
        INSERT INTO imagegen_fts(recordKey, prompt, userName, userPhone, errorMessage, model, userId)
        VALUES (NEW.key, ${col('prompt')}, ${col('userName')}, ${col('userPhone')}, ${col('errorMessage')}, ${col('model')}, ${col('userId')});
      END;
      CREATE TRIGGER trg_imagegen_fts_ad AFTER DELETE ON kv
      WHEN OLD.key GLOB 'imagegen_*'
      BEGIN
        DELETE FROM imagegen_fts WHERE recordKey = OLD.key;
      END;
    `);
    const kvCount = db.prepare("SELECT COUNT(*) AS c FROM kv WHERE key GLOB 'imagegen_*'").get().c;
    const ftsCount = db.prepare('SELECT COUNT(*) AS c FROM imagegen_fts').get().c;
    if (kvCount !== ftsCount) syncImageGenFts(db);
    imageGenFtsReady = true;
  } catch (e) {
    imageGenFtsReady = false;
    console.warn('[kv-fts] imagegen_fts 初始化失败，将回退 LIKE 搜索:', e && e.message);
  }
}

function initDB() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL'); // 读不阻塞写，并发友好
  db.pragma('synchronous = NORMAL'); // WAL + NORMAL：崩溃安全且写入更快
  // 关键修复（2026-07-30）：better-sqlite3 默认不设 busy_timeout，并发写会立刻抛 SQLITE_BUSY
  // → 被顶层 catch 变成 500（编辑页保存同时发两个写请求就会触发）。设 5s 让写排队而非失败。
  db.pragma('busy_timeout = 5000');
  db.exec(
    'CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)'
  );
  // 按记录 userId 的覆盖索引（部分索引，覆盖 order_/compute_/hist_/imagegen_）：
  // 按用户列举记录时直接走索引，不再全表读 value 反查 userId。
  // 2026-12-24：把 imagegen_ 纳入同一索引；旧索引的 WHERE 定义不同，必须先删再建（IF NOT EXISTS 不会更新旧定义）。
  try {
    db.exec('DROP INDEX IF EXISTS idx_kv_record_user');
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_kv_record_user ON kv(${RECORD_USER_EXPR}, key)
       WHERE key GLOB 'order_*' OR key GLOB 'compute_*' OR key GLOB 'hist_*' OR key GLOB 'imagegen_*'`
    );
  } catch (e) {
    console.error('[kv-index] create idx_kv_record_user failed:', e.message);
  }

  // 首次迁移：db 刚建（无数据）且旧文件 KV 目录存在 → 单事务导入，要么全成要么全败
  const count = db.prepare('SELECT COUNT(*) AS c FROM kv').get().c;
  if (count === 0 && fs.existsSync(LEGACY_KV_DIR)) {
    const files = fs
      .readdirSync(LEGACY_KV_DIR)
      .filter((f) => f.endsWith('.json'));
    const insert = db.prepare(
      'INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)'
    );
    const tx = db.transaction(() => {
      for (const f of files) {
        const k = f.slice(0, -5); // 去掉 .json
        try {
          const raw = fs.readFileSync(path.join(LEGACY_KV_DIR, f), 'utf8');
          JSON.parse(raw); // 校验合法 JSON 再存
          insert.run(k, raw);
        } catch (e) {
          // 损坏的 json 跳过，保留原文件供人工排查
          console.error('[kv-migrate] skip invalid json:', f, e.message);
        }
      }
    });
    tx();
    console.log(
      `[kv-migrate] imported ${files.length} legacy json files into SQLite (${DB_PATH})`
    );
  }
  initImageGenFts(db);
  return db;
}

const db = initDB();

export function kvAvailable() {
  return true;
}

export async function kvGet(key) {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(safeKey(key));
  if (!row) return null;
  try {
    return JSON.parse(row.value);
  } catch {
    return null;
  }
}

export async function kvPut(key, value) {
  const raw = JSON.stringify(value, null, 2);
  db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(
    safeKey(key),
    raw
  );
  return true;
}

export async function kvPutMany(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return true;
  const insert = db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)');
  db.transaction((items) => {
    for (const [key, value] of items) insert.run(safeKey(key), JSON.stringify(value, null, 2));
  })(entries);
  return true;
}

// 账号是否「空壳」：没有任何资产、会员与业务记录。
// 只有空壳账号才允许被自动归并 —— 否则宁可不合并，也绝不能吞掉有算力/订单的账号。
function isEmptyShellAccount(select, userId) {
  const safeId = String(userId || '');
  if (!safeId) return false;
  for (const key of ['reg_' + safeId, 'user_' + safeId]) {
    const row = select.get(safeKey(key));
    if (!row) continue;
    let rec = null;
    try { rec = JSON.parse(row.value); } catch { return false; }
    if (Number(rec.points || 0) > 0) return false;
    if (Number(rec.balance || 0) > 0) return false;
    if (rec.membership) return false;
    if (rec.role && rec.role !== 'user') return false;
    if (rec.status && rec.status !== 'active') return false;
  }
  // 除账号本体外，不得有以该 id 命名的业务键（订单 / 算力 / 资产 …）
  const others = db
    .prepare("SELECT COUNT(*) AS c FROM kv WHERE key LIKE ? ESCAPE '\\' AND key NOT IN (?, ?)")
    .get('%' + likeEscape(safeId) + '%', safeKey('reg_' + safeId), safeKey('user_' + safeId)).c;
  return others === 0;
}

// Resolve or create one WeChat identity atomically. This prevents two concurrent
// wx.login requests from creating duplicate website accounts.
//
// 命中顺序：先 (appId, openid) → 再 unionid 归并 → 最后才新建。
// 2026-09-12 补两处缺口（同日线上实测：同一微信号在小程序与网页各建了一个账号）：
//   ① 老身份建号时微信还没返回 unionid（当时未绑定开放平台），此后**每次登录都走 direct
//      直接返回**，永远不补 unionid、也不建归并键 → 另一端算出的键查不到人，只能新建账号。
//      现在 direct 命中时做「归并键自愈」；键被别的身份占用则上报 unionConflict，不擅自改写。
//   ② union 命中归并时漏了登记**本端** (appId, openid)，本端在身份表里等于不存在。现在补上。
export async function kvResolveWechatIdentity({ identityKey, unionKey = '', userIndexKey, identity, reg, user }) {
  const select = db.prepare('SELECT value FROM kv WHERE key = ?');
  const put = db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)');
  return db.transaction(() => {
    const incomingUnion = String(identity.unionid || '');

    const direct = select.get(safeKey(identityKey));
    if (direct) {
      const existing = JSON.parse(direct.value);
      const existingUnion = String(existing.unionid || '');
      if (incomingUnion && existingUnion !== incomingUnion) {
        const unionRow = select.get(safeKey(unionKey));
        const ownerIdentityKey = unionRow ? JSON.parse(unionRow.value) : '';
        if (ownerIdentityKey && ownerIdentityKey !== identityKey) {
          return {
            ok: true,
            created: false,
            identity: existing,
            unionConflict: { unionKey, ownerIdentityKey, incomingUnion },
          };
        }
        const healed = { ...existing, unionid: incomingUnion, updatedAt: identity.updatedAt || existing.updatedAt };
        put.run(safeKey(identityKey), JSON.stringify(healed));
        put.run(safeKey(unionKey), JSON.stringify(identityKey));
        return { ok: true, created: false, identity: healed, unionHealed: true };
      }
      // 身份已有 unionid 但归并键丢失（历史写入中断 / 手工清理）→ 幂等补齐
      if (incomingUnion && unionKey && !select.get(safeKey(unionKey))) {
        put.run(safeKey(unionKey), JSON.stringify(identityKey));
      }
      return { ok: true, created: false, identity: existing };
    }

    if (unionKey) {
      const unionRow = select.get(safeKey(unionKey));
      if (unionRow) {
        const linkedIdentityKey = JSON.parse(unionRow.value);
        const linkedRow = select.get(safeKey(linkedIdentityKey));
        if (linkedRow) {
          const linked = JSON.parse(linkedRow.value);
          const realUserId = linked.userId;
          const ownIndexKey = identityStorageKeys(identity.appId, '', '', realUserId).userIndexKey;
          put.run(safeKey(identityKey), JSON.stringify({
            ...identity,
            userId: realUserId,
            unionid: linked.unionid || incomingUnion || null,
          }));
          if (ownIndexKey) put.run(safeKey(ownIndexKey), JSON.stringify(identityKey));
          if (incomingUnion && !linked.unionid) {
            const healed = { ...linked, unionid: incomingUnion };
            put.run(safeKey(linkedIdentityKey), JSON.stringify(healed));
            return { ok: true, created: false, identity: healed, unionHealed: true };
          }
          return { ok: true, created: false, identity: linked };
        }
      }
    }

    put.run(safeKey(identityKey), JSON.stringify(identity));
    put.run(safeKey(userIndexKey), JSON.stringify(identityKey));
    if (unionKey) put.run(safeKey(unionKey), JSON.stringify(identityKey));
    put.run(safeKey('reg_' + reg.id), JSON.stringify(reg));
    put.run(safeKey('user_' + user.id), JSON.stringify(user));
    return { ok: true, created: true, identity };
  })();
}

// 归并键冲突的收敛：keeper = 本次登录命中/新建的身份，loser = 归并键当前指向的身份。
// 两者 unionKey 相同 ⇒ **同一个微信**，所以归并语义安全；唯一风险是资产，因此只允许
// 把「空壳账号」并过去，有资产的账号一律不动（交人工处理）。
// 返回 { ok, merged, reason }，reason: keeper_not_found | identity_not_found | loser_not_empty | same_account
export async function kvMergeEmptyAccountByUnion({ unionKey, keeperIdentityKey, loserIdentityKey, updatedAt }) {
  const select = db.prepare('SELECT value FROM kv WHERE key = ?');
  const put = db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)');
  const del = db.prepare('DELETE FROM kv WHERE key = ?');
  return db.transaction(() => {
    const keeperRow = select.get(safeKey(keeperIdentityKey));
    if (!keeperRow) return { ok: false, reason: 'keeper_not_found' };
    const loserRow = select.get(safeKey(loserIdentityKey));
    if (!loserRow) return { ok: false, reason: 'identity_not_found' };
    const keeper = JSON.parse(keeperRow.value);
    const loser = JSON.parse(loserRow.value);

    if (String(keeper.userId) === String(loser.userId)) {
      put.run(safeKey(unionKey), JSON.stringify(keeperIdentityKey));
      return { ok: true, merged: false, reason: 'same_account' };
    }
    if (!isEmptyShellAccount(select, loser.userId)) {
      return { ok: false, reason: 'loser_not_empty', loserUserId: loser.userId, keeperUserId: keeper.userId };
    }

    // ① 归并键改指 keeper，并把 unionid 带上
    put.run(safeKey(unionKey), JSON.stringify(keeperIdentityKey));
    put.run(safeKey(keeperIdentityKey), JSON.stringify({
      ...keeper,
      unionid: keeper.unionid || loser.unionid || null,
      updatedAt: updatedAt || keeper.updatedAt,
    }));
    // ② 注销 loser 的身份与用户索引（此后该 openid 走归并键命中 keeper）
    del.run(safeKey(loserIdentityKey));
    const loserIndexKey = identityStorageKeys(loser.appId, '', '', loser.userId).userIndexKey;
    if (loserIndexKey) del.run(safeKey(loserIndexKey));
    // ③ loser 账号标记 merged：登录路径不可达，但保留记录便于回溯
    for (const key of ['reg_' + loser.userId, 'user_' + loser.userId]) {
      const row = select.get(safeKey(key));
      if (!row) continue;
      put.run(safeKey(key), JSON.stringify({
        ...JSON.parse(row.value),
        status: 'merged',
        mergedInto: keeper.userId,
        updatedAt: updatedAt || new Date().toISOString(),
      }));
    }
    return { ok: true, merged: true, loserUserId: loser.userId, keeperUserId: keeper.userId };
  })();
}

// 某账号名下是否挂着微信身份（小程序 openid 或网页扫码 openid 都算）。
// 手机号冲突时用来挡住一件事：把号码让给 keeper 之前，必须先确认 loser 不只是「空壳」，
// 而且**没有微信身份** —— 否则并完之后那个微信仍然指向 loser 账号，立刻变成孤儿身份
// （登录时查不到 reg_/user_，用户会卡在「用户不存在」，正是 2026-09-16 修掉的那个坑）。
function hasWechatIdentityForAccount(uid) {
  try {
    const rows = db.prepare("SELECT key, value FROM kv WHERE key GLOB 'wxmini_*'").all();
    return collectWechatIdentityKeys(rows, String(uid)).size > 0;
  } catch {
    return true; // 查不动就当作有身份：宁可拒绝自动并，也不能制造孤儿
  }
}

// 绑定手机号（小程序「补手机号」与网页「绑定手机号」的**唯一实现**）。
//
// 为什么不只是 kvPut('phone_' + phone)：手机号是**登录凭据**，`phone_<号码>` 索引直接决定
// 「谁用这个号登录」。旧实现（server/index.mjs 的 /api/auth/bind-phone）是直接覆盖索引，
// 于是 A 账号可以把已属于 B 账号的号码绑到自己名下，B 此后用手机号登录会登进 A 的账号。
//
// 冲突收敛沿用 kvMergeEmptyAccountByUnion 的同一范式：只有号码的现有持有者是「可回收空壳」
// 才自动并过来；只要对方有邮箱、有微信身份、或有任何资产，就一律拒绝
// （reason: phone_owned_by_other），由上层引导用户走「绑定已有账号」——
// 绝不替用户做资产决策。
//
// 返回 { ok:true, userId, phone, merged, previousOwnerId }
//   | { ok:false, reason:'invalid_phone'|'user_not_found'|'phone_owned_by_other', ownerUserId }
export async function kvBindPhoneToAccount({ phone, userId, updatedAt }) {
  const normalized = String(phone == null ? '' : phone).replace(/[^0-9]/g, '');
  if (!/^1[3-9]\d{9}$/.test(normalized)) return { ok: false, reason: 'invalid_phone' };
  const uid = String(userId == null ? '' : userId);
  if (!uid) return { ok: false, reason: 'user_not_found' };

  const select = db.prepare('SELECT value FROM kv WHERE key = ?');
  const put = db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)');
  const regKey = safeKey('reg_' + uid);
  const userKey = safeKey('user_' + uid);
  const phoneKey = safeKey('phone_' + normalized);
  const now = updatedAt || new Date().toISOString();

  return db.transaction(() => {
    const regRow = select.get(regKey);
    const userRow = select.get(userKey);
    if (!regRow && !userRow) return { ok: false, reason: 'user_not_found' };

    let ownerId = '';
    const idxRow = select.get(phoneKey);
    if (idxRow) {
      try { ownerId = String(JSON.parse(idxRow.value) || ''); } catch { ownerId = ''; }
    }

    let merged = false;
    if (ownerId && ownerId !== uid) {
      const ownerReg = readRecordSafe('reg_' + safeKey(ownerId));
      const ownerUser = readRecordSafe('user_' + safeKey(ownerId));
      const ownerEmail = String(
        (ownerReg && ownerReg.email) || (ownerUser && ownerUser.email) || '',
      ).trim();
      // 三道闸门：对方能用邮箱登录 / 挂着微信身份 / 有任何资产 —— 命中任一条都不并
      if (ownerEmail || hasWechatIdentityForAccount(ownerId) || !isEmptyShellAccount(select, ownerId)) {
        return { ok: false, reason: 'phone_owned_by_other', ownerUserId: ownerId };
      }
      // 可回收空壳：标记 merged（保留记录便于回溯），号码随即让给 keeper
      for (const key of ['reg_' + safeKey(ownerId), 'user_' + safeKey(ownerId)]) {
        const row = select.get(key);
        if (!row) continue;
        put.run(key, JSON.stringify({
          ...JSON.parse(row.value),
          status: 'merged',
          mergedInto: uid,
          updatedAt: now,
        }));
      }
      merged = true;
    }

    // 写号码：reg_ 是登录权威源，user_ 是展示源，两份都要带 phone。
    // 这里只改 phone 一个字段、其余原样保留 —— 绝不整份覆盖
    //（user_ 里躺着 points/balance/avatar，历史上被覆盖过一次，把余额清成了 0）。
    for (const entry of [[regRow, regKey], [userRow, userKey]]) {
      const row = entry[0];
      if (!row) continue;
      put.run(entry[1], JSON.stringify({ ...JSON.parse(row.value), phone: normalized, updatedAt: now }));
    }
    put.run(phoneKey, JSON.stringify(uid));
    return { ok: true, userId: uid, phone: normalized, merged, previousOwnerId: ownerId };
  })();
}

// Repoint a verified mini-program identity to an existing website account in
// one transaction. Existing balances, validity, assets and history are never
// overwritten by the temporary mini-program account.
export async function kvBindWechatIdentity({ identityKey, currentUserId, targetUserId, currentUserIndexKey, targetUserIndexKey, updatedAt }) {
  const select = db.prepare('SELECT value FROM kv WHERE key = ?');
  const put = db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)');
  const del = db.prepare('DELETE FROM kv WHERE key = ?');
  return db.transaction(() => {
    const identityRow = select.get(safeKey(identityKey));
    if (!identityRow) return { ok: false, reason: 'identity_not_found' };
    const identity = JSON.parse(identityRow.value);
    if (String(identity.userId) !== String(currentUserId)) return { ok: false, reason: 'identity_mismatch' };

    const targetRegRow = select.get(safeKey('reg_' + targetUserId));
    const targetUserRow = select.get(safeKey('user_' + targetUserId));
    if (!targetRegRow && !targetUserRow) return { ok: false, reason: 'target_not_found' };

    const linkedRow = select.get(safeKey(targetUserIndexKey));
    if (linkedRow && JSON.parse(linkedRow.value) !== identityKey) {
      return { ok: false, reason: 'target_already_bound' };
    }

    const updatedIdentity = { ...identity, userId: targetUserId, bindingState: 'bound', updatedAt };
    put.run(safeKey(identityKey), JSON.stringify(updatedIdentity));
    put.run(safeKey(targetUserIndexKey), JSON.stringify(identityKey));
    del.run(safeKey(currentUserIndexKey));

    const currentRegRow = select.get(safeKey('reg_' + currentUserId));
    const currentUserRow = select.get(safeKey('user_' + currentUserId));
    if (currentRegRow) {
      const currentReg = JSON.parse(currentRegRow.value);
      put.run(safeKey('reg_' + currentUserId), JSON.stringify({ ...currentReg, status: 'merged', mergedInto: targetUserId, updatedAt }));
    }
    if (currentUserRow) {
      const currentUser = JSON.parse(currentUserRow.value);
      put.run(safeKey('user_' + currentUserId), JSON.stringify({ ...currentUser, status: 'merged', mergedInto: targetUserId, updatedAt }));
    }

    return {
      ok: true,
      identity: updatedIdentity,
      reg: targetRegRow ? JSON.parse(targetRegRow.value) : null,
      user: targetUserRow ? JSON.parse(targetUserRow.value) : null,
    };
  })();
}

// 把一次「已服务端校验」的微信身份挂到**当前登录账号**上（Profile「绑定微信」，阶段2B）。
// 与上面 kvBindWechatIdentity 的语义**不同**，别混用：
//   · kvBindWechatIdentity = 小程序临时账号 → 已有账号的**归并**（会把来源账号标记 merged）
//   · kvBindWechatToUser   = 已有账号 + 新微信的**附加绑定**（不合并、不碰任何其它账号）
// 冲突一律**拒绝**而不是静默抢占：旧前端实现会把该 openid 从别人账号上直接抹掉再挂给自己，
// 等于「谁扫到就能夺走谁的微信号」——务必保持拒绝语义。
// 返回 { ok, alreadyBound, identity, user, reg } 或 { ok:false, reason }
//   reason: account_not_found | wechat_taken | account_already_bound
export async function kvBindWechatToUser({ identityKey, unionKey = '', userIndexKey, identity, userId, userPatch = {}, regPatch = {} }) {
  const select = db.prepare('SELECT value FROM kv WHERE key = ?');
  const put = db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)');
  return db.transaction(() => {
    const target = String(userId || '');
    if (!target) return { ok: false, reason: 'account_not_found' };
    const userRow = select.get(safeKey('user_' + target));
    const regRow = select.get(safeKey('reg_' + target));
    if (!userRow && !regRow) return { ok: false, reason: 'account_not_found' };

    // 1) 这个微信（appId + openid）是否已被占用
    const existing = select.get(safeKey(identityKey));
    if (existing) {
      const parsed = JSON.parse(existing.value);
      if (String(parsed.userId) !== target) return { ok: false, reason: 'wechat_taken' };
      // 已经是本账号绑的 → 幂等成功（不重复写）
      return {
        ok: true,
        alreadyBound: true,
        identity: parsed,
        user: userRow ? JSON.parse(userRow.value) : null,
        reg: regRow ? JSON.parse(regRow.value) : null,
      };
    }

    // 2) 同一 unionid 是否已被占用 —— 同一开放平台下「小程序那个他」就是「网页这个他」，
    //    两边必须落到同一个 userId，否则两端会各挂一个账号。
    if (unionKey) {
      const unionRow = select.get(safeKey(unionKey));
      if (unionRow) {
        const linked = select.get(safeKey(JSON.parse(unionRow.value)));
        const linkedUserId = linked ? String(JSON.parse(linked.value).userId || '') : '';
        if (linkedUserId && linkedUserId !== target) return { ok: false, reason: 'wechat_taken' };
      }
    }

    // 3) 本账号是否已经绑了**另一个**微信（要换绑必须先解绑）
    const boundRow = select.get(safeKey(userIndexKey));
    if (boundRow && JSON.parse(boundRow.value) !== identityKey) return { ok: false, reason: 'account_already_bound' };

    const boundIdentity = { ...identity, userId: target, bindingState: 'bound' };
    put.run(safeKey(identityKey), JSON.stringify(boundIdentity));
    put.run(safeKey(userIndexKey), JSON.stringify(identityKey));
    if (unionKey) put.run(safeKey(unionKey), JSON.stringify(identityKey));

    const nextUser = userRow ? { ...JSON.parse(userRow.value), ...userPatch } : null;
    const nextReg = regRow ? { ...JSON.parse(regRow.value), ...regPatch } : null;
    if (nextUser) put.run(safeKey('user_' + target), JSON.stringify(nextUser));
    if (nextReg) put.run(safeKey('reg_' + target), JSON.stringify(nextReg));
    return { ok: true, alreadyBound: false, identity: boundIdentity, user: nextUser, reg: nextReg };
  })();
}

// 解绑：删掉该账号在当前应用下的微信身份三件套，并把 wechat* 字段从 user_/reg_ 上清掉。
// identity.userId 必须等于 userId（否则说明拿错了键，宁可不删）。
// 返回 { ok, user, reg } 或 { ok:false, reason: identity_not_found | identity_mismatch }
export async function kvUnbindWechatIdentity({ identityKey, unionKey = '', userIndexKey, userId, userPatch = {}, regPatch = {} }) {
  const select = db.prepare('SELECT value FROM kv WHERE key = ?');
  const put = db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)');
  const del = db.prepare('DELETE FROM kv WHERE key = ?');
  return db.transaction(() => {
    const target = String(userId || '');
    const identityRow = select.get(safeKey(identityKey));
    if (!identityRow) return { ok: false, reason: 'identity_not_found' };
    const identity = JSON.parse(identityRow.value);
    if (String(identity.userId) !== target) return { ok: false, reason: 'identity_mismatch' };

    del.run(safeKey(identityKey));
    del.run(safeKey(userIndexKey));
    // unionKey 只在确实指向这张身份时才删（避免误删别人的归并钥匙）
    if (unionKey) {
      const unionRow = select.get(safeKey(unionKey));
      if (unionRow && JSON.parse(unionRow.value) === identityKey) del.run(safeKey(unionKey));
    }

    const userRow = select.get(safeKey('user_' + target));
    const regRow = select.get(safeKey('reg_' + target));
    const nextUser = userRow ? { ...JSON.parse(userRow.value), ...userPatch } : null;
    const nextReg = regRow ? { ...JSON.parse(regRow.value), ...regPatch } : null;
    if (nextUser) put.run(safeKey('user_' + target), JSON.stringify(nextUser));
    if (nextReg) put.run(safeKey('reg_' + target), JSON.stringify(nextReg));
    return { ok: true, user: nextUser, reg: nextReg };
  })();
}

// 自愈：微信身份指向的账号已经不存在了。
// 成因：历史版本的「注销账号 / 后台删除用户」只删了 user_/reg_ 记录，没清微信身份，
// 留下「身份还在、账号没了」的孤儿身份。kvResolveWechatIdentity 命中已存在的 identity
// 会直接返回（不做有效性校验），于是这类微信会永久卡在「查到 userId → 账号不存在」，
// 用户在小程序端连重新注册都做不到。
// 修复方式：单事务内把该身份重指向一个全新占位账号，等价于「以该微信重新注册」，用户无感。
// 并发保护：若期间该身份已被其它请求重置或绑定（userId 变了），返回 identity_changed，
// 由调用方重新走一次 resolve，绝不覆盖新状态。
export async function kvResetOrphanWechatIdentity({
  identityKey,
  unionKey = '',
  staleUserId,
  staleUserIndexKey = '',
  userIndexKey,
  identity,
  reg,
  user,
}) {
  const select = db.prepare('SELECT value FROM kv WHERE key = ?');
  const put = db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)');
  const del = db.prepare('DELETE FROM kv WHERE key = ?');
  return db.transaction(() => {
    const row = select.get(safeKey(identityKey));
    if (!row) return { ok: false, reason: 'identity_missing' };
    let current;
    try {
      current = JSON.parse(row.value);
    } catch {
      return { ok: false, reason: 'identity_corrupt' };
    }
    if (!current || String(current.userId) !== String(staleUserId)) {
      return { ok: false, reason: 'identity_changed' };
    }
    put.run(safeKey(identityKey), JSON.stringify(identity));
    put.run(safeKey(userIndexKey), JSON.stringify(identityKey));
    if (unionKey) put.run(safeKey(unionKey), JSON.stringify(identityKey));
    if (staleUserIndexKey && staleUserIndexKey !== userIndexKey) del.run(safeKey(staleUserIndexKey));
    put.run(safeKey('reg_' + reg.id), JSON.stringify(reg));
    put.run(safeKey('user_' + user.id), JSON.stringify(user));
    return { ok: true, identity };
  })();
}

// ── 账号清理的内部工具（供 kvDeleteWechatIdentitiesByUser / kvPurgeAccount 复用）──
// 找出属于该账号的微信身份记录键。遍历 wxmini_* 即可、无需重算摘要。
// 注：用 GLOB 而非 LIKE —— LIKE 里的 _ 是单字符通配符，会误匹配。
function collectWechatIdentityKeys(rows, uid) {
  const identityKeys = new Set();
  for (const row of rows) {
    if (!row.key.startsWith('wxmini_identity_')) continue;
    try {
      const identity = JSON.parse(row.value);
      if (identity && String(identity.userId) === uid) identityKeys.add(row.key);
    } catch {
      // 损坏记录跳过，不影响其它身份清理
    }
  }
  return identityKeys;
}

// 由身份键集合反查：身份记录本身 + 指向它的索引键（wxmini_union_* / wxmini_user_* 的值即 identityKey）
function wechatKeysToDelete(rows, identityKeys) {
  const out = [];
  for (const row of rows) {
    if (row.key.startsWith('wxmini_identity_')) {
      if (identityKeys.has(row.key)) out.push(row.key);
      continue;
    }
    try {
      const linked = JSON.parse(row.value);
      if (identityKeys.has(String(linked))) out.push(row.key);
    } catch {
      // 索引值不是字符串（异常数据），不动
    }
  }
  return out;
}

function readRecordSafe(key) {
  try {
    const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : null;
  } catch {
    return null;
  }
}

// 清理某个账号名下的全部微信身份。保留作为 /api/single-key/* 删除路径的兜底
// （前端已改走 /api/account/purge，但旧版前端缓存仍可能调用前者）。
export async function kvDeleteWechatIdentitiesByUser(userId) {
  const uid = String(userId == null ? '' : userId);
  if (!uid) return { ok: false, removed: [] };
  let rows;
  try {
    rows = db.prepare("SELECT key, value FROM kv WHERE key GLOB 'wxmini_*'").all();
  } catch {
    return { ok: false, removed: [] };
  }
  const identityKeys = collectWechatIdentityKeys(rows, uid);
  if (identityKeys.size === 0) return { ok: true, removed: [] };
  const removed = [];
  const del = db.prepare('DELETE FROM kv WHERE key = ?');
  db.transaction(() => {
    for (const key of wechatKeysToDelete(rows, identityKeys)) {
      del.run(key);
      removed.push(key);
    }
  })();
  return { ok: true, removed };
}

// 一次性清干净一个账号的全部痕迹（用户注销 / 后台删除用户）。
// 存在意义：根治「前端分步删、漏一项」的结构性问题 —— 历史上先后踩过两个坑：
//   ① 只删 user_ 留下 reg_ → 用户用原邮箱原密码仍能登录、且邮箱被永久占用无法重新注册；
//   ② 删了 user_/reg_ 却没清 wxmini_* → 微信身份变成孤儿，该微信永久登录失败。
// 单事务执行（要么全成要么全败）；email/phone 索引由记录里反查，调用方无需传。
// 返回按类别的删除明细便于审计。
export async function kvPurgeAccount({ userId, email = '', phone = '' }) {
  const uid = String(userId == null ? '' : userId);
  if (!uid) return { ok: false, reason: 'missing_user_id', total: 0, breakdown: {} };
  const safe = safeKey(uid);
  const del = db.prepare('DELETE FROM kv WHERE key = ?');
  const fixed = [];
  const identities = [];
  const records = [];

  return db.transaction(() => {
    // 0) 记录马上要被删，先把 email/phone 读出来用于清索引
    const regRec = readRecordSafe('reg_' + safe);
    const userRec = readRecordSafe('user_' + safe);
    const em = String(email || (regRec && regRec.email) || (userRec && userRec.email) || '')
      .trim().toLowerCase().replace(/[^a-z0-9@.]/g, '_');
    const ph = String(phone || (regRec && regRec.phone) || (userRec && userRec.phone) || '')
      .replace(/[^0-9]/g, '');

    // 1) 记录型数据：按记录内的 userId 归属（order_/compute_/hist_/imagegen_ 都带 userId 字段）
    //    走 idx_kv_record_user 索引直接定位，不再全表扫描三个前缀的 value。
    for (const prefix of ['order_', 'compute_', 'hist_', 'imagegen_']) {
      for (const key of recordKeysByUserSync(prefix, uid)) {
        del.run(key);
        records.push(key);
      }
    }

    // 2) 微信身份三件套（identity + union 索引 + user 索引）
    const wxRows = db.prepare("SELECT key, value FROM kv WHERE key GLOB 'wxmini_*'").all();
    const identityKeys = collectWechatIdentityKeys(wxRows, uid);
    for (const key of wechatKeysToDelete(wxRows, identityKeys)) {
      del.run(key);
      identities.push(key);
    }

    // 3) 账号本体、资产、登录索引
    // 注意：这里统一过一道 safeKey —— email 索引键里带 @ 和 .，而落库时 safeKey 会把它们
    // 替换成 _（如 email_a@b.c → email_a_b_c）。若直接把拼好的键交给 DELETE，会与真实行键对不上，
    // 结果就是「账号删了、email 索引还留着」——正是本次要根治的那类漏项。
    const fixedKeys = [safeKey('user_' + safe), safeKey('reg_' + safe), safeKey('assets_' + safe)];
    if (em) fixedKeys.push(safeKey('email_' + em));
    if (ph) fixedKeys.push(safeKey('phone_' + ph));
    for (const key of fixedKeys) {
      if (del.run(key).changes) fixed.push(key);
    }

    // 3.1) 每次 AI 完成生成的内容记录（completion_<uid>_<computeId>）：随账号一并清理。
    const completionKeys = db.prepare('SELECT key FROM kv WHERE key GLOB ?').all('completion_' + safe + '_*');
    for (const row of completionKeys) {
      if (del.run(row.key).changes) records.push(row.key);
    }

    return {
      ok: true,
      total: fixed.length + identities.length + records.length,
      breakdown: { fixed: fixed.length, identities: identities.length, records: records.length },
      keys: { fixed, identities, records },
    };
  })();
}

// 智能体调用完成后的余额、算力流水在同一事务落库。
// allowPartial 仅用于“上游已经成功返回，但实际费用超过当前余额”的收尾场景：
// 扣完剩余余额并保留应计费用/差额，避免成功任务没有任何算力流水。
export async function kvRecordAgentUsage({ userId, amount, computeRecord, requestId, allowPartial = false }) {
  const uid = safeKey(userId);
  const requestedPoints = Number(amount);
  const rid = safeKey(requestId);
  if (!uid || !rid || !Number.isFinite(requestedPoints) || requestedPoints <= 0 || !computeRecord) {
    return { ok: false, reason: 'invalid' };
  }
  const userKey = 'user_' + uid;
  const regKey = 'reg_' + uid;
  const markerKey = 'agent_usage_' + rid;
  const select = db.prepare('SELECT value FROM kv WHERE key = ?');
  const put = db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)');
  const run = db.transaction(() => {
    const marker = select.get(markerKey);
    if (marker) return { ...JSON.parse(marker.value), duplicate: true };
    const userRow = select.get(userKey);
    if (!userRow) return { ok: false, reason: 'notfound' };
    const user = JSON.parse(userRow.value);
    const current = Math.max(0, Number(user.points) || 0);
    if (current <= 0 || (!allowPartial && current < requestedPoints)) {
      return { ok: false, reason: 'insufficient', points: current };
    }
    const chargedPoints = allowPartial ? Math.min(current, requestedPoints) : requestedPoints;
    const shortfallPoints = Math.max(0, requestedPoints - chargedPoints);
    const next = current - chargedPoints;
    put.run(userKey, JSON.stringify({ ...user, points: next }, null, 2));
    const regRow = select.get(regKey);
    if (regRow) {
      const reg = JSON.parse(regRow.value);
      put.run(regKey, JSON.stringify({ ...reg, points: next }, null, 2));
    }
    const savedCompute = {
      ...computeRecord,
      userId: uid,
      amount: chargedPoints,
      meta: {
        ...(computeRecord.meta || {}),
        billablePoints: requestedPoints,
        chargedPoints,
        shortfallPoints,
        partialCharge: shortfallPoints > 0,
      },
    };
    put.run('compute_' + uid + '_' + safeKey(savedCompute.id), JSON.stringify(savedCompute, null, 2));
    const result = { ok: true, points: next, chargedPoints, requestedPoints, shortfallPoints, computeRecord: savedCompute };
    put.run(markerKey, JSON.stringify(result));
    return result;
  });
  try { return run(); } catch (error) { return { ok: false, reason: 'database', msg: error.message }; }
}

// 原生模型一次调用的余额扣减、算力流水与指标记录在同一事务落库。
// requestId 是幂等键，避免浏览器或反向代理重试造成重复扣费。
export async function kvRecordNativeUsage({ userId, amount, computeRecord, metricRecord, requestId, allowPartial = false }) {
  const uid = safeKey(userId);
  const points = Number(amount);
  const rid = safeKey(requestId);
  if (!uid || !rid || !Number.isFinite(points) || points <= 0 || !computeRecord || !metricRecord) {
    return { ok: false, reason: 'invalid' };
  }
  const userKey = 'user_' + uid;
  const regKey = 'reg_' + uid;
  const markerKey = 'native_usage_' + rid;
  const select = db.prepare('SELECT value FROM kv WHERE key = ?');
  const put = db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)');
  const run = db.transaction(() => {
    const marker = select.get(markerKey);
    if (marker) return { ...JSON.parse(marker.value), duplicate: true };
    const userRow = select.get(userKey);
    if (!userRow) return { ok: false, reason: 'notfound' };
    const user = JSON.parse(userRow.value);
    const current = Math.max(0, Number(user.points) || 0);
    if (current <= 0 || (!allowPartial && current < points)) return { ok: false, reason: 'insufficient', points: current };
    const chargedPoints = allowPartial ? Math.min(current, points) : points;
    const shortfallPoints = Math.max(0, points - chargedPoints);
    const next = current - chargedPoints;
    put.run(userKey, JSON.stringify({ ...user, points: next }, null, 2));
    const regRow = select.get(regKey);
    if (regRow) {
      const reg = JSON.parse(regRow.value);
      put.run(regKey, JSON.stringify({ ...reg, points: next }, null, 2));
    }
    const savedCompute = {
      ...computeRecord,
      userId: uid,
      amount: chargedPoints,
      meta: {
        ...(computeRecord.meta || {}),
        billablePoints: points,
        chargedPoints,
        shortfallPoints,
        partialCharge: shortfallPoints > 0,
      },
    };
    const savedMetric = { ...metricRecord, userId: uid };
    put.run('compute_' + safeKey(savedCompute.id), JSON.stringify(savedCompute, null, 2));
    put.run('ai_metric_' + safeKey(savedMetric.id), JSON.stringify(savedMetric, null, 2));
    const result = { ok: true, points: next, chargedPoints, requestedPoints: points, shortfallPoints, computeRecord: savedCompute, metricRecord: savedMetric };
    put.run(markerKey, JSON.stringify(result));
    return result;
  });
  try { return run(); } catch (error) { return { ok: false, reason: 'database', msg: error.message }; }
}

// 生图失败退款：把**预扣**的点数加回余额与注册镜像，并补一条 `type:'refund'` 流水。
//
// 为什么需要它：生图是「先扣后生成」（必须如此 —— 上游按张收费，不能等生成完再扣，
// 否则余额 0 也能白拿图）。一旦上游超时 / 5xx / 返回 200 但没有图，就必须原额退回，
// 否则用户会「没拿到图还掉了算力」。
// 与 kvRecordNativeUsage 同款事务与幂等：requestId 派生 `refund_<rid>` 标记，重复调用只退一次。
// 消费流水 stays 不动（审计口径：消费和退款各记一条，净额正确，历史不可篡改）。
export async function kvRefundNativeUsage({ userId, amount, computeRecord, requestId }) {
  const uid = safeKey(userId);
  const points = Number(amount);
  const rid = safeKey(requestId);
  if (!uid || !rid || !Number.isFinite(points) || points <= 0 || !computeRecord) {
    return { ok: false, reason: 'invalid' };
  }
  const userKey = 'user_' + uid;
  const regKey = 'reg_' + uid;
  const markerKey = 'refund_' + rid;
  const select = db.prepare('SELECT value FROM kv WHERE key = ?');
  const put = db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)');
  const run = db.transaction(() => {
    const marker = select.get(markerKey);
    if (marker) return { ...JSON.parse(marker.value), duplicate: true };
    const userRow = select.get(userKey);
    if (!userRow) return { ok: false, reason: 'notfound' };
    const user = JSON.parse(userRow.value);
    const current = Math.max(0, Number(user.points) || 0);
    const next = current + points;
    put.run(userKey, JSON.stringify({ ...user, points: next }, null, 2));
    const regRow = select.get(regKey);
    if (regRow) {
      const reg = JSON.parse(regRow.value);
      put.run(regKey, JSON.stringify({ ...reg, points: next }, null, 2));
    }
    const savedRefund = { ...computeRecord, userId: uid, amount: points };
    put.run('compute_' + safeKey(savedRefund.id), JSON.stringify(savedRefund, null, 2));
    const result = { ok: true, points: next, refundedPoints: points, computeRecord: savedRefund };
    put.run(markerKey, JSON.stringify(result));
    return result;
  });
  try { return run(); } catch (error) { return { ok: false, reason: 'database', msg: error.message }; }
}

// 管理员调整算力：余额、注册镜像、算力流水和订单在同一事务中落库。
// requestId 用作幂等键，避免网络重试造成重复加点。
export async function kvAdminAdjustPoints({ userId, amount, userPatch = {}, computeRecord, orderRecord, requestId }) {
  const uid = safeKey(userId);
  const delta = Number(amount);
  const rid = safeKey(requestId);
  if (!uid || !rid || !Number.isFinite(delta) || delta === 0 || !computeRecord || !orderRecord) {
    return { ok: false, reason: 'invalid' };
  }
  const userKey = 'user_' + uid;
  const regKey = 'reg_' + uid;
  const markerKey = 'admin_adjust_' + rid;
  const select = db.prepare('SELECT value FROM kv WHERE key = ?');
  const put = db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)');
  const run = db.transaction(() => {
    const existingMarker = select.get(markerKey);
    if (existingMarker) return { ...JSON.parse(existingMarker.value), duplicate: true };

    const userRow = select.get(userKey);
    if (!userRow) return { ok: false, reason: 'notfound' };
    const user = JSON.parse(userRow.value);
    const current = Number(user.points) || 0;
    const next = current + delta;
    if (next < 0) return { ok: false, reason: 'insufficient', points: current };

    const allowedPatch = {};
    if (Object.prototype.hasOwnProperty.call(userPatch, 'planValidFrom')) allowedPatch.planValidFrom = userPatch.planValidFrom;
    if (Object.prototype.hasOwnProperty.call(userPatch, 'planValidDays')) allowedPatch.planValidDays = userPatch.planValidDays;
    if (userPatch.membership && typeof userPatch.membership === 'object') allowedPatch.membership = userPatch.membership;
    // 试用资格凭证：「免费试用」每用户限购一次，下单前读它拦截（见 server/plan-access.mjs）。
    if (userPatch.trialPurchased === true) allowedPatch.trialPurchased = true;
    const updatedUser = { ...user, ...allowedPatch, points: next };
    put.run(userKey, JSON.stringify(updatedUser, null, 2));

    const regRow = select.get(regKey);
    if (regRow) {
      const reg = JSON.parse(regRow.value);
      put.run(regKey, JSON.stringify({ ...reg, ...allowedPatch, points: next }, null, 2));
    }

    const savedCompute = { ...computeRecord, userId: uid };
    const savedOrder = { ...orderRecord, userId: uid };
    put.run('compute_' + safeKey(savedCompute.id), JSON.stringify(savedCompute, null, 2));
    put.run('order_' + safeKey(savedOrder.id), JSON.stringify(savedOrder, null, 2));

    const result = { ok: true, points: next, user: updatedUser, computeRecord: savedCompute, order: savedOrder };
    put.run(markerKey, JSON.stringify(result));
    return result;
  });
  try { return run(); } catch (error) { return { ok: false, reason: 'database', msg: error.message }; }
}

export async function kvDelete(key) {
  db.prepare('DELETE FROM kv WHERE key = ?').run(safeKey(key));
  return true;
}

export async function kvList(prefix, maxTotal = 8000) {
  const rows = db
    .prepare('SELECT key FROM kv WHERE key LIKE ? ESCAPE ? ORDER BY key ASC')
    .all(likeEscape(prefix) + '%', '\\');
  const keys = rows.map((r) => r.key);
  return maxTotal ? keys.slice(0, maxTotal) : keys;
}

// 按 userId 列举记录型 key（仅 order_/compute_/hist_/imagegen_；其他前缀返回空）。
// 走 idx_kv_record_user 覆盖索引，复杂度与「该用户的记录数」相关，不随全站数据量线性变慢。
export async function kvListRecordKeysByUser(prefix, userId, maxTotal = 8000) {
  const uid = String(userId == null ? '' : userId);
  return recordKeysByUserSync(prefix, uid, maxTotal);
}

// ===== AI全能设计生成记录查询（imagegen_*）=====
const IMAGEGEN_VAL = "CASE WHEN json_valid(value) THEN value ELSE '{}' END";
const IMAGEGEN_LIKE_FIELDS = ['prompt', 'userName', 'userPhone', 'errorMessage', 'errorCode', 'model', 'userId', 'id'];

function imageGenKeyBound(ms) {
  return 'imagegen_' + String(Math.max(0, Math.floor(Number(ms) || 0))).padStart(13, '0');
}

// 按时间范围/状态/模型/来源/用户/关键词查询 imagegen_ 记录 key（按时间倒序）。
// 关键词优先走 FTS5 trigram 全文索引（≥3 字），同时叠加 LIKE 兜底（覆盖 1~2 字短词与特殊符号）。
// 返回全部匹配 key（offset/limit 由调用方合并「历史算力补全行」后再截取，故此处不做分页）。
export async function kvImageGenQuery({
  fromMs = 0, toMs = 0, status = '', model = '', source = '',
  userIds = null, keyword = '', offset = 0, limit = 0,
} = {}) {
  const where = ["key GLOB 'imagegen_*'"];
  const params = [];
  if (Number(fromMs) > 0) { where.push('key >= ?'); params.push(imageGenKeyBound(fromMs)); }
  if (Number(toMs) > 0) { where.push('key < ?'); params.push(imageGenKeyBound(Number(toMs) + 1)); }
  if (status) { where.push(`json_extract(${IMAGEGEN_VAL}, '$.status') = ?`); params.push(String(status)); }
  if (model) { where.push(`json_extract(${IMAGEGEN_VAL}, '$.model') = ?`); params.push(String(model)); }
  if (source) { where.push(`json_extract(${IMAGEGEN_VAL}, '$.source') = ?`); params.push(String(source)); }
  if (Array.isArray(userIds)) {
    const ids = [...new Set(userIds.map((v) => String(v || '')).filter(Boolean))].slice(0, 300);
    if (!ids.length) return { keys: [], total: 0 };
    where.push(`CAST(json_extract(${IMAGEGEN_VAL}, '$.userId') AS TEXT) IN (${ids.map(() => '?').join(',')})`);
    params.push(...ids);
  }
  const kwRaw = String(keyword == null ? '' : keyword).trim().slice(0, 100);
  if (kwRaw) {
    const likeParam = '%' + likeEscape(kwRaw) + '%';
    const likeClause = IMAGEGEN_LIKE_FIELDS
      .map((field) => `COALESCE(json_extract(${IMAGEGEN_VAL}, '$.${field}'), '') LIKE ? ESCAPE '\\'`)
      .join(' OR ');
    let ftsKeys = [];
    if (imageGenFtsReady && kwRaw.length >= 3) {
      try {
        const quoted = '"' + kwRaw.replace(/"/g, '""') + '"';
        ftsKeys = db.prepare('SELECT recordKey FROM imagegen_fts WHERE imagegen_fts MATCH ?').all(quoted).map((r) => r.recordKey);
      } catch { ftsKeys = []; }
    }
    if (ftsKeys.length) {
      where.push(`(key IN (${ftsKeys.map(() => '?').join(',')}) OR (${likeClause}))`);
      params.push(...ftsKeys);
      for (let i = 0; i < IMAGEGEN_LIKE_FIELDS.length; i += 1) params.push(likeParam);
    } else {
      where.push(`(${likeClause})`);
      for (let i = 0; i < IMAGEGEN_LIKE_FIELDS.length; i += 1) params.push(likeParam);
    }
  }
  let keys = db.prepare(`SELECT key FROM kv WHERE ${where.join(' AND ')} ORDER BY key DESC`).all(...params).map((r) => r.key);
  const total = keys.length;
  const off = Math.max(0, Number(offset) || 0);
  const lim = Math.max(0, Number(limit) || 0);
  keys = lim > 0 ? keys.slice(off, off + lim) : keys.slice(off);
  return { keys, total };
}

export async function kvImageGenDistinctModels() {
  return db
    .prepare(`SELECT DISTINCT json_extract(${IMAGEGEN_VAL}, '$.model') AS m FROM kv WHERE key GLOB 'imagegen_*' ORDER BY m ASC`)
    .all()
    .map((r) => String(r.m || ''))
    .filter(Boolean);
}

// 指定时间之后已有生成记录覆盖的 computeId 集合（用于和算力流水对账，发现「有扣费但记录缺失」）。
export async function kvImageGenComputeIdsSince(fromMs = 0) {
  const sql = `SELECT DISTINCT json_extract(${IMAGEGEN_VAL}, '$.computeId') AS cid FROM kv
    WHERE key GLOB 'imagegen_*' ${Number(fromMs) > 0 ? 'AND key >= ?' : ''}`;
  const args = Number(fromMs) > 0 ? [imageGenKeyBound(fromMs)] : [];
  return db.prepare(sql).all(...args).map((r) => String(r.cid || '')).filter(Boolean);
}

// 通用：按 JSON 字段等值过滤某前缀的 key（如 compute_ 里 reason='AI 全能设计'）。
export async function kvListKeysByJsonEquals(prefix, jsonPath, value) {
  const rows = db
    .prepare(`SELECT key FROM kv WHERE key GLOB ? AND json_extract(${IMAGEGEN_VAL}, ?) = ? ORDER BY key ASC`)
    .all(`${String(prefix || '')}*`, String(jsonPath || ''), value);
  return rows.map((r) => r.key);
}

// 按手机号/昵称/微信号/邮箱模糊查用户 ID（user_/reg_ 键，返回去重后的 userId）。
export async function kvImageGenSearchUserIds(keyword) {
  const kwRaw = String(keyword == null ? '' : keyword).trim().slice(0, 60);
  if (!kwRaw) return [];
  const p = '%' + likeEscape(kwRaw) + '%';
  const rows = db
    .prepare(`SELECT key FROM kv WHERE (key GLOB 'user_*' OR key GLOB 'reg_*') AND (
      COALESCE(json_extract(${IMAGEGEN_VAL}, '$.phone'), '') LIKE ? ESCAPE '\\'
      OR COALESCE(json_extract(${IMAGEGEN_VAL}, '$.name'), '') LIKE ? ESCAPE '\\'
      OR COALESCE(json_extract(${IMAGEGEN_VAL}, '$.wechat'), '') LIKE ? ESCAPE '\\'
      OR COALESCE(json_extract(${IMAGEGEN_VAL}, '$.email'), '') LIKE ? ESCAPE '\\'
      OR key LIKE ? ESCAPE '\\'
    )`)
    .all(p, p, p, p, p);
  const ids = new Set();
  for (const row of rows) {
    const key = String(row.key || '');
    const prefix = key.startsWith('user_') ? 'user_' : (key.startsWith('reg_') ? 'reg_' : '');
    if (!prefix) continue;
    const id = key.slice(prefix.length);
    if (id) ids.add(id);
  }
  return [...ids];
}

// ===== 原子增减（通用，单语句原子，杜绝客户端读改写超卖）=====
// jsonPath 形如 '$.points'；返回更新后的整个 JSON 对象，失败（key 不存在）返回 null。
export async function kvAdjustJSON(key, jsonPath, delta) {
  const k = safeKey(key);
  const r = db
    .prepare(
      `UPDATE kv SET value = json_set(value, ?, json_extract(value, ?) + ?)
       WHERE key = ? RETURNING value`
    )
    .get(jsonPath, jsonPath, delta, k);
  if (!r) return null;
  try {
    return JSON.parse(r.value);
  } catch {
    return null;
  }
}

// ===== 算力余额原子扣减 / 增加（根除超卖，P1 收敛）=====
// kvDeductPoints：原子扣减；余额不足时整条 UPDATE 不生效（WHERE points>=amount），
//   绝不超卖、绝不扣成负数。返回 { ok:true, points:新余额 } 或
//   { ok:false, reason:'insufficient'|'invalid'|'parse', points:当前余额 }。
// kvAddPoints：原子增加（充值/赠送），返回 { ok, points }。
// COALESCE(...,0)：points 字段缺失时按 0 处理，避免 json_extract 返回 null 把余额写成 null。
// 单 UPDATE 语句由 SQLite 串行化执行，天然互斥，并发安全。
export async function kvDeductPoints(key, amount) {
  const k = safeKey(key);
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, reason: 'invalid' };
  const update = db.prepare(
    `UPDATE kv SET value = json_set(value, '$.points', COALESCE(json_extract(value, '$.points'), 0) - ?)
     WHERE key = ? AND COALESCE(json_extract(value, '$.points'), 0) >= ?
     RETURNING value`
  );
  const syncReg = db.prepare(
    `UPDATE kv SET value = json_set(value, '$.points', ?)
     WHERE key = ?`
  );
  const r = db.transaction(() => {
    const updated = update.get(amt, k, amt);
    if (updated && k.startsWith('user_')) {
      const obj = JSON.parse(updated.value);
      syncReg.run(obj.points ?? 0, 'reg_' + k.slice('user_'.length));
    }
    return updated;
  })();
  if (!r) {
    // 多半是余额不足；回读当前余额供前端提示
    const cur = db.prepare('SELECT value FROM kv WHERE key = ?').get(k);
    let points = 0;
    if (cur) {
      try { points = JSON.parse(cur.value).points ?? 0; } catch { /* ignore */ }
    }
    return { ok: false, reason: 'insufficient', points };
  }
  try {
    const obj = JSON.parse(r.value);
    return { ok: true, points: obj.points ?? 0, user: obj };
  } catch {
    return { ok: false, reason: 'parse' };
  }
}

export async function kvAddPoints(key, amount) {
  const k = safeKey(key);
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, reason: 'invalid' };
  const update = db.prepare(
    `UPDATE kv SET value = json_set(value, '$.points', COALESCE(json_extract(value, '$.points'), 0) + ?)
     WHERE key = ?
     RETURNING value`
  );
  const syncReg = db.prepare(
    `UPDATE kv SET value = json_set(value, '$.points', ?)
     WHERE key = ?`
  );
  const r = db.transaction(() => {
    const updated = update.get(amt, k);
    if (updated && k.startsWith('user_')) {
      const obj = JSON.parse(updated.value);
      syncReg.run(obj.points ?? 0, 'reg_' + k.slice('user_'.length));
    }
    return updated;
  })();
  if (!r) return { ok: false, reason: 'notfound' };
  try {
    const obj = JSON.parse(r.value);
    return { ok: true, points: obj.points ?? 0, user: obj };
  } catch {
    return { ok: false, reason: 'parse' };
  }
}

// 优雅关闭（若 server 需要）
export function closeKV() {
  try {
    db.close();
  } catch {
    /* ignore */
  }
}
