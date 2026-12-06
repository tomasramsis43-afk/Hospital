import type { ButtonHTMLAttributes } from 'react';

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  primary?: boolean;
  /** Shows the loading state and blocks double clicks; the label is never replaced. */
  loading?: boolean;
}

export function Button({ primary, loading, className = '', disabled, type = 'button', children, ...rest }: Props) {
  const cls = ['btn', primary ? 'btn-primary' : '', loading ? 'is-loading' : '', className].filter(Boolean).join(' ');
  return (
    <button {...rest} type={type} className={cls} disabled={disabled || loading} aria-busy={loading || undefined}>
      {children}
    </button>
  );
}
