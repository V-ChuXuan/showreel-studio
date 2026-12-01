import { useEffect } from 'react';
import {
  AlertTriangle,
  Bug,
  CheckCircle2,
  Cpu,
  Film,
  FolderClock,
  Loader2,
  Moon,
  Puzzle,
  ScrollText,
  Sun,
  Terminal,
  Workflow,
  XCircle,
} from 'lucide-react';
import { AccentColor, MainNav, useWorkbenchStore } from './store/useWorkbenchStore';
import { PipelinePage } from './components/PipelinePage';
import { ProjectsPage } from './components/ProjectsPage';
import { LogsPage } from './components/LogsPage';
import { ModelsEnvPage } from './components/ModelsEnvPage';
import { EnhancementsPage } from './components/EnhancementsPage';
import { Badge } from './components/ui/primitives';
import { cn } from './lib/utils';
import { deriveRunState } from './lib/runState';

const NAV_GROUPS: {
  title: string;
  items: { id: MainNav; label: string; icon: typeof Workflow; debugOnly?: boolean }[];
}[] = [
  {
    title: '工作区',
    items: [
      { id: 'pipeline', label: '视频制作', icon: Workflow },
      { id: 'projects', label: '历史项目', icon: FolderClock },
      { id: 'logs', label: '运行日志', icon: ScrollText, debugOnly: true },
    ],
  },
  {
    title: '配置',
    items: [
      { id: 'models', label: '模型配置', icon: Cpu },
      { id: 'enhancements', label: '增强插件', icon: Puzzle },
      { id: 'env', label: '环境检测', icon: Terminal, debugOnly: true },
    ],
  },
];

const ACCENTS: { id: AccentColor; color: string; label: string }[] = [
  { id: 'zinc', color: '#18181b', label: '石墨' },
  { id: 'blue', color: '#2563eb', label: '钴蓝' },
  { id: 'amber', color: '#d97706', label: '琥珀' },
  { id: 'emerald', color: '#059669', label: '翠绿' },
];

export default function App() {
  const {
    activeNav,
    theme,
    accent,
    debugMode,
    state,
    env,
    backendError,
    busyMap,
    liveLines,
    toasts,
    disabledEnhancements,
    setActiveNav,
    setActiveRunId,
    setPipelineStep,
    setTheme,
    setAccent,
    setDebugMode,
    refreshState,
    refreshEnv,
    pushLiveLine,
    setLiveConnected,
  } = useWorkbenchStore();

  useEffect(() => {
    refreshState();
    refreshEnv();
  }, [refreshState, refreshEnv]);

  useEffect(() => {
    const es = new EventSource('/api/logs/stream');
    es.onopen = () => setLiveConnected(true);
    es.onerror = () => setLiveConnected(false);
    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data);
        if (parsed?.type === 'state') {
          void refreshState();
          return;
        }
        if (parsed?.text) pushLiveLine(parsed);
      } catch {
        // ignore non-json heartbeat
      }
    };
    return () => {
      es.close();
      setLiveConnected(false);
    };
  }, [pushLiveLine, setLiveConnected, refreshState]);

  const runningEntries = state.runs
    .map((r) => ({ run: r, view: deriveRunState(r, busyMap[r.id]) }))
    .filter(({ view }) => view.isBusy)
    .map(({ run, view }) => ({
      runId: run.id,
      stepLabel: view.activeStepLabel,
      targetStep: view.targetPipelineStep,
      title: run.title || run.taskName || '视频任务',
    }));

  const currentLabel =
    NAV_GROUPS.flatMap((g) => g.items).find((i) => i.id === activeNav)?.label || '';

  return (
    <div className="flex h-screen overflow-hidden bg-[var(--bg)] text-[var(--fg)]">
      {/* Grouped Flat Sidebar */}
      <aside className="flex w-56 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-subtle)]">
        <div className="flex h-14 items-center gap-2.5 border-b border-[var(--border)] px-5">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-fg)]">
            <Film size={15} />
          </div>
          <span className="text-[15px] font-semibold tracking-tight">Showreel Studio</span>
        </div>

        <nav className="flex flex-1 flex-col gap-6 overflow-y-auto px-3 py-5">
          {NAV_GROUPS.map((group) => {
            const visibleItems = group.items.filter((i) => !i.debugOnly || debugMode);
            if (visibleItems.length === 0) return null;
            return (
              <div key={group.title} className="flex flex-col gap-1">
                <div className="px-3 pb-1 text-xs font-medium text-[var(--fg-muted)]">
                  {group.title}
                </div>
                {visibleItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeNav === item.id;
                  let count: number | null = null;
                  if (item.id === 'projects') count = state.runs.length;
                  if (item.id === 'logs' && liveLines.length > 0) count = liveLines.length;
                  if (item.id === 'models') count = state.models.length;
                  if (item.id === 'enhancements') {
                    const total = state.enhancementsCatalog?.length || 0;
                    if (total > 0) {
                      const disabledSet = new Set(disabledEnhancements);
                      count = (state.enhancementsCatalog || []).filter(
                        (p) => !disabledSet.has(p.id)
                      ).length;
                    }
                  }

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveNav(item.id)}
                      className={cn(
                        'flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors cursor-pointer',
                        active
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'text-[var(--fg-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)]'
                      )}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon size={16} />
                        {item.label}
                      </span>
                      {count !== null && (
                        <span
                          className={cn(
                            'font-mono text-xs',
                            active ? 'opacity-80' : 'text-[var(--fg-muted)]'
                          )}
                        >
                          {count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        {/* Debug Mode Toggle Row + Theme Footer */}
        <div className="border-t border-[var(--border)] px-3 py-2">
          <button
            type="button"
            role="switch"
            aria-checked={debugMode}
            onClick={() => setDebugMode(!debugMode)}
            className={cn(
              'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer',
              debugMode
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--fg-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)]'
            )}
          >
            <span className="flex items-center gap-2">
              <Bug size={13} />
              <span>调试模式</span>
            </span>
            <span
              className={cn(
                'relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors',
                debugMode ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
              )}
            >
              <span
                className={cn(
                  'inline-block h-3 w-3 rounded-full bg-white shadow-xs transition-transform',
                  debugMode ? 'translate-x-3.5' : 'translate-x-0.5'
                )}
              />
            </span>
          </button>
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border)] px-3.5 py-2.5">
          <div className="flex items-center gap-1.5" role="group" aria-label="主题色">
            {ACCENTS.map((a) => (
              <button
                key={a.id}
                type="button"
                title={a.label}
                aria-label={a.label}
                onClick={() => setAccent(a.id)}
                className={cn(
                  'h-4 w-4 rounded-full transition-transform cursor-pointer',
                  accent === a.id && 'ring-2 ring-offset-2 ring-[var(--accent)] ring-offset-[var(--bg-subtle)]'
                )}
                style={{ backgroundColor: a.color }}
              />
            ))}
          </div>

          <button
            type="button"
            title={theme === 'light' ? '切换深色' : '切换浅色'}
            aria-label={theme === 'light' ? '切换深色' : '切换浅色'}
            onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--bg)] text-[var(--fg-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)] cursor-pointer"
          >
            {theme === 'light' ? <Moon size={13} /> : <Sun size={13} />}
          </button>
        </div>
      </aside>

      {/* Full-Bleed Main Column */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--bg)] px-6">
          <span className="text-[15px] font-semibold text-[var(--fg)]">{currentLabel}</span>

          <div className="flex items-center gap-2">
            {runningEntries.length > 0 && (
              <div className="flex items-center gap-1.5">
                {runningEntries.slice(0, 3).map((item) => (
                  <button
                    key={item.runId}
                    type="button"
                    onClick={() => {
                      setActiveRunId(item.runId);
                      setPipelineStep(item.targetStep);
                      setActiveNav('pipeline');
                    }}
                    title={`点击查看「${item.title}」进度`}
                    className="inline-flex h-7 max-w-[200px] items-center gap-1.5 rounded-full border border-[var(--accent)]/30 bg-[var(--accent-soft)] px-2.5 text-xs font-medium text-[var(--accent)] transition-opacity hover:opacity-85 cursor-pointer"
                  >
                    <Loader2 size={11} className="shrink-0 animate-spin" />
                    <span className="truncate">{item.title}</span>
                    <span className="shrink-0 opacity-75">· {item.stepLabel}</span>
                  </button>
                ))}
                {runningEntries.length > 3 && (
                  <button
                    type="button"
                    onClick={() => setActiveNav('projects')}
                    className="inline-flex h-7 items-center rounded-full border border-[var(--border)] bg-[var(--bg-subtle)] px-2 text-xs text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
                  >
                    +{runningEntries.length - 3}
                  </button>
                )}
              </div>
            )}

            {backendError ? (
              <Badge variant="danger">
                <XCircle size={11} /> {backendError}
              </Badge>
            ) : env ? (
              env.ok ? (
                <Badge variant="success">
                  <CheckCircle2 size={11} /> 环境就绪
                </Badge>
              ) : (
                <Badge variant="warning">
                  <AlertTriangle size={11} /> 缺少依赖
                </Badge>
              )
            ) : null}
          </div>
        </header>

        <main className="flex-1 overflow-hidden">
          {activeNav === 'pipeline' && <PipelinePage />}
          {activeNav === 'projects' && <ProjectsPage />}
          {activeNav === 'logs' && <LogsPage />}
          {activeNav === 'models' && <ModelsEnvPage mode="models" />}
          {activeNav === 'enhancements' && <EnhancementsPage />}
          {activeNav === 'env' && <ModelsEnvPage mode="env" />}
        </main>
      </div>

      {/* Toast Stack */}
      <div className="fixed right-5 bottom-5 z-50 flex flex-col gap-2" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={cn(
              'flex items-center gap-2 rounded-md border bg-[var(--bg)] px-3 py-2 text-xs font-medium shadow-md',
              t.type === 'success' ? 'border-emerald-500/30 text-[var(--fg)]' : 'border-red-500/30 text-red-600'
            )}
          >
            {t.type === 'success' ? (
              <CheckCircle2 size={14} className="text-emerald-600" />
            ) : (
              <XCircle size={14} className="text-red-600" />
            )}
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
