import { CaretLeft, CaretRight } from "@phosphor-icons/react";

export interface SidebarEdgeHandlesProps {
  showLeftSidebar: boolean;
  showRightSidebar: boolean;
  onExpandLeft: () => void;
  onExpandRight: () => void;
}

export function SidebarEdgeHandles({
  showLeftSidebar,
  showRightSidebar,
  onExpandLeft,
  onExpandRight
}: SidebarEdgeHandlesProps) {
  return (
    <>
      {!showLeftSidebar && (
        <button
          type="button"
          className="ns-edge-handle is-left"
          onClick={onExpandLeft}
          aria-label="展开左侧目录栏"
          title="展开左侧目录栏"
        >
          <CaretRight size={13} weight="bold" aria-hidden="true" />
        </button>
      )}
      {!showRightSidebar && (
        <button
          type="button"
          className="ns-edge-handle is-right"
          onClick={onExpandRight}
          aria-label="展开右侧辅助栏"
          title="展开右侧辅助栏"
        >
          <CaretLeft size={13} weight="bold" aria-hidden="true" />
        </button>
      )}
    </>
  );
}
