import { useMemo, useState } from "react";
import { CaretDown, CaretRight } from "@phosphor-icons/react";
import { collapseToolSteps } from "../../shared/diff";
import type { AssistantToolStep } from "../../shared/types";
import { ToolStepsTrace } from "./ToolStepsTrace";

export interface ThinkingBlockProps {
  thought?: string;
  steps?: readonly AssistantToolStep[];
  activity?: string;
  streaming?: boolean;
}

export function ThinkingBlock({
  thought = "",
  steps = [],
  activity,
  streaming = false
}: ThinkingBlockProps) {
  const [expanded, setExpanded] = useState(false);
  const collapsedSteps = useMemo(() => collapseToolSteps(steps), [steps]);

  const trimmedThought = thought.trim();
  const hasThought = trimmedThought.length > 0;
  const hasSteps = collapsedSteps.length > 0;

  if (!hasThought && !hasSteps && !streaming) {
    return null;
  }

  const runningStep = collapsedSteps.find((s) => s.status === "running");
  const errorCount = collapsedSteps.filter((s) => s.status === "error").length;

  let summaryLabel = "";
  if (streaming) {
    if (runningStep) {
      summaryLabel =
        steps.length > 1
          ? `正在${runningStep.label}…（第 ${steps.length} 步）`
          : `正在${runningStep.label}…`;
    } else if (activity?.trim()) {
      summaryLabel = activity.trim();
    } else if (hasThought) {
      summaryLabel = "正在思考…";
    } else {
      summaryLabel = "正在思考与处理…";
    }
  } else {
    const parts: string[] = [];
    if (hasThought) {
      parts.push("已思考");
    }
    if (hasSteps) {
      parts.push(
        errorCount > 0 ? `执行 ${steps.length} 步（${errorCount} 异常）` : `执行 ${steps.length} 步`
      );
    }
    summaryLabel = parts.join(" · ");
  }

  const canExpand = hasThought || hasSteps;

  return (
    <div className={`ns-asst-trace ${streaming ? "is-streaming" : ""}`}>
      {canExpand ? (
        <button
          type="button"
          className="ns-asst-trace-trigger"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
        >
          {streaming && <span className="ns-asst-live-dot" aria-hidden="true" />}
          <span className="ns-asst-trace-summary">{summaryLabel}</span>
          <span className="ns-asst-trace-caret" aria-hidden="true">
            {expanded ? <CaretDown size={11} /> : <CaretRight size={11} />}
          </span>
        </button>
      ) : (
        <div className="ns-asst-trace-trigger is-static">
          {streaming && <span className="ns-asst-live-dot" aria-hidden="true" />}
          <span className="ns-asst-trace-summary">{summaryLabel}</span>
        </div>
      )}

      {expanded && canExpand && (
        <div className="ns-asst-trace-body">
          {hasThought && <pre className="ns-asst-thought-body">{thought}</pre>}
          {hasSteps && <ToolStepsTrace steps={steps} live={streaming} embedded />}
        </div>
      )}
    </div>
  );
}
