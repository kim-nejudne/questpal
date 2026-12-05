// Button (DESIGN.md "Button"): icon + label, ≥48 px, 3 px focus ring. Icon-only buttons must carry an
// aria-label: the props type requires it and the component throws without one.
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { Icon, type IconName } from './icon';

type Base = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'> & {
  /** Keeps the label, swaps the icon for a spinner, sets aria-busy and blocks taps. */
  loading?: boolean;
  ref?: Ref<HTMLButtonElement>;
};

type Labeled = Base & {
  variant?: 'secondary' | 'primary' | 'try';
  size?: 'md' | 'sm' | 'xl';
  icon?: IconName;
  children: ReactNode;
  'aria-label'?: string;
};

type IconOnly = Base & {
  variant: 'icon';
  icon: IconName;
  'aria-label': string;
  size?: never;
  /** A small caption under the icon (the 📖 button's "9–10"); the aria-label still names the button. */
  children?: ReactNode;
};

export type ButtonProps = Labeled | IconOnly;

export function Button(props: ButtonProps) {
  const {
    variant = 'secondary',
    size,
    icon,
    loading,
    children,
    className,
    disabled,
    ...rest
  } = props;
  if (variant === 'icon' && !props['aria-label']?.trim()) {
    throw new Error('Button: an icon button needs an aria-label');
  }
  const classes = ['btn', `btn-${variant}`, size && size !== 'md' && `btn-${size}`, className]
    .filter(Boolean)
    .join(' ');
  return (
    <button
      type="button"
      {...rest}
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading ? <span className="spinner" aria-hidden="true" /> : icon && <Icon name={icon} />}
      {variant === 'icon' && children ? <small>{children}</small> : children}
    </button>
  );
}
