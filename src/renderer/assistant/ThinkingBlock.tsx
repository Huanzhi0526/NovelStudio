import { useState } from "react";
import { Brain, ChevronDown, ChevronRight } from "lucide-react";

export interface ThinkingBlockProps {
  thought: string;
  streaming?: boolean;
}

export function ThinkingBlock({ thought, streaming = false }: ThinkingBlockProps) {
  const [expanded, setExpanded] = useState(streaming);
  if (!thought.trim()) return null;

  return (
    <div className={`ns-asst-thought ${streaming ? "is-streaming" : ""}`}>
      <button
        type="button"
        className="ns-asst-thought-toggle"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <Brain size={12} />
        <span>{streaming ? "正在深度思考…" : `思考过程（${thought.length} 字）`}</span>
      </button>
      {expanded && <pre className="ns-asst-thought-body">{thought}</pre>}
    </div>
  );
}
