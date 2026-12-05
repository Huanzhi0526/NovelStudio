import { lazy, Suspense } from "react";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { WorkspacePromptModal } from "./WorkspacePromptModal";

const CommandPalette = lazy(() =>
  import("./CommandPalette").then((m) => ({ default: m.CommandPalette }))
);
const CreateDocumentModal = lazy(() =>
  import("./CreateDocumentModal").then((m) => ({ default: m.CreateDocumentModal }))
);
const UnsavedChangesModal = lazy(() =>
  import("./UnsavedChangesModal").then((m) => ({ default: m.UnsavedChangesModal }))
);
const DraftRecoveryModal = lazy(() =>
  import("./DraftRecoveryModal").then((m) => ({ default: m.DraftRecoveryModal }))
);
const SettingsModal = lazy(() =>
  import("../settings/SettingsModal").then((m) => ({ default: m.SettingsModal }))
);
const EvidenceReaderModal = lazy(() =>
  import("../assistant/EvidenceReaderModal").then((m) => ({ default: m.EvidenceReaderModal }))
);
const KbReaderModal = lazy(() =>
  import("../assistant/KbReaderModal").then((m) => ({ default: m.KbReaderModal }))
);
const ExportBookModal = lazy(() =>
  import("../settings/ExportBookModal").then((m) => ({ default: m.ExportBookModal }))
);
const EntityDocModal = lazy(() =>
  import("./EntityDocModal").then((m) => ({ default: m.EntityDocModal }))
);

export function WorkbenchModalsHost() {
  const commandPaletteOpen = useWorkspaceStore((s) => s.commandPaletteOpen);
  const promptOpen = useWorkspaceStore((s) => Boolean(s.promptDialog));
  const createDocOpen = useWorkspaceStore((s) => Boolean(s.createDocModal));
  const unsavedOpen = useWorkspaceStore((s) => Boolean(s.unsavedModal));
  const hasRecoverableDrafts = useWorkspaceStore((s) => s.recoverableDrafts.length > 0);
  const settingsOpen = useSettingsStore((s) => s.modalOpen);
  const evidenceOpen = useWorkspaceStore((s) => Boolean(s.evidenceReaderTarget));
  const kbReaderOpen = useWorkspaceStore((s) => Boolean(s.kbReaderTarget));
  const exportOpen = useWorkspaceStore((s) => s.exportModalOpen);
  const entityDocOpen = useWorkspaceStore((s) => Boolean(s.entityModalRelPath));

  return (
    <>
      {promptOpen && <WorkspacePromptModal />}
      {commandPaletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette />
        </Suspense>
      )}
      {createDocOpen && (
        <Suspense fallback={null}>
          <CreateDocumentModal />
        </Suspense>
      )}
      {unsavedOpen && (
        <Suspense fallback={null}>
          <UnsavedChangesModal />
        </Suspense>
      )}
      {hasRecoverableDrafts && (
        <Suspense fallback={null}>
          <DraftRecoveryModal />
        </Suspense>
      )}
      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal />
        </Suspense>
      )}
      {evidenceOpen && (
        <Suspense fallback={null}>
          <EvidenceReaderModal />
        </Suspense>
      )}
      {kbReaderOpen && (
        <Suspense fallback={null}>
          <KbReaderModal />
        </Suspense>
      )}
      {exportOpen && (
        <Suspense fallback={null}>
          <ExportBookModal />
        </Suspense>
      )}
      {entityDocOpen && (
        <Suspense fallback={null}>
          <EntityDocModal />
        </Suspense>
      )}
    </>
  );
}
