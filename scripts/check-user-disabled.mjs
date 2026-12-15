/**
 * 账号停用门禁守卫。
 *
 * 规则：停用账号仍可登录并查询算力记录 / 订单 / 资产 / 灵感广场；
 * 只在 AI 对话、工作流运行、图片生成三处拦截，统一提示
 * “该账号已被停用，如需开通，请联系客服”。管理员不受影响。
 *
 * 三层验收：
 *   1) 纯函数：plan-access.isUserDisabled 的取值口径；
 *   2) 运行时：miniapp-runtime 的 chat / workflow 停用前置闸门（真调用，不走网络）；
 *   3) 源码契约：网页三入口、小程序三入口、服务端三路由与查询入口零误伤。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
let pass = 0;
const fails = [];
const ok = (name, cond, detail = '') => {
  if (cond) { pass += 1; console.log('  ✓', name); return; }
  fails.push(`${name}${detail ? ' — ' + detail : ''}`);
  console.log('  ✗', name, detail);
};

const FILES = [
  'server/plan-access.mjs',
  'server/index.mjs',
  'server/miniapp-api.mjs',
  'server/miniapp-runtime.mjs',
  'frontend/src/user-disabled.js',
  'frontend/src/store.jsx',
  'frontend/src/pages/Chat.jsx',
  'frontend/src/pages/Workflow.jsx',
  'frontend/src/pages/ImageGen.jsx',
  'miniapp/src/utils/disabled-gate.ts',
  'miniapp/src/types.ts',
  'miniapp/src/pages/chat/index.tsx',
  'miniapp/src/pages/workflow/index.tsx',
  'miniapp/src/pages/image-gen/index.tsx',
];
for (const f of FILES) {
  if (!fs.existsSync(path.join(ROOT, f))) { console.error(`缺少文件：${f}`); process.exit(1); }
}

const MESSAGE = '该账号已被停用，如需开通，请联系客服';
const planAccess = await import(pathToFileURL(path.join(ROOT, 'server/plan-access.mjs')).href);
const { isUserDisabled, USER_DISABLED_CODE, USER_DISABLED_MESSAGE } = planAccess;

// ── 1) 纯函数口径 ────────────────────────────────────────────────────────────
ok('停用错误码与文案唯一常量', USER_DISABLED_CODE === 'USER_DISABLED' && USER_DISABLED_MESSAGE === MESSAGE);
ok('后台写入的 banned 判为停用', isUserDisabled({ status: 'banned' }) === true);
ok('历史 disabled / inactive 也判为停用', isUserDisabled({ status: 'DISABLED' }) === true && isUserDisabled({ status: ' inactive ' }) === true);
ok('active / 缺字段 / 非对象均不误伤',
  isUserDisabled({ status: 'active' }) === false
  && isUserDisabled({}) === false
  && isUserDisabled(null) === false
  && isUserDisabled('banned') === false);

// ── 2) 小程序运行时真闸门（不连上游） ────────────────────────────────────────
const { handleMiniappRuntime } = await import(pathToFileURL(path.join(ROOT, 'server/miniapp-runtime.mjs')).href);

function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writableEnded: false,
    setHeader(k, v) { this.headers[k] = v; },
    end(body) { this.body = String(body || ''); this.writableEnded = true; },
  };
}
function fakeDeps(user, { role = 'user' } = {}) {
  return {
    KV: {
      kvGet: async (key) => (key === 'user_u1' ? user : null),
      kvPut: async () => true,
      kvList: async () => [],
    },
    port: 1,
    getSession: () => ({ userId: 'u1', client: 'miniapp', identityKey: 'k', role }),
    isAdminSession: (s) => s.role === 'admin',
    sanitizeId: (v) => String(v || '').replace(/[^A-Za-z0-9_-]/g, ''),
    readBody: async () => ({}),
    getAgents: () => [],
  };
}
async function callRuntime(relPath, user, options = {}) {
  const req = { method: options.method || 'POST', headers: options.headers || {}, url: relPath };
  const res = fakeRes();
  const handled = await handleMiniappRuntime(req, res, new URL('http://127.0.0.1:1' + relPath), fakeDeps(user, options));
  let body = null;
  try { body = JSON.parse(res.body); } catch { /* 非 JSON 由断言失败暴露 */ }
  return { handled, res, body };
}

for (const [label, relPath] of [
  ['AI 对话', '/api/miniapp/v1/agents/a1/chat'],
  ['工作流运行', '/api/miniapp/v1/workflows/wf1/tasks'],
]) {
  const got = await callRuntime(relPath, { id: 'u1', status: 'banned' });
  const error = got.body?.error || {};
  ok(`${label}：停用用户收到 403 + USER_DISABLED + 统一文案`,
    got.handled === true && got.res.statusCode === 403 && error.code === USER_DISABLED_CODE && error.message === MESSAGE,
    `status=${got.res.statusCode} code=${error.code} message=${error.message}`);
}
const normalChat = await callRuntime('/api/miniapp/v1/agents/a1/chat', { id: 'u1', status: 'active' });
ok('正常用户不会被停用门禁误拦（继续走到 AGENT_NOT_FOUND）',
  normalChat.res.statusCode === 404 && normalChat.body?.error?.code === 'AGENT_NOT_FOUND');
const adminChat = await callRuntime('/api/miniapp/v1/agents/a1/chat', { id: 'u1', status: 'banned' }, { role: 'admin' });
ok('管理员会话不受停用影响（走 miniapp 会话校验，不回停用错误）',
  adminChat.res.statusCode === 403 && adminChat.body?.error?.code !== USER_DISABLED_CODE);
const queryGet = await callRuntime('/api/miniapp/v1/assets', { id: 'u1', status: 'banned' }, { method: 'GET' });
ok('停用用户仍可查询资产列表（GET 直接放行给查询接口）', queryGet.handled === false && queryGet.res.statusCode === 0);

// ── 3) 源码契约 ─────────────────────────────────────────────────────────────
const planSrc = read('server/plan-access.mjs');
ok('plan-access 导出常量与判据',
  planSrc.includes(`export const USER_DISABLED_CODE = '${USER_DISABLED_CODE}'`)
  && planSrc.includes(`export const USER_DISABLED_MESSAGE = '${MESSAGE}'`)
  && /export function isUserDisabled\(/.test(planSrc));

const indexSrc = read('server/index.mjs');
ok('主后端 import 统一判据 / 常量',
  /import \{[^}]*isUserDisabled[^}]*USER_DISABLED_CODE[^}]*USER_DISABLED_MESSAGE[^}]*\} from '\.\/plan-access\.mjs'/.test(indexSrc));
ok('服务端拒绝函数回 403 + code + 统一文案',
  /function rejectUserDisabled\(res\)[\s\S]{0,240}res\.statusCode = 403[\s\S]{0,240}code: USER_DISABLED_CODE, error: USER_DISABLED_MESSAGE/.test(indexSrc));
ok('服务端闸门显式跳过管理员', /if \(!session \|\| session\.role === 'admin'\) return false;/.test(indexSrc));
ok('服务端只读 user_<id> 判停用', /KV\.kvGet\('user_' \+ sanitizeIdSafe\(session\.userId\)\)/.test(indexSrc));
const routeGateCount = (indexSrc.match(/await rejectIfUserDisabled\(req, res, session\)/g) || []).length;
ok('三个 AI 消耗路由各接一次停用闸门（无多接/漏接）', routeGateCount === 3, `实际 ${routeGateCount} 处`);
for (const route of ['/api/image-gen', '/api/coze/chat', '/api/coze/workflow-run']) {
  const at = indexSrc.indexOf(`p === '${route}'`);
  const slice = indexSrc.slice(at, at + 700);
  ok(`${route} 在扣费/上游前拦停用`, at >= 0 && slice.includes('await rejectIfUserDisabled(req, res, session)'));
}
ok('后台测试生图不接停用闸门（管理员不扣算力）',
  !indexSrc.slice(indexSrc.indexOf("p === '/api/admin/image-gen'"), indexSrc.indexOf("p === '/api/admin/image-gen'") + 500).includes('rejectIfUserDisabled'));
ok('改密同步不会让 reg 的 active 洗掉停用状态',
  /if \(isUserDisabled\(cur\)\) fromReg\.status = cur\.status;/.test(indexSrc));
ok('/api/auth/me 下发服务端算好的 disabled',
  /user: \{ \.\.\.safeUser, disabled: isUserDisabled\(merged\) \}/.test(indexSrc));

const miniApiSrc = read('server/miniapp-api.mjs');
ok('小程序 /me 下发 disabled（前端只读服务端结果）',
  /disabled: isUserDisabled\(merged\)/.test(miniApiSrc) && /\bisUserDisabled\b/.test(miniApiSrc));

const runtimeSrc = read('server/miniapp-runtime.mjs');
const runtimeGateCount = (runtimeSrc.match(/await isDisabledForUser\(deps, userId\)/g) || []).length;
ok('小程序运行层只在 chat / workflow 两处前置拦截', runtimeGateCount === 2, `实际 ${runtimeGateCount} 处`);
ok('运行层使用统一错误码与文案',
  runtimeSrc.includes('errorEnvelope(USER_DISABLED_CODE, USER_DISABLED_MESSAGE, requestId)'));
const chatBlock = runtimeSrc.slice(runtimeSrc.indexOf("path.match(/^\\/api\\/miniapp\\/v1\\/agents\\/([^/]+)\\/chat$/)"), runtimeSrc.indexOf("path === '/api/miniapp/v1/uploads'"));
const workflowBlock = runtimeSrc.slice(runtimeSrc.indexOf("path.match(/^\\/api\\/miniapp\\/v1\\/workflows\\/([^/]+)\\/tasks$/)"), runtimeSrc.indexOf("path.match(/^\\/api\\/miniapp\\/v1\\/tasks\\/([^/]+)$/)"));
ok('运行层停用检查早于手机号门禁',
  chatBlock.indexOf('isDisabledForUser') < chatBlock.indexOf('hasPhoneBoundForUser')
  && workflowBlock.indexOf('isDisabledForUser') < workflowBlock.indexOf('hasPhoneBoundForUser'));
const uploadsBlock = runtimeSrc.slice(runtimeSrc.indexOf("path === '/api/miniapp/v1/uploads'"), runtimeSrc.indexOf("path.match(/^\\/api\\/miniapp\\/v1\\/workflows\\/([^/]+)\\/tasks$/)"));
// 用 lastIndexOf 跳过文件开头「查询接口直接放行」注释里的同名字符串，只取真正的分支块。
const taskQueryBlock = runtimeSrc.slice(runtimeSrc.indexOf("path.match(/^\\/api\\/miniapp\\/v1\\/tasks\\/([^/]+)$/)"), runtimeSrc.lastIndexOf("path === '/api/miniapp/v1/history'"));
const historyBlock = runtimeSrc.slice(runtimeSrc.lastIndexOf("path === '/api/miniapp/v1/history'"), runtimeSrc.lastIndexOf("path === '/api/miniapp/v1/assets'"));
const assetWriteBlock = runtimeSrc.slice(runtimeSrc.lastIndexOf("path === '/api/miniapp/v1/assets'"), runtimeSrc.indexOf('sendJson(res, 405,'));
ok('上传 / 任务查询 / 历史 / 资产写入均未接停用门禁',
  ![uploadsBlock, taskQueryBlock, historyBlock, assetWriteBlock].some((block) => block.includes('isDisabledForUser')));

const webUtil = read('frontend/src/user-disabled.js');
ok('网页端统一工具含同码同文案', webUtil.includes(USER_DISABLED_CODE) && webUtil.includes(MESSAGE));
for (const [label, file] of [
  ['网页 AI 对话', 'frontend/src/pages/Chat.jsx'],
  ['网页工作流', 'frontend/src/pages/Workflow.jsx'],
  ['网页图片生成', 'frontend/src/pages/ImageGen.jsx'],
]) {
  const text = read(file);
  ok(`${label}：提交前预检 + 服务端 403 兜底 + 统一弹窗`,
    text.includes("from '../user-disabled.js'")
    && text.includes('isUserDisabled(')
    && text.includes('showUserDisabledAlert()'));
}
const webOther = ['frontend/src/pages/Assets.jsx', 'frontend/src/pages/ComputeRecords.jsx', 'frontend/src/pages/Orders.jsx', 'frontend/src/pages/Profile.jsx']
  .filter((f) => fs.existsSync(path.join(ROOT, f)))
  .map((f) => [f, read(f)]);
ok('网页查询类页面未引入停用弹窗', webOther.every(([, text]) => !text.includes('showUserDisabledAlert')));

const miniGate = read('miniapp/src/utils/disabled-gate.ts');
ok('小程序统一门禁含同码同文案 + 预检 + 错误兜底',
  miniGate.includes(USER_DISABLED_CODE)
  && miniGate.includes(MESSAGE)
  && /export async function ensureUserActive/.test(miniGate)
  && /export async function handleUserDisabled/.test(miniGate));
ok('小程序 UserProfile 下发 disabled 字段', /disabled\?: boolean;/.test(read('miniapp/src/types.ts')));
for (const [label, file] of [
  ['小程序 AI 对话', 'miniapp/src/pages/chat/index.tsx'],
  ['小程序工作流', 'miniapp/src/pages/workflow/index.tsx'],
  ['小程序图片生成', 'miniapp/src/pages/image-gen/index.tsx'],
]) {
  const text = read(file);
  ok(`${label}：提交前预检 + 服务端 403 兜底 + 统一文案`,
    text.includes("from '../../utils/disabled-gate'")
    && text.includes('ensureUserActive(')
    && text.includes('handleUserDisabled(')
    && text.includes('USER_DISABLED_MESSAGE'));
}

console.log(`\n===== ${pass} 通过 / ${fails.length} 失败 =====`);
if (fails.length) {
  console.error('\n失败项：\n' + fails.map((f) => ' - ' + f).join('\n'));
  process.exit(1);
}
