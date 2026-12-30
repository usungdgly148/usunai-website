import crypto from 'node:crypto';
import { isNativePlatform } from './native-platforms.mjs';
import {
  VIRTUAL_PAY,
  buildVirtualPaymentParams,
  decryptPushMessage,
  extractEncrypt,
  isOrderPaidStatus,
  loadVirtualPayConfig,
  notifyProvideGoods,
  queryVirtualOrder,
  verifyMsgSignature,
  verifyPushSignature,
  virtualPayConfigured,
} from './wechat-virtual-pay.mjs';
import {
  buildPayParams,
  createJsapiOrder,
  decryptNotifyResource,
  loadPayConfig,
  queryOrderByOutTradeNo,
  wechatPayConfigured,
} from './wechat-pay.mjs';
import {
  PHONE_BIND_REQUIRED_CODE,
  TRIAL_ALREADY_PURCHASED_CODE,
  TRIAL_ALREADY_PURCHASED_MESSAGE,
  buildPlanPatch,
  hasPhoneBound,
  hasUsedTrial,
  hasVipAccess,
  isTrialPackage,
  isUserDisabled,
  phoneBindRequiredMessage,
} from './plan-access.mjs';
import { SHARE_CONFIG_KV_KEY, normalizeShareSettings } from './miniapp-share.mjs';
import { toHistoryMeta } from './history-meta.mjs';

const DEFAULT_PAGE_SIZE = 12;
const MAX_PAGE_SIZE = 100;
const MAX_RECORD_SCAN = 5000;

const AGENT_PUBLIC_FIELDS = [
  'id', 'kind', 'name', 'description', 'category', 'avatar', 'icon', 'iconColor',
  'desc', 'cardGradient', 'cardBg', 'gradientFrom', 'gradientTo', 'gradientAngle', 'maskOpacity',
  'cardStyle', 'glassCardOpacity',
  'tags', 'tutorialImage', 'tutorialUrl', 'tutorialTitle',
  'published', 'sortOrder', 'views', 'uses', 'works', 'rating', 'vip', 'featured',
  'priceType', 'priceRate', 'opening', 'suggestedQuestions', 'assetCategory',
];

const WORKFLOW_PUBLIC_FIELDS = [
  'id', 'kind', 'name', 'description', 'category', 'avatar', 'icon', 'iconColor',
  'desc', 'cardGradient', 'cardBg', 'gradientFrom', 'gradientTo', 'gradientAngle', 'maskOpacity',
  'cardStyle', 'glassCardOpacity',
  'tags', 'tutorialImage', 'tutorialUrl', 'tutorialTitle',
  'published', 'sortOrder', 'views', 'uses', 'works', 'rating', 'vip', 'featured',
  'priceType', 'priceRate', 'resultKind', 'formFields', 'outputFields', 'assetCategory',
];

const CATEGORY_PUBLIC_FIELDS = ['id', 'key', 'name', 'label', 'icon', 'color', 'miniappImage', 'miniappLink', 'sortOrder', 'published', 'groupId'];
const CATEGORY_GROUP_PUBLIC_FIELDS = ['id', 'key', 'name', 'label', 'sortOrder', 'published'];
const BANNER_PUBLIC_FIELDS = ['id', 'title', 'subtitle', 'image', 'imageUrl', 'link', 'linkUrl', 'sortOrder', 'published'];
const ANNOUNCEMENT_PUBLIC_FIELDS = ['id', 'version', 'title', 'content', 'type', 'link', 'linkUrl', 'startAt', 'endAt', 'publishedAt', 'createdAt', 'updatedAt', 'published'];

const NESTED_BLOCKED_FIELDS = new Set([
  'apikey', 'apikeyencrypted', 'privatekey', 'clientsecret', 'password', 'token',
  'accesstoken', 'refreshtoken', 'authorization', 'authproviderid', 'systemprompt',
  'baseurl', 'projectid', 'botid', 'workflowid', 'workspaceid',
]);

/**
 * 登录态指向的账号记录已不存在（注销账号 / 后台删用户留下的「孤儿身份」）。
 *
 * ⚠️ 必须返回 **401**，不能返回 404。
 * 原先这里返回 404 USER_NOT_FOUND「用户不存在」，但小程序客户端的
 * `needsSessionRefresh`（miniapp/src/services/api.ts）只把「401 / SESSION_REFRESH_CODES 里的 403」
 * 判为可通过重新登录恢复，404 不在其中；而 `ensureMiniappSession` 默认**复用本地缓存 token**、
 * 不会主动重登。于是「重新加载」永远拿着同一个旧 token 复现同一个 404，
 * 用户**永久卡在「暂时无法加载 / 用户不存在」页**（2026-09-16 线上实况）。
 *
 * 返回 401 后，客户端会走「丢弃 token → 静默重登 → 重试一次」，而登录侧本来就有
 * 「孤儿身份自愈」（miniapp-auth.mjs 用 kvResetOrphanWechatIdentity 把该身份重指向
 * 全新占位账号，等价于以该微信重新注册），用户无感。
 * ⇒ 自愈逻辑保持**唯一实现**，此处不重复造第二份。
 *
 * 附注：客户端的 `if (error.statusCode === 401) return true;` 对**任意** 401 都判为可恢复，
 * 所以线上已发布的旧版小程序同样受益，不必等客户端发版。
 */
function sendStaleSession(res, requestId) {
  sendJson(res, 401, errorEnvelope('USER_AUTH_REQUIRED', '登录态已失效，请重新进入', requestId), requestId);
}

function cleanNested(value) {
  if (Array.isArray(value)) return value.map(cleanNested);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !NESTED_BLOCKED_FIELDS.has(String(key).toLowerCase()))
    .map(([key, item]) => [key, cleanNested(item)]));
}

function pickPublic(value, fields) {
  if (!value || typeof value !== 'object') return null;
  const allowed = new Set(fields);
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => allowed.has(key))
    .map(([key, item]) => [key, cleanNested(item)]));
}

function toPublicContentItem(value, fields) {
  const item = pickPublic(value, fields);
  if (!item) return null;
  return {
    ...item,
    // Web cards store their public description in `desc`; keep the miniapp
    // contract consistent without exposing any connection credentials.
    description: String(item.description || item.desc || '').trim(),
  };
}

function asCollection(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') return Object.values(value);
  return [];
}

function isPublished(value) {
  return value && value.published !== false;
}

function bySortOrder(a, b) {
  return (Number(a?.sortOrder) || 0) - (Number(b?.sortOrder) || 0);
}

export function sanitizePublicContent(config = {}) {
  // 玻璃卡片透明度兜底（与网页端 resolveItemGlassCardOpacity → siteConfig.glassCardOpacity → 68 同口径）：
  // 单卡没配过时用全局 siteConfig.glassCardOpacity，避免小程序按自身默认值渲染出不同透明度。
  const rawGlassFallback = config?.siteConfig?.glassCardOpacity;
  const glassFallback = (rawGlassFallback === '' || rawGlassFallback === null || rawGlassFallback === undefined || !Number.isFinite(Number(rawGlassFallback)))
    ? 68
    : Math.max(10, Math.min(90, Math.round(Number(rawGlassFallback))));
  const withGlassOpacity = (item) => {
    if (!item || item.cardStyle !== 'glass') return item;
    const own = item.glassCardOpacity;
    if (own !== '' && own !== null && own !== undefined) return item;
    return { ...item, glassCardOpacity: glassFallback };
  };
  const agents = asCollection(config.agents)
    .filter((item) => item?.published === true)
    .map((item) => {
      const publicItem = toPublicContentItem(item, AGENT_PUBLIC_FIELDS);
      return publicItem ? withGlassOpacity({
        ...publicItem,
        supportsImages: isNativePlatform(item.platform) || item.supportsImages === true,
      }) : null;
    })
    .filter(Boolean)
    .sort(bySortOrder);
  const workflows = asCollection(config.workflows)
    .filter((item) => item?.published === true)
    .map((item) => withGlassOpacity(toPublicContentItem(item, WORKFLOW_PUBLIC_FIELDS)))
    .filter(Boolean)
    .sort(bySortOrder);
  const publishedIds = new Set([...agents, ...workflows].map((item) => String(item.id)));
  return {
    agents,
    workflows,
    categories: asCollection(config.categories).filter(isPublished)
      .map((item) => pickPublic(item, CATEGORY_PUBLIC_FIELDS)).filter(Boolean).sort(bySortOrder),
    categoryGroups: asCollection(config.categoryGroups).filter(isPublished)
      .map((item) => pickPublic(item, CATEGORY_GROUP_PUBLIC_FIELDS)).filter(Boolean).sort(bySortOrder),
    banners: asCollection(config.banners).filter(isPublished)
      .map((item) => pickPublic(item, BANNER_PUBLIC_FIELDS)).filter(Boolean).sort(bySortOrder),
    announcements: asCollection(config.announcements).filter(isPublished)
      .sort((a, b) => String(b.publishedAt || b.updatedAt || b.createdAt || b.startAt || '').localeCompare(String(a.publishedAt || a.updatedAt || a.createdAt || a.startAt || '')))
      .map((item) => pickPublic(item, ANNOUNCEMENT_PUBLIC_FIELDS)).filter(Boolean),
    recommended: asCollection(config.recommended).map(String).filter((id) => publishedIds.has(id)),
    // 算力充值套餐（个人中心「算力充值」弹窗）：仅已上架、按 sortOrder；供展示，不含支付
    computePackages: asCollection(config.computePackages)
      .filter(isPublished)
      .sort(bySortOrder)
      .map((item) => ({
        id: String(item?.id || ''),
        name: String(item?.name || ''),
        points: Number(item?.points) || 0,
        price: Number(item?.price) || 0,
        validDays: Number(item?.validDays) || 0,
        validFrom: item?.validFrom || null,
        sortOrder: Number(item?.sortOrder) || 0,
      }))
      .filter((item) => item.id && item.name),
    // 充值须知（多行文本，pre-line 展示）
    rechargeInfo: typeof config.rechargeInfo === 'string' ? config.rechargeInfo : '',
    // 联系客服（人工充值）：二维码相对路径由客户端拼 API_BASE，lines 为说明文案
    customerService: config.customerService && typeof config.customerService === 'object'
      ? {
          enabled: config.customerService.enabled !== false,
          qr: typeof config.customerService.qr === 'string'
            ? (/^(https?:\/\/|\/)/.test(config.customerService.qr) ? config.customerService.qr : '')
            : '',
          lines: Array.isArray(config.customerService.lines)
            ? config.customerService.lines.map(String).filter(Boolean).slice(0, 8)
            : [],
        }
      : { enabled: false, qr: '', lines: [] },
    // 分享设置（转发卡片标题 / 落地路径 / 配图）：后台「小程序设置」可改，改完不用发版。
    // 小程序端在「分享那一刻」从本地缓存同步取值（见 miniapp/src/utils/share.ts）——
    // 分享回调不能发请求，所以必须提前随内容一起下发并按 5 分钟 TTL 缓存。
    // 恒返回三个字符串（空串 = 未配置，客户端回退内置默认），别让客户端去判 null。
    shareSettings: normalizeShareSettings(config.shareSettings),
  };
}

export function parsePagination(searchParams) {
  const rawPage = Number(searchParams?.get?.('page'));
  const rawPageSize = Number(searchParams?.get?.('pageSize'));
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const pageSize = Number.isInteger(rawPageSize) && rawPageSize > 0
    ? Math.min(rawPageSize, MAX_PAGE_SIZE)
    : DEFAULT_PAGE_SIZE;
  return { page, pageSize };
}

export function paginate(items, { page, pageSize }) {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const start = (page - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    pagination: { page, pageSize, total, totalPages },
  };
}

export function successEnvelope(data, requestId, meta = {}) {
  return { ok: true, data, meta: { requestId, timestamp: new Date().toISOString(), ...meta } };
}

export function errorEnvelope(code, message, requestId) {
  return { ok: false, error: { code, message }, meta: { requestId, timestamp: new Date().toISOString() } };
}

export function requestIdFor(req) {
  const supplied = String(req.headers?.['x-request-id'] || '').trim();
  return /^[a-zA-Z0-9._:-]{8,128}$/.test(supplied) ? supplied : crypto.randomUUID();
}

export function sendJson(res, statusCode, payload, requestId, cacheControl = 'no-store') {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('X-Request-Id', requestId);
  res.end(JSON.stringify(payload));
}

export function safeUser(reg, user, getPlanValidity) {
  const merged = { ...(reg || {}), ...(user || {}) };
  delete merged.password;
  const validity = getPlanValidity(merged);
  return {
    id: merged.id,
    name: merged.name || merged.nickname || '',
    nickname: merged.nickname || merged.name || '',
    avatar: merged.avatar || '',
    // 微信头像单独下发：用户没设过头像时前端用它兜底 —— 与网页端 (avatar || wechatAvatar) 同规则。
    // 不下发这个字段的话，同一个账号会出现「网页显示微信头像、小程序显示昵称首字」的新不一致。
    wechatAvatar: merged.wechatAvatar || '',
    email: merged.email || '',
    phone: merged.phone || '',
    provider: merged.provider || '',
    status: merged.status || 'active',
    // 账号是否停用（AI 消耗权限门禁）：判定口径同 server/plan-access.mjs。
    // 前端只拿它做「点下去那一刻」的预判；真正的闸门在 server/index.mjs 与 miniapp-runtime.mjs。
    disabled: isUserDisabled(merged),
    points: Math.max(0, Number(merged.points) || 0),
    balance: Math.max(0, Number(merged.balance) || 0),
    planValidFrom: merged.planValidFrom || null,
    planValidDays: Number.isFinite(Number(merged.planValidDays)) ? Number(merged.planValidDays) : null,
    validTo: validity.validTo,
    expired: validity.expired,
    hasPassword: !!(merged.hasPassword || reg?.password),
    // 是否已绑定手机号 —— 付费功能门禁的**客户端预判**依据（真正的闸门仍在服务端）。
    // ⚠️ 与门禁同源：hasPhoneBound(reg) 只看 reg_.phone，不看微信身份的 bindingState
    //（bindingState 的语义是「有没有绑到已有网站账号」，与手机号无关）。
    phoneBound: hasPhoneBound(reg),
    // 是否具备使用「VIP 专享」智能体/工作流的资格（判定口径见 server/plan-access.mjs）。
    // 前端只做「进页/提交前」的本地预判，真正的闸门在服务端运行接口，前端拿到 false 才弹升级引导。
    vipAccess: hasVipAccess(merged, validity),
    // 「免费试用」是否已用过（买过一次就置位）：充值页据此把试用套餐标成「已购买」。
    trialPurchased: hasUsedTrial(merged),
  };
}

function timestampOf(item) {
  return Date.parse(item?.updatedAt || item?.createdAt || item?.time || item?.timestamp || '') || Number(item?.createdAt) || 0;
}

async function loadUserRecords(KV, prefix, userId) {
  const uid = String(userId);
  // 优先走 userId 索引按用户列举记录 key（不随全站记录数变慢）；旧测试/适配器无此方法时退回原列举。
  const keys = typeof KV.kvListRecordKeysByUser === 'function'
    ? await KV.kvListRecordKeysByUser(prefix, uid, MAX_RECORD_SCAN)
    : await KV.kvList(prefix, MAX_RECORD_SCAN);
  const rows = await Promise.all(keys.map((key) => KV.kvGet(key)));
  return rows.filter((item) => item && String(item.userId || '') === uid).sort((a, b) => timestampOf(b) - timestampOf(a));
}

function filterItems(items, searchParams) {
  // 小程序客户端用 category（分类 tab）与 keyword（搜索词）过滤；兼容网页端 type / q 的旧命名。
  const category = String(searchParams.get('category') || searchParams.get('type') || '').trim().toLowerCase();
  const query = String(searchParams.get('keyword') || searchParams.get('q') || '').trim().toLowerCase();
  return items.filter((item) => {
    if (category && category !== 'task') {
      const raw = String(item.type || item.kind || item.category || '').toLowerCase();
      const match = raw === category || (category === 'copy' && raw === 'soft');
      if (!match) return false;
    }
    if (!query) return true;
    return JSON.stringify(item).toLowerCase().includes(query);
  });
}

function userSession(req, res, requestId, { getSession, isAdminSession }) {
  const session = getSession(req);
  if (!session || isAdminSession(session)) {
    sendJson(res, session ? 403 : 401, errorEnvelope('USER_AUTH_REQUIRED', '需要用户登录', requestId), requestId);
    return null;
  }
  if (session.client !== 'miniapp' || !session.identityKey) {
    sendJson(res, 403, errorEnvelope('MINIAPP_SESSION_REQUIRED', '需要小程序登录状态', requestId), requestId);
    return null;
  }
  return session;
}

async function updateProfile(req, res, requestId, session, deps) {
  const { KV, sanitizeId, getPlanValidity } = deps;
  const body = await deps.readBody(req);
  const name = body && typeof body.name === 'string' ? body.name.trim() : '';
  const avatar = body && typeof body.avatar === 'string' ? body.avatar.trim() : '';
  const hasName = name !== '';
  const hasAvatar = avatar !== '';
  if (!hasName && !hasAvatar) {
    sendJson(res, 400, errorEnvelope('NOTHING_TO_UPDATE', '没有需要更新的内容', requestId), requestId);
    return;
  }
  if (hasName && (name.length < 1 || name.length > 40)) {
    sendJson(res, 400, errorEnvelope('INVALID_NAME', '昵称长度需在 1~40 字之间', requestId), requestId);
    return;
  }
  if (hasAvatar && !/^(data:image\/|https?:\/\/)/i.test(avatar)) {
    sendJson(res, 400, errorEnvelope('INVALID_AVATAR', '头像格式不正确', requestId), requestId);
    return;
  }
  // base64 头像上限 ~1MB（避免超大 data URL 撑爆 KV 记录）
  if (hasAvatar && avatar.length > 1200 * 1024) {
    sendJson(res, 400, errorEnvelope('AVATAR_TOO_LARGE', '头像图片过大，请压缩后重试', requestId), requestId);
    return;
  }
  const safeId = sanitizeId(String(session.userId || ''));
  const [reg, user] = await Promise.all([
    KV.kvGet('reg_' + safeId),
    KV.kvGet('user_' + safeId),
  ]);
  if (!reg && !user) {
    sendStaleSession(res, requestId);
    return;
  }
  const nextReg = { ...(reg || {}), id: String(session.userId) };
  const nextUser = { ...(user || {}), id: String(session.userId) };
  if (hasName) { nextReg.name = name; nextUser.name = name; }
  if (hasAvatar) { nextReg.avatar = avatar; nextUser.avatar = avatar; }
  await Promise.all([KV.kvPut('reg_' + safeId, nextReg), KV.kvPut('user_' + safeId, nextUser)]);
  sendJson(res, 200, successEnvelope(safeUser(nextReg, nextUser, getPlanValidity), requestId), requestId);
}

async function changePassword(req, res, requestId, session, deps) {
  const { KV, sanitizeId, hashPassword, verifyPassword } = deps;
  const body = await deps.readBody(req);
  const oldPassword = String((body && body.oldPassword) || '');
  const newPassword = String((body && body.newPassword) || '');
  if (!newPassword || newPassword.length < 6) {
    sendJson(res, 400, errorEnvelope('PASSWORD_TOO_SHORT', '新密码至少 6 位', requestId), requestId);
    return;
  }
  const safeId = sanitizeId(String(session.userId || ''));
  const reg = await KV.kvGet('reg_' + safeId);
  if (!reg || !reg.password) {
    sendJson(res, 400, errorEnvelope('PASSWORD_NOT_SET', '该账号未设置登录密码（微信登录），暂不支持修改', requestId), requestId);
    return;
  }
  if (!verifyPassword(oldPassword, reg.password)) {
    sendJson(res, 401, errorEnvelope('OLD_PASSWORD_WRONG', '原密码错误', requestId), requestId);
    return;
  }
  const updated = { ...reg, password: hashPassword(newPassword) };
  await KV.kvPut('reg_' + safeId, updated);
  const user = await KV.kvGet('user_' + safeId);
  if (user) await KV.kvPut('user_' + safeId, { ...user, hasPassword: true });
  sendJson(res, 200, successEnvelope({ ok: true }, requestId), requestId);
}

// ============ 算力充值：微信虚拟支付（道具直购） ============
//
// 链路：/recharge/order 下单（服务端出 signData / paySig / signature）
//   → 小程序 wx.requestVirtualPayment 拉起支付（Android/鸿蒙/Windows 走微信支付，iOS 走 Apple 支付）
//   → 微信推送 xpay_goods_deliver_notify 到 /recharge/virtual-notify（主发货链路）
//   → 小程序轮询 /recharge/status 时服务端 query_order 兜底自发货（推送丢失也能到账）
// 发货 = 加算力（KV.kvAdminAdjustPoints，requestId = outTradeNo 天然幂等）。

// 发货（幂等）：给订单用户加算力并标记订单已支付。推送 / 轮询兜底两处共用。
// ⚠️ 导出给 server/web-recharge.mjs 复用（网页端扫码支付）：两端**必须**共用这一份加算力实现，
//    否则「有效期不叠加 / 永久优先 / 试用置位 trialPurchased」的规则会各写一份、必然漂移。
export async function deliverRechargeOrder({ KV, sanitizeId, order, payment, transactionId = '', wxOrderId = '' }) {
  const outTradeNo = String(order.id || '');
  if (String(order.status) === 'paid') return { ok: true, reason: 'already_paid' };
  const userId = String(order.userId || '');
  const points = Number(order.meta && order.meta.points);
  if (!userId || !Number.isFinite(points) || points <= 0) return { ok: false, reason: 'invalid_order' };
  const now = new Date().toISOString();
  const packageName = order.meta && order.meta.packageName ? String(order.meta.packageName) : '';
  // 缺 validDays 键 = 该套餐不涉及有效期（保持原值）；0 = 长期有效档，必须保留 0 不能折成 undefined。
  const validDays = order.meta && Object.prototype.hasOwnProperty.call(order.meta, 'validDays') ? Number(order.meta.validDays) : undefined;
  const validFrom = order.meta && order.meta.validFrom ? String(order.meta.validFrom) : '';
  // 有效期处理：与后台手动充值同规则（不叠加时长，永久优先）；
  // 试用套餐额外置位 trialPurchased —— 「免费试用每用户限购一次」的权威凭证。
  const userPatch = {};
  const existingUser = await KV.kvGet('user_' + sanitizeId(userId));
  Object.assign(userPatch, buildPlanPatch(existingUser, {
    packageName,
    validDays,
    validFrom,
    packageTrial: Boolean(order.meta && order.meta.trial === true),
    fallbackStart: now.slice(0, 10),
  }).patch);
  const computeRecord = {
    id: outTradeNo,
    userId: sanitizeId(userId),
    type: 'recharge',
    amount: points,
    reason: packageName ? `微信支付购买「${packageName}」` : '微信支付充值',
    title: packageName || '微信支付充值',
    createdAt: now,
    meta: {
      payment,
      packageId: order.meta && order.meta.packageId,
      packageName,
      outTradeNo,
      transactionId,
      wxOrderId,
      validDays,
      validFrom,
    },
  };
  const paidOrder = {
    ...order,
    status: 'paid',
    action: packageName ? `在线充值（${packageName}）` : '在线充值',
    meta: { ...(order.meta || {}), transactionId, wxOrderId, paidAt: now },
  };
  const result = await KV.kvAdminAdjustPoints({
    userId,
    amount: points,
    userPatch,
    computeRecord,
    orderRecord: paidOrder,
    requestId: outTradeNo,
  });
  if (!result.ok && result.reason !== 'duplicate') return { ok: false, reason: result.reason || 'adjust_failed' };
  return { ok: true };
}

// ============ 未支付订单的自动关单 ============
// 用户点了「立即支付」但没走完（取消支付、或没拉起支付面板就退出），会留下一笔永远 pending 的订单。
// 微信侧压根没建这笔单，所以 query_order 会明确回「数据不存在」—— 查一万次也是这个结果。
// 老行为只打日志，于是这类死单被对账循环每 180s 重试一次（线上能看到几笔老单反复刷同一个错误）。
//
// 关单门槛是**双条件**，缺一不可：
//   ① 订单已存在 ≥ 15 分钟 —— 宽限期内用户可能还在支付流程里（切后台、慢慢输密码），绝不关；
//   ② 累计 3 轮对账微信都明确说「不存在」—— 单次查不到可能只是接口抖动。
// 对账每 180s 一轮，所以实际关单落在「15 ~ 18 分钟」。
// 阈值导出给自测用：测试据此构造边界数据，改阈值时不会静默失同步。
export const RECONCILE_CLOSE_MIN_AGE_MS = 15 * 60 * 1000;
export const RECONCILE_CLOSE_MISSES = 3;
// 微信对「查不到这笔订单」返回的 errcode（errmsg = 数据不存在）。
// 官方对该码的描述是「请求参数字段错误，具体看 errmsg」，所以 errmsg 也要认。
const VIRTUAL_PAY_ORDER_NOT_FOUND_ERRCODE = 268490002;
const VIRTUAL_PAY_ORDER_NOT_FOUND_HINT = '数据不存在';

/**
 * 微信是否**明确表示**「这笔订单在我这儿不存在」。
 *
 * ⚠️ 只认这一种：网络超时、access_token 过期、限流等一律不算 —— 那些是「没问到」而不是「不存在」，
 * 拿它们去关单会误伤用户正在支付的订单。
 */
export function isVirtualOrderNotFoundError(error) {
  if (!error) return false;
  if (Number(error.errcode) === VIRTUAL_PAY_ORDER_NOT_FOUND_ERRCODE) return true;
  return String(error.message || '').includes(VIRTUAL_PAY_ORDER_NOT_FOUND_HINT);
}

/**
 * 这笔 pending 订单现在够不够格自动关闭（纯函数，便于单测）。
 *
 * 两个条件都满足才关：累计 miss 数达标 **且** 已过宽限期。
 * `createdAt` 解析不出来时一律返回 false —— 时间不明就保守不关。
 */
export function shouldCloseUnpaidOrder(order, nowMs = Date.now()) {
  if (!order || String(order.status) !== 'pending') return false;
  const misses = Number(order.meta && order.meta.reconcileMisses) || 0;
  if (misses < RECONCILE_CLOSE_MISSES) return false;
  const createdAtMs = Date.parse(String(order.createdAt || ''));
  if (!Number.isFinite(createdAtMs)) return false;
  return nowMs - createdAtMs >= RECONCILE_CLOSE_MIN_AGE_MS;
}

// 兜底发货：前端轮询订单状态时，若订单仍是 pending 且为虚拟支付单，主动查单确认后自发货。
// 覆盖两种异常：① 发货推送未配置/丢失；② 推送到达但当时查单失败被微信重试前的空窗。
async function reconcileVirtualOrder({ KV, sanitizeId, order }) {
  const outTradeNo = String(order.id || '');
  try {
    await loadVirtualPayConfig(KV);
    if (!virtualPayConfigured()) return order;
    const remoteOrder = await queryVirtualOrder({
      openid: String((order.meta && order.meta.openid) || ''),
      orderId: outTradeNo,
    });
    if (!remoteOrder || !isOrderPaidStatus(remoteOrder.status)) return order;
    const delivered = await deliverRechargeOrder({
      KV,
      sanitizeId,
      order,
      payment: 'wechat_virtual',
      transactionId: String(remoteOrder.wxpay_order_id || ''),
      wxOrderId: String(remoteOrder.wx_order_id || ''),
    });
    if (!delivered.ok && delivered.reason !== 'already_paid') {
      console.error('[recharge] 兜底发货失败:', outTradeNo, delivered.reason);
      return order;
    }
    // 顺手通知微信「已发货完成」，避免平台侧订单长期停留在待发货状态。
    notifyProvideGoods({ orderId: outTradeNo }).catch((error) => {
      console.error('[recharge] notify_provide_goods 失败:', error?.code, error?.message || error);
    });
    return (await KV.kvGet('order_' + sanitizeId(outTradeNo))) || order;
  } catch (error) {
    console.error('[recharge] 兜底查单失败:', outTradeNo, error?.code, error?.errcode, error?.message || error);
    // 微信明确说「不存在」→ 计数，够了就关单，别再无意义地每 3 分钟重试一次。
    if (isVirtualOrderNotFoundError(error)) {
      return countUnpaidMiss({ KV, sanitizeId, order, error });
    }
    return order;
  }
}

// 记一次「微信侧查不到」，达到阈值就把这笔未支付订单关掉。
//
// 复用系统**已有**的 `closed` 状态（前台/后台的「已关闭」标签、筛选、图标都已支持），
// 所以这次改动不涉及任何前端。另外 admin 的「恢复为已支付」只改状态、不发积分，不存在误发风险。
async function countUnpaidMiss({ KV, sanitizeId, order, error }) {
  const key = 'order_' + sanitizeId(String(order.id || ''));
  try {
    // 以 KV 里的最新记录为准：前端轮询与定时对账可能同时进来，用陈旧副本累加会丢计数。
    const latest = (await KV.kvGet(key)) || order;
    if (String(latest.status) !== 'pending') return latest;
    const misses = (Number(latest.meta && latest.meta.reconcileMisses) || 0) + 1;
    const next = {
      ...latest,
      meta: {
        ...(latest.meta || {}),
        reconcileMisses: misses,
        reconcileLastMissAt: new Date().toISOString(),
        reconcileLastErrcode: Number(error && error.errcode) || undefined,
      },
    };
    if (shouldCloseUnpaidOrder(next)) {
      next.status = 'closed';
      next.closedAt = new Date().toISOString();
      next.closedReason = 'unpaid_timeout';
      next.closedBy = 'system';
      await KV.kvPut(key, next);
      console.log(
        '[recharge] 未支付订单已自动关闭:',
        order.id,
        `累计 ${misses} 轮查不到，下单已超 ${Math.round(RECONCILE_CLOSE_MIN_AGE_MS / 60000)} 分钟`,
      );
      return next;
    }
    await KV.kvPut(key, next);
    return next;
  } catch (err) {
    // 关单失败不能影响正常的补发货对账。
    console.error('[recharge] 未支付订单计数失败:', order.id, err?.message || err);
    return order;
  }
}

// 定时对账：扫描「pending 且为虚拟支付」的近期订单，主动查单补发货。
// 使命：让到账彻底不依赖微信「发货推送」——推送在微信后台可能配不上（报「系统繁忙」），
// 且用户付完款立刻退出小程序时前端也不再轮询，这类漏单全部由服务端定时兜底。
// 副产品：微信明确查不到的未支付订单会在几轮之后被关掉（见 countUnpaidMiss），不再无限重试。
// key 形如 order_p<13位毫秒时间戳><随机hex>，先按时间戳排除老单，避免全量读 KV。
const RECONCILE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export async function reconcilePendingVirtualOrders(KV, sanitizeId, {
  maxAgeMs = RECONCILE_MAX_AGE_MS,
  scanLimit = 3000,
  batch = 10,
} = {}) {
  const stats = { candidates: 0, pending: 0, delivered: 0, closed: 0 };
  try {
    await loadVirtualPayConfig(KV);
    if (!virtualPayConfigured()) return stats;
    const now = Date.now();
    const keys = (await KV.kvList('order_', scanLimit)).filter((key) => {
      const ts = Number(String(key).slice(7, 20));
      return Number.isFinite(ts) && ts > 0 && now - ts <= maxAgeMs;
    });
    stats.candidates = keys.length;
    for (let i = 0; i < keys.length; i += batch) {
      const orders = await Promise.all(keys.slice(i, i + batch).map((key) => KV.kvGet(key)));
      for (const order of orders) {
        if (!order || String(order.status) !== 'pending') continue;
        if (!order.meta || order.meta.payment !== 'wechat_virtual') continue;
        // 缺 openid 无法调 query_order，跳过（正常下单都会落库 openid）。
        if (!order.meta.openid) continue;
        stats.pending += 1;
        const after = await reconcileVirtualOrder({ KV, sanitizeId, order });
        const afterStatus = String(after && after.status);
        if (afterStatus === 'paid') stats.delivered += 1;
        if (afterStatus === 'closed') stats.closed += 1;
      }
    }
    if (stats.delivered > 0 || stats.closed > 0) console.log('[recharge] 定时对账:', JSON.stringify(stats));
  } catch (error) {
    console.error('[recharge] 定时对账异常:', error?.code, error?.message || error);
  }
  return stats;
}

// 创建充值订单并返回 wx.requestVirtualPayment 所需参数（signData / paySig / signature）。
async function createRechargeOrder(req, res, requestId, session, deps) {
  const { KV, sanitizeId } = deps;
  // 手机号门禁（充值）：主人拍板的门禁点 = 充值 + 付费功能（chat / workflow）。
  // 放在最前面 —— 不建订单、不产生扣款、也不碰虚拟支付配置。
  // 用 403 + 专属错误码：客户端只对 401 与少数 403 码做「静默重登 + 重试」，这里必须是
  // 硬失败，让小程序弹「去绑定手机号」的引导，而不是傻等一个永远不会成功的重试。
  const gateReg = await KV.kvGet('reg_' + sanitizeId(String(session.userId || '')));
  if (!hasPhoneBound(gateReg)) {
    sendJson(res, 403, errorEnvelope(PHONE_BIND_REQUIRED_CODE, phoneBindRequiredMessage(), requestId), requestId);
    return;
  }
  await loadVirtualPayConfig(KV);
  const body = await deps.readBody(req);
  const packageId = sanitizeId(String(body && body.packageId));
  if (!packageId) {
    sendJson(res, 400, errorEnvelope('INVALID_PACKAGE', '请选择充值套餐', requestId), requestId);
    return;
  }
  const packages = await KV.kvGet('computePackages');
  const pkg = (Array.isArray(packages) ? packages : []).find(
    (item) => item && String(item.id) === packageId && item.published !== false,
  );
  if (!pkg) {
    sendJson(res, 400, errorEnvelope('PACKAGE_NOT_FOUND', '套餐不存在或已下架', requestId), requestId);
    return;
  }
  const points = Number(pkg.points);
  const price = Number(pkg.price);
  if (!Number.isFinite(points) || points <= 0 || !Number.isFinite(price) || price <= 0) {
    sendJson(res, 400, errorEnvelope('INVALID_PACKAGE', '套餐配置无效，请稍后再试', requestId), requestId);
    return;
  }
  // 「免费试用」每用户限购一次：前端只是提前禁用卡片，服务端这道闸门才作数 —— 否则改一下客户端就能绕。
  // 已用过一律拒绝下单（不建订单、不产生扣款），客户端按 TRIAL_ALREADY_PURCHASED 弹窗引导改选套餐。
  // 用 409 而非 401/403：客户端只对 401 与少数 403 码做「静默重登 + 重试」，这里必须当硬失败。
  if (isTrialPackage(pkg)) {
    const existingUser = await KV.kvGet('user_' + sanitizeId(String(session.userId || '')));
    if (hasUsedTrial(existingUser)) {
      sendJson(res, 409, errorEnvelope(TRIAL_ALREADY_PURCHASED_CODE, TRIAL_ALREADY_PURCHASED_MESSAGE, requestId), requestId);
      return;
    }
  }
  // 虚拟支付道具 ID：在微信后台「虚拟支付 → 道具管理」创建并发布道具后，填到套餐配置里。
  const productId = String(pkg.virtualProductId || '').trim();
  if (!productId) {
    sendJson(res, 400, errorEnvelope('PACKAGE_NOT_PAYABLE', '该套餐暂未开放在线支付，请联系客服', requestId), requestId);
    return;
  }
  if (!virtualPayConfigured()) {
    sendJson(res, 503, errorEnvelope('VIRTUAL_PAY_NOT_CONFIGURED', '虚拟支付尚未配置，请稍后再试', requestId), requestId);
    return;
  }
  const identity = await KV.kvGet(session.identityKey);
  const openid = identity && identity.openid ? String(identity.openid) : '';
  if (!openid) {
    // 用 401 而非 403：客户端只对 401 做「静默重新登录 + 重试一次」，403 会被当成硬失败直接弹提示。
    sendJson(res, 401, errorEnvelope('OPENID_MISSING', '登录状态不完整，请重新登录后再试', requestId), requestId);
    return;
  }
  // 用户态签名需要当前有效的 session_key（登录时写入身份记录，重新登录会刷新）。
  const sessionKey = identity && identity.sessionKey ? String(identity.sessionKey) : '';
  if (!sessionKey) {
    // 同上：必须回 401，客户端才会自动重登换新的 session_key（老客户端也认 401）。
    sendJson(res, 401, errorEnvelope('SESSION_KEY_MISSING', '登录状态已过期，请重新登录后再试', requestId), requestId);
    return;
  }
  // outTradeNo：8-32 位，仅数字 / 大小写字母 / _-|*@，不能以下划线开头，每单唯一。
  const outTradeNo = 'p' + Date.now() + crypto.randomBytes(6).toString('hex');
  const now = new Date().toISOString();
  const userId = String(session.userId || '');
  const orderRecord = {
    id: outTradeNo,
    userId: sanitizeId(userId),
    type: 'compute',
    action: `在线充值（${pkg.name || ''}）`,
    name: pkg.name || `充值 ${points} 点`,
    amount: price,
    status: 'pending',
    createdAt: now,
    meta: {
      payment: 'wechat_virtual',
      packageId: pkg.id,
      packageName: pkg.name,
      productId,
      // openid 落库：发货推送缺失时，轮询兜底要用它调 query_order 查单。
      openid,
      points,
      price,
      validDays: Object.prototype.hasOwnProperty.call(pkg, 'validDays') ? Number(pkg.validDays) : undefined,
      validFrom: pkg.validFrom || undefined,
      // 下单即固化「是不是试用套餐」：发货时 order.meta 是唯一输入，那时套餐可能已被后台改动。
      trial: isTrialPackage(pkg),
    },
  };
  await KV.kvPut('order_' + sanitizeId(outTradeNo), orderRecord);
  // attach 会随发货推送原样回传，便于对账。
  const virtualPay = buildVirtualPaymentParams({
    sessionKey,
    outTradeNo,
    productId,
    goodsPrice: Math.round(price * 100),
    attach: JSON.stringify({ userId: sanitizeId(userId), packageId: pkg.id }),
  });
  sendJson(res, 200, successEnvelope({ orderId: outTradeNo, productId, virtualPay }, requestId), requestId);
}

// 读取原始请求体：发货推送可能是 XML 也可能是 JSON，不能用 JSON 解析器直接读。
function readRawBody(req, limit = 200_000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > limit) {
        reject(new Error('body too large'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

// 取 XML 标签文本（微信消息推送默认 XML，字段为 PascalCase）。
function pickXml(xml, tag) {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(String(xml));
  return match ? match[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : '';
}

// 虚拟支付发货推送（xpay_goods_deliver_notify）。无登录态，由微信服务器直连。
// 两种请求：
//   GET  —— 在 MP 后台保存「发货推送配置」时的 URL 握手校验：signature 校验通过则原样返回 echostr。
//   POST —— 发货推送报文。明文模式直接解析；安全模式报文为 AES 加密（先验 msg_signature 再解密），
//           应答按微信要求回明文，格式跟随数据格式（XML / JSON）。
// 非 0 或无应答微信会重试（最多 15 次），故发货必须幂等。
// 安全模型：推送报文之外，发货前再用 query_order 主动查单（AppKey 签名）二次确认订单状态。
async function handleVirtualPayNotify(req, res, requestId, deps) {
  const { KV, sanitizeId } = deps;
  const pushUrl = new URL(String(req.url || ''), 'http://localhost');
  await loadVirtualPayConfig(KV);

  // ① URL 握手校验（微信保存推送配置时触发）
  if (req.method === 'GET') {
    const signature = String(pushUrl.searchParams.get('signature') || '');
    const timestamp = String(pushUrl.searchParams.get('timestamp') || '');
    const nonce = String(pushUrl.searchParams.get('nonce') || '');
    const echostr = String(pushUrl.searchParams.get('echostr') || '');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    if (!VIRTUAL_PAY.pushToken) {
      res.end('push token not configured');
      return;
    }
    if (!verifyPushSignature({ signature, timestamp, nonce })) {
      console.error('[recharge] 虚拟支付推送握手签名校验失败');
      res.end('invalid signature');
      return;
    }
    res.end(echostr);
    return;
  }

  let raw = '';
  try {
    raw = await readRawBody(req);
  } catch {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ErrCode: -1, ErrMsg: 'invalid body' }));
    return;
  }
  let isXml = String(raw).trim().startsWith('<');
  const respond = (ok, message) => {
    const text = message || (ok ? 'success' : 'failed');
    res.statusCode = 200;
    if (isXml) {
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.end(`<xml><ErrCode>${ok ? 0 : -1}</ErrCode><ErrMsg>${text}</ErrMsg></xml>`);
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ErrCode: ok ? 0 : -1, ErrMsg: text }));
  };

  // ② 安全模式：报文被 AES 加密（XML 外层 <Encrypt> 或 JSON 的 Encrypt 字段）
  const encrypted = extractEncrypt(raw);
  if (encrypted) {
    if (!verifyMsgSignature({
      msgSignature: String(pushUrl.searchParams.get('msg_signature') || ''),
      timestamp: String(pushUrl.searchParams.get('timestamp') || ''),
      nonce: String(pushUrl.searchParams.get('nonce') || ''),
      encrypt: encrypted,
    })) {
      console.error('[recharge] 虚拟支付推送 msg_signature 校验失败');
      respond(false, 'invalid msg_signature');
      return;
    }
    try {
      raw = decryptPushMessage(encrypted);
      isXml = String(raw).trim().startsWith('<');
    } catch (error) {
      console.error('[recharge] 虚拟支付推送解密失败:', error?.code, error?.message || error);
      respond(false, 'decrypt failed');
      return;
    }
  }

  let payload = null;
  if (!isXml) {
    try { payload = raw ? JSON.parse(raw) : null; } catch { payload = null; }
  }
  // 兼容 XML（PascalCase）与 JSON（PascalCase / snake_case）两种字段命名。
  const pick = (jsonKeys, xmlTag) => {
    if (isXml) return pickXml(raw, xmlTag);
    for (const key of jsonKeys) {
      const value = payload && payload[key];
      if (value !== undefined && value !== null && value !== '') return String(value);
    }
    return '';
  };
  const nest = (jsonPath, xmlTag) => {
    if (isXml) return pickXml(raw, xmlTag);
    let current = payload;
    for (const key of jsonPath) {
      if (!current || typeof current !== 'object') return '';
      current = current[key];
    }
    return current === undefined || current === null ? '' : String(current);
  };

  const event = pick(['Event', 'event'], 'Event');
  // 只处理虚拟支付发货/代币事件；通用「消息推送」页可能一并推来其他事件（客服消息、mock 测试等），
  // 一律回成功（ErrCode=0），否则微信会按失败重试 15 次形成噪音。
  if (event !== 'xpay_goods_deliver_notify' && event !== 'xpay_coin_pay_notify') {
    respond(true, 'ignored');
    return;
  }
  const outTradeNo = pick(['OutTradeNo', 'out_trade_no'], 'OutTradeNo');
  if (!outTradeNo) {
    respond(false, 'missing out_trade_no');
    return;
  }
  const order = await KV.kvGet('order_' + sanitizeId(outTradeNo));
  if (!order) {
    console.warn('[recharge] 虚拟支付推送未找到订单:', outTradeNo);
    respond(true, 'order not found');
    return;
  }
  if (String(order.status) === 'paid') {
    respond(true, 'already delivered');
    return;
  }
  const productId = nest(['GoodsInfo', 'ProductId'], 'ProductId') || pick(['product_id'], 'ProductId');
  const expectedProductId = String((order.meta && order.meta.productId) || '');
  if (productId && expectedProductId && productId !== expectedProductId) {
    console.error('[recharge] 虚拟支付推送道具不匹配:', { outTradeNo, productId, expectedProductId });
    respond(false, 'product mismatch');
    return;
  }
  // 主动查单二次确认（以微信权威订单状态为准）。
  let remoteOrder = null;
  try {
    remoteOrder = await queryVirtualOrder({
      openid: String((order.meta && order.meta.openid) || ''),
      orderId: outTradeNo,
    });
  } catch (error) {
    console.error('[recharge] 虚拟支付查单失败:', error?.code, error?.message || error);
    respond(false, 'query failed');
    return;
  }
  if (!remoteOrder || !isOrderPaidStatus(remoteOrder.status)) {
    respond(false, `status=${remoteOrder ? remoteOrder.status : 'unknown'}`);
    return;
  }
  const delivered = await deliverRechargeOrder({
    KV,
    sanitizeId,
    order,
    payment: 'wechat_virtual',
    transactionId: nest(['WeChatPayInfo', 'TransactionId'], 'TransactionId') || pick(['transaction_id'], 'TransactionId'),
    wxOrderId: nest(['WeChatPayInfo', 'MchOrderNo'], 'MchOrderNo') || String(remoteOrder.wx_order_id || ''),
  });
  if (!delivered.ok) {
    console.error('[recharge] 虚拟支付发货失败:', delivered.reason);
    respond(false, delivered.reason || 'deliver failed');
    return;
  }
  console.log('[recharge] 虚拟支付发货成功:', outTradeNo);
  respond(true, 'success');
}

// 【已停用】微信支付（JSAPI）结果通知回调：小程序端已切换为虚拟支付，此路径不再被调用，
// 保留实现以便回退（恢复时把 createRechargeOrder 改回 JSAPI 下单 + 前端用 Taro.requestPayment）。
async function handleRechargeNotify(req, res, requestId, deps) {
  const { KV, sanitizeId } = deps;
  const reply = (status, code, message) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ code, message }));
  };
  await loadPayConfig(KV);
  if (!wechatPayConfigured()) {
    reply(503, 'FAIL', 'wechat pay not configured');
    return;
  }
  let payload;
  try {
    payload = await deps.readBody(req);
  } catch {
    reply(400, 'FAIL', 'invalid body');
    return;
  }
  let tx;
  try {
    tx = decryptNotifyResource(payload && payload.resource);
  } catch (error) {
    // 解密失败：密钥不符或报文被篡改，忽略并让微信按失败重试策略处理。
    console.error('[recharge] notify 解密失败:', error?.message || error);
    reply(400, 'FAIL', 'decrypt failed');
    return;
  }
  const outTradeNo = String(tx.out_trade_no || '');
  if (!outTradeNo) {
    reply(400, 'FAIL', 'missing out_trade_no');
    return;
  }
  // 主动查单二次确认（商户私钥签名，微信权威交易状态）。
  let confirmed;
  try {
    confirmed = await queryOrderByOutTradeNo(outTradeNo);
  } catch {
    reply(502, 'FAIL', 'query failed');
    return;
  }
  if (!confirmed || String(confirmed.trade_state) !== 'SUCCESS') {
    // 未支付 / 处理中：返回 FAIL 让微信稍后重试，直到支付成功或超过重试窗口。
    reply(200, 'FAIL', `trade_state=${confirmed && confirmed.trade_state}`);
    return;
  }
  const order = await KV.kvGet('order_' + sanitizeId(outTradeNo));
  if (!order) {
    reply(200, 'SUCCESS', 'order not found');
    return;
  }
  const userId = String(order.userId || '');
  const points = Number(order.meta && order.meta.points);
  if (!userId || !Number.isFinite(points) || points <= 0) {
    reply(200, 'FAIL', 'invalid order');
    return;
  }
  const now = new Date().toISOString();
  const packageName = order.meta && order.meta.packageName ? String(order.meta.packageName) : '';
  // 缺 validDays 键 = 该套餐不涉及有效期（保持原值）；0 = 长期有效档，必须保留 0 不能折成 undefined。
  const validDays = order.meta && Object.prototype.hasOwnProperty.call(order.meta, 'validDays') ? Number(order.meta.validDays) : undefined;
  const validFrom = order.meta && order.meta.validFrom ? String(order.meta.validFrom) : '';
  // 有效期处理：与后台手动充值同规则（不叠加时长，永久优先）；
  // 试用套餐额外置位 trialPurchased —— 「免费试用每用户限购一次」的权威凭证。
  const userPatch = {};
  const existingUser = await KV.kvGet('user_' + sanitizeId(userId));
  Object.assign(userPatch, buildPlanPatch(existingUser, {
    packageName,
    validDays,
    validFrom,
    packageTrial: Boolean(order.meta && order.meta.trial === true),
    fallbackStart: now.slice(0, 10),
  }).patch);
  const transactionId = String(confirmed.transaction_id || '');
  const computeRecord = {
    id: outTradeNo,
    userId: sanitizeId(userId),
    type: 'recharge',
    amount: points,
    reason: packageName ? `微信支付购买「${packageName}」` : '微信支付充值',
    title: packageName || '微信支付充值',
    createdAt: now,
    meta: {
      payment: 'wechat',
      packageId: order.meta && order.meta.packageId,
      packageName,
      outTradeNo,
      transactionId,
      validDays,
      validFrom,
    },
  };
  const paidOrder = {
    ...order,
    status: 'paid',
    action: packageName ? `在线充值（${packageName}）` : '在线充值',
    meta: { ...(order.meta || {}), transactionId, paidAt: now },
  };
  const result = await KV.kvAdminAdjustPoints({
    userId,
    amount: points,
    userPatch,
    computeRecord,
    orderRecord: paidOrder,
    requestId: outTradeNo,
  });
  if (!result.ok && result.reason !== 'duplicate') {
    reply(500, 'FAIL', result.reason || 'adjust failed');
    return;
  }
  reply(200, 'SUCCESS', 'ok');
}

export async function handleMiniappApi(req, res, url, deps) {
  const path = url.pathname;
  if (!path.startsWith('/api/miniapp/v1/')) return false;
  const requestId = requestIdFor(req);
  const { KV, getSession, isAdminSession, getPlanValidity, sanitizeId } = deps;

  try {

  if (req.method === 'POST' && (path === '/api/miniapp/v1/profile' || path === '/api/miniapp/v1/password')) {
    const session = userSession(req, res, requestId, { getSession, isAdminSession });
    if (!session) return true;
    if (path === '/api/miniapp/v1/profile') await updateProfile(req, res, requestId, session, deps);
    else await changePassword(req, res, requestId, session, deps);
    return true;
  }

  if (req.method === 'POST' && path === '/api/miniapp/v1/recharge/order') {
    const session = userSession(req, res, requestId, { getSession, isAdminSession });
    if (!session) return true;
    await createRechargeOrder(req, res, requestId, session, deps);
    return true;
  }

  if (req.method === 'POST' && path === '/api/miniapp/v1/recharge/notify') {
    await handleRechargeNotify(req, res, requestId, deps);
    return true;
  }

  // 虚拟支付发货推送（微信服务器直连，无登录态）。
  // GET = 配置推送时的 URL 握手校验（校验 signature 后返回 echostr）；POST = 发货推送报文。
  // 需在 MP 后台「虚拟支付 → 基本配置 → 发货推送配置」填入此地址 + Token + EncodingAESKey。
  if ((req.method === 'GET' || req.method === 'POST') && path === '/api/miniapp/v1/recharge/virtual-notify') {
    await handleVirtualPayNotify(req, res, requestId, deps);
    return true;
  }

  if (req.method !== 'GET') {
    sendJson(res, 405, errorEnvelope('METHOD_NOT_ALLOWED', '该接口不支持当前请求方法', requestId), requestId);
    return true;
  }

  if (path === '/api/miniapp/v1/health') {
    sendJson(res, 200, successEnvelope({ status: 'ok', apiVersion: 'v1' }, requestId), requestId, 'public, max-age=30');
    return true;
  }

  if (path === '/api/miniapp/v1/content') {
    const keys = ['agents', 'workflows', 'categories', 'categoryGroups', 'banners', 'announcements', 'recommended', 'computePackages', 'rechargeInfo', 'customerService'];
    const values = await Promise.all(keys.map((key) => KV.kvGet(key)));
    const config = Object.fromEntries(keys.map((key, index) => [key, values[index]]));
    // 分享设置单独取：它跟上面那批不一样 —— KV 键名（miniappShareSettings）与
    // 下发字段名（shareSettings）不是同一个字符串，塞不进上面那个「键名即字段名」的表。
    config.shareSettings = await KV.kvGet(SHARE_CONFIG_KV_KEY);
    // 2026-10-21：原来是 'public, max-age=30' —— 后台改完智能体（开场白/点数）后，
    // 小程序最长要等 30s（这层）+ 客户端 5 分钟本地缓存才更新，实测体验是「怎么改都不生效」。
    // 改成 no-cache：允许存但每次必须回源验证，配合客户端 30s TTL 控制请求频率。
    // ⚠️ public 也不能留 —— 它允许共享缓存/CDN 把旧内容再分发一层。
    sendJson(res, 200, successEnvelope(sanitizePublicContent(config), requestId), requestId, 'no-cache');
    return true;
  }

  const session = userSession(req, res, requestId, { getSession, isAdminSession });
  if (!session) return true;
  const userId = String(session.userId || '');
  const safeId = sanitizeId(userId);

  if (path === '/api/miniapp/v1/recharge/status') {
    const orderId = sanitizeId(String(url.searchParams.get('orderId') || ''));
    if (!orderId) {
      sendJson(res, 400, errorEnvelope('INVALID_ORDER', '缺少订单号', requestId), requestId);
      return true;
    }
    let order = await KV.kvGet('order_' + orderId);
    if (!order || String(order.userId || '') !== safeId) {
      sendJson(res, 404, errorEnvelope('NOT_FOUND', '订单不存在', requestId), requestId);
      return true;
    }
    // 兜底发货：发货推送丢失或未配置时，前端轮询到这里由服务端主动查单确认后自发货。
    if (String(order.status) !== 'paid' && String((order.meta && order.meta.payment) || '') === 'wechat_virtual') {
      order = await reconcileVirtualOrder({ KV, sanitizeId, order });
    }
    sendJson(res, 200, successEnvelope({
      orderId: order.id,
      status: order.status,
      points: order.meta && order.meta.points,
      amount: order.amount,
      name: order.name,
    }, requestId), requestId);
    return true;
  }

  if (path === '/api/miniapp/v1/me') {
    const [reg, user] = await Promise.all([KV.kvGet('reg_' + safeId), KV.kvGet('user_' + safeId)]);
    if (!reg && !user) {
      sendStaleSession(res, requestId);
      return true;
    }
    sendJson(res, 200, successEnvelope(safeUser(reg, user, getPlanValidity), requestId), requestId);
    return true;
  }

  let items = null;
  if (path === '/api/miniapp/v1/assets') {
    const stored = await KV.kvGet('assets_' + safeId);
    items = Array.isArray(stored) ? stored.slice().sort((a, b) => timestampOf(b) - timestampOf(a)) : [];
  } else if (path === '/api/miniapp/v1/compute-records') {
    items = await loadUserRecords(KV, 'compute_', userId);
  } else if (path === '/api/miniapp/v1/orders') {
    items = await loadUserRecords(KV, 'order_', userId);
  } else if (path === '/api/miniapp/v1/history') {
    // 历史列表只返回轻量元数据（标题/时间/归属 id），正文消息/结果等大字段走详情接口，避免列表一次性传输全量内容。
    // 支持按 agentId / workflowId 精确过滤，由服务端分页，客户端不再全量拉取后本地过滤。
    const agentId = String(url.searchParams.get('agentId') || '').trim();
    const workflowId = String(url.searchParams.get('workflowId') || '').trim();
    items = (await loadUserRecords(KV, 'hist_', userId))
      .filter((item) => (!agentId || String(item.agentId || '') === agentId)
        && (!workflowId || String(item.workflowId || '') === workflowId))
      .map(toHistoryMeta);
  }

  if (items) {
    const page = paginate(filterItems(items, url.searchParams), parsePagination(url.searchParams));
    sendJson(res, 200, successEnvelope(page.items, requestId, page.pagination), requestId);
    return true;
  }

  // 历史详情：点击某条记录时才拉取该条完整内容（消息/结果），列表阶段不传输大字段。
  const historyDetailMatch = path.match(/^\/api\/miniapp\/v1\/history\/([^/]+)$/);
  if (historyDetailMatch) {
    let historyId = historyDetailMatch[1];
    try { historyId = decodeURIComponent(historyId); } catch { /* 保留原始值 */ }
    const record = await KV.kvGet('hist_' + sanitizeId(historyId));
    if (!record || String(record.userId || '') !== userId) {
      sendJson(res, 404, errorEnvelope('NOT_FOUND', '历史记录不存在', requestId), requestId);
      return true;
    }
    sendJson(res, 200, successEnvelope(record, requestId), requestId);
    return true;
  }

    sendJson(res, 404, errorEnvelope('NOT_FOUND', '接口不存在', requestId), requestId);
    return true;
  } catch (error) {
    if (!res.writableEnded) {
      sendJson(res, 500, errorEnvelope('INTERNAL_ERROR', '服务暂时不可用', requestId), requestId);
    }
    return true;
  }
}
