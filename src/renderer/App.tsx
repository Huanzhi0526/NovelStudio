import { useMemo } from "react";
import { PopoutBoardWindow } from "./layout/PopoutBoardWindow";
import { PopoutWindow } from "./layout/PopoutWindow";
import { WorkbenchShell } from "./layout/WorkbenchShell";
import type { BottomBoardTab } from "./stores/workspace-store";

type PopoutRoute =
  | { kind: "main" }
  | { kind: "file"; relPath: string }
  | { kind: "board"; bookId?: string; bookRoot?: string; tab?: BottomBoardTab };

function parsePopoutRoute(hash: string): PopoutRoute {
  if (hash.startsWith("#popout-board")) {
    const queryIdx = hash.indexOf("?");
    const params = queryIdx >= 0 ? new URLSearchParams(hash.slice(queryIdx + 1)) : null;
    const rawTab = params?.get("tab");
    const tab: BottomBoardTab | undefined =
      rawTab === "storyline" || rawTab === "curve" || rawTab === "outline" ? rawTab : undefined;
    return {
      kind: "board",
      bookId: params?.get("bookId")?.trim() || undefined,
      bookRoot: params?.get("bookRoot")?.trim() || undefined,
      tab
    };
  }

  if (hash.startsWith("#popout")) {
    const queryIdx = hash.indexOf("?");
    if (queryIdx >= 0) {
      const params = new URLSearchParams(hash.slice(queryIdx + 1));
      const file = params.get("file")?.trim();
      if (file) {
        return { kind: "file", relPath: file };
      }
    }
  }

  return { kind: "main" };
}

export function App() {
  const route = useMemo(() => parsePopoutRoute(window.location.hash), []);

  if (route.kind === "board") {
    return (
      <PopoutBoardWindow
        initialBookId={route.bookId}
        initialBookRoot={route.bookRoot}
        initialTab={route.tab}
      />
    );
  }

  if (route.kind === "file") {
    return <PopoutWindow relPath={route.relPath} />;
  }

  return <WorkbenchShell />;
}
