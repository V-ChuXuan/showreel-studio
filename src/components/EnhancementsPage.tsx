import { useMemo, useState } from 'react';
import { Power, PowerOff, Puzzle, Sparkles } from 'lucide-react';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { Badge, Button } from './ui/primitives';
import { cn } from '../lib/utils';

type StageGroup = 'all' | 'content' | 'audio' | 'export';

const STAGE_LABEL: Record<string, string> = {
  brief: '脚本与画面',
  scene: '脚本与画面',
  'brief+scene': '脚本与画面',
  audio: '音频混音',
  render_mp4: '导出与质检',
  qa: '导出与质检',
};

function matchStageGroup(stage: string, group: StageGroup): boolean {
  if (group === 'all') return true;
  if (group === 'content') return stage === 'brief' || stage === 'scene' || stage === 'brief+scene';
  if (group === 'audio') return stage === 'audio';
  if (group === 'export') return stage === 'render_mp4' || stage === 'qa';
  return true;
}

export function EnhancementsPage() {
  const {
    state,
    debugMode,
    creatorDraft,
    disabledEnhancements,
    setPluginEnabled,
    setDisabledEnhancements,
    setActiveNav,
    setPipelineStep,
    pushToast,
  } = useWorkbenchStore();

  const [stageGroup, setStageGroup] = useState<StageGroup>('all');
  const catalog = state.enhancementsCatalog || [];
  const hasAsrModel = useMemo(
    () => state.models.some((m) => m.role === 'asr'),
    [state.models]
  );
  const disabledSet = useMemo(() => new Set(disabledEnhancements), [disabledEnhancements]);
  const enabledCount = catalog.filter((item) => !disabledSet.has(item.id)).length;

  const filtered = useMemo(
    () => catalog.filter((item) => matchStageGroup(item.stage, stageGroup)),
    [catalog, stageGroup]
  );

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg)]">
      {/* Top Action Bar */}
      <div className="flex h-14 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-6">
        <div className="flex items-center gap-2.5">
          <Badge variant={enabledCount > 0 ? 'info' : 'default'}>
            可用插件库 · 已开放 {enabledCount} / {catalog.length} 项
          </Badge>
          <span className="hidden text-xs text-[var(--fg-muted)] sm:inline">
            此处控制制作页可选用的插件范围，具体勾选在「视频制作」中按需配置
          </span>
        </div>

        <div className="flex items-center gap-2">
          {enabledCount < catalog.length && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setDisabledEnhancements([]);
                pushToast('已启用全部增强插件', 'success');
              }}
            >
              <Power size={13} /> 全部启用
            </Button>
          )}
          {enabledCount > 0 && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setDisabledEnhancements(catalog.map((c) => c.id));
                pushToast('已停用全部增强插件，当前为纯原生模式', 'success');
              }}
            >
              <PowerOff size={13} /> 全部停用
            </Button>
          )}
          <Button
            size="sm"
            variant="default"
            onClick={() => {
              setPipelineStep(1);
              setActiveNav('pipeline');
            }}
          >
            <Sparkles size={13} /> 前往视频制作
          </Button>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto">
        <div className="flex w-full flex-col gap-5 px-6 py-6">
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--fg-secondary)]">
                <Puzzle size={13} />
                <span>插件列表</span>
              </div>
              <div className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-0.5">
                {(
                  [
                    ['all', '全部'],
                    ['content', '脚本与画面'],
                    ['audio', '音频混音'],
                    ['export', '导出与质检'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setStageGroup(val)}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                      stageGroup === val
                        ? 'bg-[var(--bg)] text-[var(--fg)] shadow-2xs'
                        : 'text-[var(--fg-secondary)] hover:text-[var(--fg)]'
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border)] p-8 text-center text-xs text-[var(--fg-muted)]">
                当前分类下暂无插件
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {filtered.map((item) => {
                  const enabled = !disabledSet.has(item.id);
                  const usedInDraft = enabled && creatorDraft.enhancements.includes(item.id);
                  return (
                    <div
                      key={item.id}
                      className={cn(
                        'flex flex-col gap-2 rounded-xl border p-4 transition-colors',
                        enabled
                          ? 'border-[var(--border)] bg-[var(--bg)]'
                          : 'border-[var(--border)] bg-[var(--bg-subtle)]/60 opacity-65'
                      )}
                    >
                      <div className="flex w-full items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-[var(--fg)]">
                              {item.name}
                            </span>
                            <Badge variant={enabled ? 'default' : 'default'}>
                              {STAGE_LABEL[item.stage] || item.stage}
                            </Badge>
                            {item.id === 'asr_exact_timestamps' && !hasAsrModel && (
                              <Badge variant="warning">需先配置 ASR</Badge>
                            )}
                            {usedInDraft && <Badge variant="info">本次制作已选</Badge>}
                          </div>
                          {debugMode && (
                            <div className="mt-0.5 font-mono text-[11px] text-[var(--fg-muted)]">
                              {item.id}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={enabled}
                          aria-label={`${enabled ? '停用' : '启用'} ${item.name}`}
                          onClick={() => setPluginEnabled(item.id, !enabled)}
                          className={cn(
                            'relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer',
                            enabled ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                          )}
                        >
                          <span
                            className={cn(
                              'inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform',
                              enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                            )}
                          />
                        </button>
                      </div>
                      <p className="text-xs leading-relaxed text-[var(--fg-secondary)]">
                        {item.description}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
