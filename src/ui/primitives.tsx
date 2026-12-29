import React, { useEffect } from 'react';
import { Check, Loader2, X } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
}

const BUTTON_VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'rea-btn-primary bg-primary text-on-primary border border-transparent hover:opacity-95',
  secondary:
    'bg-primary-container text-on-primary-container border border-primary/25 hover:border-primary/45',
  outline:
    'bg-surface-low text-ink-primary border border-outline-variant hover:border-primary/45 hover:bg-surface-container',
  ghost:
    'bg-transparent text-ink-secondary border border-transparent hover:text-ink-primary hover:bg-surface-container',
  danger: 'bg-error text-on-error border border-transparent hover:opacity-90',
};

const BUTTON_SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-8 px-2.5 rounded-lg text-xs gap-1.5',
  md: 'h-10 px-4 rounded-xl text-xs sm:text-sm gap-2',
  lg: 'h-11 px-5 rounded-xl text-sm gap-2',
};

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  leftIcon,
  rightIcon,
  disabled,
  className = '',
  type = 'button',
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`rea-btn inline-flex items-center justify-center font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${BUTTON_VARIANT_CLASSES[variant]} ${BUTTON_SIZE_CLASSES[size]} ${className}`}
      {...rest}
    >
      {loading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
      ) : (
        leftIcon && <span className="shrink-0">{leftIcon}</span>
      )}
      <span>{children}</span>
      {!loading && rightIcon && <span className="shrink-0">{rightIcon}</span>}
    </button>
  );
}

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  size?: 'sm' | 'md';
  variant?: 'ghost' | 'outline' | 'subtle';
}

export function IconButton({
  label,
  size = 'md',
  variant = 'ghost',
  className = '',
  type = 'button',
  children,
  ...rest
}: IconButtonProps) {
  const sizeClass = size === 'sm' ? 'h-8 w-8 rounded-lg' : 'h-10 w-10 rounded-xl';
  const variantClass =
    variant === 'outline'
      ? 'border border-outline-variant bg-surface-low text-ink-secondary hover:text-ink-primary hover:border-primary/45 hover:bg-surface-container'
      : variant === 'subtle'
        ? 'bg-surface-container text-ink-primary hover:bg-surface-high'
        : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-container';

  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={`rea-press inline-flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${sizeClass} ${variantClass} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Surface({
  elevation = 'low',
  interactive = false,
  className = '',
  children,
  ...rest
}: React.HTMLAttributes<HTMLDivElement> & {
  elevation?: 'low' | 'base' | 'raised' | 'sunken';
  interactive?: boolean;
}) {
  const bgClass =
    elevation === 'base'
      ? 'bg-surface rea-surface-card'
      : elevation === 'raised'
        ? 'bg-surface-container rea-surface-elevated'
        : elevation === 'sunken'
          ? 'bg-canvas'
          : 'bg-surface-low rea-surface-card';

  return (
    <div
      className={`rounded-2xl border border-outline-variant ${bgClass} ${interactive ? 'rea-card-hover cursor-pointer' : ''} ${className}`}
      {...rest}
    >
      {children}
    </div>
  );
}

export function BottomSheet({
  open,
  title,
  subtitle,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  const titleId = `sheet-title-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`;

  return (
    <div
      className="rea-backdrop fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/60 md:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="rea-sheet-enter md:rea-pop rea-surface-overlay w-full md:max-w-lg max-h-[88vh] rounded-t-3xl md:rounded-2xl border border-outline-variant bg-surface flex flex-col overflow-hidden pb-safe"
      >
        <div className="md:hidden flex justify-center pt-2.5 pb-1 shrink-0">
          <div className="h-1 w-10 rounded-full bg-outline/50" aria-hidden="true" />
        </div>
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-outline-variant/60 shrink-0">
          <div className="min-w-0">
            <h3 id={titleId} className="font-display text-base font-semibold text-ink-primary truncate">
              {title}
            </h3>
            {subtitle && (
              <p className="text-[11px] text-ink-secondary truncate">{subtitle}</p>
            )}
          </div>
          <IconButton label={`Close ${title}`} size="sm" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-4">{children}</div>
      </div>
    </div>
  );
}

export interface ProgressStepItem {
  id: string;
  label: string;
  detail?: string;
  status: 'pending' | 'active' | 'done' | 'error' | 'skipped';
}

export function ProgressStepper({ steps }: { steps: ProgressStepItem[] }) {
  return (
    <ol className="flex flex-col gap-2" aria-label="Progress steps">
      {steps.map((step, idx) => {
        const isDone = step.status === 'done';
        const isActive = step.status === 'active';
        const isError = step.status === 'error';
        const circleClass = isDone
          ? 'bg-ready text-white border-ready'
          : isActive
            ? 'bg-primary-container text-primary border-primary'
            : isError
              ? 'bg-error-container text-error border-error'
              : 'bg-surface-container text-ink-secondary border-outline-variant';

        return (
          <li key={step.id} className="flex items-start gap-2.5">
            <span
              className={`mt-0.5 h-5 w-5 rounded-full border flex items-center justify-center text-[10px] font-mono-code font-semibold shrink-0 transition-colors ${circleClass}`}
              aria-hidden="true"
            >
              {isDone ? (
                <Check className="h-3 w-3" />
              ) : isActive ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : isError ? (
                '!'
              ) : (
                idx + 1
              )}
            </span>
            <div className="min-w-0 flex-1">
              <div
                className={`text-xs font-medium ${
                  isActive
                    ? 'text-ink-primary'
                    : isError
                      ? 'text-error'
                      : isDone
                        ? 'text-ink-primary'
                        : 'text-ink-secondary'
                }`}
              >
                {step.label}
              </div>
              {step.detail && (
                <div className="text-[11px] text-ink-secondary truncate">{step.detail}</div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = '',
}: {
  options: Array<{ value: T; label: string; icon?: React.ReactNode }>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`${className.includes('grid') ? 'grid' : 'inline-flex'} items-center gap-0.5 rounded-xl border border-outline-variant bg-surface-container p-1 ${className}`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className={`rea-press min-w-0 inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
              active
                ? 'bg-surface text-ink-primary rea-surface-card'
                : 'text-ink-secondary hover:text-ink-primary'
            }`}
          >
            {opt.icon && <span className="shrink-0">{opt.icon}</span>}
            <span className="truncate">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function SkeletonLine({ className = 'h-3.5 w-full' }: { className?: string }) {
  return <div aria-hidden="true" className={`rea-shimmer rounded-md ${className}`} />;
}

export function SkeletonCard() {
  return (
    <div
      aria-hidden="true"
      className="rounded-xl border border-outline-variant bg-surface-low p-3.5 flex flex-col gap-2.5"
    >
      <div className="flex items-center gap-2.5">
        <div className="rea-shimmer h-9 w-9 rounded-lg shrink-0" />
        <div className="flex-1 flex flex-col gap-1.5">
          <SkeletonLine className="h-3.5 w-2/5" />
          <SkeletonLine className="h-2.5 w-3/5" />
        </div>
      </div>
      <SkeletonLine className="h-3 w-4/5" />
    </div>
  );
}
