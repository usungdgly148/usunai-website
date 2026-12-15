import Taro from '@tarojs/taro';
import { getMe } from '../services/api';
import type { UserProfile } from '../types';

/**
 * 账号停用门禁（小程序侧）。
 *
 * 分工与 utils/phone-gate.ts / vip-gate.ts 完全一致：**服务端才是闸门**
 * （server/index.mjs 的 /api/coze/chat、/api/coze/workflow-run、/api/image-gen 回
 * 403 USER_DISABLED；server/miniapp-runtime.mjs 在代理对话/工作流前也会先拦），
 * 这里只负责「让用户在点下去的那一刻就看到同一句话」，而不是只收到一句失败文字。
 *
 * 停用 = 保留账号和查询权限，只剥夺 AI 消耗权限。因此这道门禁**只**接在
 * 智能体对话、工作流运行、图片生成三个入口，绝不接到算力记录/订单/资产/灵感广场。
 *
 * ⚠️ 判定口径不要在客户端重写：优先只读服务端算好的 `profile.disabled`
 * （唯一实现在 server/plan-access.mjs 的 isUserDisabled），status 仅作老服务端兜底。
 */

/** 与服务端共用的停用错误码。 */
export const USER_DISABLED_CODE = 'USER_DISABLED';

/** 与服务端共用的统一提示文案（三入口、两端完全一致）。 */
export const USER_DISABLED_MESSAGE = '该账号已被停用，如需开通，请联系客服';

/** 同一时刻只允许一个停用弹窗在飞，避免连点两下叠出两个 showModal。 */
let inFlightPrompt: Promise<boolean> | null = null;

/** 当前档案是否停用（disabled 由服务端算好；status 兜底老服务端）。 */
export function isUserDisabled(profile?: UserProfile | null): boolean {
  if (!profile) return false;
  if (profile.disabled === true) return true;
  const status = String(profile.status || '').trim().toLowerCase();
  return status === 'banned' || status === 'disabled' || status === 'inactive';
}

/**
 * 识别服务端返回的「账号停用」拒绝。
 *
 * 只认明确的错误码或统一文案；不能把所有 403 都当停用 ——
 * PHONE_BIND_REQUIRED / VIP_REQUIRED 也是 403，各有自己的引导。
 */
export function isUserDisabledError(reason: unknown): boolean {
  if (!reason) return false;
  const error = reason as {
    code?: unknown;
    statusCode?: unknown;
    status?: unknown;
    message?: unknown;
    error?: unknown;
  };
  if (String(error.code || '') === USER_DISABLED_CODE) return true;
  const status = Number(error.statusCode || error.status || 0);
  const text = String(error.message || (typeof error.error === 'string' ? error.error : '') || '');
  if (status === 403 && text === USER_DISABLED_MESSAGE) return true;
  return text.includes(USER_DISABLED_MESSAGE);
}

/** 弹统一提示窗。@returns true = 用户确认看到（没有取消按钮） */
export async function promptUserDisabled(): Promise<boolean> {
  if (inFlightPrompt) return inFlightPrompt;
  const task = (async () => {
    const res = await Taro.showModal({
      title: '账号已停用',
      content: USER_DISABLED_MESSAGE,
      showCancel: false,
      confirmText: '我知道了',
      confirmColor: '#305CE0',
    });
    return !!res.confirm;
  })();
  inFlightPrompt = task;
  try { return await task; } finally { if (inFlightPrompt === task) inFlightPrompt = null; }
}

/**
 * 使用 AI 消耗功能前的停用预检。
 *
 * 拿不到档案（未登录 / 网络抖动）时放行，交给服务端那道 403 兜底 ——
 * 与手机号 / VIP / 算力三道门禁的失败姿态一致。
 *
 * @returns true = 放行；false = 已拦截（弹窗已展示）
 */
export async function ensureUserActive(profile?: UserProfile | null): Promise<boolean> {
  let current = profile || null;
  if (!current) {
    try { current = await getMe(); } catch { return true; }
  }
  if (!current || !isUserDisabled(current)) return true;
  await promptUserDisabled();
  return false;
}

/**
 * 服务端已经判定「账号停用」时的统一处理：弹窗并替换页面上的失败原文。
 *
 * @returns true = 已按停用处理（弹窗已展示），调用方不要再显示服务端原文
 */
export async function handleUserDisabled(reason: unknown): Promise<boolean> {
  if (!isUserDisabledError(reason)) return false;
  await promptUserDisabled();
  return true;
}
