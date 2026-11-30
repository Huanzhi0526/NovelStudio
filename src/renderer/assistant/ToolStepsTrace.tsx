import { useMemo, useState } from "react";
import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight, Loader2, Wrench } from "lucide-react";
import { collapseToolSteps } from "../../shared/diff";
import type { AssistantToolStep } from "../../shared/types";

export interface ToolStepsTraceProps {
  steps: readonly AssistantToolStep[];
  live?: boolean;
}

export function ToolStepsTrace({ steps, live = false }: ToolStepsTraceProps) {
  const [expanded, setExpanded] = useState(live);
  const collapsed = useMemo(() => collapseToolSteps(steps), [steps]);

  if (collapsed.length === 0) return null;

  const runningCount = collapsed.filter((s) => s.status === "running").length;
  const errorCount = collapsed.filter((s) => s.status === "error").length;

  return (
    <div className="ns-asst-tools">
      <button
        type="button"
        className="ns-asst-tools-header"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <Wrench size={12} />
        <span>
          工具轨迹（{steps.length} 步
          {runningCount > 0 ? " · 执行中" : errorCount > 0 ? ` · ${errorCount} 异常` : ""}）
        </span>
      </button>

      {expanded && (
        <div className="ns-asst-tools-list">
          {collapsed.map((step) => (
            <div key={step.id} className={`ns-asst-tool-row is-${step.status}`}>
              <span className="ns-asst-tool-icon">
                {step.status === "running" ? (
                  <Loader2 size={12} className="ns-spin" />
                ) : step.status === "error" ? (
                  <AlertCircle size={12} />
                ) : (
                  <CheckCircle2 size={12} />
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
      )}
    </div>
  );
}
