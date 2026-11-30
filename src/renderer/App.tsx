import { useMemo } from "react";
import { PopoutWindow } from "./layout/PopoutWindow";
import { WorkbenchShell } from "./layout/WorkbenchShell";

function parsePopoutFileFromHash(hash: string): string | null {
  if (!hash.startsWith("#popout")) return null;
  const queryIdx = hash.indexOf("?");
  if (queryIdx < 0) return null;
  const params = new URLSearchParams(hash.slice(queryIdx + 1));
  const file = params.get("file");
  return file && file.trim() ? file.trim() : null;
}

export function App() {
  const popoutFile = useMemo(() => parsePopoutFileFromHash(window.location.hash), []);

  if (popoutFile) {
    return <PopoutWindow relPath={popoutFile} />;
  }

  return <WorkbenchShell />;
}
