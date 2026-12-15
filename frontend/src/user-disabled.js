/**
 * 账号停用门禁（网页端）。
 *
 * 规则：停用账号仍可登录、查询算力/订单/资产/灵感广场，只在「消耗 AI 算力」时被拦：
 * AI 对话、工作流运行、图片生成。管理员不会进入普通用户页的这几条链路。
 *
 * 判据唯一实现在服务端 server/plan-access.mjs：
 *   · 服务端 `isUserDisabled()` 判 status ∈ {banned, disabled, inactive}；
 *   · `/api/auth/me` 已把结果算成 `user.disabled` 下发，前端优先只读它；
 *   · 这里保留 status 兜底，兼容尚未重启的旧服务端，绝不另立一套状态口径。
 *
 * 服务端才是权威闸门（403 + code=USER_DISABLED）；前端弹窗只改善体验，
 * 所以任何异步错误也要按码/文案认出来，统一弹同一句话。
 */

/** 与服务端共用的停用错误码。 */
export const USER_DISABLED_CODE = 'USER_DISABLED';

/** 与服务端共用的统一提示文案。 */
export const USER_DISABLED_MESSAGE = '该账号已被停用，如需开通，请联系客服';

/** 当前登录用户是否被停用（只读服务端下发的 disabled，status 仅作老服务端兜底）。 */
export function isUserDisabled(user) {
  if (!user || typeof user !== 'object') return false;
  if (user.disabled === true) return true;
  const status = String(user.status || '').trim().toLowerCase();
  return status === 'banned' || status === 'disabled' || status === 'inactive';
}

/** 判断一个错误是否是服务端返回的「账号停用」拒绝。 */
export function isUserDisabledError(error) {
  if (!error) return false;
  if (String(error.code || '') === USER_DISABLED_CODE) return true;
  const status = Number(error.status || error.statusCode || 0);
  const message = String(error.message || error.error || '');
  if (status === 403 && message === USER_DISABLED_MESSAGE) return true;
  return message.includes(USER_DISABLED_MESSAGE);
}

/** 统一弹窗文案：三处 AI 入口共用，不各写一句。 */
export function showUserDisabledAlert() {
  if (typeof window !== 'undefined' && typeof window.alert === 'function') {
    window.alert(USER_DISABLED_MESSAGE);
  }
}
