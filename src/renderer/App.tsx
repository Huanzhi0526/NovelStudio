import { lazy, Suspense, useMemo } from "react";

const WorkbenchShell = lazy(() =>
  import("./layout/WorkbenchShell").then((m) => ({ default: m.WorkbenchShell }))
);
const PopoutWindow = lazy(() =>
  import("./layout/PopoutWindow").then((m) => ({ default: m.PopoutWindow }))
);
const PopoutBoardWindow = lazy(() =>
  import("./layout/PopoutBoardWindow").then((m) => ({ default: m.PopoutBoardWindow }))
);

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

function AppFallback() {
  return <div className="ns-app-loading-shell" aria-busy="true" />;
}

export function App() {
  const route = useMemo(() => parsePopoutRoute(window.location.hash), []);

  if (route.kind === "board") {
    return (
      <Suspense fallback={<AppFallback />}>
        <PopoutBoardWindow
          initialBookId={route.bookId}
          initialBookRoot={route.bookRoot}
          initialPageId={route.pageId}
        />
      </Suspense>
    );
  }

  if (route.kind === "file") {
    return (
      <Suspense fallback={<AppFallback />}>
        <PopoutWindow relPath={route.relPath} />
      </Suspense>
    );
  }

  return (
    <Suspense fallback={<AppFallback />}>
      <WorkbenchShell />
    </Suspense>
  );
}
