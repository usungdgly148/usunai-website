import { Link, useNavigate, useLocation } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { useStore, formatPlanDate, getUserPlanStatus } from './store.jsx';
import { apiFetch } from './authFetch.js';
import { useState, useEffect, useRef, useMemo } from 'react';
import {
  Home, FileText, Video, BookOpen, Radio, Image, Clapperboard, MessageCircle, Search, Briefcase, ShoppingBag,
  Menu, X, User, LogOut, ChevronRight, Sparkles, LayoutGrid, History, Settings, HelpCircle, MessageSquare,
  Grid3X3, Bell, CreditCard, Ticket, Receipt, Flag, Star, Users, Mic, Calendar, ArrowLeft, Archive, Zap, Package,
  Target, Handshake, Crown, UserCircle, Lightbulb, Flame, Copy, Hammer, Boxes, DoorOpen, Layers, Square, Droplets, Sofa, PenTool, HardHat, FileCheck, BadgeCheck, CalendarDays, QrCode, AlertTriangle,
  CheckCircle2, RefreshCw, Loader2, Clock, ShieldCheck
} from 'lucide-react';
import QRCode from 'qrcode';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cardSurfaceCss, gradientCss, hasCustomGradient, isGlassCard, glassCardBgCss, resolveItemGlassCardOpacity } from './cardGradient.js';

const ICON_MAP = {
  Home, FileText, Video, BookOpen, Radio, Image, Clapperboard, MessageCircle, Search, Briefcase, ShoppingBag,
  LayoutGrid, History, Settings, HelpCircle, MessageSquare, Grid3X3, Bell, User, LogOut, Sparkles,
  CreditCard, Ticket, Receipt, Flag, Star, Users, Mic, Calendar,
  Target, Handshake, Crown, UserCircle, Lightbulb, Flame, Copy, Hammer, Boxes, DoorOpen, Layers, Square, Droplets, Sofa, PenTool, HardHat, FileCheck, BadgeCheck, CalendarDays,
};

export function Logo({ className = '', collapsed = false }) {
  const { logo, siteConfig } = useStore();
  return (
    <Link to="/" className={`flex items-center gap-3 font-bold text-2xl tracking-tight ${className}`}>
      <div className="w-10 h-10 flex items-center justify-center overflow-hidden">
        {logo ? (
          <img src={logo} alt="Logo" className="w-full h-full object-contain" />
        ) : (
          <Sparkles size={26} className="text-brand-600" />
        )}
      </div>
      {!collapsed && <span className="font-title text-slate-900">{siteConfig.name}</span>}
    </Link>
  );
}

export function Sidebar({ meshBackground = false } = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { sidebarOpen, setSidebarOpen, sortedCategories, agents, workflows, categoryGroups, refreshAllConfig } = useStore();
  const search = new URLSearchParams(location.search);
  const activeCategory = search.get('category') || 'all';

  const isHomeActive = location.pathname === '/' && activeCategory === 'all';

  // 动态菜单：首页 + 所有 showInSidebar 且已上架、且已归属分组的分类（按 sortOrder 排序）按 group 分组
  const sidebarCats = sortedCategories
    .filter(c => c.id !== 'all' && c.showInSidebar && c.published && c.group?.trim())
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));

  const groupsMap = new Map();
  sidebarCats.forEach(c => {
    const groupName = c.group.trim();
    if (!groupsMap.has(groupName)) groupsMap.set(groupName, []);
    groupsMap.get(groupName).push(c);
  });
  // group 顺序：优先按后台注册表 sortOrder，未知分组靠后
  const groupSortOrder = (name) => {
    const g = categoryGroups.find(x => x.name === name);
    return g ? (g.sortOrder || 0) : 9999;
  };
  const groupEntries = Array.from(groupsMap.entries()).map(([name, items]) => ({
    name,
    items,
    order: Math.min(...items.map(i => i.sortOrder || Infinity)),
  })).sort((a, b) => (groupSortOrder(a.name) - groupSortOrder(b.name)) || (a.order - b.order));

  const isActive = (cat) => activeCategory === cat;

  // 「AI全能设计」= 独立生图功能页（不是分类筛选）。它挂在「AI 创作」分组下作为第一项；
  // 若后台把该分组改名/删掉，则退回到首页下方显示，避免入口直接消失。
  const DESIGN_ENTRY_GROUP = 'AI 创作';
  const hasDesignEntryGroup = groupEntries.some((group) => group.name === DESIGN_ENTRY_GROUP);


  // 选中态 = 浅橙 tonal 胶囊（2026-11-18 主人要求降级：原实心橙 bg-brand-600 + 白字视觉过重，
  // 参照「算力充值」按钮的强度 —— bg-brand-50 浅橙底 + brand-700 深橙字）。
  // 🔴 **选中态不画描边**（2026-11-18 主人二次指定）：ring / border 一律不要，
  //    靠底色 + 字色 + 字重 600 表达选中；描边会让胶囊多出一圈框、显得比未选中项"重"。
  // ⚠️ hover 变色只能挂在「未选中」分支：若选中态同时带 hover:text-brand-700，
  //    悬停时文字会变回深橙压在浅橙底上，对比度骤降（伪类权重高于普通 text-*）。
  const homeItemClass = (active) =>
    `group flex items-center gap-4 px-5 py-3.5 rounded-full text-[15px] font-medium transition-all duration-200 ease-out hover:translate-x-1 active:scale-[0.98] motion-reduce:hover:translate-x-0 motion-reduce:active:scale-100 ${active ? 'bg-brand-50 text-brand-700 font-semibold' : 'text-slate-700 hover:bg-slate-200/50 hover:text-brand-700'}`;

  // 2026-12-30：分类胶囊状态样式迁到 index.css 的 .sidebar-capsule（Hover=轻盈玻璃浮层 / Active=高透玻璃条），
  // 那里统一承载背景、1px 高光边框、弥散投影、图标微光与 180ms ease-out 过渡；
  // 这里只保留布局、字号与状态语义类（is-active），不改尺寸/点击区域。
  // w-2/3：整体长度缩至容器约 2/3，只收右侧多余留白；左侧 px-5/图标/间距保持原样。
  const subItemClass = (active) =>
    `group sidebar-capsule w-2/3 flex items-center gap-3 px-5 py-2.5 rounded-full text-[14px] font-medium hover:translate-x-1 active:scale-[0.98] motion-reduce:hover:translate-x-0 motion-reduce:active:scale-100 ${active ? 'is-active font-semibold' : 'text-slate-600 hover:text-slate-800'}`;

  return (
    <>
      {/* 手机端遮罩 */}
      {sidebarOpen && (
        <div className="overlay-fade fixed inset-0 z-40 bg-black/30 md:hidden" onClick={() => setSidebarOpen(false)} />
      )}
      {/* 2026-12-30：整页只由 FrontLayout 根容器绘制一张 .mesh-bg（fixed 满屏背景图）。
          分类视图下侧栏透明，与右侧卡片区共用同一张背景，避免侧栏/内容区各自绘制导致色差或接缝；
          非分类视图仍保留原 #f0f4f9 底色。 */}
      <aside className={`fixed left-0 top-0 h-screen w-[280px] max-w-[85vw] ${meshBackground ? 'bg-transparent max-md:bg-[#f4f7fb]/95 max-md:backdrop-blur-xl' : 'bg-[#f0f4f9]'} flex flex-col z-50 transition-transform duration-300 md:w-1/4 md:max-w-[320px] md:min-w-[240px] md:translate-x-0 ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="h-20 flex items-center px-5 gap-3">
          {/* 桌面端装饰性汉堡 */}
          <button className="hidden md:flex w-10 h-10 rounded-full flex items-center justify-center text-slate-700 hover:bg-slate-200/50 transition">
            <Menu size={22} />
          </button>
          {/* 手机端关闭按钮 */}
          <button onClick={() => setSidebarOpen(false)} className="md:hidden w-10 h-10 rounded-full flex items-center justify-center text-slate-700 hover:bg-slate-200/50 transition">
            <X size={22} />
          </button>
          <Logo />
        </div>

        <nav className="flex-1 px-4 py-2 overflow-y-auto apple-scrollbar">
          {/* 首页：单独放在最上方 */}
          <Link to="/" onClick={() => { setSidebarOpen(false); if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'auto' }); }}>
            <div className={homeItemClass(isHomeActive)}>
              <Home size={22} strokeWidth={1.8} className="transition-transform duration-200 group-hover:scale-110 motion-reduce:group-hover:scale-100" />
              <span>首页</span>
            </div>
          </Link>

          {/* AI全能设计：独立功能页。正常情况下挂在「AI 创作」组内第一项；
              这里只在后台分组被改名/删掉时兜底显示，避免入口整个消失 */}
          {!hasDesignEntryGroup && (
            <Link to="/image-gen" onClick={() => { setSidebarOpen(false); if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'auto' }); }}>
              <div className={homeItemClass(location.pathname === '/image-gen')}>
                <Image size={22} strokeWidth={1.8} className="transition-transform duration-200 group-hover:scale-110 motion-reduce:group-hover:scale-100" />
                <span>AI全能设计</span>
              </div>
            </Link>
          )}

          {/* 分组 */}
          <div className="mt-2 space-y-0">
            {groupEntries.map((group, gIdx) => (
              <div key={group.name} className="pt-4 sidebar-stagger" style={{ animationDelay: `${gIdx * 70}ms` }}>
                {gIdx > 0 && <div className="border-t border-slate-300/60 mb-4 mx-1" />}
                <div className="px-5 mb-1.5 text-[13px] font-medium text-slate-600 tracking-wide">{group.name}</div>
                <div className="space-y-0.5">
                  {/* 「AI 创作」组的第一项固定是 AI全能设计（独立功能页，不是分类筛选） */}
                  {group.name === DESIGN_ENTRY_GROUP && (
                    <Link to="/image-gen" onClick={() => setSidebarOpen(false)}>
                      <div className={subItemClass(location.pathname === '/image-gen')}>
                        <Image size={18} strokeWidth={1.8} className="transition-transform duration-200 group-hover:scale-110 motion-reduce:group-hover:scale-100" />
                        <span>AI全能设计</span>
                      </div>
                    </Link>
                  )}
                  {group.items.map(item => {
                    const Icon = ICON_MAP[item.icon] || Home;
                    const cat = item.cat || item.id;
                    return (
                      <Link key={item.id} to={item.href || `/?category=${item.id}`} onClick={() => { setSidebarOpen(false); refreshAllConfig({ force: true }); }}>
                        <div className={subItemClass(isActive(cat))}>
                          <Icon size={18} strokeWidth={1.8} className="transition-transform duration-200 group-hover:scale-110 motion-reduce:group-hover:scale-100" />
                          <span>{item.name}</span>
                        </div>
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </nav>
      </aside>
    </>
  );
}

function UserMenuDropdown({ user, onClose, onLogout, onRecharge }) {
  const navigate = useNavigate();
  // 算力套餐有效期（与拦截/续费逻辑同口径，来自 store.getUserPlanStatus）
  const plan = getUserPlanStatus(user);
  // 小字文案：永久 / 已到期 / 有固定到期日 / 未绑定套餐
  let planHint = null;
  if (plan.permanent) {
    planHint = { text: '长期有效', tone: 'text-slate-400' };
  } else if (plan.expired && plan.validTo) {
    planHint = { text: `已到期 ${formatPlanDate(plan.validTo)} · 剩余算力已为您保留`, tone: 'text-amber-600' };
  } else if (plan.hasPlan && plan.validTo) {
    const remainDays = plan.remainingDays;
    planHint = { text: `有效期至 ${formatPlanDate(plan.validTo)}${Number.isFinite(remainDays) ? `（剩 ${remainDays} 天）` : ''}`, tone: 'text-slate-400' };
  }
  const menu = [
    { label: '个人中心', icon: User, to: '/profile' },
    { label: '我的资产', icon: Archive, to: '/assets' },
    { label: '订单记录', icon: Receipt, to: '/orders' },
    { label: '算力记录', icon: Zap, to: '/compute-records' },
  ];
  return (
    <div className="absolute right-0 top-full mt-2 w-[280px] bg-white rounded-2xl shadow-xl border border-slate-100 p-3 z-50 origin-top-right">
      <div className="flex items-center gap-3 p-3">
        <div className="w-12 h-12 rounded-full bg-orange-500 text-white flex items-center justify-center text-lg font-bold overflow-hidden shrink-0">
          {/* 头像兜底顺序统一为：用户设置的头像 → 微信头像 → 昵称首字（与小程序端同规则） */}
          {user.avatar || user.wechatAvatar ? <img src={user.avatar || user.wechatAvatar} alt="" className="w-full h-full object-cover" /> : user.name?.[0] || 'U'}
        </div>
        <div className="flex-1 min-w-0">
          <div className="font-bold text-slate-900 truncate">{user.name}</div>
        </div>
      </div>
      <div className="flex items-center justify-between p-3 mb-1 rounded-xl bg-gradient-to-r from-violet-50 to-indigo-50">
        <div className="flex flex-col gap-0.5 text-sm text-slate-700">
          <div className="flex items-center gap-2">
            <Zap size={16} className="text-violet-600" />
            <span>剩余算力: {user.points || 0}</span>
          </div>
          {planHint && (
            <span className={`pl-6 text-[11px] ${planHint.tone}`}>{planHint.text}</span>
          )}
        </div>
      </div>
      <div className="border-t border-slate-100 my-1"></div>
      {menu.map(item => (
        <button key={item.label} onClick={() => { navigate(item.to); onClose(); }} className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-slate-700 hover:bg-slate-50 transition">
          <item.icon size={18} className="text-slate-500" />
          <span className="flex-1 text-left">{item.label}</span>
          <ChevronRight size={16} className="text-slate-300" />
        </button>
      ))}
      <div className="border-t border-slate-100 my-1"></div>
      <button onClick={() => { onLogout(); onClose(); }} className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-rose-600 hover:bg-rose-50 transition">
        <LogOut size={18} />
        <span>退出登录</span>
      </button>
    </div>
  );
}

export function Header() {
  const { user, sidebarOpen, setSidebarOpen, logout, announcements, computePackages, customerService, rechargeInfo, openRechargeModal, refreshCurrentUser } = useStore();
  const [loginOpen, setLoginOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [expandedId, setExpandedId] = useState(null);
  const menuRef = useRef(null);
  const bellRef = useRef(null);
  const location = useLocation();
  const navigate = useNavigate();
  const isInternal = location.pathname.startsWith('/chat/') || location.pathname.startsWith('/workflow/');
  // 与 App.jsx FrontLayout 同一判据：首页分类视图（?category= 非 all）时右侧内容区是 .mesh-bg，
  // 顶栏改为同底色半透明，避免旧底色在 mesh 背景上压出一条色带。
  const meshCategory = location.pathname === '/' && (() => {
    const cat = new URLSearchParams(location.search).get('category') || '';
    return cat !== '' && cat !== 'all';
  })();

  // 公告未读红点：记录最近一次查看的最新发布时间，有新公告则显示红点
  const LAST_SEEN_KEY = 'clone_ann_last_seen';
  const [lastSeen, setLastSeen] = useState(() => { try { return localStorage.getItem(LAST_SEEN_KEY) || ''; } catch { return ''; } });
  const sortedAnn = useMemo(() => [...(announcements || [])].sort((a, b) => new Date(b.publishedAt || b.createdAt || 0) - new Date(a.publishedAt || a.createdAt || 0)), [announcements]);
  const newestIso = sortedAnn.length ? (sortedAnn[0].publishedAt || sortedAnn[0].createdAt || '') : '';
  const hasUnread = !!newestIso && newestIso > lastSeen;

  const openBell = () => {
    setBellOpen(true);
    if (newestIso) { setLastSeen(newestIso); try { localStorage.setItem(LAST_SEEN_KEY, newestIso); } catch { /* ignore */ } }
  };

  useEffect(() => {
    if (!menuOpen) return;
    const handle = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false); };
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [menuOpen]);

  useEffect(() => {
    if (!bellOpen) return;
    const handle = (e) => { if (bellRef.current && !bellRef.current.contains(e.target)) setBellOpen(false); };
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [bellOpen]);

  const handleBack = () => {
    if (window.history.length > 1) navigate(-1);
    else navigate('/');
  };

  return (
    <header className={`sticky top-0 z-30 h-16 ${meshCategory ? 'bg-transparent max-md:bg-[#f4f7fb]/90' : 'bg-[#f0f4f9]/80'} backdrop-blur-md border-b border-slate-200/60 flex items-center justify-between px-4 md:px-6 gap-3`}>
      <div className="flex items-center gap-3 md:gap-4 shrink-0">
        {!isInternal && (
          <button onClick={() => setSidebarOpen(true)} className="md:hidden w-9 h-9 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-700 shrink-0">
            <Menu size={20} />
          </button>
        )}
        {isInternal && (
          <button
            onClick={handleBack}
            className="group flex items-center gap-1.5 h-9 px-3 rounded-xl bg-white/60 hover:bg-white hover:shadow-soft border border-slate-200/70 hover:border-brand-200 text-slate-600 hover:text-brand-600 transition shrink-0"
            title="返回上一步"
            aria-label="返回"
          >
            <ArrowLeft size={18} className="transition-transform group-hover:-translate-x-0.5" />
            <span className="text-sm font-medium hidden sm:inline">返回</span>
          </button>
        )}
      </div>
      <div className="flex items-center gap-3 md:gap-4 ml-auto">
        <button onClick={() => setSearchOpen(true)} className="w-9 h-9 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-500 shrink-0">
          <Search size={18} />
        </button>
        <div className="hidden sm:block relative" ref={bellRef}>
          <button
            onClick={() => (bellOpen ? setBellOpen(false) : openBell())}
            title="公告通知"
            aria-label="公告通知"
            className="w-9 h-9 rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-500 relative shrink-0"
          >
            <Bell size={18} />
            {sortedAnn.length > 0 && (
              <span className={`absolute top-1.5 right-2 w-2 h-2 rounded-full ${hasUnread ? 'bg-red-500' : 'bg-slate-300'}`}></span>
            )}
          </button>
          {bellOpen && (
            <AnnouncementPanel
              announcements={sortedAnn}
              expandedId={expandedId}
              onToggle={(id) => setExpandedId((v) => (v === id ? null : id))}
              onClose={() => setBellOpen(false)}
            />
          )}
        </div>
        <button
          onClick={() => openRechargeModal()}
          title="算力充值"
          aria-label="算力充值"
          className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full border border-brand-200 bg-brand-50 text-brand-700 hover:bg-brand-100 hover:border-brand-300 text-sm font-medium shadow-none hover:shadow-sm transition-colors shrink-0"
        >
          <span className="text-base leading-none" aria-hidden="true">💎</span>
          <span>算力充值</span>
        </button>
        {user ? (
          <div className="relative shrink-0" ref={menuRef}>
            <button data-testid="user-avatar-menu" onClick={() => { if (refreshCurrentUser) refreshCurrentUser(); setMenuOpen(v => !v); }} className="w-9 h-9 rounded-full bg-orange-500 text-white flex items-center justify-center text-sm font-bold hover:bg-orange-600 overflow-hidden shrink-0">
              {/* 头像兜底顺序统一为：用户设置的头像 → 微信头像 → 昵称首字（与小程序端同规则） */}
              {user.avatar || user.wechatAvatar ? <img src={user.avatar || user.wechatAvatar} alt="" className="w-full h-full object-cover" /> : user.name?.slice(0, 1) || 'U'}
            </button>
            {menuOpen && (
              <UserMenuDropdown
                user={user}
                onClose={() => setMenuOpen(false)}
                onLogout={() => logout()}
              />
            )}
          </div>
        ) : (
          <button onClick={() => setLoginOpen(true)} className="inline-flex items-center h-9 px-4 rounded-full bg-brand-600 text-white hover:bg-brand-700 text-sm transition-colors shrink-0" aria-label="登录">
            登录
          </button>
        )}
      </div>
      {loginOpen && createPortal(<LoginModal onClose={() => setLoginOpen(false)} />, document.body)}
      {searchOpen && createPortal(<SearchModal onClose={() => setSearchOpen(false)} />, document.body)}
    </header>
  );
}

// 前台公告通知弹窗：右上角铃铛点开，列表显版本号/类型/标题/时间，可展开 Markdown 图文内容
const ANN_TYPE_META = {
  feature: { label: '新增功能', cls: 'bg-emerald-50 text-emerald-700' },
  optimize: { label: '功能优化', cls: 'bg-blue-50 text-blue-700' },
  fix: { label: '问题修复', cls: 'bg-amber-50 text-amber-700' },
  other: { label: '其他', cls: 'bg-slate-100 text-slate-600' },
};
const ANN_FMT = (iso) => {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  } catch { return iso; }
};
function AnnouncementPanel({ announcements, expandedId, onToggle, onClose }) {
  return (
    <div className="fixed top-[4.5rem] right-4 z-[60] w-[360px] max-w-[calc(100vw-2rem)]">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2 text-slate-900 font-semibold">
            <Bell size={16} className="text-brand-500" /> 公告通知
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600"><X size={16} /></button>
        </div>
        <div className="max-h-[60vh] overflow-y-auto">
          {announcements.length === 0 ? (
            <div className="px-4 py-10 text-center text-sm text-slate-400">暂无公告</div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {announcements.map((a) => {
                const meta = ANN_TYPE_META[a.type] || ANN_TYPE_META.other;
                const expanded = expandedId === a.id;
                return (
                  <li key={a.id} className="px-4 py-3">
                    <button
                      onClick={() => onToggle(a.id)}
                      className="w-full text-left flex items-start gap-2"
                    >
                      <span className={`mt-1 px-2 py-0.5 rounded text-xs font-medium shrink-0 ${meta.cls}`}>{meta.label}</span>
                      <span className="flex-1 min-w-0">
                        <span className="flex items-center gap-2">
                          <span className="font-mono text-xs text-slate-500">{a.version}</span>
                          <span className="text-sm text-slate-800 font-medium truncate">{a.title}</span>
                        </span>
                        <span className="block text-[11px] text-slate-400 mt-0.5">{ANN_FMT(a.publishedAt)}</span>
                      </span>
                      <ChevronRight size={15} className={`mt-1 text-slate-400 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`} />
                    </button>
                    {expanded && (
                      <div className="mt-2 pl-1">
                        {a.content && a.content.trim() ? (
                          <div className="md-render text-sm text-slate-700 bg-slate-50/60 rounded-lg px-3 py-2">
                            <Markdown remarkPlugins={[remarkGfm]}>{a.content}</Markdown>
                          </div>
                        ) : (
                          <p className="text-xs text-slate-400">（无详细内容）</p>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

// 前台「算力充值」弹窗：选套餐 → 生成微信支付二维码 → 微信扫码支付 → 算力自动到账。
//
// 支付通道 = 微信 Native 支付（扫码支付）：
//   · 服务端 POST /api/recharge/order 返回 code_url（weixin://wxpay/bizpayurl?pr=xxx）；
//   · 前端用 qrcode 库把 code_url 画成二维码，用户拿微信「扫一扫」付款；
//   · 到账由服务端兜底（支付通知 + 前端轮询 + 定时对账三重保险），前端只负责展示状态。
//
// 状态机：select（选套餐）→ paying（等支付）→ success（已到账）/ error（失败或超时，可重试）。
export function RechargeDialog({ packages, info, expiryDate, hideExpiry, onClose }) {
  const { user, points, refreshCurrentUser, refreshCurrentUserCompute } = useStore();
  // 只展示后台「已上架」的套餐，口径必须与小程序端一致：
  // `server/miniapp-api.mjs` 的 sanitizePublicContent 用 `published !== false`（缺省视为上架）+ 按 sortOrder 排序。
  // ⚠️ 这里不能只信 store 传来的数组：store 里的 computePackages 是**后台管理用的全量数据**（后台要能看到未上架的），
  //    所以面向用户的过滤必须落在展示层，否则「未上架」套餐会出现在会员的充值弹窗里（2026-11-01 线上问题）。
  const list = useMemo(() => (Array.isArray(packages) ? packages : [])
    .filter((pkg) => pkg && pkg.published !== false)
    .sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0)), [packages]);
  const payable = (pkg) => Number(pkg.points) > 0 && Number(pkg.price) > 0;

  const [selectedId, setSelectedId] = useState('');
  const [step, setStep] = useState('select'); // select | paying | success | error
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(''); // 选套餐阶段的行内提示（未绑手机号 / 限购等）
  const [errMsg, setErrMsg] = useState(''); // error 阶段的说明
  const [order, setOrder] = useState(null); // { orderId, points, amount, packageName, expiresAt }
  const [qrcodeUrl, setQrcodeUrl] = useState(''); // 待渲染的 code_url
  const [qrSrc, setQrSrc] = useState(''); // 渲染后的 dataURL
  const [paidOrder, setPaidOrder] = useState(null);
  const [remainMs, setRemainMs] = useState(0);

  const selected = list.find((pkg) => String(pkg.id) === String(selectedId)) || null;

  // 默认选中第一个可支付套餐，减少一次点击
  useEffect(() => {
    if (selectedId) return;
    const first = list.find(payable);
    if (first) setSelectedId(String(first.id));
  }, [list, selectedId]);

  // code_url → 二维码图片。qrcode 库输出 dataURL，离屏渲染，不依赖任何外链服务。
  useEffect(() => {
    let alive = true;
    if (!qrcodeUrl) { setQrSrc(''); return () => { alive = false; }; }
    QRCode.toDataURL(qrcodeUrl, {
      width: 640,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => { if (alive) setQrSrc(url); })
      .catch(() => {
        if (!alive) return;
        setErrMsg('二维码生成失败，请重新获取。');
        setStep('error');
      });
    return () => { alive = false; };
  }, [qrcodeUrl]);

  // 倒计时：二维码有效期由服务端下发（expiresAt），前端只做展示，不自己算过期。
  useEffect(() => {
    if (step !== 'paying' || !order || !order.expiresAt) return undefined;
    const end = Date.parse(order.expiresAt);
    if (!Number.isFinite(end)) return undefined;
    const tick = () => setRemainMs(Math.max(0, end - Date.now()));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [step, order]);

  // 到账确认：每 2.5s 查一次服务端订单状态（服务端会顺带向微信查单，不依赖通知是否送达）。
  useEffect(() => {
    if (step !== 'paying' || !order || !order.orderId) return undefined;
    let alive = true;
    let timer = null;
    const tick = async () => {
      try {
        const res = await apiFetch(`/api/recharge/status?orderId=${encodeURIComponent(order.orderId)}`);
        const data = await res.json().catch(() => null);
        if (!alive) return;
        if (data && data.ok && data.order) {
          if (data.order.status === 'paid') { finishPaid(data.order); return; }
          if (data.order.status === 'closed') {
            setErrMsg('二维码已过期，这笔订单已关闭。如需继续充值，请重新获取二维码。');
            setStep('error');
            return;
          }
        }
      } catch { /* 网络抖动：交给下一轮 */ }
      if (alive) timer = setTimeout(tick, 2500);
    };
    timer = setTimeout(tick, 1500);
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [step, order]);

  // 倒计时归零：先跟服务端确认一次（可能刚好付成功），确认没付才转 error 态。
  useEffect(() => {
    if (step !== 'paying' || !order || !order.expiresAt) return undefined;
    const end = Date.parse(order.expiresAt);
    if (!Number.isFinite(end) || Date.now() < end) return undefined;
    let alive = true;
    (async () => {
      try {
        const res = await apiFetch(`/api/recharge/status?orderId=${encodeURIComponent(order.orderId)}`);
        const data = await res.json().catch(() => null);
        if (!alive) return;
        if (data && data.ok && data.order && data.order.status === 'paid') { finishPaid(data.order); return; }
        setErrMsg('二维码已过期。若您已经完成支付，可点「我已支付，重新查询」；否则请重新获取二维码。');
        setStep('error');
      } catch {
        if (alive) {
          setErrMsg('二维码已过期，请重新获取。');
          setStep('error');
        }
      }
    })();
    return () => { alive = false; };
  }, [remainMs, step, order]);

  function finishPaid(paid) {
    setPaidOrder(paid);
    setStep('success');
    // 到账后立刻拉一次权威余额/套餐（弹窗里的「当前算力」与页面顶部的点数都读 store）
    try { refreshCurrentUser(); refreshCurrentUserCompute(); } catch { /* ignore */ }
  }

  const startPay = async () => {
    if (busy) return;
    if (!selected) { setNotice('请先选择一个套餐'); return; }
    setBusy(true);
    setNotice('');
    setErrMsg('');
    setQrSrc('');
    setQrcodeUrl('');
    try {
      const res = await apiFetch('/api/recharge/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packageId: selected.id }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok) {
        const code = String((data && data.code) || '');
        const msg = String((data && data.msg) || '暂时无法发起支付，请稍后重试');
        // 业务校验类错误（未绑手机号 / 试用已购 / 未登录 / 套餐变动）留在选套餐页提示 —— 原地重试没有意义。
        if (['PHONE_BIND_REQUIRED', 'TRIAL_ALREADY_PURCHASED', 'NOT_LOGGED_IN', 'PACKAGE_NOT_FOUND', 'INVALID_PACKAGE', 'ADMIN_NOT_ALLOWED'].includes(code)) {
          // 未登录：store 的登录弹窗只挂在 Header 内部（App 层没有渲染它），从这里调不到，
          // 所以只能给一条**能照着做**的指引，别让用户对着一句「请先登录」干瞪眼。
          setNotice(code === 'NOT_LOGGED_IN'
            ? '请先登录后再充值：点页面右上角「登录」，登录完成后重新打开本弹窗即可继续支付。'
            : msg);
          setStep('select');
        } else {
          setErrMsg(msg);
          setStep('error');
        }
        return;
      }
      const next = data.order || {};
      setOrder(next);
      setQrcodeUrl(String(data.codeUrl || ''));
      setPaidOrder(null);
      setRemainMs(Math.max(0, (Date.parse(next.expiresAt || '') || 0) - Date.now()));
      setStep('paying');
    } catch {
      setErrMsg('网络异常，未能发起支付，请稍后重试。');
      setStep('error');
    } finally {
      setBusy(false);
    }
  };

  // 支付可能已成功但通知延迟：给用户一个手动复查入口，避免「付了钱却显示没付」
  const recheck = async () => {
    if (busy || !order || !order.orderId) return;
    setBusy(true);
    try {
      const res = await apiFetch(`/api/recharge/status?orderId=${encodeURIComponent(order.orderId)}`);
      const data = await res.json().catch(() => null);
      if (data && data.ok && data.order && data.order.status === 'paid') { finishPaid(data.order); return; }
      setErrMsg(data && data.ok ? '这笔订单仍未支付成功，请重新获取二维码再试一次。' : String((data && data.msg) || '查询失败，请稍后重试。'));
    } catch {
      setErrMsg('网络异常，查询失败，请稍后重试。');
    } finally {
      setBusy(false);
    }
  };

  const backToSelect = () => {
    setStep('select');
    setErrMsg('');
    setNotice('');
    setOrder(null);
    setQrcodeUrl('');
    setQrSrc('');
  };

  // 套餐有效期文案：固定生效日显示具体到期日；购买日起算则显示购买后天数
  const pkgEndDate = (from, days) => {
    const base = new Date(from);
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
    return formatPlanDate(d);
  };
  const pkgValidityText = (pkg) => {
    const days = Number(pkg.validDays) || 0;
    if (days > 0 && pkg.validFrom) return `有效期至 ${pkgEndDate(pkg.validFrom, days)}`;
    if (days > 0) return `购买后 ${days} 天到期`;
    if (pkg.validFrom) return `长期有效（${pkg.validFrom} 起）`;
    return '长期有效';
  };
  const mmss = (ms) => {
    const total = Math.max(0, Math.floor(ms / 1000));
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  };
  const priceText = (v) => `¥${Number(v).toFixed(2).replace(/\.00$/, '')}`;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="p-6">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Zap size={20} className="text-violet-600" />
              <h2 className="font-title text-xl font-bold text-slate-900">算力充值</h2>
            </div>
            <button onClick={onClose} className="text-slate-400 hover:text-slate-600"><X size={20} /></button>
          </div>

          {/* 套餐已到期提示横幅：由收银台/到期拦截传入 expiryDate 触发；新访客入口(底部 CTA)由 hideExpiry 跳过 */}
          {expiryDate && !hideExpiry && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 mb-5">
              <div className="flex items-center gap-2 text-amber-800 font-semibold">
                <AlertTriangle size={18} /> 算力套餐已到期
              </div>
              <p className="text-sm text-amber-700 mt-1.5 leading-relaxed">
                您的算力套餐已于 <span className="font-semibold">{formatPlanDate(expiryDate)}</span> 到期。账户中剩余的算力仍会保留，重新购买套餐后即可继续使用智能体 / 工作流。
              </p>
            </div>
          )}

          {step === 'success' && paidOrder ? (
            // ===== 支付成功 =====
            <div className="py-6 text-center">
              <div className="w-16 h-16 rounded-full bg-emerald-50 flex items-center justify-center mx-auto">
                <CheckCircle2 size={34} className="text-emerald-600" />
              </div>
              <h3 className="text-lg font-bold text-slate-900 mt-4">支付成功</h3>
              <p className="text-sm text-slate-600 mt-1.5">
                <span className="font-semibold text-emerald-600">+{Number(paidOrder.points || 0).toLocaleString()} 点</span> 算力已到账
              </p>
              <div className="mt-5 mx-auto max-w-sm rounded-xl bg-slate-50 border border-slate-100 p-4 text-left text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">套餐</span>
                  <span className="text-slate-900 font-medium">{paidOrder.packageName || '算力充值'}</span>
                </div>
                <div className="flex items-center justify-between mt-2">
                  <span className="text-slate-500">支付金额</span>
                  <span className="text-slate-900 font-medium">{priceText(paidOrder.amount || 0)}</span>
                </div>
                <div className="flex items-center justify-between mt-2">
                  <span className="text-slate-500">订单号</span>
                  <span className="text-slate-500 font-mono text-xs truncate max-w-[60%]">{paidOrder.orderId}</span>
                </div>
              </div>
              <p className="text-xs text-slate-400 mt-4">可在「算力明细」中查看这笔充值记录</p>
              <button onClick={onClose} className="mt-5 w-full sm:w-auto px-8 py-2.5 rounded-xl bg-brand-600 text-white font-medium hover:bg-brand-700 transition-colors">
                完成
              </button>
            </div>
          ) : step === 'paying' && order ? (
            // ===== 等待扫码支付 =====
            <div>
              <div className="rounded-2xl border border-slate-200 p-5">
                <div className="flex flex-col sm:flex-row items-center gap-5">
                  <div className="w-44 h-44 shrink-0 rounded-xl border border-slate-100 bg-white p-2 flex items-center justify-center">
                    {qrSrc
                      ? <img src={qrSrc} alt="微信支付二维码" className="w-full h-full object-contain" />
                      : <Loader2 size={26} className="animate-spin text-slate-300" />}
                  </div>
                  <div className="min-w-0 flex-1 text-center sm:text-left">
                    <div className="text-sm font-semibold text-slate-900">请使用微信「扫一扫」完成支付</div>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">支付成功后页面会自动更新，算力立即到账，无需等待人工处理。</p>
                    <div className="mt-3 inline-flex flex-wrap items-center gap-2">
                      <span className="px-2 py-1 rounded-lg bg-brand-50 text-brand-600 text-xs font-medium">{order.packageName || '算力充值'}</span>
                      <span className="px-2 py-1 rounded-lg bg-slate-100 text-slate-600 text-xs">{Number(order.points || 0).toLocaleString()} 点</span>
                      <span className="px-2 py-1 rounded-lg bg-slate-100 text-slate-600 text-xs">应付 {priceText(order.amount || 0)}</span>
                    </div>
                    <div className="mt-3 flex items-center justify-center sm:justify-start gap-1.5 text-xs text-slate-500">
                      <Clock size={13} />
                      二维码有效期 <span className="font-mono text-slate-700">{mmss(remainMs)}</span>
                    </div>
                    <div className="mt-2 flex items-center justify-center sm:justify-start gap-1.5 text-xs text-amber-600">
                      <Loader2 size={13} className="animate-spin" /> 正在等待支付结果…
                    </div>
                  </div>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row items-center justify-between gap-2 mt-4">
                <button onClick={backToSelect} className="text-sm text-slate-500 hover:text-slate-700 transition-colors">
                  ← 返回选择套餐
                </button>
                <div className="flex items-center gap-2">
                  <button
                    onClick={recheck}
                    disabled={busy}
                    className="px-3 py-2 rounded-xl border border-slate-200 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50 transition-colors"
                  >
                    我已支付，查询到账
                  </button>
                  <button
                    onClick={startPay}
                    disabled={busy}
                    className="px-3 py-2 rounded-xl border border-slate-200 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50 transition-colors inline-flex items-center gap-1.5"
                  >
                    <RefreshCw size={14} className={busy ? 'animate-spin' : ''} /> 重新获取二维码
                  </button>
                </div>
              </div>
            </div>
          ) : step === 'error' ? (
            // ===== 失败 / 超时 =====
            <div className="py-6 text-center">
              <div className="w-16 h-16 rounded-full bg-amber-50 flex items-center justify-center mx-auto">
                <AlertTriangle size={32} className="text-amber-500" />
              </div>
              <h3 className="text-lg font-bold text-slate-900 mt-4">支付未完成</h3>
              <p className="text-sm text-slate-600 mt-1.5 leading-relaxed max-w-md mx-auto">{errMsg || '支付没有完成，请重新尝试。'}</p>
              <div className="flex flex-col sm:flex-row items-center justify-center gap-2 mt-5">
                <button
                  onClick={startPay}
                  disabled={busy}
                  className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-brand-600 text-white font-medium hover:bg-brand-700 disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-1.5"
                >
                  <RefreshCw size={15} className={busy ? 'animate-spin' : ''} /> 重新获取二维码
                </button>
                <button
                  onClick={recheck}
                  disabled={busy || !order || !order.orderId}
                  className="w-full sm:w-auto px-6 py-2.5 rounded-xl border border-slate-200 text-slate-700 font-medium hover:bg-slate-50 disabled:opacity-50 transition-colors"
                >
                  我已支付，重新查询
                </button>
              </div>
              <button onClick={backToSelect} className="mt-3 text-sm text-slate-500 hover:text-slate-700 transition-colors">
                返回选择套餐
              </button>
            </div>
          ) : (
            // ===== 选套餐 =====
            <div>
              <p className="text-sm text-slate-500 mb-5">选择套餐后使用微信扫码支付，支付成功后算力自动到账。</p>

              <h3 className="font-semibold text-slate-900 mb-3 text-sm">算力套餐</h3>
              {list.length === 0 ? (
                <div className="text-sm text-slate-400 py-8 text-center border border-dashed border-slate-200 rounded-xl">后台暂未设置算力套餐</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {list.map((pkg) => {
                    const active = String(pkg.id) === String(selectedId);
                    const usable = payable(pkg);
                    return (
                      <button
                        type="button"
                        key={pkg.id}
                        onClick={() => { if (usable) { setSelectedId(String(pkg.id)); setNotice(''); } }}
                        disabled={!usable}
                        aria-pressed={active}
                        className={`text-left rounded-xl border p-4 transition-colors ${
                          active
                            ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-500'
                            : 'border-slate-200 hover:border-brand-300 hover:bg-slate-50'
                        } ${usable ? '' : 'opacity-60 cursor-not-allowed'}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate flex items-center gap-1.5">
                              {pkg.name}
                              {active && <CheckCircle2 size={14} className="text-brand-600 shrink-0" />}
                            </div>
                            <div className="text-xs text-slate-500 mt-0.5">{Number(pkg.points || 0).toLocaleString()} 点</div>
                          </div>
                          <div className="text-brand-600 font-bold shrink-0">{priceText(pkg.price)}</div>
                        </div>
                        {/* 上架状态徽标已移除：列表只会有已上架套餐，再显示「已上架」是纯噪声 */}
                        <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
                          <span className="text-[11px] text-slate-400">{pkgValidityText(pkg)}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {notice && (
                <div className="mt-4 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2.5 text-xs text-amber-800 leading-relaxed">
                  {notice}
                </div>
              )}

              {/* 收银条：已选套餐 + 应付金额 + 主操作（与上方套餐卡片保持同一视觉层级） */}
              <div className="mt-5 rounded-xl border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs text-slate-500">
                    {user ? `当前算力余额 ${Number(points || 0).toLocaleString()} 点` : '登录后可查看当前算力余额'}
                  </div>
                  <div className="text-sm text-slate-900 mt-1 truncate">
                    {selected ? (
                      <>已选 <span className="font-semibold">{selected.name}</span> · {Number(selected.points || 0).toLocaleString()} 点</>
                    ) : '请选择套餐'}
                  </div>
                </div>
                <button
                  onClick={startPay}
                  disabled={busy || !selected || !payable(selected)}
                  className="shrink-0 px-5 py-2.5 rounded-xl bg-brand-600 text-white font-medium hover:bg-brand-700 disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-1.5"
                >
                  {busy ? <Loader2 size={15} className="animate-spin" /> : <QrCode size={15} />}
                  {selected ? `立即支付 ${priceText(selected.price)}` : '立即支付'}
                </button>
              </div>
              <div className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-400">
                <ShieldCheck size={13} /> 微信安全支付 · 支付成功后算力自动到账
              </div>

              {/* 充值须知：后台「充值提示信息」原文展示（不做任何改写） */}
              <div className="rounded-xl bg-slate-50 p-4 mt-5">
                <h3 className="font-semibold text-slate-900 mb-2 text-sm">充值须知</h3>
                {info && info.trim() ? (
                  <p className="text-sm text-slate-600 whitespace-pre-line leading-relaxed">{info}</p>
                ) : (
                  <ul className="text-xs text-slate-500 leading-relaxed space-y-1">
                    <li>· 支付成功后算力立即到账，可在「算力明细」查看记录。</li>
                    <li>· 套餐有效期自购买成功起算，到期后账户剩余算力仍会保留。</li>
                    <li>· 二维码有效期 15 分钟，超时未支付请重新获取。</li>
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// 微信官方内嵌二维码 SDK（模式二）。**必须用它**，不能自己用 qrcode 库去画 qrconnect 链接：
// 那条链接是「给 PC 浏览器看的授权页」，手机扫到后微信只会把它当普通链接打开、页面上再出现一个
// 二维码（套娃），流程永远走不到回调（实测 nginx 零 callback）。官方 SDK 会在 iframe 里带上
// login_type=jssdk，由微信自己渲染「可被扫一扫识别的登录码」，扫码即弹授权确认框。
const WXLOGIN_SDK_SRC = 'https://res.wx.qq.com/connect/zh_CN/htmledition/js/wxLogin.js';
let wxLoginSdkPromise = null;
function loadWxLoginSdk() {
  if (typeof window !== 'undefined' && window.WxLogin) return Promise.resolve(window.WxLogin);
  if (!wxLoginSdkPromise) {
    wxLoginSdkPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = WXLOGIN_SDK_SRC;
      script.onload = () => (window.WxLogin ? resolve(window.WxLogin) : reject(new Error('wxLogin.js 未挂载 WxLogin')));
      script.onerror = () => { wxLoginSdkPromise = null; reject(new Error('微信登录 SDK 加载失败')); };
      document.head.appendChild(script);
    });
  }
  return wxLoginSdkPromise;
}

// 真实模式：微信官方 SDK 内嵌二维码（iframe），前端轮询 check 接口拿一次性票据换 token
// 模拟模式：显示「模拟扫码」按钮直接走登录流程
export function WechatQrPanel({
  onSuccess,
  tip = '使用微信扫一扫，安全快捷登录',
  // 二维码下方那行提示（引导下一步操作）；绑定场景传「扫码后，请在手机上确认绑定」
  hintText = '扫码后，请在手机上确认登录',
  // 服务端确认成功后的文案；绑定场景传「绑定成功」
  successText = '登录成功，正在跳转...',
}) {
  const [mode, setMode] = useState(null); // 'real' | 'mock' | null（判定中）
  const [status, setStatus] = useState('loading'); // loading | ready | scanning | done | expired | error
  const [msg, setMsg] = useState('');
  const pollRef = useRef(null);
  const sdkOptsRef = useRef(null);
  // 容器 id 每次挂载都不同：SDK 内部用 getElementById 找容器并塞进 iframe
  const containerIdRef = useRef('wechat-qr-' + Math.random().toString(36).slice(2, 10));

  useEffect(() => {
    let alive = true;
    const init = async () => {
      try {
        const cfg = await (await fetch('/api/wechat/config')).json();
        if (!alive) return;
        if (cfg.mode === 'real') {
          setMode('real');
          const r = await (await fetch('/api/wechat/qrcode', { method: 'POST' })).json();
          if (!alive) return;
          if (r.mode === 'real' && r.state && r.appid && r.redirectUri) {
            const WxLogin = await loadWxLoginSdk();
            if (!alive) return;
            const opts = {
              // true = 用户确认后由 SDK 的 iframe 自己跳 redirect_uri（回调在 iframe 内完成），
              // 本页始终不跳转，继续轮询 /api/wechat/check 就能发现登录完成
              self_redirect: true,
              id: containerIdRef.current,
              appid: r.appid,
              scope: 'snsapi_login',
              redirect_uri: encodeURIComponent(r.redirectUri),
              state: r.state,
            };
            new WxLogin(opts);
            sdkOptsRef.current = opts; // SDK 会把 onCleanup 挂到这个对象上
            setStatus('ready');
            startPoll(r.state);
          } else {
            setMode('mock'); setStatus('ready');
          }
        } else {
          setMode('mock'); setStatus('ready');
        }
      } catch {
        if (!alive) return;
        setMode('mock'); setStatus('ready');
      }
    };
    init();
    return () => {
      alive = false;
      if (pollRef.current) clearInterval(pollRef.current);
      // SDK 自己挂的 postMessage 监听要摘掉，否则弹窗反复开关会越积越多
      const opts = sdkOptsRef.current;
      if (opts && typeof opts.onCleanup === 'function') opts.onCleanup();
    };
    // eslint-disable-next-line
  }, []);

  const startPoll = (state) => {
    pollRef.current = setInterval(async () => {
      try {
        const r = await (await fetch('/api/wechat/check?state=' + state)).json();
        // done 时后端会带上一次性票据；openid 等字段只用于本地展示兜底，不再作为登录凭证。
        if (r.status === 'done' && r.ticket) {
          clearInterval(pollRef.current);
          setStatus('done');
          onSuccess && onSuccess({ ...(r.user || {}), ticket: r.ticket });
        } else if (r.status === 'expired') {
          clearInterval(pollRef.current);
          setStatus('expired');
        } else if (r.status === 'pending') {
          setStatus('scanning');
        }
      } catch { /* ignore */ }
    }, 2000);
  };

  const handleMockScan = async () => {
    setStatus('scanning');
    try {
      const r = await (await fetch('/api/wechat/mock-scan', { method: 'POST' })).json();
      if (r.ticket) { setStatus('done'); onSuccess && onSuccess({ ...(r.user || {}), ticket: r.ticket }); }
    } catch {
      setStatus('error'); setMsg('模拟扫码失败，请重试');
    }
  };

  return (
    <div className="flex flex-col items-center justify-center py-2">
      {mode !== 'mock' && (
        <>
          {/* 官方 SDK 会清空这个容器并塞进一个 300x400 的 iframe，所以「加载中」必须放在容器外面 */}
          <div id={containerIdRef.current} className="flex justify-center" />
          {status === 'loading' && <p className="text-sm text-slate-400 mt-2">正在加载微信二维码...</p>}
        </>
      )}
      {mode === 'mock' && (
        <>
          <div className="w-48 h-48 rounded-xl border border-slate-200 bg-white flex items-center justify-center overflow-hidden">
            <div className="text-center px-4">
              <div className="w-20 h-20 mx-auto mb-2 rounded-lg bg-green-500/10 flex items-center justify-center text-green-600">
                <QrCode size={40} />
              </div>
              <span className="text-xs text-slate-400">演示模式二维码</span>
            </div>
          </div>
          <p className="text-sm text-slate-500 mt-4 text-center">{tip}</p>
        </>
      )}
      {mode === 'mock' && (
        <button onClick={handleMockScan} disabled={status === 'scanning' || status === 'done'} className="mt-3 px-4 py-2 rounded-lg bg-green-600 text-white text-sm font-medium hover:bg-green-700 disabled:opacity-50 transition">
          {status === 'scanning' ? '扫码中...' : '模拟扫码'}
        </button>
      )}
      {/* 这行的作用是「告诉用户下一步做什么」，不是「报告已经扫了」。
          ⚠️ 别写回「已扫描，请在手机上确认登录」：status 只是服务端的 pending（二维码一出来就是这个
          状态），还没扫就会显示「已扫描」，真机测试时确实造成了误解。判定阶段永远以服务端 check 为准。 */}
      {mode === 'real' && (status === 'ready' || status === 'scanning') && <p className="text-xs text-green-600 mt-2">{hintText}</p>}
      {status === 'done' && <p className="text-xs text-green-600 mt-2">{successText}</p>}
      {status === 'expired' && (
        <button onClick={() => window.location.reload()} className="mt-3 px-4 py-2 rounded-lg bg-slate-200 text-slate-700 text-sm">二维码已过期，刷新重试</button>
      )}
      {status === 'error' && <p className="text-xs text-red-500 mt-2">{msg}</p>}
    </div>
  );
}

// 生成 4 位「字母 + 数字」随机校验码（人机校验，前端展示给用户）
export const genCaptcha = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 4; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
};

function LoginModal({ onClose }) {
  const { login, register, loginWithEmail, loginWithWechat, forgotPasswordVerify, forgotPasswordReset } = useStore();
  const [mode, setMode] = useState('wechat');

  // 手机号模式
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [showCode, setShowCode] = useState('');

  // 邮箱模式
  const [emailMode, setEmailMode] = useState('login'); // login | register
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  // 邮箱人机校验码（4 位字母 + 数字）
  const [captcha, setCaptcha] = useState(() => genCaptcha());
  const [captchaInput, setCaptchaInput] = useState('');
  useEffect(() => {
    if (mode === 'email') { setCaptcha(genCaptcha()); setCaptchaInput(''); }
  }, [mode]);

  // 忘记密码
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotMaskedPhone, setForgotMaskedPhone] = useState('');
  const [forgotCode, setForgotCode] = useState('');
  const [forgotNewPwd, setForgotNewPwd] = useState('');
  const [forgotStep, setForgotStep] = useState(1); // 1=输入邮箱, 2=输入验证码+新密码
  const [forgotMsg, setForgotMsg] = useState('');
  const [forgotSending, setForgotSending] = useState(false);

  const handlePhoneSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!/^1[3-9]\d{9}$/.test(phone.trim())) { setError('请输入有效的手机号'); return; }
    if (!code.trim()) { setError('请先获取并输入验证码'); return; }
    try {
      const r = await (await fetch('/api/auth/phone-verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: phone.trim(), code: code.trim() }),
      })).json();
      if (!r.ok) { setError(r.msg || '验证失败，请重试'); return; }
      login(r.user, r.token || ''); // 手机号验证码登录：服务端已签发会话 token
      onClose();
    } catch {
      setError('网络异常，请稍后重试');
    }
  };

  const handleEmailSubmit = async (e) => {
    e.preventDefault();
    setError('');
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRe.test(email.trim())) { setError('请输入有效的邮箱地址'); return; }
    if (password.length < 6) { setError('密码至少 6 位'); return; }
    if (captchaInput.trim().toLowerCase() !== captcha.toLowerCase()) {
      setError('校验码错误，请重新输入正确的校验码');
      setCaptcha(genCaptcha());
      setCaptchaInput('');
      return;
    }
    if (emailMode === 'register') {
      if (password !== confirm) { setError('两次输入的密码不一致'); return; }
      const res = await register(email.trim(), password);
      if (!res || !res.ok) { setError((res && res.msg) || '注册失败，请重试'); return; }
    } else {
      const ok = await loginWithEmail(email.trim(), password);
      if (!ok) { setError('邮箱或密码错误'); return; }
    }
    onClose();
  };

  const sendCode = async () => {
    setError('');
    if (!/^1[3-9]\d{9}$/.test(phone.trim())) { setError('请输入有效的手机号'); return; }
    try {
      const r = await (await fetch('/api/auth/phone-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: phone.trim() }),
      })).json();
      if (!r.ok) { setError(r.msg || '获取验证码失败'); return; }
      setSent(true);
      setShowCode(r.devCode || ''); // 演示环境直接展示验证码；真实环境 devCode 为空，提示查收短信
    } catch {
      setError('网络异常，请稍后重试');
    }
  };

  const tabCls = (active) => `flex-1 py-2 text-sm font-medium rounded-md transition ${active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`;

  return (<>
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md max-h-[90vh] overflow-hidden flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="p-8 overflow-y-auto">
          <div className="flex justify-between items-start mb-6">
            <div>
              <h2 className="font-title text-2xl font-bold text-slate-900">欢迎来到友尚Ai+</h2>
              <p className="text-sm text-slate-500 mt-1">登录后即可使用全部智能体</p>
            </div>
            <button onClick={onClose} className="text-slate-400 hover:text-slate-600"><X size={20} /></button>
          </div>

          <div className="flex bg-slate-100 rounded-lg p-1 mb-6">
            <button onClick={() => setMode('wechat')} className={tabCls(mode === 'wechat')}>微信</button>
            <button onClick={() => setMode('phone')} className={tabCls(mode === 'phone')}>手机号</button>
            <button onClick={() => setMode('email')} className={tabCls(mode === 'email')}>邮箱</button>
          </div>

          {mode === 'phone' && (
            <form onSubmit={handlePhoneSubmit} className="space-y-4">
              {error && (
                <div className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">{error}</div>
              )}
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">手机号</label>
                <input type="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="请输入手机号" className="w-full px-4 py-2.5 rounded-lg border border-slate-200 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition" required />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">验证码</label>
                <div className="flex gap-3">
                  <input value={code} onChange={e => setCode(e.target.value)} placeholder="请输入验证码" className="flex-1 px-4 py-2.5 rounded-lg border border-slate-200 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition" required />
                  <button type="button" onClick={sendCode} className="px-4 py-2.5 rounded-lg border border-slate-200 text-sm font-medium text-slate-600 hover:bg-slate-50 whitespace-nowrap">{sent ? '重新发送' : '获取验证码'}</button>
                </div>
                {sent && (
                  <div className="mt-2 flex items-center gap-2 text-xs text-slate-500">
                    {showCode ? (
                      <>
                        <span className="px-2 py-1 bg-slate-100 rounded font-mono">{showCode}</span>
                        <span>（模拟验证码，真实环境将发送短信）</span>
                      </>
                    ) : (
                      <span className="text-emerald-600">验证码已发送，请查收手机短信</span>
                    )}
                  </div>
                )}
              </div>
              <button type="submit" className="w-full py-3 rounded-lg bg-brand-600 text-white font-medium hover:bg-brand-700 transition">登录 / 注册</button>
            </form>
          )}
          {mode === 'email' && (
            <form onSubmit={handleEmailSubmit} className="space-y-4">
              {error && (
                <div className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">{error}</div>
              )}
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">邮箱</label>
                <input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="请输入邮箱" className="w-full px-4 py-2.5 rounded-lg border border-slate-200 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition" required />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">密码</label>
                <input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="请输入密码（至少 6 位）" className="w-full px-4 py-2.5 rounded-lg border border-slate-200 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition" required />
              </div>
              {emailMode === 'register' && (
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">确认密码</label>
                  <input type="password" value={confirm} onChange={e => setConfirm(e.target.value)} placeholder="请再次输入密码" className="w-full px-4 py-2.5 rounded-lg border border-slate-200 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition" required />
                </div>
              )}
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">人机校验</label>
                <div className="flex items-center gap-2">
                  <span className="px-3 py-2 bg-slate-100 rounded-md font-mono tracking-[0.3em] text-lg select-none text-slate-700">{captcha}</span>
                  <button type="button" onClick={() => { setCaptcha(genCaptcha()); setCaptchaInput(''); }} className="text-xs text-brand-600 hover:underline whitespace-nowrap">换一张</button>
                  <input value={captchaInput} onChange={e => setCaptchaInput(e.target.value)} placeholder="输入上方校验码" maxLength={4} className="flex-1 px-4 py-2.5 rounded-lg border border-slate-200 focus:border-brand-500 focus:ring-2 focus:ring-brand-100 outline-none transition" />
                </div>
                <p className="text-xs text-slate-400 mt-1">请输入上方 4 位校验码（含字母和数字，不区分大小写）</p>
              </div>
              <button type="submit" className="w-full py-3 rounded-lg bg-brand-600 text-white font-medium hover:bg-brand-700 transition">
                {emailMode === 'login' ? '登录' : '注册'}
              </button>
              {emailMode === 'login' && (
                <div className="text-right">
                  <button type="button" onClick={() => { setForgotEmail(''); setForgotMaskedPhone(''); setForgotCode(''); setForgotNewPwd(''); setForgotStep(1); setForgotMsg(''); setForgotOpen(true); }} className="text-xs text-brand-600 hover:underline">忘记密码？</button>
                </div>
              )}
              <div className="text-center">
                {emailMode === 'login' ? (
                  <button type="button" onClick={() => { setEmailMode('register'); setError(''); }} className="text-xs text-brand-600 hover:underline">还没有账号？去注册</button>
                ) : (
                  <button type="button" onClick={() => { setEmailMode('login'); setError(''); }} className="text-xs text-brand-600 hover:underline">已有账号？去登录</button>
                )}
              </div>
            </form>
          )}
          {mode === 'wechat' && (
            <div className="py-2">
              {error && <div className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2 mb-3">{error}</div>}
              {/* 扫码成功后只把服务端一次性票据交给 loginWithWechat；失败留在本页显示原因 */}
              <WechatQrPanel
                onSuccess={async (payload) => {
                  const ok = await loginWithWechat(payload);
                  if (!ok) { setError('微信登录失败，请重试'); return; }
                  onClose();
                }}
              />
            </div>
          )}
          <p className="text-xs text-slate-400 text-center mt-4">登录即表示同意用户协议与隐私政策</p>
        </div>
      </div>
    </div>

    {/* 忘记密码弹窗（z-110 需 > login modal 的 z-100，避免被遮住） */}
    {forgotOpen && (
      <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-black/30">
        <div className="bg-white rounded-2xl shadow-xl max-w-sm w-full p-6 relative" onClick={e => e.stopPropagation()}>
          <button onClick={() => setForgotOpen(false)} className="absolute top-4 right-4 text-slate-400 hover:text-slate-600 text-xl">&times;</button>
          <h3 className="text-lg font-semibold text-slate-900 mb-4">忘记密码</h3>

          {forgotStep === 1 ? (
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">注册邮箱</label>
                <input type="email" value={forgotEmail} onChange={e => setForgotEmail(e.target.value)} placeholder="输入注册时使用的邮箱"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
              </div>
              {forgotMsg && <div className={`p-3 rounded-lg text-sm ${forgotMsg.includes('已发送') ? 'bg-blue-50 text-blue-700' : 'bg-rose-50 text-rose-700'}`}>{forgotMsg}</div>}
              <button onClick={async () => {
                setForgotSending(true); setForgotMsg('');
                try {
                  const r = await apiFetch('/api/auth/forgot-password/email', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: forgotEmail }),
                  });
                  const j = await r.json();
                  setForgotMsg(j?.msg || '发送失败');
                } catch { setForgotMsg('网络异常'); }
                setForgotSending(false);
              }} disabled={forgotSending || !forgotEmail}
                className="w-full py-2.5 rounded-lg bg-brand-600 text-white text-sm font-medium hover:bg-brand-700 disabled:opacity-50 transition">
                {forgotSending ? '发送中...' : '发送重置邮件（推荐）'}
              </button>

              <div className="relative my-2">
                <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-slate-200"></div></div>
                <div className="relative flex justify-center"><span className="bg-white px-3 text-xs text-slate-400">或</span></div>
              </div>

              <button onClick={async () => {
                setForgotSending(true); setForgotMsg('');
                const r = await forgotPasswordVerify(forgotEmail);
                if (r.ok) { setForgotMaskedPhone(r.phone); setForgotStep(2); setForgotMsg(`验证码已发送到 ${r.phone}`); }
                else setForgotMsg(r.msg || '验证失败');
                setForgotSending(false);
              }}               disabled={forgotSending || !forgotEmail}
                className="w-full py-2.5 rounded-lg border border-brand-600 text-brand-600 text-sm font-medium hover:bg-brand-50 disabled:opacity-50 transition">
                {forgotSending ? '发送中...' : '发送短信验证码'}
              </button>

              <p className="text-xs text-slate-400">系统将向该邮箱绑定的手机号发送验证码。如未绑定手机号，请联系管理员重置。</p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="p-3 rounded-lg bg-blue-50 text-blue-700 text-sm">{forgotMsg}</div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">短信验证码</label>
                <input type="text" value={forgotCode} onChange={e => setForgotCode(e.target.value)} placeholder="6 位验证码" maxLength={6}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">新密码（至少 6 位）</label>
                <input type="password" value={forgotNewPwd} onChange={e => setForgotNewPwd(e.target.value)} placeholder="设置新密码"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
              </div>
              {forgotMsg && !forgotMsg.includes('已发送') && <div className="p-3 rounded-lg text-sm bg-rose-50 text-rose-700">{forgotMsg}</div>}
              <button onClick={async () => {
                const r = await forgotPasswordReset(forgotEmail, forgotCode, forgotNewPwd);
                if (r.ok) { setForgotMsg('密码重置成功！请返回登录'); }
                else setForgotMsg(r.msg || '重置失败');
              }} disabled={!forgotCode || !forgotNewPwd}
                className="w-full py-2.5 rounded-lg bg-brand-600 text-white text-sm font-medium hover:bg-brand-700 disabled:opacity-50 transition">
                重置密码
              </button>
              {forgotMsg === '密码重置成功！请返回登录' && (
                <button onClick={() => setForgotOpen(false)} className="w-full py-2 rounded-lg bg-emerald-600 text-white text-sm font-medium hover:bg-emerald-700 transition">返回登录</button>
              )}
              <button type="button" onClick={() => { setForgotStep(1); setForgotMsg(''); }} className="text-xs text-brand-600 hover:underline">&larr; 重新输入邮箱</button>
            </div>
          )}
        </div>
      </div>
    )}
  </>);
}

// ⚠️ VipModal（"开通会员"弹框）已删除——主人取消"体验卡"卡类与对应机制。
//   之前的代码包含月付/年付/终身会员三种套餐、写入 membership 字段、生成 type='member' 订单。
//   算力仅通过"用户主动购买套餐 / 管理员后台调整"获得，会员体系不再存在。

function SearchModal({ onClose }) {
  const { agents, workflows } = useStore();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const inputRef = useRef(null);

  const allItems = [
    ...agents.filter(a => a.published).map(a => ({ ...a, kind: 'agent' })),
    ...workflows.filter(w => w.published).map(w => ({ ...w, kind: 'workflow' })),
  ];

  const results = query.trim()
    ? allItems.filter(item =>
        item.name.toLowerCase().includes(query.toLowerCase()) ||
        item.desc.toLowerCase().includes(query.toLowerCase())
      ).slice(0, 8)
    : [];

  const handleSelect = (item) => {
    const path = item.kind === 'agent' ? `/chat/${item.id}` : `/workflow/${item.id}`;
    navigate(path);
    onClose();
  };

  useEffect(() => {
    const handleEsc = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[100] flex items-start justify-center bg-black/40 backdrop-blur-sm p-4 pt-24" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="p-4 border-b border-slate-100 flex items-center gap-3">
          <Search size={20} className="text-slate-400" />
          <input
            autoFocus
            ref={inputRef}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="搜索智能体、工作流..."
            className="flex-1 text-base outline-none text-slate-900 placeholder:text-slate-400"
          />
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600"><X size={20} /></button>
        </div>
        <div className="max-h-[60vh] overflow-y-auto">
          {results.length > 0 ? (
            <div className="p-2">
              {results.map(item => {
                const Icon = ICON_MAP[item.icon] || Grid3X3;
                return (
                  <button
                    key={item.id}
                    onClick={() => handleSelect(item)}
                    className="w-full flex items-center gap-4 p-3 rounded-xl hover:bg-slate-50 transition text-left"
                  >
                    <div className={`w-12 h-12 rounded-full ${item.iconColor} text-white flex items-center justify-center shrink-0`}>
                      <Icon size={20} strokeWidth={1.8} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="font-semibold text-slate-900 truncate">{item.name}</span>
                        <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${item.kind === 'agent' ? 'bg-brand-50 text-brand-600' : 'bg-orange-50 text-orange-600'}`}>
                          {item.kind === 'agent' ? '智能体' : '工作流'}
                        </span>
                      </div>
                      <p className="text-sm text-slate-500 line-clamp-1">{item.desc}</p>
                    </div>
                    <div className="hidden sm:flex flex-col items-end text-xs text-slate-400 gap-1">
                      <div className="flex items-center gap-1"><Users size={11} /> {formatCount(item.uses)}</div>
                      <div className="flex items-center gap-1 text-amber-500"><Star size={11} fill="currentColor" /> {item.rating}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : query.trim() ? (
            <div className="p-10 text-center text-slate-400">
              <div className="text-4xl mb-3">🔍</div>
              <p>未找到与「{query}」相关的智能体或工作流</p>
            </div>
          ) : (
            <div className="p-10 text-center text-slate-400">
              <div className="text-4xl mb-3">🤖</div>
              <p>输入关键词搜索智能体或工作流</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function Footer() {
  return (
    <footer className="bg-white border-t border-slate-200">
      <div className="max-w-7xl mx-auto px-6 py-12">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
          <div className="md:col-span-1">
            <Logo />
            <p className="mt-4 text-sm text-slate-500">让每一家实体企业都能用得起、用得好 AI 获客工具。</p>
            <div className="mt-4 flex items-center gap-3">
              <div className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500 text-xs hover:bg-slate-200 cursor-pointer">抖</div>
              <div className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500 text-xs hover:bg-slate-200 cursor-pointer">视</div>
              <div className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500 text-xs hover:bg-slate-200 cursor-pointer">书</div>
              <div className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500 text-xs hover:bg-slate-200 cursor-pointer">信</div>
            </div>
          </div>
          <div>
            <h4 className="font-semibold text-slate-900 mb-4">产品</h4>
            <ul className="space-y-2 text-sm text-slate-600">
              <li><Link to="/agents" className="hover:text-blue-600">AI 智能体</Link></li>
              <li><Link to="/workflows" className="hover:text-blue-600">AI 工作流</Link></li>
              <li><Link to="/history" className="hover:text-blue-600">数据看板</Link></li>
              <li><Link to="#" className="hover:text-blue-600">定价方案</Link></li>
            </ul>
          </div>
          <div>
            <h4 className="font-semibold text-slate-900 mb-4">资源</h4>
            <ul className="space-y-2 text-sm text-slate-600">
              <li><a href="#" className="hover:text-blue-600">帮助中心</a></li>
              <li><a href="#" className="hover:text-blue-600">使用教程</a></li>
              <li><a href="#" className="hover:text-blue-600">行业案例</a></li>
              <li><a href="#" className="hover:text-blue-600">博客更新</a></li>
            </ul>
          </div>
          <div>
            <h4 className="font-semibold text-slate-900 mb-4">公司</h4>
            <ul className="space-y-2 text-sm text-slate-600">
              <li><a href="#" className="hover:text-blue-600">关于我们</a></li>
              <li><a href="#" className="hover:text-blue-600">加入我们</a></li>
              <li><a href="#" className="hover:text-blue-600">联系我们</a></li>
              <li><a href="#" className="hover:text-blue-600">商务合作</a></li>
            </ul>
          </div>
        </div>
        <div className="mt-12 pt-8 border-t border-slate-200 flex flex-col md:flex-row items-center justify-between gap-4 text-sm text-slate-400">
          <span>© 2025 友尚 Ai+ 企业实体获客平台. All rights reserved.</span>
          <div className="flex items-center gap-6">
            <a href="#" className="hover:text-slate-600">隐私政策</a>
            <a href="#" className="hover:text-slate-600">服务条款</a>
            <a href="#" className="hover:text-slate-600">ICP 备案</a>
          </div>
        </div>
      </div>
    </footer>
  );
}

export function PageTitle({ title, subtitle, children }) {
  return (
    <div className="mb-8">
      <h2 className="font-title text-2xl font-bold text-slate-900">{title}</h2>
      {subtitle && <p className="text-sm text-slate-500 mt-1">{subtitle}</p>}
      {children}
    </div>
  );
}

export function Badge({ children, color = 'blue' }) {
  const colors = {
    blue: 'bg-blue-50 text-blue-700',
    green: 'bg-green-50 text-green-700',
    orange: 'bg-orange-50 text-orange-700',
    purple: 'bg-purple-50 text-purple-700',
    red: 'bg-red-50 text-red-700',
  };
  return <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${colors[color] || colors.blue}`}>{children}</span>;
}

export function CategoryIcon({ name, size = 18, avatar, imgClassName = '' }) {
  if (avatar) {
    return <img src={avatar} alt="" className={`w-full h-full object-cover ${imgClassName}`} />;
  }
  const Icon = ICON_MAP[name] || Grid3X3;
  return <Icon size={size} />;
}

export function formatCount(n) {
  const num = Number(n) || 0;
  if (num >= 10000) return (num / 10000).toFixed(1) + '万';
  return num.toString();
}

// 图标色 → 卡片图标块的「浅底渐变 + 图标前景色」。
// `from/to` 是渐变（后台渐变预览也复用同一张表），`fg` 是 2026-11-17 新增的**图标前景色**：
// 纯中性的深灰图标在浅底上虽然能读，但 12 张卡会一起变成"灰卡片"，跟主人要求的「去同质化」相反；
// 每个色相配自己的 700 档文字色，图标块就成了「同一套语法、各自的颜色」。
// ⚠️ `fg` 必须是 700 档（白底对比 ≥4.5:1），别用 500/600 —— 浅底上会发飘。
// ⚠️ 新增颜色时三样都要给全，缺 `fg` 会回落到中性深灰（不会报错，但视觉上会掉队）。
const GRADIENT_PRESETS = {
  'bg-blue-600': { from: '#DBEAFE', to: '#FFFFFF', fg: 'text-blue-700' },
  'bg-rose-600': { from: '#FFE4E6', to: '#FFFFFF', fg: 'text-rose-700' },
  'bg-green-600': { from: '#DCFCE7', to: '#FFFFFF', fg: 'text-green-700' },
  'bg-emerald-600': { from: '#D1FAE5', to: '#FFFFFF', fg: 'text-emerald-700' },
  'bg-amber-600': { from: '#FEF3C7', to: '#FFFFFF', fg: 'text-amber-700' },
  'bg-violet-600': { from: '#EDE9FE', to: '#FFFFFF', fg: 'text-violet-700' },
  'bg-slate-700': { from: '#F1F5F9', to: '#FFFFFF', fg: 'text-slate-700' },
  'bg-cyan-600': { from: '#CFFAFE', to: '#FFFFFF', fg: 'text-cyan-700' },
  'bg-teal-600': { from: '#CCFBF1', to: '#FFFFFF', fg: 'text-teal-700' },
  'bg-lime-600': { from: '#ECFCCB', to: '#FFFFFF', fg: 'text-lime-700' },
  'bg-purple-600': { from: '#F3E8FF', to: '#FFFFFF', fg: 'text-purple-700' },
  'bg-indigo-600': { from: '#E0E7FF', to: '#FFFFFF', fg: 'text-indigo-700' },
  'bg-red-600': { from: '#FEE2E2', to: '#FFFFFF', fg: 'text-red-700' },
};

// 分类差异化主题：只保留「底色梯度 + 深浅」两件事。
// 2026-11-17 卡片改版后，封面块取消，主题的 ribbon（短视频红橙斜角）/ grid（GEO 网格纹理）
// 没有承载物了，随封面一起移除 —— 现在的类目差异由「图标块底色（= 这里的 header）+ 卡片图标」表达。
// ⚠️ `dark` 仍必须保留：它决定图标块上的图标是白是深，删了 private 类目会变成深底深图标。
const CATEGORY_THEME = {
  // 短视频：红橙暖底
  'short-video': { dark: false, header: 'linear-gradient(135deg, #FFF1F0 0%, #FFFFFF 100%)' },
  // 私域 / 个人 IP：深色渐变，沉稳高级
  'private': { dark: true, header: 'linear-gradient(135deg, #1E293B 0%, #334155 70%, #475569 100%)' },
  // GEO / 本地获客：浅蓝底
  // 底色原为品牌深蓝 #1E4A78（= 旧 brand-500），2026-11-03 品牌色改橙后同步换成 #FF6900。
  'geo': { dark: false, header: 'linear-gradient(135deg, #EFF6FF 0%, #FFFFFF 100%)' },
};

export function AgentCard({ item, to, featured = false, className = '' }) {
  const { siteConfig } = useStore();
  const Icon = ICON_MAP[item.icon] || Grid3X3;
  const preset = GRADIENT_PRESETS[item.iconColor] || { from: '#F8FAFC', to: '#FFFFFF' };
  const theme = CATEGORY_THEME[item.category] || null;
  /*
   * 自定义渐变优先于分类主题：后台「卡片渐变起始色/结束色/角度」是给这张卡单独配的，
   * 只要配过就必须生效；分类主题只在没配自定义时兜底。
   *
   * ⚠️ 旧实现是「theme ? theme.header : 自定义」——分类主题把后台上配好的颜色和角度整段吃掉，
   *    线上 19 张 short-video / private / geo 的卡片因此永远渲染成主题里硬编码的 135°。
   *    小程序端（content-card.tsx）一直是「自定义优先」，本次把网页端对齐到同一语义。
   * ⚠️ 角度一律走 gradientCss（唯一实现）—— 不要再写 `Number(x) || 30`，那会把 0° 换成 30°。
   */
  const useTheme = hasCustomGradient(item) ? null : theme;
  // 2026-12-26：后台「卡片样式快捷选择」选玻璃卡片时，卡片铺 .glass-card（半透明白 + 毛玻璃），
  // 此时强制走浅色文字/图标（isDark=false），否则 private 类目会白字压在玻璃白底上看不清。
  const glassCard = isGlassCard(item);
  // 深色判定必须跟着「真正生效的那层背景」走：private 主题是深色底，
  // 若自定义渐变（多半是浅色）赢了却仍按深色渲染，白色徽标/图标落到浅底上会看不清。
  const isDark = !glassCard && !!useTheme?.dark;
  const headerBg = useTheme ? useTheme.header : gradientCss(item, preset.from, preset.to);
  /*
   * 2026-11-18：卡片表面 = 白色半透明蒙版 + 渐变。浓度由后台「卡片蒙版透明度」逐张配（item.maskOpacity），
   * 没配过时走 CARD_MASK_OPACITY_DEFAULT（20%），只为柔化偏重的颜色，不替换渐变的色相/方向。
   * ⚠️ 深色类目（private）**不压白蒙版**：白蒙版会把深色卡提亮成灰，白字立刻掉对比度；
   *    深色卡靠 isDark 自己保证可读性，蒙版对它只会帮倒忙。
   * ⚠️ 玻璃卡片直接用 .glass-card 的底色（透明度由后台「卡片背景透明度」siteConfig.glassCardOpacity 控制，
   *    backdrop-filter 模糊始终由 .glass-card 类保留），不再叠渐变/蒙版（后台预览与网页卡片同一口径）。
   */
  const surfaceBg = glassCard
    ? glassCardBgCss(resolveItemGlassCardOpacity(item, siteConfig.glassCardOpacity))
    : (isDark ? headerBg : cardSurfaceCss(headerBg, item.maskOpacity));

  /*
   * 2026-11-03：卡片左上角的「智能体 / 工作流」类型角标已按主人要求整体移除（网页端 + 小程序端）。
   * `item.kind` 仍在别处使用（搜索下拉、后台列表），别顺手删数据字段；也别因为"左上角看起来空了"加回来。
   */
  /*
   * 2026-11-17 卡片改版（主人指令）：卡片整体高度统一降低约 25%，图标从「封面上居中大圆」
   * 改为「名称上方左侧的圆角方块」，与名称组成紧凑标题组。
   *
   * 因此**封面块整个没有了**（原 h-28 渐变封面 + 居中圆图标）。渐变没有被丢弃 ——
   * `headerBg` 现在铺在**卡片根节点**（见下面 <Link> 的 style）：后台配的 gradientFrom/To/Angle、
   * 分类主题的深浅，依然原样可见，`check:card-gradient` 的三条契约（自定义优先 / 唯一实现 / 不许 `|| 30`）都还成立。
   * ⚠️ 2026-11-18 主人修正过一次：中间版本把渐变只放进图标块、卡片刷成白底，整页卡片一片白被否决。
   *    现在渐变在卡片上、图标块是半透明白片 —— 别把这两者调回去。
   * ⚠️ 图标块别用 `item.iconColor` 做底色：那是饱和底色（bg-blue-600），白图标落在上面会变成
   *    「几个色块打架」的同质化观感；半透明白片 + 同色相 700 档图标在任意渐变上都读得清。
   */
  const vipBadge = item.vip && (
    <span className="shrink-0 rounded bg-brand-50 px-1.5 py-0.5 text-[11px] font-semibold leading-[1.4] text-brand-700">VIP</span>
  );

  /*
   * ⚠️ `featured` 现在**只影响描边**（首页第一张卡给品牌浅橙边框），不再放大字号/内边距/图标。
   *    原因：主人要求「所有卡片高度统一降低 25%」—— 首页那张 featured 卡在 xl 断点会和普通卡片
   *    同处一行（col-span-2 + 第 3 张），只要它比普通卡高，整行就被它顶高，普通卡再被 flex 拉伸
   *    → 同一页出现两种卡片高度。宽卡片靠 col-span 已经足够显眼，不需要再靠高度。
   */
  /*
   * 2026-11-18 主人修正：「不要把所有卡片刷成白底，卡片原有的渐变背景要保留」。
   * 于是 `headerBg` 上移到**卡片根节点**（见下面 <Link> 的 style），
   * 图标块就从"自己带渐变"改成"半透明白片" —— 否则它和卡片同色，等于消失。
   * ⚠️ 图标块别再用 headerBg：同色 = 看不见圆角矩形，主人明确要保留这个形状。
   */
  /*
   * 🔴 图标块尺寸（2026-11-18 主人要求缩到 70%）：44×44 → 31×31（44×0.7=30.8，取整为 31）。
   *    圆角同步按比例缩：rounded-xl(12px) → rounded-lg(8px)，否则 12px 圆角套在 31px 方块上
   *    会显得比原来更"圆"，形状观感变了就不算等比缩放。
   *    内嵌图标同样按 70% 缩：size 20 → 14（20/44 与 14/31 的占比都是 45%，留白比例不变）。
   *    ⚠️ 不要再改回 h-11 w-11 —— 卡片总高由这个块撑起（第一行高度 = max(图标块, VIP 角标)），
   *       改回去卡片会整体变高 13px，与「所有卡片高度统一」的既有约束打架。
   */
  const tile = (
    <span
      className={`flex h-[31px] w-[31px] shrink-0 items-center justify-center overflow-hidden rounded-lg ring-1 backdrop-blur-[1px] ${isDark ? 'bg-white/10 text-white ring-white/20' : `bg-white/65 ring-white/70 ${preset.fg || 'text-slate-700'}`}`}
      aria-hidden="true"
    >
      {item.avatar ? (
        <img src={item.avatar} alt="" className="h-full w-full object-cover" />
      ) : (
        <Icon size={14} strokeWidth={1.8} />
      )}
    </span>
  );

  const titleBlock = (
    <>
      <h3 className={`font-title truncate font-semibold leading-snug transition ${isDark ? 'text-white' : 'text-slate-900 group-hover:text-brand-600'} ${featured ? 'mt-2.5 text-base md:mt-0 md:text-lg' : 'mt-2.5 text-base'}`}>{item.name}</h3>
      {/* 描述固定 39px（= 两行 text-xs / leading-relaxed）：一行与两行的卡片高度完全一致，
          这是「所有卡片高度统一」的关键 —— 靠 min-h 只能保证下限，两行描述仍会把高度顶高 3px。 */}
      <p className={`mt-1 h-[39px] overflow-hidden text-xs leading-relaxed line-clamp-2 ${isDark ? 'text-white/80' : 'text-slate-500'}`}>{item.desc}</p>
    </>
  );

  const metaRow = (
    /* 底部行固定 21px（= 标签实际高度）：有的卡带标签、有的不带，不定高会差 4px，
       同一页就会出现两种卡片高度 —— 这条和上面描述固定 39px 是同一件事的两半。 */
    <div className={`mt-auto flex min-w-0 items-center justify-between gap-2 pt-2 text-[11px] ${isDark ? 'text-white/70' : 'text-slate-400'}`}>
      <div className="flex h-[21px] min-w-0 items-center gap-1 overflow-hidden">
        {(item.tags || []).slice(0, 3).map(tag => (
          <span key={tag} className={`max-w-[5rem] truncate rounded px-1.5 py-0.5 ${isDark ? 'bg-white/15 text-white/90' : 'bg-slate-100 text-slate-500'}`}>{tag}</span>
        ))}
      </div>
      <span className="ml-auto flex shrink-0 items-center gap-1"><Users size={13} /> {formatCount(item.uses)}人使用</span>
    </div>
  );

  return (
    <Link
      to={to}
      /* 卡片背景 = 白色蒙版 + headerBg（后台渐变起始色/结束色/角度，或分类主题）—— 2026-11-18 起直接铺在卡片上，
         不再像 11-17 那版那样只落在图标块里（那样整页卡片会变成一片白，主人已明确否决）。
         ⚠️ 不要在这里再加 bg-white / bg-slate-50 之类的实心底色，会把渐变整段盖掉；
            需要压一层浅色只用 `surfaceBg`（由 cardGradient.js 统一拼），不动卡片底色。
         ⚠️ 交互态（hover/focus）**不改背景**：与改版前一致，只做描边/阴影/位移，避免 hover 时渐变被打断。 */
      style={{ background: surfaceBg }}
      className={`group flex h-full flex-col overflow-hidden rounded-2xl border transition-all duration-200 hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-[0_10px_28px_-8px_rgba(15,23,42,0.14)] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 ${glassCard ? 'glass-card' : (featured ? 'border-brand-200' : 'border-slate-200')} ${className}`}
    >
      {featured ? (
        /* 首页那张 2 列宽的卡：md 以上改成「图标在左、文字在右」的横排，
           否则封面块取消后右半边全空、比普通卡片更空。竖排只在手机上兜底。 */
        <div className="flex flex-1 flex-col p-4 md:flex-row md:items-center md:gap-5">
          <div className="flex shrink-0 items-start justify-between gap-2 md:block">
            {tile}
            <span className="md:hidden">{vipBadge}</span>
          </div>
          <div className="flex min-w-0 flex-1 flex-col md:mt-0">
            {titleBlock}
            {metaRow}
          </div>
          <span className="hidden md:block">{vipBadge}</span>
        </div>
      ) : (
        <div className="flex flex-1 flex-col p-4">
          {/* 第一行：图标左对齐（压住标题），VIP 贴右上；第二行起才是名称 → 图标与名称成组 */}
          <div className="flex items-start justify-between gap-2">
            {tile}
            {vipBadge}
          </div>
          {titleBlock}
          {metaRow}
        </div>
      )}
    </Link>
  );
}
