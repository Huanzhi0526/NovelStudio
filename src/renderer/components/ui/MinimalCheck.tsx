import { Check } from "@phosphor-icons/react";
import type { ReactNode } from "react";

export interface MinimalCheckProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function MinimalCheck({
  checked,
  onChange,
  label,
  disabled = false,
  ariaLabel,
  className = ""
}: MinimalCheckProps) {
  return (
    <label className={`ns-ui-check ${disabled ? "is-disabled" : ""} ${className}`.trim()}>
      <input
        type="checkbox"
        aria-label={typeof label === "string" ? undefined : ariaLabel}
        checked={checked}
        disabled={disabled}
        className="ns-ui-check-input"
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="ns-ui-check-box" aria-hidden="true">
        {checked && <Check size={11} weight="bold" />}
      </span>
      <span className="ns-ui-check-label">{label}</span>
    </label>
  );
}
