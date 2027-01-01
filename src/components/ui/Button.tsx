import { forwardRef } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'destructive' | 'success';
export type ButtonSize = 'sm' | 'md';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner and disables the button. */
  loading?: boolean;
  /** Leading icon (omitted while loading). */
  icon?: ReactNode;
}

// Keep ordinary actions neutral and reserve the accent fill for the main action.
const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'border-transparent bg-accent-primary text-[var(--accent-foreground)] hover:brightness-95',
  secondary: 'border-seam-strong bg-elevation-2 text-text-primary hover:bg-elevation-3',
  ghost: 'border-transparent text-text-secondary hover:text-text-primary hover:bg-fill-hover',
  danger: 'border-transparent text-error hover:bg-error/10',
  destructive: 'border-transparent bg-error text-white hover:brightness-95',
  success: 'border-transparent key-success text-white',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5 text-[12px] gap-1.5',
  md: 'h-9 px-4 text-[13px] gap-2',
};

/**
 * Shared button primitive. Replaces the ad-hoc
 * `bg-accent-primary hover:bg-accent-secondary …` strings duplicated across
 * ~15 components, and inherits the global focus-visible ring.
 *
 * Uses explicit surface and foreground tokens in both light and dark themes.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading = false, icon, disabled, className = '', children, type, ...rest },
  ref,
) {
  const iconSize = size === 'sm' ? 12 : 14;
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-variant={variant}
      className={`relay-button inline-flex shrink-0 items-center justify-center rounded-lg border font-medium transition-[background-color,color,opacity,filter] duration-100 ease-out disabled:opacity-50 disabled:cursor-default ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      {...rest}
    >
      {loading ? <Loader2 size={iconSize} className="animate-spin" /> : icon}
      {children}
    </button>
  );
});
