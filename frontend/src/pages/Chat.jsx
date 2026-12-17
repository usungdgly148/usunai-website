import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import { Send, Square, Bot, Sparkles, ChevronRight, ChevronDown, Copy, RefreshCw, PlusSquare, Plus, Paperclip, Zap } from 'lucide-react';
import { useStore, getUserPlanStatus } from '../store.jsx';
import { USER_DISABLED_MESSAGE, isUserDisabled, isUserDisabledError, showUserDisabledAlert } from '../user-disabled.js';
import { chatWithAgent } from '../cozeApi.js';
import { tryUploadToBlob } from '../blobUpload.js';
import { HistoryPanel, InfoCard, Drawer, SubHeader, RequireLoginModal, Toast, getSuggestions } from '../innerUI.jsx';
import { fetchEstimate, estimateTokens, BILLING } from '../billing.js';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
// 软换行变成 <br>。react-markdown 默认 breaks=false（段落内的单个 \n 被折成空格，一行到底），
// 而小程序真机里 <text> 对 \n 就是**真的换行** —— 不装这个插件，同一份开场白在网页上会挤成一段。
// 注意：它只作用于段落/标题等行内上下文，代码块不受影响。
import remarkBreaks from 'remark-breaks';
import { extractResultMedia, classifyAsset, resolveAssetCategory, ASSET_TYPE_NAMES, SOURCE_TYPE_NAMES } from '../assetUtils.js';
import { copyText } from '../clipboard.js';
import { compressImage } from '../imageCompress.js';

// 「原生模型」平台（服务端直连上游大模型）：DeepSeek 与外部大模型中转站共用同一套客户端语义 ——
// 图片以附件形式交给服务端、token 里要算图片开销、算力由服务端结算（前端不预扣）、错误文案不同。
// ⚠️ 服务端对应实现见 server/native-platforms.mjs，新增平台时两边都要加。
const NATIVE_PLATFORMS = ['deepseek-native', 'relay-native'];
const isNativePlatform = (platform) => NATIVE_PLATFORMS.includes(String(platform || ''));

function AutoResizeTextarea({ value, onChange, placeholder, className, onKeyDown }) {
  const ref = useRef(null);
  const minHeight = typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches ? 36 : 88;
  useEffect(() => {
    if (!ref.current) return;
    ref.current.style.height = 'auto';
    ref.current.style.height = (value ? Math.max(minHeight, ref.current.scrollHeight) : minHeight) + 'px';
  }, [value, minHeight]);
  return (
    <textarea
      ref={ref}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      placeholder={placeholder}
      rows={1}
      className={className}
      style={{ height: `${minHeight}px` }}
    />
  );
}

/**
 * 开场白区 Markdown 组件。
 *
 * ⚠️ 这份映射必须与下方的 `assistantMarkdownComponents` **保持同一组标签**。
 * 同一份 markdown 在这个页面会出现在两个位置（开场白 / AI 回复），两套映射一旦漂移，
 * 就会出现「同一个语法在这里渲染得好、在那边裸露或点不动」的分裂 —— 而且分开看都「能用」，
 * 极难发现。改任意一套时请两套一起改；`scripts/check-web-opening-markdown.mjs`
 * 会断言两边标签集合一致，不一致直接报错。
 */
const welcomeMarkdownComponents = {
  h1: ({ children }) => <h1 className="text-xl font-bold text-slate-900 mb-3 pb-2 border-b border-slate-200/70">{children}</h1>,
  h2: ({ children }) => <h2 className="text-lg font-bold text-slate-900 mb-2.5 mt-4">{children}</h2>,
  h3: ({ children }) => <h3 className="text-base font-bold text-slate-900 mb-2 mt-3">{children}</h3>,
  h4: ({ children }) => <h4 className="text-sm font-bold text-slate-800 mb-1.5 mt-2.5">{children}</h4>,
  p: ({ children }) => <p className="text-slate-600 mb-2.5">{children}</p>,
  strong: ({ children }) => <strong className="font-bold text-slate-900">{children}</strong>,
  em: ({ children }) => <em className="italic text-slate-700">{children}</em>,
  hr: () => <hr className="my-3 border-slate-200/70" />,
  ul: ({ children }) => <ul className="list-disc pl-5 mb-2.5 text-slate-600">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal pl-5 mb-2.5 text-slate-600">{children}</ol>,
  // ⚠️ 行高只在 index.css 的 `.md-render` 上设一处（对齐官方 1.75）。
  // 这里**不要**加 `leading-*`：Tailwind 的 leading 类是直接设在元素上的，
  // 会盖掉从 `.md-render` 继承下来的行高 —— 曾经 p/li 都写了 `leading-relaxed`(1.625)，
  // 导致「改了 .md-render 的 line-height 却完全不生效」。
  li: ({ children }) => <li className="mb-1">{children}</li>,
  blockquote: ({ children }) => <blockquote className="border-l-4 border-blue-300 pl-4 py-1 my-2.5 italic text-slate-500 bg-slate-100/50 rounded-r-lg">{children}</blockquote>,
  a: ({ children, href }) => <a href={href} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline hover:text-blue-700">{children}</a>,
  img: ({ src, alt }) => <img src={src} alt={alt || ''} loading="lazy" decoding="async" className="max-w-full h-auto rounded-xl" />,
  table: ({ children }) => <div className="overflow-x-auto mb-3"><table className="w-full border-collapse text-sm">{children}</table></div>,
  thead: ({ children }) => <thead className="bg-slate-100/70">{children}</thead>,
  th: ({ children }) => <th className="border border-slate-200 px-3 py-2 text-left font-semibold text-slate-900">{children}</th>,
  td: ({ children }) => <td className="border border-slate-200 px-3 py-2 text-slate-700">{children}</td>,
  code: ({ className, children, ...props }) => <code className={className} {...props}>{children}</code>,
  // ⚠️ 代码块的外观（背景 / 内边距 / 圆角 / 横向滚动）统一由 index.css 的 `.md-render pre` 提供。
  // 那个选择器的特异性是 (0,1,1)，比这里加的任何 Tailwind 类 (0,1,0) 都高 ——
  // 所以在这里写 bg-* / p-* / rounded-* 是死代码；更危险的是写 color 类：
  // 背景会被压掉而文字色照样生效，直接变成「浅灰底 + 近白字」（曾经线上就是这个状态，文字看不见）。
  // 要改代码块外观，改 index.css 那一段。这里只保留真正生效的两条。
  pre: ({ children }) => <pre className="font-mono text-[13px]">{children}</pre>,
};

function Welcome({ agent, onPick }) {
  const suggestions = getSuggestions(agent);
  return (
    <div className="animate-fade-up pt-2">
      <div className="md-render text-sm text-slate-600 mb-5">
        <Markdown remarkPlugins={[remarkGfm, remarkBreaks]} components={welcomeMarkdownComponents}>
          {agent.opening || agent.instructions || '你好，我是你的智能助手。'}
        </Markdown>
      </div>

      {suggestions.length > 0 && (
        <>
          <div className="text-xs text-slate-400 mb-2.5">试试这样问 · 点击直接生成</div>
          <div className="flex flex-wrap gap-2">
            {suggestions.map((s, i) => (
              <button
                key={i}
                onClick={() => onPick(s)}
                className="group inline-flex items-center gap-1 px-3.5 py-1.5 rounded-full bg-white border border-slate-200 text-slate-600 text-[13px] hover:border-blue-200 hover:text-blue-600 hover:shadow-soft transition"
              >
                <span>{s}</span>
                <ChevronRight size={14} className="text-slate-400 group-hover:text-blue-500 transition" />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function UserBubble({ content, images, files }) {
  const [expanded, setExpanded] = useState(false);
  const [needsClamp, setNeedsClamp] = useState(false);
  const contentRef = useRef(null);

  useEffect(() => {
    if (!contentRef.current) return;
    const el = contentRef.current;
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 24;
    const maxHeight = lineHeight * 10;
    setNeedsClamp(el.scrollHeight > maxHeight + 2);
  }, [content]);

  return (
    <div className="animate-msg flex gap-3 mb-5 flex-row-reverse">
      <div className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 bg-slate-200 text-slate-600">我</div>
      <div className="max-w-[82%] rounded-2xl px-4 py-3 text-[15px] leading-relaxed bg-gradient-to-br from-blue-600 to-blue-700 text-white shadow-soft">
        {images?.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-2">
            {images.map((src, i) => (
              <a key={i} href={src} target="_blank" rel="noreferrer">
                <img src={src} alt="" loading="lazy" decoding="async" className="h-20 w-20 object-cover rounded-lg border border-white/30" />
              </a>
            ))}
          </div>
        )}
        {files?.length > 0 && (
          <div className="flex flex-col gap-1 mb-2">
            {files.map((f, i) => (
              <a key={i} href={f.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs underline text-blue-100 hover:text-white">
                <Paperclip size={12} className="shrink-0" /> {f.name}
              </a>
            ))}
          </div>
        )}
        <div
          ref={contentRef}
          className="whitespace-pre-wrap overflow-hidden"
          style={!expanded ? { display: '-webkit-box', WebkitLineClamp: 10, WebkitBoxOrient: 'vertical' } : undefined}
        >
          {content}
        </div>
        {needsClamp && (
          <button
            onClick={() => setExpanded(v => !v)}
            className="mt-1.5 inline-flex items-center gap-1 text-xs text-blue-100 hover:text-white transition"
          >
            {expanded ? '收起' : '展开'} <ChevronDown size={14} className={`transition-transform ${expanded ? 'rotate-180' : ''}`} />
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * AI 回复区 Markdown 组件。
 * ⚠️ 标签集合必须与上方 `welcomeMarkdownComponents` 一致（原因见那里的注释）。
 */
const assistantMarkdownComponents = {
  h1: ({ children }) => <h1 className="text-2xl font-bold text-slate-900 mb-4 pb-2 border-b border-slate-200/70">{children}</h1>,
  h2: ({ children }) => <h2 className="text-xl font-bold text-slate-900 mb-3 mt-5">{children}</h2>,
  h3: ({ children }) => <h3 className="text-lg font-bold text-slate-900 mb-2 mt-4">{children}</h3>,
  h4: ({ children }) => <h4 className="text-base font-bold text-slate-800 mb-2 mt-3">{children}</h4>,
  p: ({ children }) => <p className="text-slate-700 mb-3">{children}</p>,
  strong: ({ children }) => <strong className="font-bold text-slate-900">{children}</strong>,
  em: ({ children }) => <em className="italic text-slate-700">{children}</em>,
  hr: () => <hr className="my-4 border-slate-200/70" />,
  ul: ({ children }) => <ul className="list-disc pl-5 mb-3 text-slate-700">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal pl-5 mb-3 text-slate-700">{children}</ol>,
  // ⚠️ 行高只在 index.css 的 `.md-render` 上设一处（对齐官方 1.75）。
  // 这里**不要**加 `leading-*`：Tailwind 的 leading 类是直接设在元素上的，
  // 会盖掉从 `.md-render` 继承下来的行高 —— 曾经 p/li 都写了 `leading-relaxed`(1.625)，
  // 导致「改了 .md-render 的 line-height 却完全不生效」。
  li: ({ children }) => <li className="mb-1">{children}</li>,
  blockquote: ({ children }) => <blockquote className="border-l-4 border-blue-300 pl-4 py-1 my-3 italic text-slate-600 bg-slate-100/50 rounded-r-lg">{children}</blockquote>,
  a: ({ children, href }) => <a href={href} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline hover:text-blue-700">{children}</a>,
  img: ({ src, alt }) => <img src={src} alt={alt || ''} loading="lazy" decoding="async" className="max-w-full h-auto rounded-xl" />,
  table: ({ children }) => <div className="overflow-x-auto mb-4"><table className="w-full border-collapse text-sm">{children}</table></div>,
  thead: ({ children }) => <thead className="bg-slate-100/70">{children}</thead>,
  th: ({ children }) => <th className="border border-slate-200 px-3 py-2 text-left font-semibold text-slate-900">{children}</th>,
  td: ({ children }) => <td className="border border-slate-200 px-3 py-2 text-slate-700">{children}</td>,
  code: ({ className, children, ...props }) => <code className={className} {...props}>{children}</code>,
  // 代码块外观同样归 index.css 的 `.md-render pre` 管，理由见 `welcomeMarkdownComponents` 的注释
  pre: ({ children }) => <pre className="font-mono text-sm">{children}</pre>,
};

function AssistantBubble({ content, reasoning, agent, onCopy, onRegenerate, onAsset, usage }) {
  return (
    <div className="animate-msg flex gap-3 mb-5">
      <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${agent.iconColor} text-white shadow-soft`}>
        <Bot size={16} />
      </div>
      <div className="flex-1 min-w-0">
        {reasoning && <details className="mb-2 rounded-xl border border-violet-100 bg-violet-50/60 px-4 py-3 text-sm text-slate-600">
          <summary className="cursor-pointer font-medium text-violet-700">查看思考过程</summary>
          <div className="mt-2 whitespace-pre-wrap leading-relaxed">{reasoning}</div>
        </details>}
        <div className="md-render rounded-2xl px-5 py-4 text-[15px] bg-transparent border border-slate-200/40 text-slate-800">
          <Markdown remarkPlugins={[remarkGfm, remarkBreaks]} components={assistantMarkdownComponents}>{content}</Markdown>
        </div>
        <div className="flex items-center gap-1 mt-2 ml-1">
          <button onClick={onCopy} title="复制内容" className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition">
            <Copy size={16} />
          </button>
          <button onClick={onRegenerate} title="重新生成" className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition">
            <RefreshCw size={16} />
          </button>
          <button onClick={() => onAsset(content)} title="加入资产库" className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition">
            <PlusSquare size={16} />
          </button>
          {usage && (
            <span className="ml-1 inline-flex items-center gap-1.5 text-[11px] text-slate-400">
              <Zap size={12} className="text-amber-500" />
              <span>⚡️ {usage.totalTokens} token</span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function Bubble({ m, agent, onCopy, onRegenerate, onAsset }) {
  if (m.role === 'user') return <UserBubble content={m.content} images={m.images} files={m.files} />;
  return <AssistantBubble content={m.content} reasoning={m.reasoning} agent={agent} onCopy={onCopy} onRegenerate={onRegenerate} onAsset={onAsset} usage={m.usage} />;
}

function Thinking({ agent }) {
  return (
    <div className="animate-msg flex gap-3 mb-5">
      <div className={`w-9 h-9 rounded-full ${agent.iconColor} text-white flex items-center justify-center shadow-soft`}>
        <Bot size={16} />
      </div>
      <div className="bg-white border border-slate-100 shadow-soft rounded-2xl px-4 py-3.5 flex items-center gap-1.5">
        <span className="text-xs text-slate-500 mr-1">AI 正在思考</span>
        <span className="dot w-1.5 h-1.5 rounded-full bg-slate-400" style={{ animationDelay: '0s' }} />
        <span className="dot w-1.5 h-1.5 rounded-full bg-slate-400" style={{ animationDelay: '.2s' }} />
        <span className="dot w-1.5 h-1.5 rounded-full bg-slate-400" style={{ animationDelay: '.4s' }} />
      </div>
    </div>
  );
}

function Composer({ input, setInput, onSubmit, streaming, attachments, setAttachments }) {
  const fileRef = useRef(null);

  const handleFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const results = await Promise.all(files.map(async (f) => {
      const isImg = f.type.startsWith('image/');
      const uploadFile = isImg ? await compressImage(f, { maxWidth: 2048, maxHeight: 2048, quality: 0.82 }) : f;
      let url = await tryUploadToBlob(uploadFile);
      if (!url) {
        // 本地/未配置 Blob 时降级为 base64 内联，保证功能可用
        url = await new Promise((res) => {
          const r = new FileReader();
          r.onload = (e) => res(e.target.result);
          r.onerror = () => res('');
          r.readAsDataURL(uploadFile);
        });
      }
      if (!url) return null;
      return { name: uploadFile.name, url, kind: isImg ? 'image' : 'file', mimeType: uploadFile.type || '', size: uploadFile.size };
    }));
    const valid = results.filter(Boolean);
    if (valid.length) setAttachments((prev) => [...prev, ...valid]);
  };

  return (
    <div className="px-4 lg:px-6 py-4 bg-[#f0f4f9]/85 backdrop-blur-md border-t border-slate-200/60 shrink-0">
      <div className="max-w-5xl mx-auto">
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-2">
            {attachments.map((a, i) => (
              <div key={i} className="group relative">
                {a.kind === 'image' ? (
                  <img src={a.url} alt={a.name} className="h-14 w-14 object-cover rounded-lg border border-slate-200" />
                ) : (
                  <div className="h-14 max-w-[160px] px-3 flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-600 truncate" title={a.name}>
                    <Paperclip size={12} className="shrink-0" /> {a.name}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setAttachments((prev) => prev.filter((_, j) => j !== i))}
                  className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-slate-700 text-white text-xs leading-none flex items-center justify-center opacity-0 group-hover:opacity-100 transition"
                  title="移除"
                >×</button>
              </div>
            ))}
          </div>
        )}
        <div className="flex items-end gap-1.5 bg-white rounded-2xl border border-slate-200 shadow-soft px-3 py-2.5 focus-within:border-blue-400 focus-within:ring-4 focus-within:ring-blue-50 transition">
          <button type="button" onClick={() => fileRef.current?.click()} className="p-2 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition shrink-0" title="添加附件或图片">
            <Plus size={20} />
          </button>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept="image/*,.docx,.xlsx,.pptx,.pdf,.txt"
            className="hidden"
            onChange={(e) => { handleFiles(e.target.files); e.target.value = ''; }}
          />
          <AutoResizeTextarea
            value={input}
            onChange={setInput}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                onSubmit();
              }
            }}
            placeholder="描述你的需求，或直接点上面的示例…"
            className="flex-1 bg-transparent outline-none text-[15px] px-1 py-1.5 resize-none min-h-9 md:min-h-[88px] max-h-[220px] overflow-y-auto leading-6 placeholder:text-slate-400"
          />
          <button
            onClick={onSubmit}
            disabled={(!input.trim() && attachments.length === 0) || streaming}
            className="p-2.5 rounded-xl bg-gradient-to-br from-blue-600 to-blue-700 text-white shadow-soft disabled:opacity-40 disabled:cursor-not-allowed hover:shadow-pop hover:-translate-y-0.5 active:translate-y-0 transition shrink-0"
            title={streaming ? '生成中…' : '发送'}
          >
            {streaming ? <Square size={15} fill="white" /> : <Send size={15} />}
          </button>
        </div>
        <div className="flex items-center justify-between mt-2 px-1 text-[11px] text-slate-400">
          <span className="flex items-center gap-1">
            <Sparkles size={12} className="text-blue-400" /> AI 生成内容仅供参考，请自行核对
          </span>
          <span className="flex items-center gap-1 hidden sm:flex">
            按 <kbd className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 font-sans text-[10px]">Enter</kbd> 发送 ·{' '}
            <kbd className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 font-sans text-[10px]">Shift+Enter</kbd> 换行
          </span>
        </div>
      </div>
    </div>
  );
}

export default function Chat() {
  const { id } = useParams();
  const { user, points, setPoints, consume, addHistory, history, agents, addAsset, addTask, openRechargeModal, refreshAllConfig, loadHistoryList, loadHistoryDetail } = useStore();
  useEffect(() => { refreshAllConfig(); }, [refreshAllConfig]);
  const agent = useMemo(() => agents.find((a) => a.id === id) || null, [id, agents]);
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState([]);
  const [streaming, setStreaming] = useState(false);
  const [result, setResult] = useState('');
  const [showLogin, setShowLogin] = useState(false);
  const [activeHistoryId, setActiveHistoryId] = useState(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoadingId, setHistoryLoadingId] = useState(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [toast, setToast] = useState('');
  const [attachments, setAttachments] = useState([]);
  const scrollRef = useRef(null);
  const toastTimer = useRef(null);
  const startTimeRef = useRef(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, result, streaming]);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  // 2026-07-31：安全修复——未登录时 (`!user`) 必须返回空，绝不能放过别人的历史。
  // 原写法 `(!user || h.userId === user.id)` 等价于"未登录显示全部"，是隐私漏洞。
  // 历史列表现在只有轻量元数据（不含 messages），挂载时按当前智能体按需拉取。
  const agentIdForHistory = agent?.id || id;
  const agentHistory = user ? history.filter((h) => h.agentId === agentIdForHistory && h.userId === user.id) : [];

  useEffect(() => {
    if (!user || !agentIdForHistory) return undefined;
    let active = true;
    setHistoryLoading(true);
    loadHistoryList({ agentId: agentIdForHistory })
      .finally(() => { if (active) setHistoryLoading(false); });
    return () => { active = false; };
  }, [user?.id, agentIdForHistory, loadHistoryList]);

    const startNewChat = () => {
    setMessages([]);
    setResult('');
    setActiveHistoryId(null);
    setInput('');
  };

  const copyToClipboard = async (text) => {
    const ok = await copyText(text);
    showToast(ok ? '已复制到剪贴板' : '复制失败');
  };

  const regenerate = (assistantIndex) => {
    // 找到对应用户输入：向上追溯到最近一条 user 消息
    const prevMessages = messages.slice(0, assistantIndex);
    for (let i = prevMessages.length - 1; i >= 0; i--) {
      if (prevMessages[i].role === 'user') {
        // submit 使用显式快照，避免 setMessages 的异步更新仍被旧闭包读到，
        // 从而把旧 assistant / 后续消息重复写进新的 transcript。
        const baseMessages = prevMessages.slice(0, i);
        setMessages(baseMessages);
        submit(prevMessages[i].content, baseMessages);
        return;
      }
    }
  };

  const addToAsset = (content) => {
    if (!user) { setShowLogin(true); return; }
    const { text, images, videos, audios } = extractResultMedia({ text: content, kind: 'text' });
    const inferredType = classifyAsset({ text, images, videos, audios, sourceName: agent.name });
    const type = resolveAssetCategory(agent.assetCategory, inferredType);
    addAsset({
      sourceType: 'agent',
      sourceId: agent.id,
      sourceName: agent.name,
      type,
      name: `${agent.name} · ${ASSET_TYPE_NAMES[type]}`,
      content: text,
      images,
      videos,
      audios,
    });
    showToast(`已加入「${ASSET_TYPE_NAMES[type]}」资产库`);
  };

  const loadHistory = async (h) => {
    if (!h || historyLoadingId != null) return;
    setHistoryLoadingId(h.id);
    try {
      // 列表只有元数据，完整 transcript 在点击时按 id 拉取（同一记录命中内存缓存不再发请求）
      const full = await loadHistoryDetail(h.id);
      if (!full) { showToast('历史记录加载失败，请稍后重试'); return; }
      const storedMessages = (Array.isArray(full.messages) ? full.messages : [])
        .filter(m => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string')
        .map(m => ({
          role: m.role,
          content: m.content,
          ...(Array.isArray(m.images) && m.images.length ? { images: m.images } : {}),
          ...(Array.isArray(m.files) && m.files.length ? { files: m.files } : {}),
          ...(m.usage ? { usage: m.usage } : {}),
          ...(m.reasoning ? { reasoning: m.reasoning } : {}),
        }));
      // 新记录恢复完整多轮 transcript；旧记录没有 messages 时继续兼容原先的一问一答结构。
      setMessages(storedMessages.length ? storedMessages : [
        { role: 'user', content: full.userPrompt || full.title || '' },
        { role: 'assistant', content: full.content || '' },
      ]);
      setResult('');
      setActiveHistoryId(full.id ?? h.id);
      setHistoryOpen(false);
    } finally {
      setHistoryLoadingId(null);
    }
  };

  const showToast = (msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 2200);
  };

  const submit = async (override, conversationOverride = null) => {
    const text = (override ?? input).trim();
    const atts = attachments;
    if ((!text && atts.length === 0) || streaming) return;
    if (!user) { setShowLogin(true); return; }
    // 账号停用：仅剥夺 AI 消耗权限，查询功能不受影响；弹窗文案与服务端 403 完全一致。
    if (isUserDisabled(user)) { showUserDisabledAlert(); return; }
    // 套餐有效期拦截：已绑定套餐且已到期 → 完全阻断并弹充值窗（剩余算力保留，需续费才能继续）
    const plan = getUserPlanStatus(user);
    if (plan.expired) { openRechargeModal(plan.validTo); return; }

    // 用本次提交前的消息快照计算消耗，并在成功后把“旧 transcript + 本轮问答”
    // 整体写回同一条历史记录。重新生成时由调用方显式传入裁剪后的快照，
    // 不依赖 setMessages 后尚未提交的异步 state。
    const conversationSource = Array.isArray(conversationOverride) ? conversationOverride : messages;
    const conversationBefore = conversationSource
      .filter(m => m.role === 'user' || m.role === 'assistant')
      .map(m => ({
        role: m.role,
        content: String(m.content ?? ''),
        ...(Array.isArray(m.images) && m.images.length ? { images: m.images } : {}),
        ...(Array.isArray(m.files) && m.files.length ? { files: m.files } : {}),
        ...(m.usage ? { usage: m.usage } : {}),
      }));
    const attImages = atts.filter(a => a.kind === 'image');
    const attFiles = atts.filter(a => a.kind === 'file');
    // DeepSeek 平台以前只吃图片，收到文件附件直接在此拦截；现在文档由服务端解析成文本注入 prompt，
    // 所有平台一视同仁，所以放行 —— 但白名单要跟服务端 doc-extract.mjs 对齐，前端先挡一道给即时反馈。
    const badDoc = attFiles.find(a => !/\.(docx|xlsx|pptx|pdf|txt)$/i.test(String(a.name || '')));
    if (badDoc) {
      window.alert(`暂不支持「${badDoc.name}」这种格式，请上传 docx / xlsx / pptx / pdf / txt 文件。`);
      return;
    }
    if (attFiles.length > 3) {
      window.alert('每次最多上传 3 个文档。');
      return;
    }
    if (isNativePlatform(agent.platform) && attImages.length > 4) {
      window.alert('该智能体每次最多上传 4 张图片。');
      return;
    }
    const system = isNativePlatform(agent.platform)
      ? String(agent.instructions || '')
      : [agent.instructions, agent.opening].filter(Boolean).join('\n');
    const historyMsgs = conversationBefore.map(m => ({ role: m.role, content: m.content }));
    // 拆开 inputTokens，让前端能展示"系统提示词 X / 历史 Y / 用户 Z"的明细
    // —— 之前只是合计 504 token，主人误以为系统提示词没算进去（实际它占了 460+ token）
    const systemTokens = system ? estimateTokens(system) + BILLING.messageOverhead : 0;
    const historyTokens = historyMsgs.reduce((s, m) => s + (m.content ? estimateTokens(m.content) + BILLING.messageOverhead : 0), 0);
    const userTokens = estimateTokens(text) + BILLING.messageOverhead + (isNativePlatform(agent.platform) ? attImages.length * 384 : 0);
    let prePoints = 1;
    try {
      const pre = await fetchEstimate({ system, history: historyMsgs, message: text, answer: '', priceRate: agent.priceRate });
      prePoints = pre.points;
    } catch { /* 兜底 1 点 */ }
    if (points < prePoints) { alert('算力不足，请前往个人中心充值'); return; }

    // 智能体连接配置由前端从本地读取并随请求携带，经 EdgeOne 函数转发扣子。
    // 本地校验平台与项目/ Bot 标识是否填好。
    const missing = [];
    if (!agent.platform) missing.push('平台');
    if (agent.platform === 'coze-new' && !agent.projectId) missing.push('Project ID');
    if (agent.platform === 'coze-old' && !agent.botId) missing.push('Bot ID');
    if (isNativePlatform(agent.platform) && !agent.authProviderId) missing.push('授权凭证');
    if (missing.length) {
      setMessages((prev) => [...prev, { role: 'user', content: text }]);
      setMessages((prev) => [...prev, {
        role: 'assistant',
        content: '⚠️ 该智能体尚未配置扣子调用参数：请进入后台「项目管理 → 编辑」，选择平台并填写 ' + missing.join('、') + '，然后点「保存」。',
      }]);
      return;
    }

    // 组装附件引用：图片仍以 markdown 内联（Coze 平台沿用既有行为）；
    // 文件不再拼那条假链接 —— `/api/blob/serve?key=…` 模型根本访问不到，等于没传，
    // 现在改由服务端读回字节、抽成文本注入 prompt。
    const displayImages = attImages.map(a => a.url);
    const displayFiles = attFiles.map(a => ({ name: a.name, url: a.url }));
    let messageText = text;
    if (attImages.length && !isNativePlatform(agent.platform)) {
      const refs = attImages.map(a => `![图片](${a.url})`).join('\n');
      messageText = (text ? text + '\n' : '') + refs;
    }

    setInput('');
    setAttachments([]);
    // 流式阶段：先 push 用户消息 + assistant 占位（空 content），
    // 后端每推一个 onDelta 就把它累积到 acc，下方的打字机按固定节奏推 displayed,
    // 把 messages 数组最后一条 assistant 的 content 渲染为 acc.substring(0, displayed)。
    // 这样无论后端 SSE 是 chunk-by-chunk 流还是一次性到，主人看到的效果都一样：逐字出现。
    setMessages((prev) => [...prev, { role: 'user', content: text, images: displayImages, files: displayFiles }, { role: 'assistant', content: '' }]);
    setStreaming(true);
    setResult('');
    startTimeRef.current = Date.now();
    let acc = '';
    let reasoningAcc = '';
    let serverUsage = null;
    let displayed = 0;
    let typewriterRef = null;
    const TW_MS = 25;   // 打字机节奏：每 25ms 一拍
    const TW_STEP = 3;  // 每拍推进 3 字
    const tickTypewriter = () => {
      if (displayed >= acc.length) {
        // 已追上后端推送，停下；acc 再增长时会重新被启动
        if (typewriterRef) { clearInterval(typewriterRef); typewriterRef = null; }
        return;
      }
      // 自适应追赶：落后越多每拍推进越多（最多 12 字），既保留逐字打字感，
      // 又避免后端已结束、前端还在慢吞吞追字（之前固定 3 字/拍会让长回答再拖 2~3 秒）。
      const behind = acc.length - displayed;
      const step = Math.max(TW_STEP, Math.min(12, Math.ceil(behind / 8)));
      displayed = Math.min(displayed + step, acc.length);
      setMessages((prev) => {
        if (!prev.length) return prev;
        const next = prev.slice();
        next[next.length - 1] = { ...next[next.length - 1], content: acc.substring(0, displayed) };
        return next;
      });
      setResult(acc.substring(0, displayed)); // 兼容旧的 result bubble 渲染
    };
    const startTypewriter = () => {
      if (typewriterRef) return;
      typewriterRef = setInterval(tickTypewriter, TW_MS);
    };
    const sessionId = activeHistoryId || `session-${Date.now()}`;
    const controller = new AbortController();
    // 本次会话的稳定 ID（首轮 = 新建；追问 = 复用 activeHistoryId）。
    // 同时也是写入历史记录时的 id（addHistory({ id: sessionId })），保证历史项 id 与
    // 后端 KV 映射键完全一致 → 追问时按 sessionId 能命中已有 conversation_id，扣子续传上下文。
    const historyItemId = sessionId;
    try {
      await chatWithAgent({
        agentId: agent.id,
        message: messageText,
        // 图片与文档都带：图片沿用原有语义，文档（kind='file'）由服务端读回字节、抽成文本注入 prompt
        attachments: [...attImages, ...attFiles],
        sessionId,
        cfg: {
          platform: agent.platform,
          baseUrl: agent.baseUrl,
          apiKey: agent.apiKey,
          projectId: agent.projectId,
          botId: agent.botId,
          authType: agent.authType,
          userId: agent.userId,
        },
        onDelta: (delta) => {
          acc += delta;
          // 触发打字机（有节奏地推 displayed 追上 acc）
          startTypewriter();
        },
        onReasoning: (delta) => {
          reasoningAcc += delta;
          setMessages(prev => {
            if (!prev.length) return prev;
            const next = prev.slice();
            next[next.length - 1] = { ...next[next.length - 1], reasoning: reasoningAcc };
            return next;
          });
        },
        onUsage: (usage) => { serverUsage = usage; },
        signal: controller.signal,
      });
      // 流式完成：确保 displayed 追上 acc，停下打字机，把最后一条 message 标为完整 + usage
      if (typewriterRef) { clearInterval(typewriterRef); typewriterRef = null; }
      const est = serverUsage
        || await fetchEstimate({ system, history: historyMsgs, message: text, answer: acc, priceRate: agent.priceRate });
      // 兜底文案按平台区分：原生模型（DeepSeek / 中转站）走不到扣子那套配置，提「扣子配置」是误导。
      // 正常情况下服务端已在「上游返回 200 但正文全空」时抛出错误，这里只是最后一道保险。
      const finalContent = acc || (isNativePlatform(agent.platform)
        ? '(模型没有返回任何内容，本次不计费。请重试；若持续出现，请检查该智能体的模型与「AI 授权管理」里的授权凭证)'
        : '(智能体未返回内容，请检查该智能体的扣子配置是否正确，以及项目是否已在扣子后台发布为 API 服务)');
      displayed = finalContent.length;
      // 把 system / history / user 拆分写进 usage，底部展示用
      const usageWithBreakdown = { ...est, systemTokens, historyTokens, userTokens };
      setMessages((prev) => {
        if (!prev.length) return prev;
        const next = prev.slice();
        next[next.length - 1] = { ...next[next.length - 1], content: finalContent, reasoning: reasoningAcc || undefined, usage: usageWithBreakdown };
        return next;
      });
      if (!isNativePlatform(agent.platform)) consume(est.points, `使用智能体：${agent.name}`, {
        inputTokens: est.inputTokens,
        outputTokens: est.outputTokens,
        totalTokens: est.totalTokens,
        bufferedTokens: est.bufferedTokens,
        priceRate: agent.priceRate,
        bufferCoef: est.bufferCoef,
      });
      if (isNativePlatform(agent.platform) && Number.isFinite(Number(serverUsage?.balance))) {
        setPoints(Number(serverUsage.balance));
      }
      const duration = startTimeRef.current ? (Date.now() - startTimeRef.current) / 1000 : 0;
      // 一次会话只写一条历史：首轮创建，追问按相同 sessionId 原位更新。
      // 历史项保存完整 transcript，点击左侧记录时可恢复中间会话区的全部问答。
      const existingHistory = history.find(h => String(h.id) === String(historyItemId));
      const firstPrompt = conversationBefore.find(m => m.role === 'user' && m.content.trim())?.content
        || existingHistory?.userPrompt
        || text
        || '图片对话';
      const now = new Date().toISOString();
      const persistableConversation = conversationBefore.map((item) => {
        const images = Array.isArray(item.images) ? item.images.filter(url => typeof url === 'string' && !url.startsWith('data:')) : [];
        return { ...item, ...(images.length ? { images } : { images: undefined }) };
      });
      const persistableImages = displayImages.filter(url => typeof url === 'string' && !url.startsWith('data:'));
      const conversationMessages = [
        ...persistableConversation,
        { role: 'user', content: text, ...(persistableImages.length ? { images: persistableImages } : {}), ...(displayFiles.length ? { files: displayFiles } : {}) },
        { role: 'assistant', content: finalContent, reasoning: reasoningAcc || undefined, usage: est },
      ];
      const historyItem = {
        id: historyItemId,
        sessionId: historyItemId,
        agentId: agent.id,
        agentName: agent.name,
        title: existingHistory?.title || firstPrompt.slice(0, 20),
        userPrompt: existingHistory?.userPrompt || firstPrompt,
        content: finalContent,
        messages: conversationMessages,
        roundCount: conversationMessages.filter(m => m.role === 'user').length,
        cost: (Number(existingHistory?.cost) || 0) + est.points,
        tokens: (Number(existingHistory?.tokens) || 0) + est.totalTokens,
        createdAt: existingHistory?.createdAt || now,
        updatedAt: now,
      };
      addHistory(historyItem);
      setActiveHistoryId(historyItemId);
      addTask({
        sourceType: 'agent',
        sourceId: agent.id,
        sourceName: agent.name,
        name: agent.name,
        content: acc,
        inputs: { prompt: text, ...(persistableImages.length ? { images: persistableImages } : {}) },
        cost: est.points,
        tokens: est.totalTokens,
        duration,
        result: { text: acc, kind: 'text' },
      });
      showToast('已生成 · 可继续追问');
    } catch (e) {
      // 服务端权威闸门在前端档案还没刷新时也可能拦下：按码认出来，统一弹窗 + 统一气泡文案。
      if (isUserDisabledError(e)) {
        showUserDisabledAlert();
        setMessages((prev) => {
          if (!prev.length) return prev;
          const next = prev.slice();
          next[next.length - 1] = { ...next[next.length - 1], content: USER_DISABLED_MESSAGE, role: 'assistant' };
          return next;
        });
        setResult(USER_DISABLED_MESSAGE);
        return;
      }
      // 流式失败：替换占位 assistant 为错误提示，避免与占位重复
      const errContent = isNativePlatform(agent.platform)
        ? '❌ 调用原生模型失败：' + (e.message || e) + '\n请检查「AI 授权管理」里的授权凭证、该智能体的模型配置和上游账户状态。'
        : '❌ 调用扣子失败：' + (e.message || e) + '\n请确认智能体的扣子配置（Base URL / API Token / Project ID）正确，且该项目已在扣子后台发布为 API 服务。';
      setMessages((prev) => {
        if (!prev.length) return prev;
        const next = prev.slice();
        next[next.length - 1] = { ...next[next.length - 1], content: errContent, role: 'assistant' };
        return next;
      });
      setResult(errContent);
    } finally {
      if (typewriterRef) { clearInterval(typewriterRef); typewriterRef = null; }
      setStreaming(false);
      setResult('');
    }
  };

  if (!agent) return <div className="p-10 text-center text-slate-500">智能体不存在</div>;

  const clearBtn = (
    <button
      onClick={startNewChat}
      className="hidden md:flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition shrink-0"
    >
      清空对话
    </button>
  );

  return (
    <div className="inner-page-shell flex bg-[#f0f4f9] overflow-hidden">
      {/* Left: history (desktop) */}
      <aside className="hidden md:flex w-72 lg:w-80 bg-white/55 backdrop-blur border-r border-slate-200/50 flex-col shrink-0 rounded-t-2xl">
        <HistoryPanel
          label="新对话"
          items={agentHistory}
          activeId={activeHistoryId}
          onSelect={loadHistory}
          onNew={startNewChat}
          loading={historyLoading}
          loadingId={historyLoadingId}
          emptyHint="还没有对话记录，点击「新对话」开始第一次创作吧～"
        />
      </aside>

      {/* Center */}
      <div className="flex-1 flex flex-col min-w-0">
        <SubHeader
          entity={agent}
          type="agent"
          onToggleHistory={() => setHistoryOpen(true)}
          onToggleInfo={() => setInfoOpen(true)}
          right={clearBtn}
        />

        <div ref={scrollRef} className="flex-1 overflow-y-auto scrollbar-thin px-4 lg:px-6 py-6">
          <div className="max-w-5xl mx-auto">
            {messages.length === 0 && !streaming && (
              <Welcome agent={agent} onPick={(s) => submit(s)} />
            )}

            {messages.map((m, i) => (
              <Bubble
                key={i}
                m={m}
                agent={agent}
                onCopy={() => copyToClipboard(m.content)}
                onRegenerate={() => regenerate(i)}
                onAsset={addToAsset}
              />
            ))}

            {streaming && !result && <Thinking agent={agent} />}
            {streaming && result && (
              <Bubble
                m={{ role: 'assistant', content: result }}
                agent={agent}
                onCopy={() => copyToClipboard(result)}
                onRegenerate={() => regenerate(messages.length)}
                onAsset={addToAsset}
              />
            )}
          </div>
        </div>

        <Composer input={input} setInput={setInput} onSubmit={() => submit()} streaming={streaming} attachments={attachments} setAttachments={setAttachments} />
      </div>

      {/* Right: info card (desktop) */}
      <aside className="hidden xl:flex w-72 bg-white/55 backdrop-blur border-l border-slate-200/50 flex-col shrink-0 rounded-t-2xl">
        <InfoCard entity={agent} type="agent" />
      </aside>

      {/* Mobile drawers */}
      <Drawer open={historyOpen} onClose={() => setHistoryOpen(false)} side="left" title="对话历史">
        <HistoryPanel
          label="新对话"
          items={agentHistory}
          activeId={activeHistoryId}
          onSelect={loadHistory}
          onNew={startNewChat}
          loading={historyLoading}
          loadingId={historyLoadingId}
          emptyHint="还没有对话记录，点击「新对话」开始第一次创作吧～"
        />
      </Drawer>
      <Drawer open={infoOpen} onClose={() => setInfoOpen(false)} side="right" title="智能体名片">
        <InfoCard entity={agent} type="agent" />
      </Drawer>

      {toast && <Toast msg={toast} />}
      {showLogin && <RequireLoginModal onClose={() => setShowLogin(false)} />}
    </div>
  );
}
