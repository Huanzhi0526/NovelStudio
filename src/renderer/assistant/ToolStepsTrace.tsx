import { useMemo, useState } from "react";
import {
  CaretDown,
  CaretRight,
  CheckCircle,
  CircleNotch,
  WarningCircle,
  Wrench
} from "@phosphor-icons/react";
import { collapseToolSteps } from "../../shared/diff";
import type { AssistantToolStep } from "../../shared/types";

export interface ToolStepsTraceProps {
  steps: readonly AssistantToolStep[];
  live?: boolean;
  embedded?: boolean;
}

export function ToolStepsTrace({ steps, live = false, embedded = false }: ToolStepsTraceProps) {
  const [expanded, setExpanded] = useState(live);
  const collapsed = useMemo(() => collapseToolSteps(steps), [steps]);

  if (collapsed.length === 0) return null;

  const runningCount = collapsed.filter((s) => s.status === "running").length;
  const errorCount = collapsed.filter((s) => s.status === "error").length;

  const stepList = (
    <div className={`ns-asst-tools-list ${embedded ? "is-embedded" : ""}`}>
      {collapsed.map((step) => (
        <div key={step.id} className={`ns-asst-tool-row is-${step.status}`}>
          <span className="ns-asst-tool-icon" aria-hidden="true">
            {step.status === "running" ? (
              <CircleNotch size={12} className="ns-spin" />
            ) : step.status === "error" ? (
              <WarningCircle size={12} weight="fill" />
            ) : (
              <CheckCircle size={12} weight="fill" />
            )}
          </span>
          <div className="ns-asst-tool-main">
            <div className="ns-asst-tool-title">
              <span>{step.label}</span>
              {step.count > 1 && <span className="ns-asst-tool-count">×{step.count}</span>}
              {typeof step.durationMs === "number" && step.durationMs > 0 && (
                <span className="ns-asst-tool-ms">{step.durationMs}ms</span>
              )}
            </div>
            {step.targetPath && <div className="ns-asst-tool-path">{step.targetPath}</div>}
            {step.detail && <div className="ns-asst-tool-detail">{step.detail}</div>}
          </div>
        </div>
      ))}
    </div>
  );

  if (embedded) {
    return stepList;
  }

  return (
    <div className="ns-asst-tools">
      <button
        type="button"
        className="ns-asst-trace-trigger"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <Wrench size={12} />
        <span>
          执行 {steps.length} 步
          {runningCount > 0 ? " · 执行中" : errorCount > 0 ? ` · ${errorCount} 异常` : ""}
        </span>
        {expanded ? <CaretDown size={11} /> : <CaretRight size={11} />}
      </button>

      {expanded && <div className="ns-asst-trace-body">{stepList}</div>}
    </div>
  );
}
