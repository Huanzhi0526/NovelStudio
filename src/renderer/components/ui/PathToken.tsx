import type { ReactNode } from "react";

export interface PathTokenProps {
  children: ReactNode;
  title?: string;
  mono?: boolean;
  className?: string;
}

export function PathToken({
  children,
  title,
  mono = false,
  className = ""
}: PathTokenProps) {
  return (
    <span
      className={`ns-ui-path-token ${mono ? "is-mono" : ""} ${className}`.trim()}
      title={title}
    >
      {children}
    </span>
  );
}
