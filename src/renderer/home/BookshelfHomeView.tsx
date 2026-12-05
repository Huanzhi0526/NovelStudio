import { useEffect, useState } from "react";
import {
  ArrowsClockwise,
  BookBookmark,
  Books,
  FolderOpen,
  Sparkle
} from "@phosphor-icons/react";
import type { BookshelfBookEntry, BookshelfCatalogState } from "../../shared/types";
import { BookKbMountPopover } from "../components/BookKbMountPopover";
import { DropZoneBox, PathToken } from "../components/ui";
import { useWorkspaceStore } from "../stores/workspace-store";
import { BookCoverCard } from "./BookCoverCard";
import { CreateBookModal } from "./CreateBookModal";
import { DeleteBookConfirmModal } from "./DeleteBookConfirmModal";
import { HomeUpdateBanner } from "./HomeUpdateBanner";

function normalizeRootCompare(raw: string | null | undefined): string {
  const clean = String(raw ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  return window.novelApi?.platform === "win32" ? clean.toLowerCase() : clean;
}

export function BookshelfHomeView() {
  const bookshelfCatalog = useWorkspaceStore((s) => s.bookshelfCatalog);
  const bookshelfLoading = useWorkspaceStore((s) => s.bookshelfLoading);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);

  const loadBookshelfCatalog = useWorkspaceStore((s) => s.loadBookshelfCatalog);
  const openBookFromBookshelf = useWorkspaceStore((s) => s.openBookFromBookshelf);
  const createDemoVault = useWorkspaceStore((s) => s.createDemoVault);
  const setExportModalOpen = useWorkspaceStore((s) => s.setExportModalOpen);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);

  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<BookshelfBookEntry | null>(null);
  const [kbTarget, setKbTarget] = useState<BookshelfBookEntry | null>(null);

  useEffect(() => {
    if (!bookshelfCatalog && !bookshelfLoading) {
      void loadBookshelfCatalog();
    }
  }, [bookshelfCatalog, bookshelfLoading, loadBookshelfCatalog]);

  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;
  const activeBookRootKey = normalizeRootCompare(activeBook?.bookRoot);

  const applyCatalog = (catalog: BookshelfCatalogState) => {
    useWorkspaceStore.setState({ bookshelfCatalog: catalog, bookshelfLoading: false });
  };

  const handleImportLocalBook = async (folderPath?: string) => {
    const api = window.novelApi;
    if (!api?.bookshelf) return;
    const res = await api.bookshelf.importLocalBook(folderPath);
    if (!res.ok) {
      flashStatus(`导入作品失败：${res.error}`);
      return;
    }
    if (!res.data.canceled) {
      applyCatalog(res.data.catalog);
      flashStatus("已导入本地作品到书架");
    }
  };

  const handleSetPrimaryVault = async () => {
    const api = window.novelApi;
    if (!api?.bookshelf) return;
    const res = await api.bookshelf.setPrimaryVault();
    if (!res.ok) {
      flashStatus(`切换主书库失败：${res.error}`);
      return;
    }
    if (!res.data.canceled) {
      applyCatalog(res.data.catalog);
      flashStatus(
        res.data.catalog.primaryVaultName
          ? `已切换主书库：${res.data.catalog.primaryVaultName}`
          : "已更新主书库目录"
      );
    }
  };

  const handleDropPaths = async (paths: string[]) => {
    if (paths.length === 0) return;
    let latestCatalog: BookshelfCatalogState | null = null;
    let importedCount = 0;
    const api = window.novelApi;
    if (!api?.bookshelf) return;

    for (const folderPath of paths) {
      const res = await api.bookshelf.importLocalBook(folderPath);
      if (res.ok && !res.data.canceled) {
        latestCatalog = res.data.catalog;
        importedCount += 1;
      } else if (!res.ok) {
        flashStatus(`导入失败：${res.error}`);
      }
    }
    if (latestCatalog) {
      applyCatalog(latestCatalog);
    }
    if (importedCount > 0) {
      flashStatus(`已导入 ${importedCount} 个本地作品文件夹到书架`);
    }
  };

  const handleBookCreated = async (result: {
    bookRoot: string;
    workspaceRoot: string;
    bookId: string;
    catalog: BookshelfCatalogState;
  }) => {
    applyCatalog(result.catalog);
    const createdKey = normalizeRootCompare(result.bookRoot);
    const matched = result.catalog.books.find(
      (b) => normalizeRootCompare(b.bookRoot) === createdKey
    );
    const entry: BookshelfBookEntry = matched ?? {
      id: result.bookId,
      title: result.bookId === "." ? "新作品" : result.bookId,
      bookRoot: result.bookRoot,
      workspaceRoot: result.workspaceRoot,
      workspaceMode: result.bookId === "." ? "single-book" : "vault",
      source: result.bookId === "." ? "standalone" : "primary-vault",
      wordCount: 0,
      chapterCount: 1,
      updatedAt: new Date().toISOString(),
      coverColorIndex: 0
    };
    await openBookFromBookshelf(entry);
  };

  const handleExportBook = async (entry: BookshelfBookEntry) => {
    const opened = await openBookFromBookshelf(entry);
    if (opened) {
      setExportModalOpen(true);
    }
  };

  const books = bookshelfCatalog?.books ?? [];

  return (
    <main className="ns-home-shell" aria-label="书架主页">
      <DropZoneBox
        className="ns-home-dropzone-wrap"
        onDropPaths={(paths) => void handleDropPaths(paths)}
        onMissingPaths={() => flashStatus("未能识别拖入的文件夹路径，请点击「导入本地作品」选择")}
        ariaLabel="书架区域，支持拖入本地作品文件夹"
      >
        <div className="ns-home-container">
          <HomeUpdateBanner />

          <section className="ns-home-actions-grid" aria-label="书架快捷操作">
            <button
              type="button"
              className="ns-home-action-card is-primary-action"
              onClick={() => setCreateOpen(true)}
            >
              <span className="ns-home-action-icon">
                <BookBookmark size={22} weight="duotone" />
              </span>
              <span className="ns-home-action-text">
                <span className="ns-home-action-title">新建作品</span>
                <span className="ns-home-action-desc">创建新书与默认目录，立即开始写作</span>
              </span>
            </button>

            <button
              type="button"
              className="ns-home-action-card"
              onClick={() => void handleImportLocalBook()}
            >
              <span className="ns-home-action-icon">
                <FolderOpen size={22} weight="duotone" />
              </span>
              <span className="ns-home-action-text">
                <span className="ns-home-action-title">导入本地作品</span>
                <span className="ns-home-action-desc">
                  添加已有小说文件夹，也支持直接拖入本页面
                </span>
              </span>
            </button>

            <button
              type="button"
              className="ns-home-action-card"
              onClick={() => void handleSetPrimaryVault()}
              title={
                bookshelfCatalog?.primaryVaultPath ??
                bookshelfCatalog?.defaultVaultPath ??
                "设置管理多部作品的主书库目录"
              }
            >
              <span className="ns-home-action-icon">
                <Books size={22} weight="duotone" />
              </span>
              <span className="ns-home-action-text">
                <span className="ns-home-action-title">切换主书库目录</span>
                <span className="ns-home-action-desc">
                  {bookshelfCatalog?.primaryVaultName ? (
                    <>
                      当前：<PathToken>{bookshelfCatalog.primaryVaultName}</PathToken>
                    </>
                  ) : bookshelfCatalog?.defaultVaultName ? (
                    <>
                      未绑定，新建作品将自动创建默认书库{" "}
                      <PathToken title={bookshelfCatalog.defaultVaultPath}>
                        {bookshelfCatalog.defaultVaultName}
                      </PathToken>
                    </>
                  ) : (
                    "绑定包含多部作品的 Obsidian / 本地总书库"
                  )}
                </span>
              </span>
            </button>
          </section>

          <section className="ns-home-library-section" aria-label="我的作品">
            <div className="ns-home-section-header">
              <div className="ns-home-section-title-group">
                <h1 className="ns-home-section-title">全部作品</h1>
                <span className="ns-badge">{books.length} 部</span>
              </div>

              <button
                type="button"
                className="ns-btn ns-btn-compact ns-btn-ghost"
                onClick={() => void loadBookshelfCatalog()}
                disabled={bookshelfLoading}
                title="重新扫描书架目录"
              >
                <ArrowsClockwise size={13} className={bookshelfLoading ? "ns-spin" : ""} />
                <span>刷新书架</span>
              </button>
            </div>

            {bookshelfLoading && !bookshelfCatalog ? (
              <div className="ns-ui-empty-plain">
                <span className="ns-ui-empty-plain-title">正在扫描本地书架…</span>
              </div>
            ) : books.length === 0 ? (
              <div className="ns-ui-empty-plain ns-home-empty-state">
                <Books size={36} weight="duotone" style={{ color: "var(--accent-primary)" }} />
                <div className="ns-ui-empty-plain-title">书架还是空的</div>
                <p className="ns-ui-empty-plain-desc">
                  点击上方卡片新建或导入本地作品，也可以直接将小说文件夹拖入此页面。
                </p>
                <div className="ns-home-empty-actions">
                  <button
                    type="button"
                    className="ns-btn ns-btn-primary"
                    onClick={() => setCreateOpen(true)}
                  >
                    <BookBookmark size={15} weight="duotone" />
                    <span>新建作品</span>
                  </button>
                  <button
                    type="button"
                    className="ns-btn"
                    onClick={() => void handleImportLocalBook()}
                  >
                    <FolderOpen size={15} />
                    <span>导入本地作品</span>
                  </button>
                  <button
                    type="button"
                    className="ns-btn ns-btn-ghost"
                    onClick={() => void createDemoVault({ confirmUnsaved: true })}
                  >
                    <Sparkle size={15} />
                    <span>创建示例书库</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="ns-home-book-grid">
                {books.map((entry) => (
                  <BookCoverCard
                    key={entry.bookRoot}
                    entry={entry}
                    isActiveBook={
                      Boolean(activeBookRootKey) &&
                      normalizeRootCompare(entry.bookRoot) === activeBookRootKey
                    }
                    onOpen={(item) => void openBookFromBookshelf(item)}
                    onCatalogUpdated={applyCatalog}
                    onExportBook={(item) => void handleExportBook(item)}
                    onManageKb={(item) => setKbTarget(item)}
                    onDeleteBook={(item) => setDeleteTarget(item)}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      </DropZoneBox>

      <CreateBookModal
        open={createOpen}
        primaryVaultPath={bookshelfCatalog?.primaryVaultPath ?? null}
        primaryVaultName={bookshelfCatalog?.primaryVaultName ?? null}
        defaultVaultPath={bookshelfCatalog?.defaultVaultPath ?? null}
        defaultVaultName={bookshelfCatalog?.defaultVaultName ?? null}
        onClose={() => setCreateOpen(false)}
        onCreated={(res) => void handleBookCreated(res)}
      />

      <DeleteBookConfirmModal
        open={Boolean(deleteTarget)}
        entry={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={(result) => {
          applyCatalog(result.catalog);
          flashStatus(
            deleteTarget
              ? `已将《${deleteTarget.title}》移入系统回收站`
              : "已将作品移入系统回收站"
          );
        }}
      />

      <BookKbMountPopover
        open={Boolean(kbTarget)}
        mode="modal"
        bookKey={kbTarget?.bookRoot ?? null}
        bookTitle={kbTarget?.title ?? null}
        onClose={() => setKbTarget(null)}
      />
    </main>
  );
}
