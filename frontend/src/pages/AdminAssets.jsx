import { useState, useEffect, useMemo, Fragment } from 'react';
import { useStore } from '../store.jsx';
import {
  Search, FileText, Image as ImageIcon, Video, Mic, Layers, CheckSquare,
  Eye, Trash2, X, Download
} from 'lucide-react';
import { AdminPageHeader, AdminPagination, Card, adminUserContact } from '../adminUI.jsx';
import { ASSET_TYPE_LABELS } from '../mock.js';
import { SOURCE_TYPE_NAMES, formatDuration, formatCost } from '../assetUtils.js';
import { adminFetch } from '../authFetch.js';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const TABS = [
  { key: 'usage', label: '使用记录' },
  { key: 'all', label: '全部' },
  { key: 'task', label: '任务' },
  { key: 'copy', label: '文案' },
  { key: 'image', label: '图片' },
  { key: 'video', label: '视频' },
  { key: 'audio', label: '音频' },
  { key: 'graphic', label: '图文' },
];

const USAGE_SOURCES = [
  { key: 'all', label: '全部来源' },
  { key: 'agent', label: '智能体' },
  { key: 'workflow', label: '工作流' },
];

const TYPE_ICON = {
  task: CheckSquare, copy: FileText, image: ImageIcon, video: Video, audio: Mic, graphic: Layers,
};

const STATUS_STYLE = {
  success: 'bg-emerald-50 text-emerald-700',
  running: 'bg-blue-50 text-blue-700',
  failed: 'bg-rose-50 text-rose-700',
};

const STATUS_TEXT = { success: '成功', running: '运行中', failed: '失败' };

function formatTime(iso) {
  if (!iso) return '-';
  try { return new Date(iso).toLocaleString('zh-CN'); } catch { return String(iso); }
}

function formatUsageTime(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });
  } catch { return String(iso); }
}

function formatDayLabel(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) return String(day || '未知日期');
  try {
    return new Date(`${day}T00:00:00+08:00`).toLocaleDateString('zh-CN', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short',
    });
  } catch { return day; }
}

function historyMessageText(msg) {
  if (!msg || typeof msg !== 'object') return '';
  if (typeof msg.content === 'string' && msg.content.trim()) return msg.content;
  if (typeof msg.text === 'string' && msg.text.trim()) return msg.text;
  return '';
}

function usageDetailText(item, record) {
  if (!record) return item.contentPreview || '';
  if (typeof record.content === 'string' && record.content.trim()) return record.content;
  const result = record.result;
  if (typeof result === 'string' && result.trim()) return result;
  if (result && typeof result === 'object') {
    if (typeof result.text === 'string' && result.text.trim()) return result.text;
    try { return JSON.stringify(result, null, 2); } catch { /* ignore */ }
  }
  if (Array.isArray(record.messages)) {
    for (let i = record.messages.length - 1; i >= 0; i -= 1) {
      const msg = record.messages[i];
      if (msg && msg.role === 'assistant' && historyMessageText(msg).trim()) return historyMessageText(msg);
    }
  }
  return item.contentPreview || '';
}

function UsageDetailModal({ selected, onClose }) {
  const item = selected.item;
  const record = selected.record;
  const contact = adminUserContact({ name: item.userName, phone: item.userPhone }, item.userId);
  const sourceLabel = item.sourceType === 'workflow' ? '工作流' : '智能体';
  const prompt = (record && typeof record.userPrompt === 'string' && record.userPrompt.trim())
    || (record && Array.isArray(record.messages)
      ? (historyMessageText(record.messages.find((m) => m && m.role === 'user' && historyMessageText(m).trim())) || '')
      : '')
    || item.promptPreview || '';
  const fullText = usageDetailText(item, record);
  return (
    <Modal onClose={onClose}>
      <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
        <h3 className="text-base font-semibold text-slate-900">{sourceLabel} · {item.sourceName}</h3>
        <button onClick={onClose} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
      </div>
      <div className="flex-1 overflow-y-auto p-5 md:p-6">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 mb-4">
          <span>{formatTime(item.createdAt)}</span>
          <span>用户：{contact.nameLabel}{contact.phoneLabel ? ` · ${contact.phoneLabel}` : ''}</span>
          <span>消耗：{Number(item.cost) || 0} 点</span>
          {item.tokens != null && <span>{item.tokens} tokens</span>}
          {item.roundCount > 1 && <span>共 {item.roundCount} 轮</span>}
        </div>
        <div className="mb-4">
          <div className="text-xs font-semibold text-slate-400 mb-1.5">用户输入 / 参数</div>
          <div className="text-sm text-slate-700 whitespace-pre-wrap bg-slate-50 rounded-xl p-3 border border-slate-100">{prompt || '无'}</div>
        </div>
        <div>
          <div className="text-xs font-semibold text-slate-400 mb-1.5">使用结果</div>
          {selected.loading ? (
            <div className="text-sm text-slate-400 bg-slate-50 rounded-xl p-5 border border-slate-100">正在加载完整使用记录...</div>
          ) : selected.error ? (
            <div className="text-sm text-rose-500 bg-rose-50 rounded-xl p-5 border border-rose-100">{selected.error}</div>
          ) : (
            <div className="prose prose-sm max-w-none text-slate-700 leading-relaxed bg-slate-50 rounded-xl p-4 md:p-5 border border-slate-100 whitespace-pre-wrap">
              {fullText ? <Markdown remarkPlugins={[remarkGfm]}>{fullText}</Markdown> : '无内容'}
            </div>
          )}
        </div>
      </div>
      <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-slate-100 bg-slate-50/50">
        <button onClick={onClose} className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-500 hover:bg-slate-100 transition">关闭</button>
      </div>
    </Modal>
  );
}

function Modal({ children, onClose }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl max-h-[90vh] overflow-hidden flex flex-col w-full max-w-3xl" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

function Detail({ asset, onClose }) {
  const src = asset.images?.[0] || asset.videos?.[0] || asset.audios?.[0] || asset.content || '';
  const isMedia = asset.type === 'image' || asset.type === 'video' || asset.type === 'audio';
  const handleDownload = async () => {
    try {
      const res = await fetch(src, { mode: 'cors' });
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const ext = asset.type === 'video' ? 'mp4' : asset.type === 'audio' ? 'mp3' : 'jpg';
      a.download = asset.name ? `${asset.name}.${ext}` : `download.${ext}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      window.open(src, '_blank');
    }
  };
  return (
    <Modal onClose={onClose}>
      <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
        <h3 className="text-base font-semibold text-slate-900">{ASSET_TYPE_LABELS[asset.type] || '文案'}详情</h3>
        <button onClick={onClose} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
      </div>
      <div className="flex-1 overflow-y-auto p-5 md:p-6">
        <div className="text-xs text-slate-400 mb-1">{formatTime(asset.createdAt)}</div>
        <h4 className="text-lg font-semibold text-slate-900 mb-4">{asset.name}</h4>
        {(asset.userName || asset.userPhone || asset.userId) && (
          <div className="text-sm text-slate-500 mb-4">
            所属用户：{[asset.userName, asset.userPhone].filter(Boolean).join(' · ') || asset.userId}
          </div>
        )}
        {isMedia && src ? (
          <div className="bg-slate-100/50 rounded-xl p-4 flex items-center justify-center">
            {asset.type === 'image' && <img src={src} alt={asset.name} className="max-w-full max-h-[60vh] rounded-xl" />}
            {asset.type === 'video' && <video src={src} controls className="max-w-full max-h-[60vh] rounded-xl" />}
            {asset.type === 'audio' && <audio src={src} controls className="w-full" />}
          </div>
        ) : (
          <div className="prose prose-sm max-w-none text-slate-700 leading-relaxed bg-slate-50 rounded-xl p-4 md:p-5 border border-slate-100 whitespace-pre-wrap">
            {asset.content ? <Markdown remarkPlugins={[remarkGfm]}>{asset.content}</Markdown> : '无内容'}
          </div>
        )}
        {asset.images?.length > 0 && asset.type !== 'image' && (
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mt-5">
            {asset.images.map((src, i) => (
              <a key={i} href={src} target="_blank" rel="noreferrer" className="block rounded-lg overflow-hidden border border-slate-200">
                <img src={src} alt="" className="w-full h-28 object-cover" />
              </a>
            ))}
          </div>
        )}
        <div className="mt-5 flex flex-wrap gap-4 text-xs text-slate-500">
          <span>来源：{SOURCE_TYPE_NAMES[asset.sourceType] || asset.sourceType} · {asset.sourceName}</span>
          <span>耗时：{formatDuration(asset.duration)}</span>
          <span>消耗：{formatCost(asset.cost, asset.tokens)}</span>
        </div>
      </div>
      <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-slate-100 bg-slate-50/50">
        {isMedia && src && (
          <button onClick={handleDownload} className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 transition">
            <Download size={14} /> 下载
          </button>
        )}
        <button onClick={onClose} className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-500 hover:bg-slate-100 transition">关闭</button>
      </div>
    </Modal>
  );
}

export default function AdminAssets() {
  const { deleteAssetAdmin } = useStore();
  const [tab, setTab] = useState('usage');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selected, setSelected] = useState(null);
  const [page, setPage] = useState(1);
  const [assets, setAssets] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingDetailId, setLoadingDetailId] = useState('');
  const [loadError, setLoadError] = useState('');
  const [refreshVersion, setRefreshVersion] = useState(0);
  // 使用记录（智能体 + 工作流全量历史）
  const [usageItems, setUsageItems] = useState([]);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState('');
  const [usageSource, setUsageSource] = useState('all');
  const [usageDetail, setUsageDetail] = useState(null);
  const pageSize = 10;

  const filteredUsage = useMemo(() => {
    const keyword = debouncedSearch.toLowerCase();
    return usageItems.filter((item) => {
      if (usageSource !== 'all' && item.sourceType !== usageSource) return false;
      if (!keyword) return true;
      const user = adminUserContact({ name: item.userName, phone: item.userPhone }, item.userId);
      return [
        user.nickname, user.phone, item.userId, item.sourceType, item.sourceName,
        item.title, item.promptPreview, item.contentPreview,
      ].some((value) => String(value || '').toLowerCase().includes(keyword));
    });
  }, [usageItems, usageSource, debouncedSearch]);

  const usageDaySummary = useMemo(() => {
    const map = new Map();
    for (const item of filteredUsage) {
      const day = item.day || '未知日期';
      if (!map.has(day)) map.set(day, { count: 0, cost: 0, tokens: 0 });
      const summary = map.get(day);
      summary.count += 1;
      summary.cost += Number(item.cost) || 0;
      summary.tokens += Number(item.tokens) || 0;
    }
    return map;
  }, [filteredUsage]);

  const currentTotal = tab === 'usage' ? filteredUsage.length : total;
  const totalPages = Math.max(1, Math.ceil(currentTotal / pageSize));

  const pagedUsageGroups = useMemo(() => {
    const start = (page - 1) * pageSize;
    const rows = filteredUsage.slice(start, start + pageSize);
    const groups = [];
    for (const item of rows) {
      const day = item.day || '未知日期';
      let group = groups[groups.length - 1];
      if (!group || group.day !== day) {
        group = { day, items: [] };
        groups.push(group);
      }
      group.items.push(item);
    }
    return groups;
  }, [filteredUsage, page]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPage(1);
      setDebouncedSearch(search.trim());
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (tab === 'usage') return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setLoadError('');
      try {
        const params = new URLSearchParams({
          page: String(page),
          pageSize: String(pageSize),
          type: tab,
          search: debouncedSearch,
        });
        const response = await adminFetch(`/api/admin/assets?${params.toString()}`);
        const result = await response.json().catch(() => null);
        if (!response.ok || !result || !result.ok) {
          throw new Error((result && result.msg) || `HTTP ${response.status}`);
        }
        if (cancelled) return;
        setAssets(Array.isArray(result.items) ? result.items : []);
        setTotal(Number(result.total) || 0);
      } catch (error) {
        if (cancelled) return;
        setAssets([]);
        setTotal(0);
        setLoadError((error && error.message) || '资产列表加载失败');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [page, tab, debouncedSearch, refreshVersion]);

  useEffect(() => {
    if (tab !== 'usage') return;
    let cancelled = false;
    const load = async () => {
      setUsageLoading(true);
      setUsageError('');
      try {
        const response = await adminFetch('/api/admin/usage-records');
        const result = await response.json().catch(() => null);
        if (!response.ok || !result || !result.ok) {
          throw new Error((result && result.msg) || `HTTP ${response.status}`);
        }
        if (cancelled) return;
        setUsageItems(Array.isArray(result.items) ? result.items : []);
      } catch (error) {
        if (cancelled) return;
        setUsageItems([]);
        setUsageError((error && error.message) || '使用记录加载失败');
      } finally {
        if (!cancelled) setUsageLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [tab, refreshVersion]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const openDetail = async (asset) => {
    setLoadingDetailId(String(asset.id));
    try {
      const params = new URLSearchParams({ userId: String(asset.userId || ''), assetId: String(asset.id || '') });
      const response = await adminFetch(`/api/admin/assets/detail?${params.toString()}`);
      const result = await response.json().catch(() => null);
      if (!response.ok || !result || !result.ok || !result.item) {
        throw new Error((result && result.msg) || `HTTP ${response.status}`);
      }
      setSelected(result.item);
    } catch (error) {
      window.alert(`资产详情加载失败：${(error && error.message) || '请稍后重试'}`);
    } finally {
      setLoadingDetailId('');
    }
  };

  const openUsageDetail = async (item) => {
    setUsageDetail({ item, record: null, loading: true, error: '' });
    try {
      const response = await adminFetch('/api/admin/data/get-records', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'history', ids: [item.id] }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result || !result.ok) {
        throw new Error((result && result.msg) || `HTTP ${response.status}`);
      }
      const record = Array.isArray(result.items) ? result.items[0] : null;
      setUsageDetail((prev) => (prev && prev.item === item ? { ...prev, record: record || null, loading: false } : prev));
    } catch (error) {
      setUsageDetail((prev) => (prev && prev.item === item
        ? { ...prev, loading: false, error: (error && error.message) || '完整记录加载失败' }
        : prev));
    }
  };

  const removeAsset = async (asset) => {
    if (!window.confirm('确定删除该资产？')) return;
    const result = await deleteAssetAdmin(asset.userId, asset.id);
    if (!result || !result.ok) {
      window.alert(`删除失败：${(result && result.msg) || '请稍后重试'}`);
      return;
    }
    setSelected(null);
    setRefreshVersion(value => value + 1);
  };

  const usageMode = tab === 'usage';

  return (
    <div className="space-y-6">
      <AdminPageHeader title="资产管理" subtitle="查看与管理用户创作的任务、文案、图片、视频等资产，以及智能体 / 工作流使用记录" />

      <Card className="overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex flex-wrap gap-2">
            {TABS.map((t) => (
              <button
                key={t.key}
                onClick={() => { setTab(t.key); setPage(1); setSelected(null); setUsageDetail(null); }}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition ${tab === t.key ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="relative flex-1 sm:max-w-xs sm:ml-auto">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={usageMode ? '搜索用户 / 智能体 / 工作流 / 内容' : '搜索资产 / 用户'} className="w-full pl-8 pr-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-blue-500" />
          </div>
        </div>

        {usageMode ? (
          <div>
            <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap items-center gap-2 bg-slate-50/40">
              <span className="text-xs text-slate-500">来源筛选：</span>
              {USAGE_SOURCES.map((source) => (
                <button
                  key={source.key}
                  onClick={() => { setUsageSource(source.key); setPage(1); }}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium transition ${usageSource === source.key ? 'bg-slate-800 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'}`}
                >
                  {source.label}
                </button>
              ))}
              <span className="ml-auto text-xs text-slate-400">
                共 {filteredUsage.length} 条记录 · {usageDaySummary.size} 天
                {!usageLoading && !usageError && ` · 合计消耗 ${filteredUsage.reduce((sum, item) => sum + (Number(item.cost) || 0), 0)} 点`}
              </span>
            </div>
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="text-left px-5 py-3 font-medium">使用时间</th>
                  <th className="text-left px-5 py-3 font-medium">用户</th>
                  <th className="text-left px-5 py-3 font-medium">来源</th>
                  <th className="text-left px-5 py-3 font-medium">智能体 / 工作流</th>
                  <th className="text-left px-5 py-3 font-medium">使用内容</th>
                  <th className="text-left px-5 py-3 font-medium">算力消耗</th>
                  <th className="text-left px-5 py-3 font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {pagedUsageGroups.map((group) => {
                  const summary = usageDaySummary.get(group.day) || { count: group.items.length, cost: 0, tokens: 0 };
                  return (
                    <Fragment key={group.day}>
                      <tr className="bg-slate-50/70 border-t border-slate-100">
                        <td colSpan={7} className="px-5 py-2">
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                            <span className="font-semibold text-slate-800">{formatDayLabel(group.day)}</span>
                            <span className="text-slate-500">{summary.count} 条使用记录</span>
                            <span className="text-rose-600">消耗合计 {summary.cost} 点</span>
                            {summary.tokens > 0 && <span className="text-slate-500">{summary.tokens} tokens</span>}
                          </div>
                        </td>
                      </tr>
                      {group.items.map((item) => {
                        const contact = adminUserContact({ name: item.userName, phone: item.userPhone }, item.userId);
                        const isWorkflow = item.sourceType === 'workflow';
                        return (
                          <tr key={String(item.id)} className="border-t border-slate-100 hover:bg-slate-50">
                            <td className="px-5 py-3 text-slate-500 text-xs whitespace-nowrap">{formatUsageTime(item.createdAt)}</td>
                            <td className="px-5 py-3 text-slate-600">{contact.label}</td>
                            <td className="px-5 py-3">
                              <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${isWorkflow ? 'bg-violet-50 text-violet-700' : 'bg-sky-50 text-sky-700'}`}>
                                <Layers size={12} /> {isWorkflow ? '工作流' : '智能体'}
                              </span>
                            </td>
                            <td className="px-5 py-3 text-slate-800">
                              <div className="font-medium">{item.sourceName}</div>
                              {item.title && item.title !== item.sourceName && <div className="text-xs text-slate-400 truncate max-w-[16rem]" title={item.title}>{item.title}</div>}
                            </td>
                            <td className="px-5 py-3 text-slate-500 max-w-[18rem]">
                              <div className="truncate" title={item.promptPreview || ''}>{item.promptPreview || item.contentPreview || '-'}</div>
                            </td>
                            <td className="px-5 py-3 whitespace-nowrap">
                              <div className="text-rose-600 font-semibold">{Number(item.cost) || 0} 点</div>
                              <div className="text-xs text-slate-400">
                                {item.tokens != null ? `${item.tokens} tokens` : '无 token 记录'}
                                {item.roundCount > 1 ? ` · ${item.roundCount} 轮` : ''}
                              </div>
                            </td>
                            <td className="px-5 py-3">
                              <button onClick={() => openUsageDetail(item)} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-blue-600 hover:bg-blue-50" title="查看完整使用记录">
                                <Eye size={14} /> 查看
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </Fragment>
                  );
                })}
                {usageLoading && <tr><td colSpan={7} className="px-5 py-12 text-center text-slate-400 text-sm">正在加载使用记录...</td></tr>}
                {!usageLoading && usageError && <tr><td colSpan={7} className="px-5 py-12 text-center text-rose-500 text-sm">加载失败：{usageError}</td></tr>}
                {!usageLoading && !usageError && filteredUsage.length === 0 && (
                  <tr><td colSpan={7} className="px-5 py-12 text-center text-slate-400 text-sm">{usageItems.length === 0 ? '暂无智能体 / 工作流使用记录' : '没有符合筛选条件的使用记录'}</td></tr>
                )}
              </tbody>
            </table>
            <AdminPagination page={page} total={currentTotal} pageSize={pageSize} onPageChange={setPage} showJump />
          </div>
        ) : (
        <div>
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th className="text-left px-5 py-3 font-medium">资产名称</th>
              <th className="text-left px-5 py-3 font-medium">用户</th>
              <th className="text-left px-5 py-3 font-medium">类型</th>
              <th className="text-left px-5 py-3 font-medium">状态</th>
              <th className="text-left px-5 py-3 font-medium">消耗</th>
              <th className="text-left px-5 py-3 font-medium">创建时间</th>
              <th className="text-left px-5 py-3 font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            {assets.map((a) => {
              const Icon = TYPE_ICON[a.type] || FileText;
              const contact = adminUserContact({ name: a.userName, phone: a.userPhone }, a.userId);
              return (
                <tr key={a.id} className="border-t border-slate-100 hover:bg-slate-50">
                  <td className="px-5 py-3">
                    {/* 只展示一次资产名：原来下面那行 sourceName 恒为 name 的「相同内容或前缀」——
                        任务记录里两者完全相等、资源记录里 name 是「来源名 · 类型」。
                        详情弹窗（来源：类型 · 来源名）是另一处合法用法，保留。 */}
                    <div className="font-medium text-slate-900">{a.name}</div>
                  </td>
                  <td className="px-5 py-3 text-slate-600">
                    <div>{contact.label}</div>
                    {a.userEmail && <div className="text-xs text-slate-400">{a.userEmail}</div>}
                  </td>
                  <td className="px-5 py-3">
                    <span className="inline-flex items-center gap-1 text-slate-600"><Icon size={14} /> {ASSET_TYPE_LABELS[a.type] || a.type}</span>
                  </td>
                  <td className="px-5 py-3">
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${STATUS_STYLE[a.status] || 'bg-slate-100 text-slate-600'}`}>
                      {STATUS_TEXT[a.status] || a.status}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-slate-600">{formatCost(a.cost, a.tokens)}</td>
                  <td className="px-5 py-3 text-slate-500 text-xs">{formatTime(a.createdAt)}</td>
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-1">
                      <button disabled={loadingDetailId === String(a.id)} onClick={() => openDetail(a)} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-blue-600 disabled:opacity-40" title="查看"><Eye size={15} /></button>
                      <button onClick={() => removeAsset(a)} className="p-1.5 rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600" title="删除"><Trash2 size={15} /></button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {loading && <tr><td colSpan={7} className="px-5 py-12 text-center text-slate-400 text-sm">正在加载资产...</td></tr>}
            {!loading && loadError && <tr><td colSpan={7} className="px-5 py-12 text-center text-rose-500 text-sm">加载失败：{loadError}</td></tr>}
            {!loading && !loadError && assets.length === 0 && <tr><td colSpan={7} className="px-5 py-12 text-center text-slate-400 text-sm">暂无资产</td></tr>}
          </tbody>
        </table>
        <AdminPagination page={page} total={total} pageSize={pageSize} onPageChange={setPage} showJump />
        </div>
        )}
      </Card>

      {selected && <Detail asset={selected} onClose={() => setSelected(null)} />}
      {usageDetail && <UsageDetailModal selected={usageDetail} onClose={() => setUsageDetail(null)} />}
    </div>
  );
}
