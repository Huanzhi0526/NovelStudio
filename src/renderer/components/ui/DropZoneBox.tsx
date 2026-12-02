import { useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";

export interface DropZoneBoxProps {
  onDropPaths: (paths: string[]) => void;
  onMissingPaths?: () => void;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
  ariaLabel?: string;
}

function extractDroppedPaths(files: File[]): string[] {
  const api = window.novelApi;
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const file of files) {
    const resolved =
      api?.getPathForFile?.(file) ||
      (file as File & { path?: string }).path ||
      "";
    const trimmed = resolved.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      paths.push(trimmed);
    }
  }
  return paths;
}

export function DropZoneBox({
  onDropPaths,
  onMissingPaths,
  onClick,
  disabled = false,
  className = "",
  children,
  ariaLabel
}: DropZoneBoxProps) {
  const [dragOver, setDragOver] = useState(false);
  const dragDepthRef = useRef(0);

  const hasFileDrag = (e: DragEvent<HTMLDivElement>): boolean =>
    Boolean(e.dataTransfer && Array.from(e.dataTransfer.types ?? []).includes("Files"));

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (disabled || !hasFileDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragOver(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (disabled || !hasFileDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = "copy";
    }
    if (!dragOver) setDragOver(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (disabled || !hasFileDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragOver(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (disabled || !hasFileDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragOver(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    const paths = extractDroppedPaths(files);
    if (paths.length === 0) {
      onMissingPaths?.();
      return;
    }
    onDropPaths(paths);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || !onClick) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onClick();
    }
  };

  return (
    <div
      role={onClick ? "button" : undefined}
      tabIndex={onClick && !disabled ? 0 : undefined}
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      className={[
        "ns-ui-dropzone",
        onClick ? "is-clickable" : "",
        dragOver ? "is-drag-over" : "",
        disabled ? "is-disabled" : "",
        className
      ]
        .filter(Boolean)
        .join(" ")}
      onClick={disabled ? undefined : onClick}
      onKeyDown={handleKeyDown}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {children}
    </div>
  );
}
