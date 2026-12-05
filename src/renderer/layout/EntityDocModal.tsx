import { FileText, SidebarSimple } from "@phosphor-icons/react";
import { useEffect } from "react";
import { stripDocExtension } from "../../shared/doc-templates";
import { NovelEditorPane } from "../editor/NovelEditorPane";
import { useWorkspaceStore } from "../stores/workspace-store";
import { ModalShell } from "./ModalShell";

export function EntityDocModal() {
  const entityModalRelPath = useWorkspaceStore((s) => s.entityModalRelPath);
  const entityBufferLoaded = useWorkspaceStore((s) =>
    Boolean(s.entityModalRelPath && s.openFiles[s.entityModalRelPath])
  );
  const openFile = useWorkspaceStore((s) => s.openFile);
  const closeEntityDocModal = useWorkspaceStore((s) => s.closeEntityDocModal);
  const dockEntityDocToSidebar = useWorkspaceStore((s) => s.dockEntityDocToSidebar);

  useEffect(() => {
    if (entityModalRelPath && !entityBufferLoaded) {
      void openFile(entityModalRelPath, false, { activate: false });
    }
  }, [entityModalRelPath, entityBufferLoaded, openFile]);

  const title = entityModalRelPath
    ? stripDocExtension(entityModalRelPath.split("/").pop() ?? entityModalRelPath)
    : "资料详情";
  const subtitle = entityModalRelPath ? stripDocExtension(entityModalRelPath) : undefined;

  return (
    <ModalShell
      open={Boolean(entityModalRelPath)}
      onClose={closeEntityDocModal}
      title={title}
      subtitle={subtitle}
      icon={<FileText size={16} style={{ color: "var(--accent-primary)" }} />}
      size="lg"
      bodyClassName="ns-entity-modal-body"
      headerExtra={
        entityModalRelPath ? (
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-primary"
            title="将此大纲/人物/设定收拢停靠到右侧栏，边写边看"
            onClick={() => dockEntityDocToSidebar(entityModalRelPath)}
          >
            <SidebarSimple size={14} />
            <span>收到侧栏</span>
          </button>
        ) : null
      }
    >
      {entityModalRelPath && <NovelEditorPane relPath={entityModalRelPath} isSecondary />}
    </ModalShell>
  );
}
