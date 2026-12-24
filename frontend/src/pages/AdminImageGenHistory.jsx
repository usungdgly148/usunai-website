import { useEffect, useMemo, useState } from 'react';
import { Eye, Image as ImageIcon, Search, X } from 'lucide-react';
import { AdminPagination, Card, adminUserContact } from '../adminUI.jsx';
import { adminFetch } from '../authFetch.js';

const pageSize = 10;

const STATUS_OPTIONS = [
  { key: '', label: '全部状态' },
  { key: 'success', label: '成功' },
  { key: 'failed', label: '失败' },
  { key: 'blocked', label: '已拦截' },
];

const SOURCE_OPTIONS = [
  { key: '', label: '全部来源' },
  { key: 'web', label: '网页端' },
  { key: 'miniapp', label: '小程序' },
  { key: 'admin_test', label: '后台测试' },
];

const STATUS_META = {
  success: { label: '成功', cls: 'bg-emerald-50 text-emerald-700' },
  failed: { label: '失败', cls: 'bg-rose-50 text-rose-700' },
  blocked: { label: '已拦截', cls: 'bg-amber-50 text-amber-700' },
};

const SOURCE_TEXT = { web: '网页端', miniapp: '小程序', admin_test: '后台测试', legacy: '历史补全' };

function formatTime(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('zh-CN', { hour12: false });
  } catch { return String(iso); }
}

function formatDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '-';
  if (n < 1000) return `${Math.round(n)} ms`;
  return `${(n / 1000).toFixed(1)} s`;
}

function dayStartMs(day) {
  if (!day) return 0;
  const ts = Date.parse(`${day}T00:00:00`);
  return Number.isFinite(ts) ? ts : 0;
}

function dayEndMs(day) {
  if (!day) return 0;
  const ts = Date.parse(`${day}T23:59:59.999`);
  return Number.isFinite(ts) ? ts : 0;
}

function ResultThumb({ item, onClick }) {
  const [src, setSrc] = useState(item.thumbUrl || item.outputUrl || '');
  useEffect(() => { setSrc(item.thumbUrl || item.outputUrl || ''); }, [item.thumbUrl, item.outputUrl]);
  if (!src) {
    return <div className="w-14 h-14 rounded-lg bg-slate-100 flex items-center justify-center text-slate-300"><ImageIcon size={16} /></div>;
  }
  return (
    <button type="button" onClick={onClick} className="block w-14 h-14 rounded-lg overflow-hidden border border-slate-200 hover:ring-2 hover:ring-blue-200 transition" title="查看大图与详情">
      <img
        src={src}
        alt=""
        className="w-full h-full object-cover"
        onError={() => { setSrc((prev) => (prev !== item.outputUrl && item.outputUrl ? item.outputUrl : '')); }}
      />
    </button>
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

function DetailModal({ selected, onClose }) {
  const item = selected.item;
  const detail = selected.detail || item;
  const contact = adminUserContact({ name: item.userName, phone: item.userPhone }, item.userId);
  const statusMeta = STATUS_META[item.status] || { label: item.status || '-', cls: 'bg-slate-100 text-slate-600' };
  const [imgSrc, setImgSrc] = useState(detail.outputUrl || detail.thumbUrl || '');
  useEffect(() => { setImgSrc(detail.outputUrl || detail.thumbUrl || ''); }, [detail.outputUrl, detail.thumbUrl]);

  return (
    <Modal onClose={onClose}>
      <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
        <h3 className="text-base font-semibold text-slate-900">生图记录详情</h3>
        <button onClick={onClose} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
      </div>
      <div className="flex-1 overflow-y-auto p-5 md:p-6 space-y-4">
        {selected.loading ? (
          <div className="text-sm text-slate-400 bg-slate-50 rounded-xl p-6 border border-slate-100">正在加载完整记录…</div>
        ) : selected.error ? (
          <div className="text-sm text-rose-500 bg-rose-50 rounded-xl p-6 border border-rose-100">{selected.error}</div>
        ) : (
          <>
            <div className="grid gap-x-6 gap-y-2 text-xs text-slate-600 sm:grid-cols-2">
              <div><span className="text-slate-400">生成时间：</span>{formatTime(detail.createdAt)}</div>
              <div><span className="text-slate-400">用户：</span>{contact.label}</div>
              <div><span className="text-slate-400">来源：</span>{SOURCE_TEXT[detail.source] || detail.source || '-'}</div>
              <div><span className="text-slate-400">状态：</span>
                <span className={`inline-flex px-2 py-0.5 rounded text-xs font-medium ${statusMeta.cls}`}>{statusMeta.label}</span>
                {detail.anomalyText && <span className="ml-2 text-rose-600">{detail.anomalyText}</span>}
              </div>
              <div><span className="text-slate-400">模型 / 规格：</span>{detail.model || '-'} · {detail.resolution || '-'} · {detail.aspectRatio || '-'}</div>
              <div><span className="text-slate-400">耗时：</span>{formatDuration(detail.durationMs)}</div>
              <div><span className="text-slate-400">算力：</span>
                {detail.status === 'blocked' || detail.source === 'admin_test'
                  ? '未扣费'
                  : detail.status === 'success'
                    ? `扣 ${Number(detail.chargedPoints) || Number(detail.points) || 0} 点`
                    : `扣 ${Number(detail.chargedPoints) || 0} 点 · ${detail.refunded ? `已退款 ${Number(detail.refundedPoints) || 0} 点` : '退款失败'}`}
              </div>
              <div><span className="text-slate-400">参考图：</span>{detail.refImageCount != null ? `${detail.refImageCount} 张` : '-'}</div>
              <div className="sm:col-span-2"><span className="text-slate-400">流水号：</span>
                <span className="font-mono text-[11px] text-slate-600 select-all">{detail.computeId || '-'}</span>
                {detail.refundComputeId && <span className="ml-3 font-mono text-[11px] text-slate-500 select-all">退款：{detail.refundComputeId}</span>}
              </div>
              <div className="sm:col-span-2"><span className="text-slate-400">记录 ID：</span><span className="font-mono text-[11px] text-slate-500 select-all">{detail.id}</span></div>
              {(detail.errorCode || detail.errorMessage) && (
                <div className="sm:col-span-2">
                  <span className="text-slate-400">失败原因：</span>
                  <span className="text-rose-600">{detail.errorMessage || '未知原因'}</span>
                  {detail.errorCode && <span className="ml-2 font-mono text-[11px] text-slate-400">{detail.errorCode}</span>}
                </div>
              )}
            </div>

            <div>
              <div className="text-xs font-semibold text-slate-400 mb-1.5">完整提示词</div>
              <div className="text-sm text-slate-700 whitespace-pre-wrap break-words bg-slate-50 rounded-xl p-3 border border-slate-100 max-h-52 overflow-y-auto">
                {detail.prompt || (detail.legacy ? '历史流水，无提示词记录' : '无')}
              </div>
            </div>

            {Array.isArray(detail.refThumbs) && detail.refThumbs.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-slate-400 mb-1.5">参考图</div>
                <div className="flex flex-wrap gap-2">
                  {detail.refThumbs.map((src, i) => (
                    <a key={i} href={src} target="_blank" rel="noreferrer" className="block w-20 h-20 rounded-lg overflow-hidden border border-slate-200 hover:ring-2 hover:ring-blue-200">
                      <img src={src} alt={`参考图 ${i + 1}`} className="w-full h-full object-cover" />
                    </a>
                  ))}
                </div>
              </div>
            )}

            <div>
              <div className="text-xs font-semibold text-slate-400 mb-1.5">生成结果</div>
              {imgSrc ? (
                <a href={imgSrc} target="_blank" rel="noreferrer" className="block rounded-xl overflow-hidden border border-slate-200 bg-slate-50">
                  <img
                    src={imgSrc}
                    alt={detail.prompt || '生成结果'}
                    className="max-h-[360px] mx-auto object-contain"
                    onError={() => { setImgSrc((prev) => (prev !== detail.thumbUrl && detail.thumbUrl ? detail.thumbUrl : '')); }}
                  />
                </a>
              ) : (
                <div className="text-sm text-slate-400 bg-slate-50 rounded-xl p-4 border border-slate-100">
                  {detail.legacy ? '历史流水，无生成图片记录' : detail.status === 'success' ? '原图已过保留期，暂无缩略图' : '本次未生成图片'}
                </div>
              )}
              {detail.thumbUrl && imgSrc === detail.outputUrl && detail.outputUrl && (
                <div className="text-[11px] text-slate-400 mt-1">原图过期后会自动回退到缩略图</div>
              )}
            </div>
          </>
        )}
      </div>
      <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-slate-100 bg-slate-50/50">
        <button onClick={onClose} className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-500 hover:bg-slate-100 transition">关闭</button>
      </div>
    </Modal>
  );
}

export default function AdminImageGenHistory() {
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState(null);
  const [models, setModels] = useState([]);
  const [status, setStatus] = useState('');
  const [model, setModel] = useState('');
  const [source, setSource] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [keyword, setKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [selected, setSelected] = useState(null);

  useEffect(() => {
    const timer = window.setTimeout(() => { setDebouncedKeyword(keyword.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
        if (status) params.set('status', status);
        if (model) params.set('model', model);
        if (source) params.set('source', source);
        if (debouncedKeyword) params.set('keyword', debouncedKeyword);
        const fromMs = dayStartMs(fromDate);
        const toMs = dayEndMs(toDate);
        if (fromMs) params.set('fromMs', String(fromMs));
        if (toMs) params.set('toMs', String(toMs));
        const response = await adminFetch(`/api/admin/image-gen/records?${params.toString()}`, { cache: 'no-store' });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result || !result.ok) {
          throw new Error((result && result.msg) || `HTTP ${response.status}`);
        }
        if (cancelled) return;
        setItems(Array.isArray(result.items) ? result.items : []);
        setTotal(Number(result.total) || 0);
        setSummary(result.summary || null);
        setModels(Array.isArray(result.models) ? result.models : []);
      } catch (e) {
        if (cancelled) return;
        setItems([]);
        setTotal(0);
        setSummary(null);
        setError((e && e.message) || '生成历史加载失败');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [page, status, model, source, fromDate, toDate, debouncedKeyword, refreshVersion]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

  const hasFilter = !!(status || model || source || fromDate || toDate || debouncedKeyword);
  const resetFilters = () => {
    setStatus(''); setModel(''); setSource(''); setFromDate(''); setToDate('');
    setKeyword(''); setDebouncedKeyword(''); setPage(1);
  };

  const openDetail = async (item) => {
    setSelected({ item, detail: null, loading: true, error: '' });
    try {
      const response = await adminFetch(`/api/admin/image-gen/records/detail?id=${encodeURIComponent(String(item.id || ''))}`, { cache: 'no-store' });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result || !result.ok || !result.item) {
        throw new Error((result && result.msg) || `HTTP ${response.status}`);
      }
      setSelected((prev) => (prev && prev.item === item ? { ...prev, detail: result.item, loading: false } : prev));
    } catch (e) {
      setSelected((prev) => (prev && prev.item === item ? { ...prev, loading: false, error: (e && e.message) || '详情加载失败' } : prev));
    }
  };

  const keywordHint = useMemo(() => (debouncedKeyword ? `「${debouncedKeyword}」` : ''), [debouncedKeyword]);

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索提示词 / 用户昵称 / 手机号 / 模型"
              className="w-full pl-8 pr-3 py-1.5 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-blue-500"
            />
          </div>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="px-2 py-1.5 border border-slate-300 rounded-lg text-sm text-slate-600">
            {STATUS_OPTIONS.map((opt) => <option key={opt.key} value={opt.key}>{opt.label}</option>)}
          </select>
          <select value={model} onChange={(e) => { setModel(e.target.value); setPage(1); }} className="px-2 py-1.5 border border-slate-300 rounded-lg text-sm text-slate-600 max-w-[190px]">
            <option value="">全部模型</option>
            {models.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
          <select value={source} onChange={(e) => { setSource(e.target.value); setPage(1); }} className="px-2 py-1.5 border border-slate-300 rounded-lg text-sm text-slate-600">
            {SOURCE_OPTIONS.map((opt) => <option key={opt.key} value={opt.key}>{opt.label}</option>)}
          </select>
          <label className="flex items-center gap-1.5 text-xs text-slate-500">
            日期
            <input type="date" value={fromDate} onChange={(e) => { setFromDate(e.target.value); setPage(1); }} className="px-2 py-1.5 border border-slate-300 rounded-lg text-sm text-slate-600" />
            <span>至</span>
            <input type="date" value={toDate} onChange={(e) => { setToDate(e.target.value); setPage(1); }} className="px-2 py-1.5 border border-slate-300 rounded-lg text-sm text-slate-600" />
          </label>
          {hasFilter && (
            <button type="button" onClick={resetFilters} className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-500 hover:bg-slate-50">重置</button>
          )}
          <button type="button" onClick={() => setRefreshVersion((v) => v + 1)} className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-500 hover:bg-slate-50">刷新</button>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
          {summary ? (
            <>
              <span>共 <span className="font-semibold text-slate-700">{summary.total}</span> 条{keywordHint}</span>
              <span className="text-emerald-600">成功 {summary.success}</span>
              <span className="text-rose-600">失败 {summary.failed}</span>
              <span className="text-amber-600">已拦截 {summary.blocked}</span>
              <span>扣点 {summary.chargedPoints} · 退款 {summary.refundedPoints} · 净消耗 <span className="font-semibold text-rose-600">{summary.netPoints}</span> 点</span>
              {summary.anomaly > 0 && <span className="text-rose-600">异常 {summary.anomaly} 条</span>}
              {summary.legacy > 0 && <span className="text-slate-400">历史流水补全 {summary.legacy} 条</span>}
            </>
          ) : <span>默认展示近 90 天记录（记录与图片保留 90 天）</span>}
          <span className="ml-auto text-slate-400">记录与图片保留 90 天，图片清理后仍保留缩略图</span>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="text-left px-4 py-3 font-medium whitespace-nowrap">生成时间</th>
                <th className="text-left px-4 py-3 font-medium whitespace-nowrap">用户</th>
                <th className="text-left px-4 py-3 font-medium whitespace-nowrap">状态</th>
                <th className="text-left px-4 py-3 font-medium whitespace-nowrap">模型 / 规格</th>
                <th className="text-left px-4 py-3 font-medium">提示词摘要</th>
                <th className="text-left px-4 py-3 font-medium whitespace-nowrap">结果缩略图</th>
                <th className="text-left px-4 py-3 font-medium whitespace-nowrap">算力（扣点/退款）</th>
                <th className="text-left px-4 py-3 font-medium">失败原因</th>
                <th className="text-left px-4 py-3 font-medium whitespace-nowrap">操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const contact = adminUserContact({ name: item.userName, phone: item.userPhone }, item.userId);
                const st = STATUS_META[item.status] || { label: item.status || '-', cls: 'bg-slate-100 text-slate-600' };
                const isSuccess = item.status === 'success';
                const isBlocked = item.status === 'blocked';
                const noCharge = isBlocked || item.source === 'admin_test';
                return (
                  <tr key={item.id} className="border-t border-slate-100 hover:bg-slate-50 align-top">
                    <td className="px-4 py-3 text-slate-500 text-xs whitespace-nowrap">{formatTime(item.createdAt)}</td>
                    <td className="px-4 py-3 text-slate-600">
                      <div className="whitespace-nowrap">{contact.label}</div>
                      <div className="mt-0.5 text-[11px] text-slate-400">{SOURCE_TEXT[item.source] || item.source || ''}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${st.cls}`}>{st.label}</span>
                      {item.anomalyText && <div className="mt-1 text-[11px] text-rose-600 max-w-[10rem] leading-snug">{item.anomalyText}</div>}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      <div className="font-medium text-slate-800 break-all">{item.model || '-'}</div>
                      <div className="text-xs text-slate-400 mt-0.5">{[item.resolution, item.aspectRatio].filter(Boolean).join(' · ') || '-'}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-500 max-w-[15rem]">
                      <div className="truncate" title={item.promptPreview || ''}>
                        {item.promptPreview || (item.legacy ? '历史流水（未保存提示词）' : '-')}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <ResultThumb item={item} onClick={() => openDetail(item)} />
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {noCharge ? (
                        <span className="text-xs text-slate-400">未扣费</span>
                      ) : isSuccess ? (
                        <span className="text-rose-600 font-semibold">{Number(item.chargedPoints) || Number(item.points) || 0} 点</span>
                      ) : (
                        <div>
                          <div className="text-slate-700">扣 {Number(item.chargedPoints) || 0} 点</div>
                          {item.refunded
                            ? <div className="text-xs text-emerald-600">已退款 {Number(item.refundedPoints) || 0} 点</div>
                            : <div className="text-xs text-rose-600">退款失败</div>}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs max-w-[16rem]">
                      {isSuccess ? (
                        <span className="text-slate-300">—</span>
                      ) : (
                        <div className="text-rose-600 line-clamp-2" title={item.errorMessage || item.errorCode || ''}>
                          {item.errorMessage || item.errorCode || '未知原因'}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <button type="button" onClick={() => openDetail(item)} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-blue-600 hover:bg-blue-50">
                        <Eye size={14} /> 详情
                      </button>
                    </td>
                  </tr>
                );
              })}
              {loading && (
                <tr><td colSpan={9} className="px-4 py-12 text-center text-slate-400 text-sm">正在加载生成记录…</td></tr>
              )}
              {!loading && error && (
                <tr><td colSpan={9} className="px-4 py-12 text-center text-rose-500 text-sm">加载失败：{error}</td></tr>
              )}
              {!loading && !error && items.length === 0 && (
                <tr><td colSpan={9} className="px-4 py-12 text-center text-slate-400 text-sm">{hasFilter ? '没有符合筛选条件的生成记录' : '暂无生成记录'}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <AdminPagination page={page} total={total} pageSize={pageSize} onPageChange={setPage} showJump />
      </Card>

      {selected && <DetailModal selected={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}
