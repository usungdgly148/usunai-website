// 侧边栏导航外观守卫（2026-10-28 立规 / 2026-11-03 改选中态配色 / 2026-11-18 选中态降级为浅橙 tonal）
// 规则：分类选中态 = 大圆弧胶囊（rounded-full）+ 浅橙 tonal（bg-brand-50 底 + brand-700 字，**无描边**），
//      **不画左侧竖线**、**不用实心橙 bg-brand-600 + 白字**（视觉过重，已按主人要求降级）。
//      这条规则只在 CSS 类里体现，函数行为完全不变，因此只能靠源码断言守。
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const FILE = path.join(ROOT, 'frontend', 'src', 'components.jsx');

let pass = 0;
const fails = [];
const ok = (name, cond, detail = '') => {
  if (cond) {
    pass += 1;
    console.log('  ✓', name + (detail ? ` — ${detail}` : ''));
    return;
  }
  fails.push(`${name}${detail ? ' — ' + detail : ''}`);
  console.log('  ✗', name + (detail ? ` — ${detail}` : ''));
};

ok('components.jsx 存在', fs.existsSync(FILE), FILE);
if (!fs.existsSync(FILE)) {
  console.log('\n===== 0 通过 / 1 失败 =====');
  process.exit(1);
}

const src = fs.readFileSync(FILE, 'utf8');

/** 取出某个类名工厂函数的函数体（箭头函数以分号结尾） */
const factoryBody = (name) => {
  const i = src.indexOf(`const ${name} = (active) =>`);
  if (i < 0) return null;
  const j = src.indexOf(';', i);
  return j > i ? src.slice(i, j + 1) : src.slice(i, i + 800);
};

const homeBody = factoryBody('homeItemClass');
const subBody = factoryBody('subItemClass');

ok('homeItemClass 存在', Boolean(homeBody));
ok('subItemClass 存在', Boolean(subBody));

// 1) 两个工厂都用 rounded-full（而不是 rounded-xl / rounded-lg 的圆角矩形）
ok('首页项用 rounded-full（胶囊）', Boolean(homeBody && homeBody.includes('rounded-full')),
  homeBody && (homeBody.match(/rounded-[a-z0-9[\]]+/g) || []).join(','));
ok('子项用 rounded-full（胶囊）', Boolean(subBody && subBody.includes('rounded-full')),
  subBody && (subBody.match(/rounded-[a-z0-9[\]]+/g) || []).join(','));

// 2) 子项不得再残留圆角矩形的 rounded-xl
ok('子项不再使用 rounded-xl（旧圆角矩形）', Boolean(subBody && !subBody.includes('rounded-xl')));

// 3a) 首页项（2026-12-30 补齐：与分类胶囊共用 .sidebar-capsule 玻璃态，不再用旧的浅橙 tonal）
const activeBranch = (body) => {
  const m = /\$\{active \?\s*([^:]*?)\s*:\s*/.exec(body || '');
  return m ? m[1] : '';
};
const homeActive = activeBranch(homeBody);
const subActive = activeBranch(subBody);
ok('首页项使用 .sidebar-capsule 玻璃胶囊', homeBody.includes('sidebar-capsule'), homeBody.trim());
ok('首页项选中态用 is-active 语义类，不再残留 bg-brand-50 旧选中底',
  homeActive.includes('is-active') && !homeActive.includes('bg-brand-50'), homeActive.trim());
ok('首页项选中态字重加粗（font-semibold）', homeActive.includes('font-semibold'));
ok('首页项不再用旧橙色字 text-brand-700', !homeActive.includes('text-brand-700') && !homeBody.includes('hover:text-brand-700'));
ok('首页项宽度缩至约 2/3（w-2/3）', /\bw-2\/3\b/.test(homeBody), homeBody.trim());
ok('首页选中态无描边环（ring-*）', !/\bring-/.test(homeActive), homeActive.trim());
ok('首页选中态不用 border', !homeActive.includes('border-'));
// 实心橙 + 白字是已否决的旧方案，不许回归
ok('首页选中态不再用实心橙 bg-brand-600', !homeActive.includes('bg-brand-600'));
ok('首页选中态不再用白字 text-white', !homeActive.includes('text-white'));
ok('首页选中分支内无 hover 文字色（防悬停对比度塌陷）', !homeActive.includes('hover:text-'));

// 3b) 分类胶囊（2026-12-30 主人指定）：Hover=轻盈玻璃浮层 / Active=高透玻璃条，样式在 index.css 的 .sidebar-capsule
const css = fs.readFileSync(path.join(ROOT, 'frontend', 'src', 'index.css'), 'utf8');
const capsuleBlock = /\.sidebar-capsule\s*\{[^}]*\}/.exec(css)?.[0] || '';
const hoverBlock = /\.sidebar-capsule:not\(\.is-active\):hover\s*\{[^}]*\}/.exec(css)?.[0] || '';
const activeBlock = /\.sidebar-capsule\.is-active\s*\{[^}]*\}/.exec(css)?.[0] || '';
ok('分类胶囊使用 .sidebar-capsule 唯一实现', subBody.includes('sidebar-capsule'), subBody.trim());
ok('分类胶囊选中态用 is-active 语义类（无 bg-brand-50 旧选中底）',
  subActive.includes('is-active') && !subActive.includes('bg-brand-50'), subActive.trim());
ok('分类胶囊选中态字重加粗（font-semibold）', subActive.includes('font-semibold'));
ok('分类胶囊选中态不再用旧橙色字 text-brand-700', !subActive.includes('text-brand-700'));
ok('分类胶囊无 ring/border 工具类（边框由 .sidebar-capsule 的 1px 高光承担）',
  !/\bring-/.test(subActive) && !subActive.includes('border-'));
ok('分类胶囊默认态无底色/阴影（布局与默认态不变）',
  Boolean(capsuleBlock) && !/background(-color)?\s*:/.test(capsuleBlock) && !/box-shadow\s*:/.test(capsuleBlock), capsuleBlock.trim());
ok('分类胶囊状态过渡为 180ms ease-out（背景+阴影）',
  /transition:[^;]*background-color\s+180ms\s+ease-out/.test(capsuleBlock) && /box-shadow\s+180ms\s+ease-out/.test(capsuleBlock));
ok('Hover 态为 15% 半透明乳白玻璃底', /background-color:\s*rgba\(255,\s*255,\s*255,\s*0\.15\)/.test(hoverBlock), hoverBlock.match(/background-color:[^;]*/)?.[0] || '');
ok('Hover 态有 1px 亮边 + 柔和阴影', /border-color:\s*rgba\(255,\s*255,\s*255,\s*0\.[67]/.test(hoverBlock) && /box-shadow:/.test(hoverBlock));
ok('Hover 态图标带淡紫微光', /\.sidebar-capsule:not\(\.is-active\):hover svg\s*\{[^}]*drop-shadow\([^)]*167,\s*139,\s*250/.test(css));
ok('Active 态为 40% 乳白玻璃', /background-color:\s*rgba\(255,\s*255,\s*255,\s*0\.40?\)/.test(activeBlock), activeBlock.match(/background-color:[^;]*/)?.[0] || '');
ok('分类胶囊宽度缩至约 2/3（w-2/3）', /\bw-2\/3\b/.test(subBody), subBody.trim());
ok('Active 态四周 1px 细高光且顶部略亮', /inset 0 1px 0 rgba\(255,\s*255,\s*255,\s*0\.9/.test(activeBlock) && /inset 0 0 0 1px rgba\(255,\s*255,\s*255/.test(activeBlock));
ok('Active 态有极轻弥散投影', /0 4px 14px rgba\(15,\s*23,\s*42,\s*0\.08\)/.test(activeBlock));
ok('Active 态文字为深石板蓝灰 #0F172A', /color:\s*#0F172A/i.test(activeBlock));
ok('Active 态图标带微光', /\.sidebar-capsule\.is-active svg\s*\{[^}]*drop-shadow\([^)]*167,\s*139,\s*250/.test(css));
ok('Hover 深灰字色（不回到橙色 hover）', subBody.includes('hover:text-slate-800') && !subBody.includes('hover:text-brand-700'), subBody.trim());

// 4) 左侧深蓝竖线彻底移除：整文件不允许出现 ::before 竖线条实现
ok('components.jsx 内不存在左侧竖线实现（before:absolute before:left-0）',
  !/before:absolute\s+before:left-0/.test(src));
ok('components.jsx 内不存在 3px 竖线条（before:w-[3px]）', !src.includes('before:w-[3px]'));
ok('components.jsx 内不存在竖线配色（before:bg-brand-600）', !src.includes('before:bg-brand-600'));

// 5) 竖线彻底移除后，不要再保留仅供竖线用的相对定位包装
ok('侧边栏类名里不再残留 relative（仅为竖线服务的定位）',
  Boolean(homeBody && subBody && !homeBody.includes('relative') && !subBody.includes('relative')));

// 6) 顶栏「算力充值」按钮（2026-12-30）：仅 hover 呈现玻璃胶囊（复用 .sidebar-capsule），默认无底无框，无钻石图标
const rechargeBtn = (() => {
  const i = src.indexOf('title="算力充值"');
  if (i < 0) return '';
  const end = src.indexOf('</button>', i);
  return end > i ? src.slice(i, end + 9) : src.slice(i, i + 500);
})();
ok('算力充值按钮存在', Boolean(rechargeBtn), rechargeBtn.slice(0, 120));
ok('算力充值按钮复用 .sidebar-capsule（仅 hover 玻璃胶囊，默认无胶囊背景/描边）',
  rechargeBtn.includes('sidebar-capsule') && !/bg-brand-50|border-brand-|hover:bg-brand/.test(rechargeBtn), rechargeBtn.replace(/\s+/g, ' ').slice(0, 260));
ok('算力充值按钮已移除钻石图标', !rechargeBtn.includes('💎') && rechargeBtn.includes('算力充值'));

console.log(`\n===== ${pass} 通过 / ${fails.length} 失败 =====`);
if (fails.length) {
  console.error('\n失败项：\n' + fails.map((f) => ' - ' + f).join('\n'));
  process.exit(1);
}
