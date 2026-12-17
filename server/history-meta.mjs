// 历史记录列表元数据（网页端 /api/data/history 与小程序 /api/miniapp/v1/history 共用）。
// 列表只回传渲染/排序/归属校验所需的小字段；messages / result / inputs / reasoning / usage
// 等正文大字段一律不入列表，点开某条时再按 id 拉详情。
const PREVIEW_CHARS = 160;
const USER_PROMPT_PREVIEW_CHARS = 200;
const META_KEYS = [
  'id', 'sessionId', 'userId', 'type',
  'agentId', 'agentName', 'workflowId', 'workflowName', 'taskId',
  'title', 'createdAt', 'updatedAt', 'time', 'timestamp',
  'cost', 'tokens', 'roundCount', 'resultKind', 'status',
];

function previewText(value, maxLength) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}

export function toHistoryMeta(record) {
  if (!record || typeof record !== 'object') return record;
  const meta = {};
  for (const key of META_KEYS) {
    if (record[key] !== undefined && record[key] !== null) meta[key] = record[key];
  }
  if (typeof record.content === 'string') meta.content = previewText(record.content, PREVIEW_CHARS);
  if (typeof record.userPrompt === 'string') meta.userPrompt = previewText(record.userPrompt, USER_PROMPT_PREVIEW_CHARS);
  return meta;
}
