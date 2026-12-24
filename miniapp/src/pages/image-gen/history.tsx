import Taro, {
  useDidShow, usePullDownRefresh, useReachBottom, useShareAppMessage, useShareTimeline,
} from '@tarojs/taro';
import { Button, Image, ScrollView, Text, View } from '@tarojs/components';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { PageState } from '../../components/page-state';
import { useLoad } from '../../hooks/use-load';
import { useThemePage } from '../../hooks/use-theme-page';
import { deleteRuntimeAsset, getImageGenConfig, getImageGenRecords, getPagedRecords } from '../../services/api';
import type { ImageGenRecordItem } from '../../services/api';
import {
  firstImageOf, imageUrl, saveImageToAlbum, shareThumbUrl, stashDetailAsset, stashRegenerate, takeWorksDirty,
  wallTime,
} from '../../services/imageGen';
import { confirmDialog, toast } from '../../utils/feedback';
import { shareTargets } from '../../utils/share';

/**
 * 「我的图片资产」—— 两个视图共用一个入口：
 *   1) 图片资产：资产库里的图片资产（`category=image`），可保存、可再生成、可删除；
 *   2) 生成记录：`GET /api/image-gen/records`，每次 AI全能设计 生成（成功 / 失败 / 已拦截）
 *      都有一条，含算力扣点 / 退款与失败原因，保留 90 天。
 *
 * 图片资产是「显式加入/保存」的作品，生成记录是「每次尝试」的流水 —— 两者不能互相替代，
 * 因此并排放在同一页的两个切换页签里。
 *
 * 版式：两列瀑布（图片 mode='widthFix' 保持原比例）。不做真测量排版 —— 按奇偶分列已经够看，
 * 真要等高得先拿全部图片尺寸，收益不抵复杂度。
 */
const PAGE_SIZE = 20;
const RECORD_PAGE_SIZE = 20;
const GEN_PAGE = '/pages/image-gen/index';
const IMAGE_CATEGORY = 'image';

type Row = Record<string, unknown>;

function recStatusText(status: string) {
  if (status === 'success') return '成功';
  if (status === 'failed') return '失败';
  if (status === 'blocked') return '已拦截';
  return status || '未知';
}

function recStatusClass(status: string) {
  if (status === 'success') return 'gen-rec-tag-success';
  if (status === 'failed') return 'gen-rec-tag-failed';
  return 'gen-rec-tag-blocked';
}

function recChargeText(rec: ImageGenRecordItem) {
  const charged = Number(rec.chargedPoints) || Number(rec.points) || 0;
  const refunded = Number(rec.refundedPoints) || 0;
  if (rec.status === 'blocked') return '未扣费';
  if (rec.status === 'success') return charged ? `消耗 ${charged} 点` : '未扣费';
  if (rec.refunded) return refunded ? `已退款 ${refunded} 点` : '已退款';
  return charged ? `扣 ${charged} 点（未退款）` : '未扣费';
}

export default function ImageGenHistoryPage() {
  const { pageStyle } = useThemePage();

  // 模型筛选直接复用生图配置：chip 上的文案与后台模型名永远一致
  const configState = useLoad(getImageGenConfig, []);
  const models = configState.data?.models || [];

  const [filter, setFilter] = useState('');
  const [view, setView] = useState<'works' | 'records'>('works');
  const [items, setItems] = useState<Row[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  // 批量管理：打开后点卡片是「选中」而不是「看详情」
  const [manageMode, setManageMode] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  // 生成记录（每次尝试的流水）
  const [records, setRecords] = useState<ImageGenRecordItem[]>([]);
  const [recPage, setRecPage] = useState(1);
  const [recTotal, setRecTotal] = useState(0);
  const [recLoading, setRecLoading] = useState(false);
  const [recLoadingMore, setRecLoadingMore] = useState(false);
  const [recError, setRecError] = useState('');

  // 分享卡配图用最近一张作品（比裸卡片好看）；落地页固定创作页
  // （好友看不到别人的资产，落详情页只会见到「作品不存在」）。
  const newestImage = items.length ? firstImageOf(items[0]) : '';
  const share = shareTargets({
    title: '我的作品',
    imageUrl: newestImage ? shareThumbUrl(newestImage) : '',
    path: GEN_PAGE,
  });
  useShareAppMessage(() => share.app);
  useShareTimeline(() => share.timeline);

  const load = useCallback(async (targetPage: number, mode: 'reset' | 'append') => {
    if (mode === 'reset') { setLoading(true); setError(''); }
    try {
      // keyword 由服务端做 `JSON.stringify(item).includes(词)` —— 传模型 id 正好命中 sourceId，
      // 所以「按模型筛选」是**服务端筛**，翻页仍然是对的（不会出现「客户端筛完一页只剩两条」）。
      const extra = [`category=${IMAGE_CATEGORY}`, filter ? `keyword=${encodeURIComponent(filter)}` : '']
        .filter(Boolean).join('&');
      const result = await getPagedRecords('assets', targetPage, PAGE_SIZE, extra);
      // 没图的记录（历史脏数据）不占版面
      const list = (result.items || []).filter((item) => !!firstImageOf(item));
      setItems((prev) => (mode === 'reset' ? list : [...prev, ...list]));
      setPage(targetPage);
      setTotalPages(Number(result.pagination.totalPages) || 1);
    } catch (reason) {
      if (mode === 'reset') setError(reason instanceof Error ? reason.message : '加载失败，请稍后重试');
    } finally {
      if (mode === 'reset') setLoading(false);
    }
  }, [filter]);

  const loadRecords = useCallback(async (targetPage: number, mode: 'reset' | 'append') => {
    if (mode === 'reset') { setRecLoading(true); setRecError(''); }
    try {
      // filter 是模型 id：服务端 keyword 会对 model 字段做模糊匹配，正好当模型筛选
      const result = await getImageGenRecords(targetPage, RECORD_PAGE_SIZE, filter);
      const list = Array.isArray(result.items) ? result.items : [];
      setRecords((prev) => (mode === 'reset' ? list : [...prev, ...list]));
      setRecPage(targetPage);
      setRecTotal(Number(result.total) || 0);
    } catch (reason) {
      if (mode === 'reset') setRecError(reason instanceof Error ? reason.message : '加载失败，请稍后重试');
    } finally {
      if (mode === 'reset') setRecLoading(false);
    }
  }, [filter]);

  useEffect(() => { void load(1, 'reset'); }, [load]);
  useEffect(() => {
    if (view === 'records') void loadRecords(1, 'reset');
  }, [view, loadRecords]);
  /**
   * 从详情页返回时，若那边删掉了作品就重拉一次。
   * ⚠️ 只在「有标记」时重拉 —— 无条件 onShow 重拉会把滚动位置和已加载的分页全清掉。
   * 标记是一次性的（takeWorksDirty 读完即删），所以不会连续触发。
   */
  useDidShow(() => {
    if (takeWorksDirty()) void load(1, 'reset');
  });
  usePullDownRefresh(async () => {
    if (view === 'records') await loadRecords(1, 'reset');
    else await load(1, 'reset');
    Taro.stopPullDownRefresh();
  });
  useReachBottom(() => {
    if (view === 'records') {
      if (recLoading || recLoadingMore || records.length >= recTotal) return;
      setRecLoadingMore(true);
      void loadRecords(recPage + 1, 'append').finally(() => setRecLoadingMore(false));
      return;
    }
    if (loading || loadingMore || page >= totalPages) return;
    setLoadingMore(true);
    void load(page + 1, 'append').finally(() => setLoadingMore(false));
  });

  /** 生成记录点卡片：有图看大图（优先原图，缩略图兜底）；没图说明原因 */
  const openRecord = (rec: ImageGenRecordItem) => {
    const urls = [imageUrl(rec.outputUrl), imageUrl(rec.thumbUrl)].filter(Boolean);
    if (urls.length) {
      void Taro.previewImage({ urls, current: urls[0] });
      return;
    }
    toast(rec.errorMessage || rec.errorCode || (rec.status === 'blocked' ? '本次请求未进入生成' : '本次未生成图片'), 'info');
  };

  /** 从生成记录回填提示词与参数，回创作页（只回填、不自动提交，避免替用户扣点） */
  const regenerateRecord = async (rec: ImageGenRecordItem) => {
    stashRegenerate({
      prompt: rec.prompt || '',
      model: rec.model || '',
      resolution: rec.resolution || '',
      aspectRatio: rec.aspectRatio || '',
    });
    try {
      await Taro.navigateBack();
    } catch {
      await Taro.reLaunch({ url: GEN_PAGE });
    }
  };

  // 按奇偶分两列：index 0/2/4 → 左列，1/3/5 → 右列
  const columns = useMemo(() => {
    const left: Row[] = [];
    const right: Row[] = [];
    items.forEach((item, index) => (index % 2 === 0 ? left : right).push(item));
    return [left, right];
  }, [items]);

  const previewRow = (item: Row) => {
    const urls = items.map((entry) => imageUrl(firstImageOf(entry))).filter(Boolean);
    const current = imageUrl(firstImageOf(item));
    if (!current) return;
    void Taro.previewImage({ urls: urls.length ? urls : [current], current });
  };

  const saveRow = async (item: Row) => {
    try {
      const outcome = await saveImageToAlbum(firstImageOf(item));
      if (outcome === 'saved') toast('已保存到相册', 'success');
    } catch {
      toast('保存失败，请稍后重试', 'error');
    }
  };

  /**
   * 再次生成：把提示词与参数写进本地存储，然后回创作页。
   * ⚠️ 只回填、**不自动提交** —— 生成要扣点，自动跑一遍等于替用户花钱。
   */
  const regenerate = async (item: Row) => {
    stashRegenerate({
      prompt: String(item.content || item.name || ''),
      model: item.sourceId ? String(item.sourceId) : '',
      resolution: item.resolution ? String(item.resolution) : '',
      aspectRatio: item.aspectRatio ? String(item.aspectRatio) : '',
    });
    try {
      await Taro.navigateBack();
    } catch {
      // 页面栈只有一层（从分享卡片/工具卡直接进来的）→ 退回创作页
      await Taro.reLaunch({ url: GEN_PAGE });
    }
  };

  const deleteRow = async (item: Row) => {
    const ok = await confirmDialog({
      title: '删除这张作品',
      content: '删除后不可恢复（资产库里的同一条记录也会一起消失）。',
      confirmText: '删除',
      cancelText: '再想想',
    });
    if (!ok) return;
    const id = String(item.id || '');
    if (!id) return;
    try {
      await deleteRuntimeAsset(id);
      setItems((prev) => prev.filter((entry) => String(entry.id) !== id));
      toast('已删除', 'success');
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : '删除失败，请稍后重试', 'error');
    }
  };

  const openActions = async (item: Row) => {
    const choices = ['查看大图', '保存到相册', '再次生成', '删除'];
    try {
      const result = await Taro.showActionSheet({ itemList: choices });
      if (result.tapIndex === 0) previewRow(item);
      else if (result.tapIndex === 1) await saveRow(item);
      else if (result.tapIndex === 2) await regenerate(item);
      else if (result.tapIndex === 3) await deleteRow(item);
    } catch {
      // 用户取消
    }
  };

  /** 点卡片：管理模式下是选中/取消，非管理模式进详情页 */
  const openRow = (item: Row) => {
    const id = String(item.id || '');
    if (!id) return;
    if (manageMode) {
      setSelected((prev) => (prev.includes(id) ? prev.filter((entry) => entry !== id) : [...prev, id]));
      return;
    }
    // 详情页要用整条记录（提示词可能 2000 字，塞不进 URL）：先快照，再只带 id 跳转
    stashDetailAsset(item);
    void Taro.navigateTo({ url: `/pages/image-gen/detail?id=${encodeURIComponent(id)}` });
  };

  const toggleManage = () => {
    setManageMode((prev) => !prev);
    setSelected([]);
  };

  const allSelected = items.length > 0 && selected.length === items.length;
  const toggleAll = () => {
    setSelected(allSelected ? [] : items.map((item) => String(item.id)));
  };

  /**
   * 批量删除：**串行**逐条删。
   * 服务端没有批量接口，而资产是「一个用户一个 JSON 数组」整把读改写 ——
   * 并发删除会互相覆盖（后写的把先写的复活），所以必须一条 await 到底再下一条。
   */
  const deleteSelected = async () => {
    if (!selected.length || busy) return;
    const ok = await confirmDialog({
      title: '批量删除',
      content: `确定删除选中的 ${selected.length} 张作品？删除后不可恢复。`,
      confirmText: '删除',
      cancelText: '取消',
    });
    if (!ok) return;
    setBusy(true);
    let failed = 0;
    for (const id of selected) {
      try { await deleteRuntimeAsset(id); } catch { failed += 1; }
    }
    setBusy(false);
    if (failed) toast(`${failed} 张删除失败，请重试`, 'error');
    else toast(`已删除 ${selected.length} 张`, 'success');
    setManageMode(false);
    setSelected([]);
    await load(1, 'reset');
  };

  const goCreate = async () => {
    try {
      await Taro.navigateBack();
    } catch {
      await Taro.reLaunch({ url: GEN_PAGE });
    }
  };

  return <View className={`page gen-history-page ${view === 'works' && manageMode ? 'gen-history-page-manage' : ''}`} style={pageStyle}>
    <View className='gen-history-head'>
      <View className='gen-history-head-main'>
        <Text className='mini-page-heading'>我的图片资产</Text>
        <Text className='mini-page-caption'>图片资产与每次生成记录都在这里，可保存、可再生成</Text>
      </View>
      {view === 'works' && items.length > 0 && (
        <Text className='gen-history-manage' onClick={toggleManage}>{manageMode ? '完成' : '管理'}</Text>
      )}
    </View>

    <View className='gen-rec-tabs'>
      <View
        className={`gen-rec-tab ${view === 'works' ? 'gen-rec-tab-active' : ''}`}
        onClick={() => setView('works')}
      >
        <Text className='gen-rec-tab-text'>图片资产</Text>
      </View>
      <View
        className={`gen-rec-tab ${view === 'records' ? 'gen-rec-tab-active' : ''}`}
        onClick={() => setView('records')}
      >
        <Text className='gen-rec-tab-text'>生成记录</Text>
      </View>
    </View>

    {models.length > 0 && (
      <ScrollView className='gen-work-filters' scrollX enableFlex showScrollbar={false}>
        <View className='gen-chip-row'>
          <View
            className={`gen-chip ${filter === '' ? 'gen-chip-active' : ''}`}
            onClick={() => { if (filter) setFilter(''); }}
          >
            <Text className='gen-chip-text'>全部</Text>
          </View>
          {models.map((item) => (
            <View
              key={item.id}
              className={`gen-chip ${filter === item.id ? 'gen-chip-active' : ''}`}
              onClick={() => { if (filter !== item.id) setFilter(item.id); }}
            >
              <Text className='gen-chip-text'>{item.label}</Text>
            </View>
          ))}
        </View>
      </ScrollView>
    )}

    {view === 'works' && <PageState loading={loading} error={error} onRetry={() => void load(1, 'reset')} />}

    {view === 'works' && !loading && !error && items.length === 0 && (
      <View className='gen-work-empty'>
        <Text className='gen-work-empty-title'>还没有作品</Text>
        <Text className='gen-work-empty-desc'>
          {filter ? '这个模型下还没有生成过图片，换个筛选看看' : '去创作页描述一张画面，生成后就出现在这里'}
        </Text>
        <View className='gen-work-empty-btn' onClick={goCreate}><Text className='gen-work-empty-btn-text'>去生成第一张</Text></View>
      </View>
    )}

    {view === 'works' && items.length > 0 && (
      <View className='gen-work-cols'>
        {columns.map((column, columnIndex) => (
          <View key={`col-${columnIndex}`} className='gen-work-col'>
            {column.map((item) => {
              const id = String(item.id);
              const isSelected = selected.includes(id);
              return (
                <View
                  key={id}
                  className={`gen-work-card ${manageMode && isSelected ? 'gen-work-card-active' : ''}`}
                  onClick={() => openRow(item)}
                >
                  <Image className='gen-work-img' src={imageUrl(firstImageOf(item))} mode='widthFix' lazyLoad />
                  {manageMode && (
                    <View className={`gen-work-check ${isSelected ? 'gen-work-check-on' : ''}`}>
                      <Text className='gen-work-check-text'>{isSelected ? '✓' : ''}</Text>
                    </View>
                  )}
                  {!manageMode && (
                    <View className='gen-work-bar'>
                      <Text className='gen-work-time'>{wallTime(item.createdAt)}</Text>
                      <Text
                        className='gen-work-more'
                        onClick={(event) => { event.stopPropagation(); void openActions(item); }}
                      >
                        ⋯
                      </Text>
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        ))}
      </View>
    )}

    {view === 'works' && items.length > 0 && (loadingMore || page >= totalPages) && (
      <View className='gen-work-more-hint'>
        <Text>{loadingMore ? '加载中…' : '没有更多了'}</Text>
      </View>
    )}

    {view === 'records' && (
      <View className='gen-rec-list'>
        {recLoading ? (
          <View className='gen-work-more-hint'><Text>加载中…</Text></View>
        ) : recError ? (
          <View className='gen-work-empty'>
            <Text className='gen-work-empty-title'>加载失败</Text>
            <Text className='gen-work-empty-desc'>{recError}</Text>
            <View className='gen-work-empty-btn' onClick={() => void loadRecords(1, 'reset')}>
              <Text className='gen-work-empty-btn-text'>重试</Text>
            </View>
          </View>
        ) : records.length === 0 ? (
          <View className='gen-work-empty'>
            <Text className='gen-work-empty-title'>还没有生成记录</Text>
            <Text className='gen-work-empty-desc'>
              {filter ? '这个模型下还没有生成记录，换个筛选看看' : '每次 AI全能设计 生成（成功 / 失败 / 已拦截）都会记录在这里，保留 90 天'}
            </Text>
            <View className='gen-work-empty-btn' onClick={goCreate}><Text className='gen-work-empty-btn-text'>去生成第一张</Text></View>
          </View>
        ) : (
          records.map((rec) => {
            const thumb = imageUrl(rec.thumbUrl || rec.outputUrl);
            const spec = [rec.model, rec.resolution, rec.aspectRatio].filter(Boolean).join(' · ') || '模型未记录';
            return (
              <View key={rec.id} className='gen-rec-card' onClick={() => openRecord(rec)}>
                {thumb ? (
                  <Image className='gen-rec-thumb' src={thumb} mode='aspectFill' lazyLoad />
                ) : (
                  <View className='gen-rec-thumb gen-rec-thumb-empty'>
                    <Text className='gen-rec-thumb-empty-text'>{rec.status === 'blocked' ? '未生成' : '无图'}</Text>
                  </View>
                )}
                <View className='gen-rec-body'>
                  <Text className='gen-rec-prompt'>{rec.prompt || '（未记录提示词）'}</Text>
                  <View className='gen-rec-meta'>
                    <Text className={`gen-rec-tag ${recStatusClass(rec.status)}`}>{recStatusText(rec.status)}</Text>
                    <Text className='gen-rec-spec'>{spec}</Text>
                  </View>
                  <View className='gen-rec-meta'>
                    <Text className='gen-rec-time'>{wallTime(rec.createdAt)}</Text>
                    <Text className='gen-rec-charge'>{recChargeText(rec)}</Text>
                  </View>
                  {rec.status !== 'success' && (rec.errorMessage || rec.errorCode) ? (
                    <Text className='gen-rec-error'>{rec.errorMessage || rec.errorCode}</Text>
                  ) : null}
                  {rec.status === 'success' && rec.prompt ? (
                    <View className='gen-rec-actions'>
                      <Text
                        className='gen-rec-action'
                        onClick={(event) => { event.stopPropagation(); void regenerateRecord(rec); }}
                      >
                        再次生成
                      </Text>
                    </View>
                  ) : null}
                </View>
              </View>
            );
          })
        )}
        {records.length > 0 && (recLoadingMore || records.length >= recTotal) && (
          <View className='gen-work-more-hint'>
            <Text>{recLoadingMore ? '加载中…' : '没有更多了'}</Text>
          </View>
        )}
      </View>
    )}

    {view === 'works' && manageMode && (
      <View className='gen-manage-bar'>
        <View className='gen-manage-all' onClick={toggleAll}>
          <Text className='gen-manage-all-text'>{allSelected ? '取消全选' : '全选'}</Text>
        </View>
        <Button
          className='gen-manage-delete'
          disabled={!selected.length || busy}
          loading={busy}
          onClick={deleteSelected}
        >
          {selected.length ? `删除 (${selected.length})` : '删除'}
        </Button>
      </View>
    )}

    <t-toast id='t-toast' theme='info' />
    <t-dialog id='t-dialog' title='' />
  </View>;
}
