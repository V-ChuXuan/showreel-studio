import * as React from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';
import { cn } from '../../lib/utils';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'outline' | 'ghost' | 'destructive';
  size?: 'sm' | 'default' | 'lg' | 'icon';
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'outline', size = 'default', ...props }, ref) => (
    <button
      ref={ref}
      className={cn(
        'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-colors cursor-pointer select-none disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/25',
        size === 'sm' && 'h-8 px-3 text-xs',
        size === 'default' && 'h-9 px-3.5 text-sm',
        size === 'lg' && 'h-10 px-5 text-sm',
        size === 'icon' && 'h-8 w-8',
        variant === 'default' &&
          'bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]',
        variant === 'outline' &&
          'border border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]',
        variant === 'ghost' &&
          'text-[var(--fg-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--fg)]',
        variant === 'destructive' &&
          'border border-red-500/30 bg-red-500/10 text-red-600 hover:bg-red-500/20',
        className
      )}
      {...props}
    />
  )
);
Button.displayName = 'Button';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: 'default' | 'accent' | 'success' | 'warning' | 'danger' | 'info';
}

export function Badge({ className, variant = 'default', ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium whitespace-nowrap border',
        variant === 'default' &&
          'border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--fg-secondary)]',
        variant === 'accent' && 'border-transparent bg-[var(--accent-soft)] text-[var(--accent)]',
        variant === 'success' &&
          'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
        variant === 'warning' &&
          'border-amber-500/25 bg-amber-500/10 text-amber-600 dark:text-amber-400',
        variant === 'danger' &&
          'border-red-500/25 bg-red-500/10 text-red-600 dark:text-red-400',
        variant === 'info' && 'border-sky-500/25 bg-sky-500/10 text-sky-600 dark:text-sky-400',
        className
      )}
      {...props}
    />
  );
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      className={cn(
        'flex h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] transition-colors hover:border-[var(--border-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/15 focus-visible:border-[var(--accent)] disabled:opacity-50',
        className
      )}
      {...props}
    />
  )
);
Input.displayName = 'Input';

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'flex min-h-[88px] w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--fg)] placeholder:text-[var(--fg-muted)] transition-colors hover:border-[var(--border-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/15 focus-visible:border-[var(--accent)] disabled:opacity-50',
      className
    )}
    {...props}
  />
));
Textarea.displayName = 'Textarea';

interface ParsedOption {
  value: string;
  label: string;
  disabled?: boolean;
}

function extractOptions(children: React.ReactNode): ParsedOption[] {
  const result: ParsedOption[] = [];
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    if (child.type === React.Fragment) {
      result.push(...extractOptions((child.props as { children?: React.ReactNode }).children));
      return;
    }
    if (child.type === 'option') {
      const p = child.props as React.OptionHTMLAttributes<HTMLOptionElement>;
      const text =
        typeof p.children === 'string' || typeof p.children === 'number'
          ? String(p.children)
          : Array.isArray(p.children)
          ? p.children.map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c) : '')).join('')
          : String(p.value ?? '');
      result.push({
        value: String(p.value ?? text),
        label: text,
        disabled: Boolean(p.disabled),
      });
    }
  });
  return result;
}

export interface SelectProps
  extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'onChange'> {
  onChange?: (e: { target: { value: string } }) => void;
}

export function Select({ className, value, defaultValue, onChange, disabled, children }: SelectProps) {
  const options = React.useMemo(() => extractOptions(children), [children]);
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [pos, setPos] = React.useState<{ top: number; left: number; width: number; openUp: boolean } | null>(
    null
  );
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);

  const currentValue = value !== undefined ? String(value) : String(defaultValue ?? options[0]?.value ?? '');
  const selected = options.find((o) => o.value === currentValue) || options[0];
  const showSearch = options.length >= 8;

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)
    );
  }, [options, query]);

  const updatePosition = React.useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < 260 && rect.top > spaceBelow;
    setPos({
      top: openUp ? rect.top - 6 : rect.bottom + 6,
      left: rect.left,
      width: Math.max(rect.width, 180),
      openUp,
    });
  }, []);

  React.useEffect(() => {
    if (!open) return;
    updatePosition();
    const onPointerDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onResize = () => updatePosition();
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [open, updatePosition]);

  const handleToggle = () => {
    if (disabled) return;
    setQuery('');
    setOpen((prev) => !prev);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={handleToggle}
        className={cn(
          'flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 text-left text-sm text-[var(--fg)] transition-colors hover:border-[var(--border-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/15 focus-visible:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer',
          open && 'border-[var(--accent)] ring-2 ring-[var(--accent)]/15',
          className
        )}
      >
        <span className="min-w-0 flex-1 truncate">{selected?.label ?? ''}</span>
        <ChevronDown
          size={14}
          className={cn(
            'shrink-0 text-[var(--fg-muted)] transition-transform duration-150',
            open && 'rotate-180 text-[var(--fg)]'
          )}
        />
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              position: 'fixed',
              left: pos.left,
              width: pos.width,
              top: pos.openUp ? undefined : pos.top,
              bottom: pos.openUp ? window.innerHeight - pos.top : undefined,
            }}
            className="z-[100] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg)] p-1.5 shadow-[0_12px_32px_rgba(0,0,0,0.12)]"
          >
            {showSearch && (
              <div className="mb-1.5 flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
                <Search size={13} className="shrink-0 text-[var(--fg-muted)]" />
                <input
                  type="text"
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="筛选选项..."
                  className="w-full bg-transparent text-xs text-[var(--fg)] outline-none placeholder:text-[var(--fg-muted)]"
                />
              </div>
            )}

            <div className="max-h-60 overflow-y-auto">
              {filtered.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-[var(--fg-muted)]">无匹配项</div>
              ) : (
                filtered.map((opt) => {
                  const isSelected = opt.value === currentValue;
                  return (
                    <button
                      key={`${opt.value}-${opt.label}`}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      disabled={opt.disabled}
                      onClick={() => {
                        onChange?.({ target: { value: opt.value } });
                        setOpen(false);
                      }}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors cursor-pointer disabled:opacity-40',
                        isSelected
                          ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                          : 'text-[var(--fg)] hover:bg-[var(--bg-hover)]'
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                      {isSelected && <Check size={14} className="shrink-0" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

export function Field({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label className="text-xs font-medium text-[var(--fg-muted)]">{label}</label>
      {children}
    </div>
  );
}
