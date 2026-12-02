import type { ReactNode } from "react";

export interface SwitchToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  size?: "sm" | "md";
  ariaLabel?: string;
  className?: string;
  id?: string;
}

export function SwitchToggle({
  checked,
  onChange,
  label,
  description,
  disabled = false,
  size = "md",
  ariaLabel,
  className = "",
  id
}: SwitchToggleProps) {
  const switchControl = (
    <span className="ns-ui-switch-control">
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-checked={checked}
        aria-label={typeof label === "string" ? undefined : ariaLabel}
        checked={checked}
        disabled={disabled}
        className="ns-ui-switch-input"
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className={`ns-ui-switch-track ${size === "sm" ? "is-sm" : ""}`} aria-hidden="true">
        <span className="ns-ui-switch-thumb" />
      </span>
    </span>
  );

  if (description !== undefined && label !== undefined) {
    return (
      <label
        className={`ns-ui-switch-row ${disabled ? "is-disabled" : ""} ${className}`.trim()}
      >
        <div className="ns-ui-switch-text">
          <span className="ns-ui-switch-title">{label}</span>
          <span className="ns-ui-switch-desc">{description}</span>
        </div>
        {switchControl}
      </label>
    );
  }

  if (label !== undefined) {
    return (
      <label
        className={`ns-ui-switch-inline ${disabled ? "is-disabled" : ""} ${className}`.trim()}
      >
        {switchControl}
        <span className="ns-ui-switch-inline-label">{label}</span>
      </label>
    );
  }

  return switchControl;
}
