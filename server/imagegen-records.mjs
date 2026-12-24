// AI全能设计 · 图片生成记录（后台「生成历史」与用户端「我的图片资产 / 生成记录」共用）
//
// 数据口径：
//   · 每次用户提交生图（网页 / 小程序）以及后台测试生图，都落一条 `imagegen_<id>` 记录（KV 按条存）；
//     `id = <发起毫秒时间戳>_<8位随机hex>`，key 天然按时间排序，时间范围查询可直接走主键范围。
//   · 状态三态：success（成功）/ failed（已扣费但生成失败，通常已退款）/ blocked（未扣费即被拦截：参数、算力不足、停用等）。
//   · 异常不单独占状态：`anomaly` 标记 `refund_failed`（扣费成功但退款失败）或 `record_missing`
//     （算力流水存在但记录落库失败）——后台列表会从算力流水补出缺失行，保证与算力中心逐条对账。
//   · 保留 90 天：记录、缩略图、生成原图；原图若被用户资产库/灵感广场引用则不删（避免破坏用户资产）。
//   · 缩略图单独存 `imagegen-thumbs/`，原图清理后列表/详情仍可显示缩略图。
//   · 记录写入异步执行（不阻塞用户出图）；极端情况下记录缺失由算力流水对账兜底。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';

export const IMAGEGEN_RETENTION_DAYS = 90;
export const IMAGEGEN_RETENTION_MS = IMAGEGEN_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const RECORD_PREFIX = 'imagegen_';
const THUMB_DIRNAME = 'imagegen-thumbs';
const THUMB_PREFIX = THUMB_DIRNAME + '/';
const THUMB_KEY_RE = /^imagegen-thumbs\/[A-Za-z0-9._-]{1,120}$/;
const RECORD_ID_RE = /^\d{13}_[a-z0-9]{6,16}$/;
const TRACKING_KEY = 'imageGenRecordTrackingSince';
const BLOB_PATH = '/api/blob/serve';

const VALID_STATUS = new Set(['success', 'failed', 'blocked']);
const VALID_SOURCE = new Set(['web', 'miniapp', 'admin_test']);

const clip = (value, max) => {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max) : text;
};

export function newImageGenRecordId(startedAtMs = Date.now()) {
  return `${Math.floor(Number(startedAtMs) || Date.now())}_${crypto.randomBytes(4).toString('hex')}`;
}

export function imageGenRecordKey(id) {
  return RECORD_PREFIX + String(id || '');
}

export function detectImageGenClient(req) {
  const h = (req && req.headers) || {};
  const miniapp = String(h['x-miniapp-environment'] || h['x-miniapp-version'] || '').trim();
  return miniapp ? 'miniapp' : 'web';
}

export async function ensureImageGenTrackingSince(KV) {
  try {
    const cur = await KV.kvGet(TRACKING_KEY);
    if (cur !== null && cur !== undefined && cur !== '') {
      const num = typeof cur === 'number' ? cur : Date.parse(String(cur));
      if (Number.isFinite(num) && num > 0) return num;
    }
    const now = Date.now();
    await KV.kvPut(TRACKING_KEY, now);
    return now;
  } catch {
    return 0;
  }
}

function parseBlobKey(rawUrl) {
  const text = String(rawUrl || '').trim();
  if (!text) return '';
  try {
    const parsed = new URL(text, 'https://usunai.local');
    if (parsed.pathname !== BLOB_PATH) return '';
    return String(parsed.searchParams.get('key') || '');
  } catch {
    return '';
  }
}

function safeAbs(DATA_DIR, key) {
  const root = path.resolve(DATA_DIR);
  const fp = path.resolve(root, String(key || ''));
  if (!fp.startsWith(root + path.sep)) return '';
  return fp;
}

async function makeThumbFile(srcPath, DATA_DIR, thumbKey) {
  try {
    if (!srcPath || !fs.existsSync(srcPath)) return '';
    const dest = safeAbs(DATA_DIR, thumbKey);
    if (!dest) return '';
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    await sharp(srcPath)
      .rotate()
      .resize({ width: 360, height: 360, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 72 })
      .toFile(dest);
    return `${BLOB_PATH}?key=${encodeURIComponent(thumbKey)}`;
  } catch (e) {
    console.warn('[imagegen-record] thumbnail failed:', e && (e.message || e));
    return '';
  }
}

async function makeThumbBuffer(buffer, DATA_DIR, thumbKey) {
  try {
    if (!buffer || !buffer.length) return '';
    const dest = safeAbs(DATA_DIR, thumbKey);
    if (!dest) return '';
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    await sharp(buffer)
      .rotate()
      .resize({ width: 240, height: 240, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 70 })
      .toFile(dest);
    return `${BLOB_PATH}?key=${encodeURIComponent(thumbKey)}`;
  } catch (e) {
    console.warn('[imagegen-record] ref thumbnail failed:', e && (e.message || e));
    return '';
  }
}

// 异步落库：先生成结果缩略图 / 参考图缩略图，再写 KV；任何失败只记日志，不影响用户请求。
export function queueImageGenRecord({ KV, DATA_DIR, record, resultUrl = '', refImages = null }) {
  const task = (async () => {
    try {
      if (!record || !record.id) return;
      const out = { ...record };
      if (out.status === 'success' && resultUrl) {
        const outKey = parseBlobKey(resultUrl);
        if (outKey) {
          out.outputKey = outKey;
          const srcPath = safeAbs(DATA_DIR, outKey);
          const thumbUrl = await makeThumbFile(srcPath, DATA_DIR, `${THUMB_PREFIX}${out.id}_out.jpg`);
          if (thumbUrl) out.thumbUrl = thumbUrl;
        }
      }
      if (Array.isArray(refImages) && refImages.length) {
        const thumbs = [];
        for (let i = 0; i < refImages.length && i < 9; i += 1) {
          const item = refImages[i];
          const raw = item && item.data ? String(item.data) : '';
          if (!raw) continue;
          let buf = null;
          try { buf = Buffer.from(raw, 'base64'); } catch { buf = null; }
          const thumbUrl = await makeThumbBuffer(buf, DATA_DIR, `${THUMB_PREFIX}${out.id}_ref${i}.jpg`);
          if (thumbUrl) thumbs.push(thumbUrl);
        }
        if (thumbs.length) out.refThumbs = thumbs;
      }
      await KV.kvPut(imageGenRecordKey(out.id), out);
    } catch (e) {
      console.warn('[imagegen-record] save failed:', e && (e.message || e));
    }
  })();
  task.catch(() => {});
  return task;
}

function mapBatched(items, fn, batchSize = 100) {
  const out = new Array(items.length);
  const run = async () => {
    for (let offset = 0; offset < items.length; offset += batchSize) {
      const slice = items.slice(offset, offset + batchSize);
      const values = await Promise.all(slice.map((item) => fn(item)));
      for (let i = 0; i < values.length; i += 1) out[offset + i] = values[i];
    }
  };
  return run().then(() => out);
}

async function readRecordsByKeys(KV, keys) {
  const values = await mapBatched(keys, (key) => KV.kvGet(key).catch(() => null));
  const list = [];
  for (let i = 0; i < keys.length; i += 1) {
    const rec = values[i];
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
    list.push(rec);
  }
  return list;
}

// ===== 与算力流水对账（缺失记录补行）=====
async function loadComputeImageGenLedger(KV, { fromMs, toMs }) {
  const [consumeKeys, refundKeys] = await Promise.all([
    KV.kvListKeysByJsonEquals('compute_', '$.reason', 'AI 全能设计').catch(() => []),
    KV.kvListKeysByJsonEquals('compute_', '$.reason', 'AI 全能设计失败退款').catch(() => []),
  ]);
  const [consumeVals, refundVals] = await Promise.all([
    mapBatched(consumeKeys, (key) => KV.kvGet(key).catch(() => null)),
    mapBatched(refundKeys, (key) => KV.kvGet(key).catch(() => null)),
  ]);
  const inRange = (iso) => {
    const ts = Date.parse(iso || '');
    return Number.isFinite(ts) && ts >= fromMs && ts <= toMs;
  };
  const consumes = [];
  for (const rec of consumeVals) {
    if (!rec || typeof rec !== 'object' || rec.type !== 'consume') continue;
    if (!inRange(rec.createdAt)) continue;
    consumes.push(rec);
  }
  const refunds = [];
  const refundByRequest = new Map();
  for (const rec of refundVals) {
    if (!rec || typeof rec !== 'object' || rec.type !== 'refund') continue;
    // refundByRequest 不按时间窗裁：消费在窗口内、退款稍晚几秒（跨零点/跨筛选边界）也必须对上
    const rid = rec.meta && rec.meta.refundFor ? String(rec.meta.refundFor) : '';
    if (rid) refundByRequest.set(rid, rec);
    if (!inRange(rec.createdAt)) continue;
    refunds.push(rec);
  }
  // 老流水消费记录没有 meta.requestId：通过 native_usage_<rid> 幂等标记反查 requestId
  let needMarker = false;
  for (const rec of consumes) {
    if (!(rec.meta && rec.meta.requestId)) { needMarker = true; break; }
  }
  const computeIdToRequestId = new Map();
  if (needMarker) {
    try {
      const markerKeys = await KV.kvListKeysByJsonEquals('native_usage_', '$.computeRecord.reason', 'AI 全能设计');
      const markerVals = await mapBatched(markerKeys, (key) => KV.kvGet(key).catch(() => null));
      for (let i = 0; i < markerKeys.length; i += 1) {
        const m = markerVals[i];
        const cid = m && m.computeRecord && m.computeRecord.id ? String(m.computeRecord.id) : '';
        if (!cid) continue;
        const rid = String(markerKeys[i]).slice('native_usage_'.length);
        if (rid) computeIdToRequestId.set(cid, rid);
      }
    } catch { /* ignore */ }
  }
  return { consumes, refunds, computeIdToRequestId, refundByRequest };
}

function buildLegacyRows(ledger, { coveredIds, trackingSinceMs }) {
  const rows = [];
  for (const consume of ledger.consumes) {
    const cid = String(consume.id || '');
    if (!cid || coveredIds.has(cid)) continue;
    const meta = consume.meta && typeof consume.meta === 'object' ? consume.meta : {};
    const requestId = String(meta.requestId || ledger.computeIdToRequestId.get(cid) || '');
    const refund = requestId ? ledger.refundByRequest.get(requestId) : null;
    const ts = Date.parse(consume.createdAt || '') || 0;
    const isNew = trackingSinceMs > 0 && ts >= trackingSinceMs;
    const charged = Number.isFinite(Number(meta.chargedPoints)) ? Number(meta.chargedPoints) : (Number(consume.amount) || 0);
    rows.push({
      id: `legacy_${cid}`,
      legacy: true,
      computeId: cid,
      refundComputeId: refund ? String(refund.id || '') : '',
      userId: String(consume.userId || ''),
      source: 'legacy',
      status: refund ? 'failed' : 'success',
      model: String(meta.model || ''),
      resolution: String(meta.resolution || ''),
      aspectRatio: String(meta.aspectRatio || ''),
      prompt: '',
      promptLength: Number(meta.promptLength) || 0,
      refImageCount: Number(meta.refImageCount) || 0,
      refThumbs: [],
      thumbUrl: '',
      outputUrl: '',
      points: Number.isFinite(Number(meta.billablePoints)) ? Number(meta.billablePoints) : charged,
      chargedPoints: charged,
      refunded: !!refund,
      refundedPoints: refund ? Number(refund.amount) || 0 : 0,
      errorCode: refund ? 'IMAGE_LEGACY_FAILED' : '',
      errorMessage: refund ? '生成失败（历史流水，已退款）' : '',
      anomaly: isNew ? 'record_missing' : '',
      durationMs: null,
      createdAt: consume.createdAt || new Date(ts || Date.now()).toISOString(),
      createdAtMs: ts,
    });
  }
  return rows;
}

const SOURCE_NAMES = { web: '网页端', miniapp: '小程序', admin_test: '后台测试', legacy: '历史流水' };
const ANOMALY_TEXT = {
  refund_failed: '异常：扣费成功但退款失败',
  record_missing: '异常：记录落库失败（已从算力流水补全）',
};

function publicAdminItem(row, profile) {
  const isAdminTest = row.source === 'admin_test';
  const userName = isAdminTest ? '管理员测试' : ((profile && profile.nickname) || row.userName || '');
  const userPhone = isAdminTest ? '' : ((profile && profile.phone) || row.userPhone || '');
  return {
    id: row.id,
    userId: row.userId || '',
    userName,
    userPhone,
    source: row.source || 'web',
    sourceName: SOURCE_NAMES[row.source] || row.source || '',
    status: row.status,
    legacy: !!row.legacy,
    anomaly: row.anomaly || '',
    anomalyText: ANOMALY_TEXT[row.anomaly] || '',
    model: row.model || '',
    resolution: row.resolution || '',
    aspectRatio: row.aspectRatio || '',
    promptPreview: clip(row.prompt || '', 120),
    promptLength: Number(row.promptLength) || String(row.prompt || '').length,
    thumbUrl: row.thumbUrl || '',
    outputUrl: row.outputUrl || '',
    points: Number(row.points) || 0,
    chargedPoints: Number(row.chargedPoints) || 0,
    refunded: !!row.refunded,
    refundedPoints: Number(row.refundedPoints) || 0,
    errorCode: row.errorCode || '',
    errorMessage: clip(row.errorMessage || '', 160),
    durationMs: row.durationMs == null ? null : Number(row.durationMs) || 0,
    computeId: row.computeId || '',
    refundComputeId: row.refundComputeId || '',
    createdAt: row.createdAt || '',
  };
}

function publicDetailItem(row, profile) {
  const base = publicAdminItem(row, profile);
  return {
    ...base,
    prompt: row.prompt || '',
    refImageCount: Number(row.refImageCount) || 0,
    refThumbs: Array.isArray(row.refThumbs) ? row.refThumbs : [],
    outputKey: row.outputKey || '',
    finishedAt: row.finishedAt || '',
    requestId: row.requestId || '',
  };
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function parseTimeParam(value, fallback) {
  const num = Number(value);
  if (Number.isFinite(num) && num > 0) return Math.floor(num);
  return fallback;
}

// ===== 后台 / 用户接口 =====
export async function handleImageGenRecords(req, res, u, deps) {
  const KV = deps && deps.KV;
  const p = u.pathname;
  const isAdminPath = p === '/api/admin/image-gen/records' || p === '/api/admin/image-gen/records/detail';
  const isUserPath = p === '/api/image-gen/records';
  if (!isAdminPath && !isUserPath) return false;

  if (isAdminPath) {
    const session = deps.getSession(req);
    if (!deps.isAdminSession(session)) {
      sendJson(res, 401, { ok: false, msg: 'admin authentication required' });
      return true;
    }
  } else {
    const session = deps.getSession(req);
    if (!session || deps.isAdminSession(session)) {
      sendJson(res, 401, { ok: false, msg: 'user authentication required' });
      return true;
    }
    if (req.method !== 'GET') { sendJson(res, 405, { ok: false, msg: 'method not allowed' }); return true; }
  }

  try {
    if (p === '/api/admin/image-gen/records' && req.method === 'GET') {
      const now = Date.now();
      const minFrom = now - IMAGEGEN_RETENTION_MS;
      const rawTo = parseTimeParam(u.searchParams.get('toMs'), now);
      const rawFrom = parseTimeParam(u.searchParams.get('fromMs'), rawTo - IMAGEGEN_RETENTION_MS);
      let fromMs = Math.max(minFrom, rawFrom);
      let toMs = Math.max(fromMs, rawTo);
      const status = VALID_STATUS.has(String(u.searchParams.get('status') || '')) ? String(u.searchParams.get('status')) : '';
      const model = String(u.searchParams.get('model') || '').trim().slice(0, 120);
      const source = VALID_SOURCE.has(String(u.searchParams.get('source') || '')) ? String(u.searchParams.get('source')) : '';
      const keyword = String(u.searchParams.get('keyword') || '').trim().slice(0, 100);
      const page = Math.max(1, Number.parseInt(u.searchParams.get('page') || '1', 10) || 1);
      const pageSize = Math.min(100, Math.max(1, Number.parseInt(u.searchParams.get('pageSize') || '10', 10) || 10));

      const trackingSinceMs = await ensureImageGenTrackingSince(KV);
      const matchedUserIds = keyword ? await KV.kvImageGenSearchUserIds(keyword).catch(() => []) : [];

      // 1) 生成记录（SQLite 过滤；关键词走 FTS5 trigram + LIKE 兜底；关联到昵称/手机号的用户再并集一次）
      const baseQuery = { fromMs, toMs, status, model, source };
      const keySet = new Set();
      const first = await KV.kvImageGenQuery({ ...baseQuery, keyword });
      first.keys.forEach((key) => keySet.add(key));
      if (keyword && matchedUserIds.length) {
        const byUser = await KV.kvImageGenQuery({ ...baseQuery, keyword: '', userIds: matchedUserIds });
        byUser.keys.forEach((key) => keySet.add(key));
      }
      const recordKeys = [...keySet].sort().reverse();
      const records = await readRecordsByKeys(KV, recordKeys);

      // 2) 算力流水对账：算力中心有 AI 全能设计 消费但记录缺失 → 补一条「历史流水 / 异常」行
      const coveredIds = new Set(await KV.kvImageGenComputeIdsSince(fromMs).catch(() => []));
      const ledger = await loadComputeImageGenLedger(KV, { fromMs, toMs });
      let legacyRows = buildLegacyRows(ledger, { coveredIds, trackingSinceMs });
      if (status) legacyRows = legacyRows.filter((row) => row.status === status);
      if (model) legacyRows = legacyRows.filter((row) => row.model === model);
      if (source) legacyRows = legacyRows.filter((row) => row.source === source);
      if (keyword) {
        const kw = keyword.toLowerCase();
        legacyRows = legacyRows.filter((row) => matchedUserIds.includes(row.userId)
          || String(row.userId || '').toLowerCase().includes(kw)
          || String(row.model || '').toLowerCase().includes(kw));
      }

      const merged = [...records, ...legacyRows].sort((a, b) => {
        const ta = Number(a.createdAtMs) || Date.parse(a.createdAt || '') || 0;
        const tb = Number(b.createdAtMs) || Date.parse(b.createdAt || '') || 0;
        if (tb !== ta) return tb - ta;
        return String(b.id || '').localeCompare(String(a.id || ''));
      });

      const summary = {
        total: merged.length,
        success: 0,
        failed: 0,
        blocked: 0,
        anomaly: 0,
        legacy: 0,
        chargedPoints: 0,
        refundedPoints: 0,
        netPoints: 0,
      };
      for (const row of merged) {
        if (row.status === 'success') summary.success += 1;
        else if (row.status === 'failed') summary.failed += 1;
        else if (row.status === 'blocked') summary.blocked += 1;
        if (row.anomaly) summary.anomaly += 1;
        if (row.legacy) summary.legacy += 1;
        summary.chargedPoints += Number(row.chargedPoints) || 0;
        summary.refundedPoints += Number(row.refundedPoints) || 0;
      }
      summary.netPoints = summary.chargedPoints - summary.refundedPoints;

      const total = merged.length;
      const start = (page - 1) * pageSize;
      const pageRows = merged.slice(start, start + pageSize);
      const profileIds = [...new Set(pageRows.map((row) => String(row.userId || '')).filter((id) => id && id !== 'admin'))];
      const profiles = profileIds.length && deps.loadAdminUserProfiles
        ? await deps.loadAdminUserProfiles(profileIds)
        : new Map();
      const items = pageRows.map((row) => publicAdminItem(row, profiles.get(String(row.userId || ''))));
      const modelFacet = await KV.kvImageGenDistinctModels().catch(() => []);
      const models = [...new Set([...modelFacet, ...legacyRows.map((row) => row.model).filter(Boolean)])].sort();
      sendJson(res, 200, { ok: true, items, total, page, pageSize, summary, models });
      return true;
    }

    if (p === '/api/admin/image-gen/records/detail' && req.method === 'GET') {
      const id = String(u.searchParams.get('id') || '').trim().slice(0, 120);
      if (!id) { sendJson(res, 400, { ok: false, msg: '缺少记录 id' }); return true; }
      if (id.startsWith('legacy_')) {
        const computeId = id.slice('legacy_'.length);
        if (!/^\d{9,20}_[a-z0-9]{4,16}$/.test(computeId)) { sendJson(res, 400, { ok: false, msg: '记录 id 不合法' }); return true; }
        const trackingSinceMs = await ensureImageGenTrackingSince(KV);
        const compute = await KV.kvGet('compute_' + computeId).catch(() => null);
        if (!compute || typeof compute !== 'object') { sendJson(res, 404, { ok: false, msg: '记录不存在或已过期' }); return true; }
        if (compute.type !== 'consume' || compute.reason !== 'AI 全能设计') {
          sendJson(res, 404, { ok: false, msg: '记录不存在或已过期' });
          return true;
        }
        // 单条详情只取这条消费 + 它的退款（退款可能发生在消费之后任意时刻，不能用消费时间点附近的时间窗）
        const cMeta = compute.meta && typeof compute.meta === 'object' ? compute.meta : {};
        let requestId = String(cMeta.requestId || '');
        if (!requestId) {
          const markerKeys = await KV.kvListKeysByJsonEquals('native_usage_', '$.computeRecord.id', computeId).catch(() => []);
          if (markerKeys.length) requestId = String(markerKeys[0]).slice('native_usage_'.length);
        }
        let refund = null;
        if (requestId) {
          const refundKeys = await KV.kvListKeysByJsonEquals('compute_', '$.meta.refundFor', requestId).catch(() => []);
          for (const rk of refundKeys) {
            const candidate = await KV.kvGet(rk).catch(() => null);
            if (candidate && typeof candidate === 'object' && candidate.type === 'refund') { refund = candidate; break; }
          }
        }
        const ledger = {
          consumes: [compute],
          refunds: refund ? [refund] : [],
          computeIdToRequestId: requestId ? new Map([[computeId, requestId]]) : new Map(),
          refundByRequest: requestId && refund ? new Map([[requestId, refund]]) : new Map(),
        };
        const rows = buildLegacyRows(ledger, { coveredIds: new Set(), trackingSinceMs });
        const found = rows.find((row) => row.id === id);
        if (!found) { sendJson(res, 404, { ok: false, msg: '记录不存在或已过期' }); return true; }
        const profiles = deps.loadAdminUserProfiles ? await deps.loadAdminUserProfiles([found.userId]) : new Map();
        sendJson(res, 200, { ok: true, item: publicDetailItem(found, profiles.get(String(found.userId || ''))) });
        return true;
      }
      if (!RECORD_ID_RE.test(id)) { sendJson(res, 400, { ok: false, msg: '记录 id 不合法' }); return true; }
      const record = await KV.kvGet(imageGenRecordKey(id)).catch(() => null);
      if (!record || typeof record !== 'object') { sendJson(res, 404, { ok: false, msg: '记录不存在或已过期' }); return true; }
      const profiles = record.userId && record.userId !== 'admin' && deps.loadAdminUserProfiles
        ? await deps.loadAdminUserProfiles([record.userId])
        : new Map();
      sendJson(res, 200, { ok: true, item: publicDetailItem(record, profiles.get(String(record.userId || ''))) });
      return true;
    }

    if (p === '/api/image-gen/records' && req.method === 'GET') {
      const session = deps.getSession(req);
      const uid = String(session && session.userId || '');
      if (!uid) { sendJson(res, 401, { ok: false, msg: 'user authentication required' }); return true; }
      const page = Math.max(1, Number.parseInt(u.searchParams.get('page') || '1', 10) || 1);
      const pageSize = Math.min(50, Math.max(1, Number.parseInt(u.searchParams.get('pageSize') || '10', 10) || 10));
      const keyword = String(u.searchParams.get('keyword') || '').trim().slice(0, 100);
      const result = await KV.kvImageGenQuery({ userIds: [uid], keyword });
      const keys = result.keys || [];
      const total = Number(result.total) || keys.length;
      const pageKeys = keys.slice((page - 1) * pageSize, page * pageSize);
      const records = await readRecordsByKeys(KV, pageKeys);
      const items = records.map((row) => ({
        id: row.id,
        status: row.status,
        createdAt: row.createdAt || '',
        model: row.model || '',
        resolution: row.resolution || '',
        aspectRatio: row.aspectRatio || '',
        prompt: row.prompt || '',
        refImageCount: Number(row.refImageCount) || 0,
        refThumbs: Array.isArray(row.refThumbs) ? row.refThumbs : [],
        thumbUrl: row.thumbUrl || '',
        outputUrl: row.outputUrl || '',
        points: Number(row.points) || 0,
        chargedPoints: Number(row.chargedPoints) || 0,
        refunded: !!row.refunded,
        refundedPoints: Number(row.refundedPoints) || 0,
        errorCode: row.errorCode || '',
        errorMessage: row.errorMessage || '',
        durationMs: row.durationMs == null ? null : Number(row.durationMs) || 0,
      }));
      sendJson(res, 200, { ok: true, items, total, page, pageSize });
      return true;
    }

    sendJson(res, 404, { ok: false, msg: '接口不存在' });
    return true;
  } catch (error) {
    console.error('[imagegen-records] CRASH err=' + (error && (error.stack || error.message || error)));
    sendJson(res, 500, { ok: false, msg: '生成记录加载失败' });
    return true;
  }
}

// ===== 90 天保留：清理记录 + 缩略图 + 生成原图（被资产库/灵感广场引用的原图保留）=====
async function collectProtectedUploadKeys(KV) {
  const set = new Set();
  const scanText = (text) => {
    const re = /\/api\/blob\/serve\?key=([A-Za-z0-9%._\-/]+)/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      let key = '';
      try { key = decodeURIComponent(m[1]); } catch { key = m[1]; }
      if (key.startsWith('uploads/')) set.add(key);
    }
  };
  try {
    const assetKeys = await KV.kvList('assets_', 0);
    const values = await mapBatched(assetKeys, (key) => KV.kvGet(key).catch(() => null));
    for (const value of values) {
      if (value) scanText(JSON.stringify(value));
    }
  } catch { /* ignore */ }
  try {
    const plaza = await KV.kvGet('inspirationPlaza').catch(() => null);
    if (plaza) scanText(JSON.stringify(plaza));
  } catch { /* ignore */ }
  return set;
}

function safeUnlink(DATA_DIR, key) {
  try {
    const fp = safeAbs(DATA_DIR, key);
    if (!fp) return false;
    if (fs.existsSync(fp)) { fs.unlinkSync(fp); return true; }
  } catch { /* ignore */ }
  return false;
}

export async function cleanupExpiredImageGen({ KV, DATA_DIR, now = Date.now() }) {
  const cutoff = now - IMAGEGEN_RETENTION_MS;
  const stats = { records: 0, thumbs: 0, images: 0, orphanImages: 0, orphanThumbs: 0 };
  const keys = await KV.kvList(RECORD_PREFIX, 0);
  const values = await mapBatched(keys, (key) => KV.kvGet(key).catch(() => null));
  const expired = [];
  const activeOutputKeys = new Set();
  for (let i = 0; i < keys.length; i += 1) {
    const rec = values[i];
    if (!rec || typeof rec !== 'object') continue;
    const ts = Number(rec.createdAtMs) || Date.parse(rec.createdAt || '') || 0;
    if (ts && ts < cutoff) { expired.push({ key: keys[i], rec }); continue; }
    const outKey = rec.outputKey || parseBlobKey(rec.outputUrl);
    if (outKey) activeOutputKeys.add(outKey);
  }
  const protectedKeys = await collectProtectedUploadKeys(KV);
  for (const { key, rec } of expired) {
    await KV.kvDelete(key).catch(() => {});
    stats.records += 1;
    const thumbKeys = new Set();
    for (const url of [rec.thumbUrl, ...(Array.isArray(rec.refThumbs) ? rec.refThumbs : [])]) {
      const tk = parseBlobKey(url);
      if (tk && THUMB_KEY_RE.test(tk)) thumbKeys.add(tk);
    }
    for (const tk of thumbKeys) {
      if (safeUnlink(DATA_DIR, tk)) stats.thumbs += 1;
    }
    const outKey = rec.outputKey || parseBlobKey(rec.outputUrl);
    if (outKey && outKey.startsWith('uploads/') && !protectedKeys.has(outKey) && safeUnlink(DATA_DIR, outKey)) {
      stats.images += 1;
    }
  }
  // 孤儿文件：超过 90 天且不被任何现存记录/资产/灵感广场引用的生成原图（uploads/gen-*）
  try {
    const uploadsDir = path.join(path.resolve(DATA_DIR), 'uploads');
    if (fs.existsSync(uploadsDir)) {
      for (const name of fs.readdirSync(uploadsDir)) {
        if (!/^gen-/.test(name)) continue;
        const key = 'uploads/' + name;
        if (protectedKeys.has(key) || activeOutputKeys.has(key)) continue;
        const fp = path.join(uploadsDir, name);
        try {
          const st = fs.statSync(fp);
          if (st.isFile() && st.mtimeMs < cutoff) {
            fs.unlinkSync(fp);
            stats.orphanImages += 1;
          }
        } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
  // 缩略图目录：超过 90 天的一律删除（记录本身同期过期）
  try {
    const thumbsDir = path.join(path.resolve(DATA_DIR), THUMB_DIRNAME);
    if (fs.existsSync(thumbsDir)) {
      for (const name of fs.readdirSync(thumbsDir)) {
        const fp = path.join(thumbsDir, name);
        try {
          const st = fs.statSync(fp);
          if (st.isFile() && st.mtimeMs < cutoff) {
            fs.unlinkSync(fp);
            stats.orphanThumbs += 1;
          }
        } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
  return stats;
}

export function startImageGenRetentionJob({ KV, DATA_DIR, intervalMs = 6 * 60 * 60 * 1000 }) {
  const run = async () => {
    try {
      const stats = await cleanupExpiredImageGen({ KV, DATA_DIR });
      if (stats.records || stats.images || stats.thumbs || stats.orphanImages || stats.orphanThumbs) {
        console.log('[imagegen-retention]', JSON.stringify(stats));
      }
    } catch (e) {
      console.warn('[imagegen-retention] failed:', e && (e.message || e));
    }
  };
  const first = setTimeout(run, 30 * 1000);
  if (first.unref) first.unref();
  const timer = setInterval(run, intervalMs);
  if (timer.unref) timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
