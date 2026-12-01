import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Loader2,
  Pause,
  Play,
  Radio,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import { RunLogLine } from '../types';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { Badge, Button, Select } from './ui/primitives';
import { cn } from '../lib/utils';
import {
  deriveRunState,
  deriveStepStatus,
  formatDurationMs,
  STEP_LABELS,
} from '../lib/runState';

const PIPELINE_STEPS = ['brief', 'audio', 'scene', 'render_mp4', 'qa'] as const;

type StepFilter = 'all' | 'error' | 'brief' | 'audio' | 'scene' | 'render_mp4' | 'qa';

const STEP_FILTER_OPTIONS: { id: StepFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'error', label: '仅错误' },
  { id: 'brief', label: '策划' },
  { id: 'audio', label: '配音与混音' },
  { id: 'scene', label: '画面' },
  { id: 'render_mp4', label: '导出' },
  { id: 'qa', label: '质检' },
];

function isErrorLine(text: string): boolean {
  return /✗|失败|error|fail|异常|超时/i.test(text);
}

export function LogsPage() {
  const {
    liveLines,
    liveConnected,
    state,
    busyMap,
    clearLogs,
    setActiveRunId,
    setPipelineStep,
    setActiveNav,
    pushToast,
  } = useWorkbenchStore();
  const [selectedRunId, setSelectedRunId] = useState<string>('all');
  const [stepFilter, setStepFilter] = useState<StepFilter>('all');
  const [query, setQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const [historyLines, setHistoryLines] = useState<RunLogLine[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [expandedStep, setExpandedStep] = useState<{ runId: string; step: string } | null>(null);
  const liveEndRef = useRef<HTMLDivElement | null>(null);

  const runMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of state.runs) {
      map.set(r.id, r.title || r.taskName);
    }
    return map;
  }, [state.runs]);

  useEffect(() => {
    if (selectedRunId === 'all') {
      setHistoryLines([]);
      return;
    }
    let cancelled = false;
    setLoadingHistory(true);
    api
      .getRunLogs(selectedRunId)
      .then((res) => {
        if (!cancelled) setHistoryLines(res.lines || []);
      })
      .catch(() => {
        if (!cancelled) setHistoryLines([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingHistory(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRunId]);

  const mergedLines = useMemo(() => {
    if (selectedRunId === 'all') return liveLines;
    const liveForRun = liveLines.filter((l) => l.runId === selectedRunId);
    if (historyLines.length === 0) return liveForRun;
    const seen = new Set(historyLines.map((l) => `${l.time}|${l.step}|${l.text}`));
    const extra = liveForRun.filter((l) => !seen.has(`${l.time}|${l.step}|${l.text}`));
    return [...historyLines, ...extra];
  }, [selectedRunId, historyLines, liveLines]);

  const filteredLines = useMemo(() => {
    const q = query.trim().toLowerCase();
    return mergedLines.filter((line) => {
      if (stepFilter === 'error' && !isErrorLine(line.text)) return false;
      if (stepFilter !== 'all' && stepFilter !== 'error' && line.step !== stepFilter) return false;
      if (q) {
        const title = (line.runTitle || (line.runId ? runMap.get(line.runId) : '') || '').toLowerCase();
        if (
          !line.text.toLowerCase().includes(q) &&
          !line.step.toLowerCase().includes(q) &&
          !title.includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [mergedLines, stepFilter, query, runMap]);

  const visibleRuns = useMemo(() => {
    if (selectedRunId === 'all') return state.runs.slice(0, 12);
    return state.runs.filter((r) => r.id === selectedRunId);
  }, [state.runs, selectedRunId]);

  useEffect(() => {
    if (autoScroll) {
      liveEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [filteredLines.length, autoScroll]);

  const handleCopyLogs = async () => {
    if (filteredLines.length === 0) return;
    const text = filteredLines
      .map((line) => {
        const projectName = line.runTitle || (line.runId ? runMap.get(line.runId) : '') || '';
        const prefix = [line.time, projectName ? `(${projectName})` : '', `[${STEP_LABELS[line.step] || line.step}]`]
          .filter(Boolean)
          .join(' ');
        return `${prefix} ${line.text}`;
      })
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      pushToast(`已复制 ${filteredLines.length} 行日志`, 'success');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      pushToast('复制失败，请检查剪贴板权限', 'error');
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-[var(--border)] bg-[var(--bg)] px-6">
        <div className="flex items-center gap-3">
          <Badge variant={liveConnected ? 'success' : 'default'}>
            <Radio size={11} className={liveConnected ? 'animate-pulse' : ''} />
            {liveConnected ? '实时流已连接' : '连接中'}
          </Badge>
          <div className="w-64">
            <Select
              className="h-8 text-xs"
              value={selectedRunId}
              onChange={(e) => setSelectedRunId(e.target.value)}
            >
              <option value="all">全部任务实时流（{state.runs.length}）</option>
              {state.runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title || r.taskName} · {r.createdAt.slice(5, 16).replace('T', ' ')}
                </option>
              ))}
            </Select>
          </div>
          {selectedRunId !== 'all' && (
            <span className="text-xs text-[var(--fg-muted)]">
              {loadingHistory ? '正在读取历史日志...' : '已合并磁盘持久化日志与实时流'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setAutoScroll((v) => !v)}
          >
            {autoScroll ? <Pause size={12} /> : <Play size={12} />}
            {autoScroll ? '暂停滚屏' : '恢复滚屏'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={filteredLines.length === 0}
            onClick={handleCopyLogs}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? '已复制' : '复制日志'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={liveLines.length === 0}
            onClick={clearLogs}
          >
            <Trash2 size={12} /> 清空实时流
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto flex max-w-5xl flex-col gap-6">
          {/* Structured Per-Task Stage Status */}
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="text-xs font-medium text-[var(--fg-muted)]">
                任务阶段状态（点击任意步骤可展开明细）
              </div>
              {selectedRunId === 'all' && state.runs.length > 0 && (
                <div className="text-[11px] text-[var(--fg-muted)]">
                  在上方选择具体任务可回溯该任务的完整磁盘日志
                </div>
              )}
            </div>
            {visibleRuns.length === 0 ? (
              <div className="rounded-xl border border-[var(--border)] py-8 text-center text-sm text-[var(--fg-muted)]">
                暂无任务记录
              </div>
            ) : (
              visibleRuns.map((run) => {
                const title = run.title || run.taskName;
                const view = deriveRunState(run, busyMap[run.id]);
                const statusBadge =
                  view.phase === 'generating' || view.phase === 'exporting' ? (
                    <Badge variant="info">
                      <Loader2 size={11} className="animate-spin" />
                      {view.activeStepLabel || '运行中'}
                    </Badge>
                  ) : view.phase === 'failed' ? (
                    <Badge variant="danger">
                      <XCircle size={11} /> 失败
                    </Badge>
                  ) : view.phase === 'done' ? (
                    <Badge variant="success">
                      <CheckCircle2 size={11} /> 成片完成
                    </Badge>
                  ) : view.phase === 'ready' ? (
                    <Badge variant="success">
                      <CheckCircle2 size={11} /> 可剪辑预览
                    </Badge>
                  ) : (
                    <Badge>未完成</Badge>
                  );

                const activeExpandedStep =
                  expandedStep && expandedStep.runId === run.id ? expandedStep.step : null;
                const expandedRec = activeExpandedStep ? run.steps?.[activeExpandedStep] : null;

                return (
                  <div
                    key={run.id}
                    className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="truncate text-sm font-medium text-[var(--fg)]" title={title}>
                          {title}
                        </span>
                        {statusBadge}
                        <span className="font-mono text-xs text-[var(--fg-muted)]">
                          {run.modelName}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        {selectedRunId !== run.id && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setSelectedRunId(run.id)}
                          >
                            查看日志
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setActiveRunId(run.id);
                            setPipelineStep(run.artifacts.milestones.hasVideo ? 3 : 2);
                            setActiveNav('pipeline');
                          }}
                        >
                          打开任务
                        </Button>
                      </div>
                    </div>

                    {/* Step-by-step clickable pills */}
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {PIPELINE_STEPS.map((stepKey) => {
                        const rec = run.steps?.[stepKey];
                        const elapsed =
                          rec?.elapsedMs ||
                          run.timings?.[stepKey as keyof NonNullable<typeof run.timings>];
                        const st = deriveStepStatus(run, stepKey, view.activeStep);
                        const isExpanded = activeExpandedStep === stepKey;
                        const hasDetail = Boolean(rec?.error || rec?.summary);

                        return (
                          <button
                            key={stepKey}
                            type="button"
                            onClick={() =>
                              setExpandedStep(
                                isExpanded ? null : { runId: run.id, step: stepKey }
                              )
                            }
                            className={cn(
                              'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors cursor-pointer',
                              isExpanded && 'ring-1 ring-[var(--accent)]',
                              st === 'running'
                                ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]'
                                : st === 'done'
                                ? 'border-emerald-500/25 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400'
                                : st === 'failed'
                                ? 'border-red-500/30 bg-red-500/5 text-red-600'
                                : 'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--fg-muted)]'
                            )}
                          >
                            {st === 'running' && <Loader2 size={11} className="animate-spin" />}
                            {st === 'done' && <CheckCircle2 size={11} />}
                            {st === 'failed' && <XCircle size={11} />}
                            {st === 'pending' && <Clock size={11} />}
                            <span>{STEP_LABELS[stepKey]}</span>
                            {elapsed ? (
                              <span className="font-mono text-[11px] opacity-75">
                                {formatDurationMs(elapsed)}
                              </span>
                            ) : null}
                            {hasDetail && (
                              <ChevronDown
                                size={11}
                                className={cn('opacity-60 transition-transform', isExpanded && 'rotate-180')}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {activeExpandedStep && (
                      <div className="mt-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2.5 text-xs">
                        <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--fg-muted)]">
                          <span className="font-medium text-[var(--fg)]">
                            {STEP_LABELS[activeExpandedStep] || activeExpandedStep} · 执行明细
                          </span>
                          {expandedRec?.endedAt && (
                            <span className="font-mono">
                              结束于 {new Date(expandedRec.endedAt).toLocaleString('zh-CN', { hour12: false })}
                            </span>
                          )}
                        </div>
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--fg-secondary)]">
                          {expandedRec?.error ||
                            expandedRec?.summary ||
                            (activeExpandedStep === 'qa' && run.lastQaOutput
                              ? run.lastQaOutput
                              : '该步骤暂无更多文本输出')}
                        </pre>
                      </div>
                    )}

                    {run.error && (
                      <div className="mt-2.5 rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2 font-mono text-xs text-red-600">
                        {run.error}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Log Stream with Stage Filter & Search */}
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {STEP_FILTER_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setStepFilter(opt.id)}
                    className={cn(
                      'rounded-md border px-2 py-1 text-xs transition-colors cursor-pointer',
                      stepFilter === opt.id
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'border-[var(--border)] bg-[var(--bg)] text-[var(--fg-secondary)] hover:text-[var(--fg)]'
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
                <span className="ml-1 text-xs text-[var(--fg-muted)]">
                  {filteredLines.length} / {mergedLines.length} 行
                </span>
              </div>

              <div className="flex w-56 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1">
                <Search size={12} className="shrink-0 text-[var(--fg-muted)]" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索日志关键词..."
                  className="w-full bg-transparent text-xs text-[var(--fg)] outline-none placeholder:text-[var(--fg-muted)]"
                />
              </div>
            </div>

            <div className="max-h-[420px] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--code-bg)] p-3 font-mono text-xs leading-relaxed">
              {filteredLines.length === 0 ? (
                <div className="py-8 text-center text-[var(--fg-muted)]">
                  {mergedLines.length === 0
                    ? selectedRunId === 'all'
                      ? '发起视频制作或导出后，此处实时输出进度；也可在上方选择历史任务回溯日志'
                      : '该任务暂无持久化日志记录'
                    : '当前筛选条件下没有匹配的日志'}
                </div>
              ) : (
                filteredLines.map((line) => {
                  const projectName = line.runTitle || (line.runId ? runMap.get(line.runId) : '') || '';
                  const err = isErrorLine(line.text);
                  return (
                    <div
                      key={line.id}
                      className={cn(
                        'flex items-start gap-2 rounded px-1 py-0.5',
                        err ? 'bg-red-500/8 text-red-500' : 'text-[var(--fg-secondary)]'
                      )}
                    >
                      <span className="shrink-0 text-[var(--fg-muted)]">{line.time || '--:--:--'}</span>
                      {projectName && selectedRunId === 'all' && (
                        <span className="max-w-[140px] shrink-0 truncate rounded bg-[var(--bg)] px-1.5 text-[11px] text-[var(--fg-secondary)]">
                          {projectName}
                        </span>
                      )}
                      <span className="shrink-0 text-[var(--accent)]">
                        [{STEP_LABELS[line.step] || line.step}]
                      </span>
                      <span className={cn('break-all', err ? 'text-red-500' : 'text-[var(--fg)]')}>
                        {line.text}
                      </span>
                    </div>
                  );
                })
              )}
              <div ref={liveEndRef} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
