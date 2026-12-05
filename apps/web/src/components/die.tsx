// Die: the SVG d20 in the skin's dice colors (DESIGN.md "Die"). The roll's result is always text
// elsewhere, so the die is decorative unless given a label.
type DieProps = {
  value: number | '?';
  /** 56 inline, 120 in the TV "Last roll" card, 200 for the TV center die. */
  size?: number;
  label?: string;
  className?: string;
};

export function Die({ value, size, label, className }: DieProps) {
  return (
    <svg
      className={className ? `die ${className}` : 'die'}
      viewBox="0 0 64 64"
      style={size ? { width: size, height: size } : undefined}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <polygon className="face" points="32,2 60,17 60,47 32,62 4,47 4,17" />
      <polygon className="facet" points="32,15 50,44 14,44" />
      <path
        className="facet"
        d="M32 2V15M60 17L50 44M4 17L14 44M60 47L50 44M4 47L14 44M32 62L50 44M32 62L14 44M4 17L32 15M60 17L32 15"
      />
      <text x="32" y="40">
        {value}
      </text>
    </svg>
  );
}
