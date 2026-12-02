export interface CentaureaLogoProps {
  size?: number;
  className?: string;
}

/**
 * Pure minimalist radial Centaurea (cornflower) brand emblem.
 * Uses CSS custom properties (`--accent-primary`, `--accent-text`, `--bg-surface`)
 * so it adapts automatically to all 6 themes without hardcoded theme hex values.
 */
export function CentaureaLogo({ size = 16, className }: CentaureaLogoProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      width={size}
      height={size}
      fill="none"
      className={className}
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <g transform="translate(16 16)">
        <g opacity="0.58" fill="var(--accent-primary)">
          <g transform="rotate(45)">
            <path d="M 0 -2.2 C 2.7 -6.2, 3.2 -10.5, 0 -13.4 C -3.2 -10.5, -2.7 -6.2, 0 -2.2 Z" />
          </g>
          <g transform="rotate(135)">
            <path d="M 0 -2.2 C 2.7 -6.2, 3.2 -10.5, 0 -13.4 C -3.2 -10.5, -2.7 -6.2, 0 -2.2 Z" />
          </g>
          <g transform="rotate(225)">
            <path d="M 0 -2.2 C 2.7 -6.2, 3.2 -10.5, 0 -13.4 C -3.2 -10.5, -2.7 -6.2, 0 -2.2 Z" />
          </g>
          <g transform="rotate(315)">
            <path d="M 0 -2.2 C 2.7 -6.2, 3.2 -10.5, 0 -13.4 C -3.2 -10.5, -2.7 -6.2, 0 -2.2 Z" />
          </g>
        </g>
        <g fill="var(--accent-primary)">
          <g transform="rotate(0)">
            <path d="M 0 -2.2 C 2.7 -6.6, 3.3 -11.2, 0 -14.6 C -3.3 -11.2, -2.7 -6.6, 0 -2.2 Z" />
          </g>
          <g transform="rotate(90)">
            <path d="M 0 -2.2 C 2.7 -6.6, 3.3 -11.2, 0 -14.6 C -3.3 -11.2, -2.7 -6.6, 0 -2.2 Z" />
          </g>
          <g transform="rotate(180)">
            <path d="M 0 -2.2 C 2.7 -6.6, 3.3 -11.2, 0 -14.6 C -3.3 -11.2, -2.7 -6.6, 0 -2.2 Z" />
          </g>
          <g transform="rotate(270)">
            <path d="M 0 -2.2 C 2.7 -6.6, 3.3 -11.2, 0 -14.6 C -3.3 -11.2, -2.7 -6.6, 0 -2.2 Z" />
          </g>
        </g>
        <circle cx="0" cy="0" r="3.4" fill="var(--bg-surface)" />
        <circle cx="0" cy="0" r="2.3" fill="var(--accent-text)" />
        <circle cx="0" cy="0" r="0.8" fill="var(--bg-surface)" />
      </g>
    </svg>
  );
}
