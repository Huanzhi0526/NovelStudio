import { useMemo } from "react";
import { PopoutBoardWindow } from "./layout/PopoutBoardWindow";
import { PopoutWindow } from "./layout/PopoutWindow";
import { WorkbenchShell } from "./layout/WorkbenchShell";

type PopoutRoute =
  | { kind: "main" }
  | { kind: "file"; relPath: string }
  | { kind: "board"; bookId?: string; bookRoot?: string; pageId?: string };

function parsePopoutRoute(hash: string): PopoutRoute {
  if (hash.startsWith("#popout-board")) {
    const queryIdx = hash.indexOf("?");
    const params = queryIdx >= 0 ? new URLSearchParams(hash.slice(queryIdx + 1)) : null;
    return {
      kind: "board",
      bookId: params?.get("bookId")?.trim() || undefined,
      bookRoot: params?.get("bookRoot")?.trim() || undefined,
      pageId: params?.get("tab")?.trim() || params?.get("pageId")?.trim() || undefined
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
        initialPageId={route.pageId}
      />
    );
  }

  if (route.kind === "file") {
    return <PopoutWindow relPath={route.relPath} />;
  }

  return <WorkbenchShell />;
}
