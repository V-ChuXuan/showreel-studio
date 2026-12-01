import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Columns2,
  Copy,
  Download,
  Film,
  Loader2,
  Pause,
  Pencil,
  Play,
  PlaySquare,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { Badge, Button, Input } from './ui/primitives';
import { ReasoningEffort, TestRun, Verdict } from '../types';
import { deriveRunState, formatDurationMs } from '../lib/runState';
import { cn } from '../lib/utils';

type StatusFilter = 'all' | 'running' | 'ready' | 'done' | 'failed';

// Explicit mutually-exclusive row interaction state: renaming and delete-confirmation can never overlap.
type RowActionState =
  | { kind: 'idle' }
  | { kind: 'renaming'; runId: string; draft: string }
  | { kind: 'confirm_delete'; runId: string };

function shortModelLabel(name?: string) {
  if (!name) return '—';
  // Collapse long gateway path like "Magpie · commandcode-plan/deepseek/deepseek-v4.1-flash" -> "deepseek-v4.1-flash"
  const afterDot = name.includes('·') ? name.split('·').pop()!.trim() : name;
  return afterDot.includes('/') ? afterDot.split('/').pop()!.trim() : afterDot;
}

function formatDateShort(iso: string) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatVideoSec(sec?: number) {
  if (!sec || sec <= 0) return '';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatBytesShort(bytes?: number) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const EFFORT_SHORT: Record<ReasoningEffort, string> = {
  default: '',
  low: '低',
  medium: '中',
  high: '高',
};

const VERDICT_MAP: Record<
  Verdict,
  { label: string; variant: 'success' | 'info' | 'danger' | 'default' }
> = {
  keep: { label: '满意', variant: 'success' },
  backup: { label: '稍后处理', variant: 'info' },
  drop: { label: '需要修改', variant: 'danger' },
  pending: { label: '待定', variant: 'default' },
};

function formatDateTime(iso: string) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function timingTooltip(timings?: TestRun['timings']) {
  if (!timings) return undefined;
  const parts: string[] = [];
  if (timings.brief) parts.push(`脚本 ${formatDurationMs(timings.brief)}`);
  if (timings.scene) parts.push(`画面 ${formatDurationMs(timings.scene)}`);
  if (timings.audio) parts.push(`音频 ${formatDurationMs(timings.audio)}`);
  if (timings.render_mp4) parts.push(`导出 ${formatDurationMs(timings.render_mp4)}`);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

export function ProjectsPage() {
  const {
    state,
    debugMode,
    busyMap,
    setActiveRunId,
    setPipelineStep,
    setActiveNav,
    loadDraftFromRun,
    refreshState,
    ensureEditor,
    pushToast,
  } = useWorkbenchStore();
  const [rowAction, setRowAction] = useState<RowActionState>({ kind: 'idle' });
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [syncPlaying, setSyncPlaying] = useState(false);
  const [hoveredEnh, setHoveredEnh] = useState<{
    ids: string[];
    left: number;
    top: number;
    flipUp: boolean;
  } | null>(null);
  const compareVideoRefs = useRef<(HTMLVideoElement | null)[]>([]);

  const catalogMap = useMemo(() => {
    const map = new Map<string, NonNullable<typeof state.enhancementsCatalog>[number]>();
    for (const item of state.enhancementsCatalog || []) {
      map.set(item.id, item);
    }
    return map;
  }, [state.enhancementsCatalog]);

  const handleToggleSyncPlay = () => {
    const videos = compareVideoRefs.current.filter((v): v is HTMLVideoElement => Boolean(v));
    if (videos.length === 0) return;
    if (syncPlaying) {
      videos.forEach((v) => v.pause());
      setSyncPlaying(false);
    } else {
      const targetTime = videos[0].currentTime;
      videos.forEach((v) => {
        if (Math.abs(v.currentTime - targetTime) > 0.25) v.currentTime = targetTime;
        void v.play().catch(() => {});
      });
      setSyncPlaying(true);
    }
  };

  useEffect(() => {
    if (!compareOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCompareOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [compareOpen]);

  const toggleCompareId = (runId: string) => {
    setCompareIds((prev) => {
      if (prev.includes(runId)) return prev.filter((id) => id !== runId);
      if (prev.length >= 2) return [prev[1], runId];
      return [...prev, runId];
    });
  };

  const compareRuns = useMemo(
    () =>
      compareIds
        .map((id) => state.runs.find((r) => r.id === id))
        .filter((r): r is TestRun => Boolean(r)),
    [compareIds, state.runs]
  );

  useEffect(() => {
    if (rowAction.kind !== 'confirm_delete') return;
    const timer = window.setTimeout(() => {
      setRowAction((cur) =>
        cur.kind === 'confirm_delete' && cur.runId === rowAction.runId ? { kind: 'idle' } : cur
      );
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [rowAction]);

  const filteredRuns = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return state.runs.filter((r) => {
      const view = deriveRunState(r, busyMap[r.id]);
      if (statusFilter === 'running' && !view.isBusy) return false;
      if (statusFilter === 'ready' && view.phase !== 'ready') return false;
      if (statusFilter === 'done' && view.phase !== 'done') return false;
      if (statusFilter === 'failed' && view.phase !== 'failed') return false;
      if (!q) return true;
      const hay = `${r.title || ''} ${r.taskName || ''} ${r.modelName || ''} ${r.ttsModelName || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [state.runs, busyMap, searchQuery, statusFilter]);

  const handleCommitRename = async (runId: string) => {
    if (rowAction.kind !== 'renaming' || rowAction.runId !== runId) return;
    const next = rowAction.draft.trim();
    if (!next) {
      setRowAction({ kind: 'idle' });
      return;
    }
    await api.renameRun(runId, next);
    await refreshState();
    setRowAction({ kind: 'idle' });
    pushToast('标题已更新', 'success');
  };

  const handleExportMd = () => {
    const lines = ['# Showreel Studio 项目记录', ''];
    for (const r of state.runs) {
      const genEffort = r.reasoningEffort && r.reasoningEffort !== 'default' ? `（思考:${EFFORT_SHORT[r.reasoningEffort]}）` : '';
      lines.push(
        `## ${r.title || r.taskName}（${VERDICT_MAP[r.verdict].label}）`,
        `- 语言模型：${r.modelName}${genEffort}`,
        `- 配音模型：${r.ttsModelName || '未开启'}`,
        `- 日期：${formatDateTime(r.createdAt)}`,
        `- 耗时：${formatDurationMs(r.timings?.totalMs)}`,
        `- 目录：\`${r.workDir}\``,
        `- 备注：${r.notes.feeling || '—'}`,
        ''
      );
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `showreel-records-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-13 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--bg)] px-6">
        <div className="flex items-center gap-3">
          <div className="relative flex items-center">
            <Search size={13} className="pointer-events-none absolute left-2.5 text-[var(--fg-muted)]" />
            <Input
              className="h-8 w-52 pl-8 text-xs"
              placeholder="搜索项目标题或模型..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
            {(
              [
                ['all', '全部'],
                ['done', '已成片'],
                ['ready', '可剪辑'],
                ['running', '运行中'],
                ['failed', '失败'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                  statusFilter === val
                    ? 'bg-[var(--bg)] text-[var(--fg)] shadow-2xs'
                    : 'text-[var(--fg-secondary)] hover:text-[var(--fg)]'
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <span className="text-xs text-[var(--fg-muted)]">
            {filteredRuns.length === state.runs.length
              ? `共 ${state.runs.length} 个`
              : `${filteredRuns.length} / ${state.runs.length}`}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {compareIds.length > 0 && (
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant={compareRuns.length === 2 ? 'default' : 'outline'}
                disabled={compareRuns.length < 2}
                onClick={() => setCompareOpen(true)}
                title="勾选 2 个已成片项目后可同屏并排对比"
              >
                <Columns2 size={12} /> 并排对比 ({compareRuns.length}/2)
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setCompareIds([])}
              >
                清空勾选
              </Button>
            </div>
          )}
          <Button size="sm" disabled={state.runs.length === 0} onClick={handleExportMd}>
            <Download size={12} /> 导出记录
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-auto">
        {filteredRuns.length === 0 ? (
          <div className="flex h-full items-center justify-center text-sm text-[var(--fg-muted)]">
            {state.runs.length === 0 ? '暂无历史项目' : '没有符合筛选条件的项目'}
          </div>
        ) : (
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[var(--border)] bg-[var(--bg-subtle)] text-xs text-[var(--fg-muted)]">
                <th className="px-4 py-3 font-medium">项目</th>
                <th className="px-2.5 py-3 font-medium">模型与配音</th>
                <th className="px-2.5 py-3 font-medium">创建时间</th>
                <th className="px-2.5 py-3 font-medium">耗时</th>
                <th className="px-2.5 py-3 font-medium">{debugMode ? '产物' : '状态'}</th>
                <th className="whitespace-nowrap px-4 py-3 text-left font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {filteredRuns.map((r) => {
                const m = r.artifacts.milestones;
                const totalText = formatDurationMs(r.timings?.totalMs);
                const isEditing = rowAction.kind === 'renaming' && rowAction.runId === r.id;
                const isConfirmDelete =
                  rowAction.kind === 'confirm_delete' && rowAction.runId === r.id;
                const runView = deriveRunState(r, busyMap[r.id]);
                const projectTitle = r.title || r.taskName;
                const coverUrl = r.artifacts.coverImage
                  ? api.fileUrl(r.id, r.artifacts.coverImage)
                  : null;
                const videoLenText = formatVideoSec(r.artifacts.durationSec);
                const openProjectSmart = () => {
                  setActiveRunId(r.id);
                  setPipelineStep(runView.targetPipelineStep);
                  setActiveNav('pipeline');
                  if (runView.targetPipelineStep === 2 && runView.canOpenEditor) {
                    void ensureEditor(r, false);
                  }
                };
                return (
                  <tr key={r.id} className="hover:bg-[var(--bg-hover)]/60">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          disabled={!m.hasVideo}
                          checked={compareIds.includes(r.id)}
                          onChange={() => toggleCompareId(r.id)}
                          title={m.hasVideo ? '勾选用于 A/B 并排对比' : '导出成片后可参与对比'}
                          aria-label={`勾选对比 ${projectTitle}`}
                          className="h-3.5 w-3.5 shrink-0 accent-[var(--accent)] cursor-pointer disabled:cursor-not-allowed disabled:opacity-30"
                        />
                        <button
                          type="button"
                          onClick={openProjectSmart}
                          title={`打开「${projectTitle}」`}
                          className="relative h-10 w-[72px] shrink-0 overflow-hidden rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] transition-opacity hover:opacity-85 cursor-pointer"
                        >
                          {coverUrl ? (
                            <img
                              src={coverUrl}
                              alt={projectTitle}
                              loading="lazy"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-[var(--fg-muted)]">
                              <Film size={15} />
                            </div>
                          )}
                          {videoLenText && (
                            <span className="absolute right-1 bottom-1 rounded bg-black/75 px-1 py-0.2 font-mono text-[10px] leading-tight text-white">
                              {videoLenText}
                            </span>
                          )}
                        </button>
                        {isEditing ? (
                          <div className="flex items-center gap-1.5">
                            <Input
                              className="h-8 w-56 text-sm"
                              value={rowAction.kind === 'renaming' ? rowAction.draft : ''}
                              autoFocus
                              onChange={(e) =>
                                setRowAction({ kind: 'renaming', runId: r.id, draft: e.target.value })
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void handleCommitRename(r.id);
                                if (e.key === 'Escape') setRowAction({ kind: 'idle' });
                              }}
                            />
                            <Button
                              size="icon"
                              variant="default"
                              className="h-8 w-8"
                              onClick={() => void handleCommitRename(r.id)}
                            >
                              <Check size={13} />
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-8 w-8"
                              onClick={() => setRowAction({ kind: 'idle' })}
                            >
                              <X size={13} />
                            </Button>
                          </div>
                        ) : (
                          <div className="group/title flex min-w-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={openProjectSmart}
                              className="max-w-[155px] xl:max-w-[220px] truncate text-left text-sm font-medium text-[var(--fg)] hover:text-[var(--accent)] cursor-pointer"
                              title={projectTitle}
                            >
                              {projectTitle}
                            </button>
                            {runView.isBusy ? (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                                <Loader2 size={10} className="animate-spin" />
                                {runView.activeStepLabel}
                              </span>
                            ) : runView.phase === 'failed' ? (
                              <span
                                className="inline-flex shrink-0 items-center rounded-full bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-600"
                                title={
                                  m.hasSource
                                    ? `${r.error || '上次导出失败'}（可进剪辑台重试）`
                                    : r.error || '执行失败'
                                }
                              >
                                {m.hasSource ? '导出失败' : '失败'}
                              </span>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => {
                                setRowAction({ kind: 'renaming', runId: r.id, draft: projectTitle });
                              }}
                              className="opacity-35 transition-opacity group-hover/title:opacity-100 text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
                              title="重命名标题"
                            >
                              <Pencil size={12} />
                            </button>
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-2.5 py-2.5">
                      <div className="flex flex-col gap-0.5">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="max-w-[140px] xl:max-w-[180px] truncate font-mono text-xs text-[var(--fg-secondary)]"
                            title={r.modelName}
                          >
                            {shortModelLabel(r.modelName)}
                          </span>
                          {r.reasoningEffort && r.reasoningEffort !== 'default' && (
                            <span
                              className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--fg-muted)]"
                              title={`思考强度：${EFFORT_SHORT[r.reasoningEffort]}`}
                            >
                              思考:{EFFORT_SHORT[r.reasoningEffort]}
                            </span>
                          )}
                        </div>
                        {r.ttsModelName && (
                          <span
                            className="max-w-[140px] xl:max-w-[180px] truncate text-[11px] text-[var(--fg-muted)]"
                            title={`配音：${r.ttsModelName}`}
                          >
                            配音 · {r.ttsModelName}
                          </span>
                        )}
                      </div>
                    </td>
                    <td
                      className="whitespace-nowrap px-2.5 py-2.5 font-mono text-xs text-[var(--fg-secondary)]"
                      title={formatDateTime(r.createdAt)}
                    >
                      {formatDateShort(r.createdAt)}
                    </td>
                    <td
                      className="whitespace-nowrap px-2.5 py-2.5 font-mono text-xs text-[var(--fg-secondary)]"
                      title={timingTooltip(r.timings)}
                    >
                      <div>
                        {totalText === '—' ? (
                          <span className="text-[var(--fg-muted)]">—</span>
                        ) : (
                          <span className="inline-flex items-center gap-1">
                            <Clock size={12} className="text-[var(--fg-muted)]" />
                            {totalText}
                          </span>
                        )}
                      </div>
                      {r.artifacts.sizeBytes ? (
                        <div className="mt-0.5 text-[11px] text-[var(--fg-muted)]">
                          {formatBytesShort(r.artifacts.sizeBytes)}
                        </div>
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-2.5">
                      <div className="flex flex-nowrap items-center gap-1">
                        {debugMode ? (
                          <>
                            {m.hasBrief && <Badge>Brief</Badge>}
                            {m.hasSource && <Badge>源码</Badge>}
                            {m.hasVideo && <Badge variant="success">MP4</Badge>}
                          </>
                        ) : (
                          <>
                            {m.hasVideo ? (
                              <Badge variant="success">已成片</Badge>
                            ) : m.hasSource ? (
                              <Badge>可剪辑</Badge>
                            ) : runView.isBusy ? (
                              <Badge variant="info">{runView.activeStepLabel}</Badge>
                            ) : (
                              <Badge>未完成</Badge>
                            )}
                          </>
                        )}
                        {(r.enhancements?.length || 0) > 0 && (
                          <span
                            className="inline-flex cursor-help"
                            onMouseEnter={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              const flipUp = window.innerHeight - rect.bottom < 220;
                              setHoveredEnh({
                                ids: r.enhancements!,
                                left: Math.min(rect.left, window.innerWidth - 332),
                                top: flipUp ? rect.top - 8 : rect.bottom + 8,
                                flipUp,
                              });
                            }}
                            onMouseLeave={() => setHoveredEnh(null)}
                          >
                            <Badge variant="info">增强 ×{r.enhancements!.length}</Badge>
                          </span>
                        )}
                      </div>
                      {(r.enhancements?.length || 0) > 0 && (
                        <div className="mt-1 max-w-[215px] truncate text-[11px] text-[var(--fg-muted)]">
                          {r.enhancements!
                            .slice(0, 3)
                            .map((id) => catalogMap.get(id)?.shortName || id)
                            .join(' · ')}
                          {r.enhancements!.length > 3 ? ` +${r.enhancements!.length - 3}` : ''}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <div className="inline-flex items-center gap-1">
                        {m.hasVideo && (
                          <Button
                            size="sm"
                            variant="default"
                            onClick={() => {
                              setActiveRunId(r.id);
                              setPipelineStep(3);
                              setActiveNav('pipeline');
                            }}
                          >
                            <Film size={12} /> 播放成片
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant={m.hasVideo ? 'outline' : 'default'}
                          onClick={() => {
                            setActiveRunId(r.id);
                            setPipelineStep(2);
                            setActiveNav('pipeline');
                            if (runView.canOpenEditor) {
                              void ensureEditor(r, false);
                            }
                          }}
                        >
                          <PlaySquare size={12} /> {runView.isBusy ? '查看进度' : '剪辑台'}
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label="复用配置再做一支"
                          title="复用文档与配置，在创作页微调重做"
                          onClick={async () => {
                            const hasDoc = await loadDraftFromRun(r);
                            pushToast(
                              hasDoc
                                ? `已载入「${projectTitle}」的文档与配置，可微调后重新制作`
                                : `已载入「${projectTitle}」的配置，可微调后重新制作`,
                              'success'
                            );
                          }}
                        >
                          <Copy size={13} />
                        </Button>
                        {isConfirmDelete ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="border-red-500/40 text-red-600 hover:bg-red-500/10"
                            onClick={async () => {
                              setRowAction({ kind: 'idle' });
                              try {
                                await api.deleteRun(r.id);
                                await refreshState();
                                pushToast('已删除项目及其生成文件', 'success');
                              } catch (err) {
                                pushToast((err as Error).message, 'error');
                              }
                            }}
                          >
                            确认删除
                          </Button>
                        ) : (
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label="删除项目"
                            title={runView.isBusy ? '任务运行中，结束后才能删除' : '删除项目及其生成文件'}
                            disabled={runView.isBusy}
                            onClick={() => setRowAction({ kind: 'confirm_delete', runId: r.id })}
                          >
                            <Trash2 size={13} />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Side-by-Side A/B Video Comparison Modal */}
      {compareOpen && compareRuns.length === 2 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
          onClick={() => setCompareOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="成片并排对比"
            className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--bg)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex h-13 shrink-0 items-center justify-between border-b border-[var(--border)] px-5">
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--fg)]">
                  <Columns2 size={15} /> 成片 A/B 并排对比
                </div>
                <Button size="sm" variant="outline" onClick={handleToggleSyncPlay}>
                  {syncPlaying ? <Pause size={12} /> : <Play size={12} />}
                  {syncPlaying ? '同步暂停' : '同步播放'}
                </Button>
              </div>
              <button
                type="button"
                aria-label="关闭对比"
                onClick={() => {
                  setSyncPlaying(false);
                  setCompareOpen(false);
                }}
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--fg-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)] cursor-pointer"
              >
                <X size={15} />
              </button>
            </div>
            <div className="grid flex-1 grid-cols-1 gap-4 overflow-y-auto p-5 lg:grid-cols-2">
              {compareRuns.map((run, idx) => {
                const label = idx === 0 ? 'A' : 'B';
                const videoRel = run.artifacts.files.videos[0];
                const videoSrc = videoRel ? api.fileUrl(run.id, videoRel) : null;
                const title = run.title || run.taskName;
                const lenText = formatVideoSec(run.artifacts.durationSec);
                const pluginNames = (run.enhancements || []).map(
                  (id) => state.enhancementsCatalog?.find((c) => c.id === id)?.shortName || id
                );
                return (
                  <div
                    key={run.id}
                    className="flex flex-col gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] font-mono text-[11px] font-semibold text-[var(--accent-fg)]">
                          {label}
                        </span>
                        <span className="truncate text-sm font-semibold text-[var(--fg)]" title={title}>
                          {title}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setCompareOpen(false);
                          setActiveRunId(run.id);
                          setPipelineStep(3);
                          setActiveNav('pipeline');
                        }}
                      >
                        进入成片页
                      </Button>
                    </div>
                    <div className="aspect-video w-full overflow-hidden rounded-lg border border-[var(--border)] bg-black">
                      {videoSrc ? (
                        <video
                          ref={(el) => {
                            compareVideoRefs.current[idx] = el;
                          }}
                          controls
                          className="h-full w-full"
                          src={videoSrc}
                          onPause={() => setSyncPlaying(false)}
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center text-xs text-zinc-400">
                          无成片文件
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--fg-secondary)]">
                      {lenText && <Badge>时长 {lenText}</Badge>}
                      <Badge>耗时 {formatDurationMs(run.timings?.totalMs)}</Badge>
                      <Badge>{shortModelLabel(run.modelName)}</Badge>
                      {pluginNames.length === 0 ? (
                        <Badge>原生默认</Badge>
                      ) : (
                        pluginNames.map((name) => (
                          <Badge key={name} variant="info">
                            {name}
                          </Badge>
                        ))
                      )}
                    </div>
                    {run.notes.feeling && (
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--fg-secondary)]">
                        备注：{run.notes.feeling}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {hoveredEnh && (
        <div
          className="pointer-events-none fixed z-50 w-[304px] rounded-xl border border-[var(--border)] bg-[var(--bg-elevated,white)] p-3 shadow-xl"
          style={{
            left: `${Math.max(12, hoveredEnh.left)}px`,
            top: `${hoveredEnh.top}px`,
            transform: hoveredEnh.flipUp ? 'translateY(-100%)' : undefined,
          }}
        >
          <div className="mb-2 flex items-center justify-between text-[11px] font-semibold text-[var(--fg-secondary)]">
            <span>已启用增强插件</span>
            <span className="font-mono text-[var(--fg-muted)]">{hoveredEnh.ids.length} 项</span>
          </div>
          <div className="space-y-1.5">
            {hoveredEnh.ids.map((id) => {
              const meta = catalogMap.get(id);
              return (
                <div key={id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-medium text-[var(--fg)]">
                    {meta?.name || id}
                  </span>
                  {meta?.stage && (
                    <span className="shrink-0 rounded bg-[var(--bg-muted,#f4f4f5)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--fg-muted)]">
                      {meta.stage}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
