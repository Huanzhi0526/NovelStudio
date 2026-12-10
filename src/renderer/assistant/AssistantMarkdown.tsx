import { memo, useDeferredValue } from "react";
import ReactMarkdown from "react-markdown";
import { stabilizeStreamingMarkdown } from "../../shared/cjk-markdown-helpers";
import { ASSISTANT_REMARK_PLUGINS } from "./assistant-markdown-plugins";

export interface AssistantMarkdownProps {
  content: string;
  streaming?: boolean;
}

export const AssistantMarkdown = memo(function AssistantMarkdown({
  content,
  streaming = false
}: AssistantMarkdownProps) {
  const deferredContent = useDeferredValue(content);
  const textToRender = streaming ? stabilizeStreamingMarkdown(deferredContent) : content;

  return (
    <div className={`ns-md ${streaming ? "is-streaming" : ""}`}>
      <ReactMarkdown
        remarkPlugins={ASSISTANT_REMARK_PLUGINS}
        components={{
          a: ({ href, children, ...props }) => (
            <a href={href} target="_blank" rel="noreferrer" {...props}>
              {children}
            </a>
          ),
          table: ({ children, ...props }) => (
            <div className="ns-md-table-wrap">
              <table {...props}>{children}</table>
            </div>
          )
        }}
      >
        {textToRender}
      </ReactMarkdown>
      {streaming && <span className="ns-stream-cursor" aria-hidden="true">▍</span>}
    </div>
  );
});
