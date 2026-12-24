import { useEffect, useState } from 'react';
import { ImageOff, Loader2, RefreshCw, X } from 'lucide-react';
import { apiFetch } from '../authFetch.js';
import UserPagination from './UserPagination.jsx';
import { USER_PAGE_SIZE } from '../pagination.js';

// 用户端「我的生成记录」：数据来自 GET /api/image-gen/records（仅返回当前登录用户自己的记录）。
// 与后台「生成历史」共用同一份 imagegen_ 记录，但只暴露脱敏后的用户侧字段。

const STATUS_META = {
  success: { text: '成功', cls: 'bg-emerald-50 text-emerald-700' },
  failed: { text: '失败', cls: 'bg-rose-50 text-rose-700' },
  blocked: { text: '已拦截', cls: 'bg-amber-50 text-amber-700' },
};

function formatTime(iso) {
  if (!iso) return '-';
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  } catch { return String(iso); }
}

function formatDuration(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return '-';
  if (value < 1000) return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(value < 10000 ? 1 : 0)} 秒`;
}

function specText(rec) {
  return [rec.model, rec.resolution, rec.aspectRatio].filter(Boolean).join(' · ') || '未记录模型';
}

function chargeText(rec) {
  const charged = Number(rec.chargedPoints) || Number(rec.points) || 0;
  const refunded = Number(rec.refundedPoints) || 0;
  if (rec.status === 'blocked') return '未扣费';
  if (rec.status === 'success') return charged ? `消耗 ${charged} 点` : '未扣费';
  if (rec.refunded) return refunded ? `已退款 ${refunded} 点` : '已退款';
  return charged ? `扣 ${charged} 点（未退款）` : '未扣费';
}

function RecordThumb({ rec, className }) {
  const initial = rec.thumbUrl || rec.outputUrl || '';
  const [src, setSrc] = useState(initial);
  useEffect(() => { setSrc(initial); }, [initial]);
  if (!src) {
    return (
      <div className={`flex flex-col items-center justify-center gap-1.5 bg-slate-100 text-slate-400 ${className}`}>
        <ImageOff size={22} />
        <span className="text-[11px]">{rec.status === 'blocked' ? '未发起生成' : '无生成图片'}</span>
      </div>
    );
  }
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      className={className}
      onError={() => {
        if (rec.outputUrl && src !== rec.outputUrl) setSrc(rec.outputUrl);
        else setSrc('');
      }}
    />
  );
}

function RecordDetail({ rec, onClose }) {
  const meta = STATUS_META[rec.status] || { text: rec.status || '未知', cls: 'bg-slate-100 text-slate-600' };
  const initialImg = rec.outputUrl || rec.thumbUrl || '';
  const [imgSrc, setImgSrc] = useState(initialImg);
  useEffect(() => { setImgSrc(initialImg); }, [initialImg]);
  const refThumbs = Array.isArray(rec.refThumbs) ? rec.refThumbs : [];
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl max-h-[90vh] overflow-hidden flex flex-col w-full max-w-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold text-slate-900">生成记录详情</h3>
            <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${meta.cls}`}>{meta.text}</span>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-y-auto p-5 md:p-6 space-y-5">
          {imgSrc ? (
            <a href={imgSrc} target="_blank" rel="noreferrer" className="block rounded-xl overflow-hidden border border-slate-200 bg-slate-50">
              <img
                src={imgSrc}
                alt=""
                className="w-full max-h-[46vh] object-contain"
                onError={() => {
                  if (rec.thumbUrl && imgSrc !== rec.thumbUrl) setImgSrc(rec.thumbUrl);
                  else setImgSrc('');
                }}
              />
            </a>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 py-10 flex flex-col items-center gap-2 text-slate-400">
              <ImageOff size={26} />
              <span className="text-sm">{rec.status === 'blocked' ? '本次请求未进入生成' : '本次未生成图片'}</span>
            </div>
          )}

          {rec.status !== 'success' && (rec.errorMessage || rec.errorCode) && (
            <div className="rounded-xl border border-rose-100 bg-rose-50 px-4 py-3 text-sm text-rose-700 break-words">
              {rec.errorMessage || rec.errorCode}
              {rec.errorCode && rec.errorMessage ? <span className="ml-2 text-xs text-rose-400">{rec.errorCode}</span> : null}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3">
              <div className="text-[11px] text-slate-400 mb-1">生成时间</div>
              <div className="text-sm text-slate-800">{formatTime(rec.createdAt)}</div>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3">
              <div className="text-[11px] text-slate-400 mb-1">耗时</div>
              <div className="text-sm text-slate-800">{formatDuration(rec.durationMs)}</div>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3">
              <div className="text-[11px] text-slate-400 mb-1">模型 / 规格</div>
              <div className="text-sm text-slate-800 break-words">{specText(rec)}</div>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3">
              <div className="text-[11px] text-slate-400 mb-1">算力</div>
              <div className="text-sm text-slate-800">
                {chargeText(rec)}
                {rec.status === 'failed' && rec.refunded && Number(rec.refundedPoints) > 0 ? '（已退回）' : ''}
              </div>
            </div>
          </div>

          <div>
            <div className="text-xs font-medium text-slate-500 mb-2">完整提示词</div>
            <div className="rounded-xl border border-slate-100 bg-slate-50 p-4 text-sm leading-relaxed text-slate-700 whitespace-pre-wrap break-words">
              {rec.prompt || '（未记录提示词）'}
            </div>
          </div>

          {refThumbs.length > 0 && (
            <div>
              <div className="text-xs font-medium text-slate-500 mb-2">参考图（{refThumbs.length} 张）</div>
              <div className="flex flex-wrap gap-2">
                {refThumbs.map((url, i) => (
                  <a key={i} href={url} target="_blank" rel="noreferrer" className="block rounded-lg overflow-hidden border border-slate-200">
                    <img src={url} alt="" className="w-20 h-20 object-cover" />
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-slate-100 bg-slate-50/50">
          {imgSrc && (
            <a href={imgSrc} target="_blank" rel="noreferrer" className="px-3 py-1.5 rounded-lg text-xs font-medium bg-brand-600 text-white hover:bg-brand-700 transition">查看大图 / 下载</a>
          )}
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-500 hover:bg-slate-100 transition">关闭</button>
        </div>
      </div>
    </div>
  );
}

export default function GenRecordsPanel({ keyword = '' }) {
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [debounced, setDebounced] = useState(String(keyword || '').trim());

  useEffect(() => {
    const next = String(keyword || '').trim();
    if (next === debounced) return undefined;
    const timer = setTimeout(() => {
      setDebounced(next);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [keyword, debounced]);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setLoading(true);
      setError('');
      try {
        const query = [`page=${page}`, `pageSize=${USER_PAGE_SIZE}`];
        if (debounced) query.push(`keyword=${encodeURIComponent(debounced)}`);
        const res = await apiFetch(`/api/image-gen/records?${query.join('&')}`, { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (res.status === 401) throw new Error('登录已失效，请重新登录');
        if (!res.ok || !data.ok) throw new Error(data.msg || '生成记录加载失败');
        if (cancelled) return;
        const list = Array.isArray(data.items) ? data.items : [];
        const nextTotal = Number(data.total) || 0;
        setItems(list);
        setTotal(nextTotal);
        const maxPage = Math.max(1, Math.ceil(nextTotal / USER_PAGE_SIZE));
        if (page > maxPage) setPage(maxPage);
      } catch (e) {
        if (cancelled) return;
        setError(String(e.message || e));
        setItems([]);
        setTotal(0);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => { cancelled = true; };
  }, [debounced, page, reloadKey]);

  const totalPages = Math.max(1, Math.ceil(total / USER_PAGE_SIZE));

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span>共 {total} 条生成记录 · 保留 90 天，生成图片文件到期后仍保留缩略图</span>
        <button
          type="button"
          onClick={() => setReloadKey((v) => v + 1)}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50"
        >
          {loading ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}刷新
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setReloadKey((v) => v + 1)} className="text-xs underline shrink-0">重试</button>
        </div>
      )}

      {loading && !items.length && !error && (
        <div className="py-16 flex items-center justify-center gap-2 text-sm text-slate-400">
          <Loader2 size={16} className="animate-spin" /> 加载生成记录…
        </div>
      )}

      {!loading && !error && !items.length && (
        <div className="py-16 text-center text-sm text-slate-400">
          {debounced ? `没有找到包含「${debounced}」的生成记录` : '暂无生成记录，去 AI全能设计 生成第一张图片吧'}
        </div>
      )}

      {items.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
          {items.map((rec) => {
            const meta = STATUS_META[rec.status] || { text: rec.status || '未知', cls: 'bg-slate-100 text-slate-600' };
            return (
              <button
                key={rec.id}
                type="button"
                onClick={() => setSelected(rec)}
                className="group text-left bg-white rounded-2xl border border-slate-200 overflow-hidden hover:shadow-md transition flex flex-col"
              >
                <div className="relative aspect-square bg-slate-100 overflow-hidden">
                  <RecordThumb rec={rec} className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300" />
                  <span className={`absolute left-2 top-2 px-2 py-0.5 rounded-full text-[11px] font-medium ${meta.cls}`}>{meta.text}</span>
                </div>
                <div className="p-3 flex-1 flex flex-col gap-1.5">
                  <p className="text-sm text-slate-800 line-clamp-2 min-h-[2.5rem] break-words">{rec.prompt || '（未记录提示词）'}</p>
                  <div className="text-[11px] text-slate-400 truncate">{specText(rec)}</div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span className="truncate">{formatTime(rec.createdAt)}</span>
                    <span className="shrink-0">{chargeText(rec)}</span>
                  </div>
                  {rec.status !== 'success' && (rec.errorMessage || rec.errorCode) && (
                    <div className="text-[11px] text-rose-600 line-clamp-2 break-words">{rec.errorMessage || rec.errorCode}</div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      <UserPagination
        page={page}
        total={total}
        totalPages={totalPages}
        pageSize={USER_PAGE_SIZE}
        onPageChange={setPage}
      />

      {selected && <RecordDetail rec={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}
