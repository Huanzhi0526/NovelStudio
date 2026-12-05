import { useMemo, useState } from "react";
import { MagnifyingGlass, Plus } from "@phosphor-icons/react";
import type { BookContextInfo, ResolvedMaterial } from "../../shared/types";
import { MinimalCheck } from "../components/ui";

const KIND_LABEL: Record<ResolvedMaterial["kind"], string> = {
  outline: "大纲",
  character: "角色",
  setting: "设定"
};

const MATCHED_BY_LABEL: Record<ResolvedMaterial["matchedBy"], string> = {
  wikilink: "双链匹配",
  mention: "名称提及",
  manual: "手动添加",
  fallback: "兜底推荐"
};

export interface ExpansionMaterialsSectionProps {
  book: BookContextInfo | null;
  useMaterials: boolean;
  onUseMaterialsChange: (next: boolean) => void;
  materials: ResolvedMaterial[];
  loadingMaterials: boolean;
  onAddMaterial: (picked: ResolvedMaterial) => void;
  onToggleMaterial: (path: string) => void;
}

export function ExpansionMaterialsSection({
  book,
  useMaterials,
  onUseMaterialsChange,
  materials,
  loadingMaterials,
  onAddMaterial,
  onToggleMaterial
}: ExpansionMaterialsSectionProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [allMaterials, setAllMaterials] = useState<ResolvedMaterial[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);

  const pickerCandidates = useMemo(() => {
    const existingPaths = new Set(materials.map((m) => m.path));
    const q = pickerQuery.trim().toLowerCase();
    return allMaterials
      .filter((m) => !existingPaths.has(m.path))
      .filter(
        (m) =>
          !q ||
          m.title.toLowerCase().includes(q) ||
          m.name.toLowerCase().includes(q) ||
          m.path.toLowerCase().includes(q)
      )
      .slice(0, 24);
  }, [allMaterials, materials, pickerQuery]);

  const openMaterialPicker = async () => {
    if (!book || !window.novelApi) return;
    setPickerOpen((prev) => !prev);
    if (allMaterials.length > 0) return;
    setPickerLoading(true);
    const res = await window.novelApi.book.listAllMaterials({
      bookId: book.id,
      bookRoot: book.bookRoot
    });
    setPickerLoading(false);
    if (res.ok) setAllMaterials(res.data);
  };

  const selectedCount = materials.filter((m) => m.selected).length;

  return (
    <div className="ns-field-block">
      <div className="ns-materials-top">
        <MinimalCheck
          checked={useMaterials}
          disabled={!book}
          onChange={onUseMaterialsChange}
          label="同时读取本作品的大纲、角色和设定"
        />
        {book && useMaterials && (
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => void openMaterialPicker()}
          >
            <Plus size={12} />
            <span>添加设定</span>
          </button>
        )}
      </div>

      {pickerOpen && (
        <div className="ns-material-picker-box">
          <div className="ns-search-input-wrap">
            <MagnifyingGlass size={13} className="ns-search-icon" />
            <input
              type="text"
              className="ns-search-input"
              placeholder="检索设定卡标题或路径…"
              value={pickerQuery}
              onChange={(e) => setPickerQuery(e.target.value)}
              autoFocus
            />
          </div>
          <div className="ns-material-picker-list">
            {pickerLoading ? (
              <span className="ns-word-stat">正在加载本书设定列表…</span>
            ) : pickerCandidates.length === 0 ? (
              <span className="ns-word-stat">没有可添加的设定文档</span>
            ) : (
              pickerCandidates.map((item) => (
                <button
                  key={item.path}
                  type="button"
                  className="ns-material-picker-item"
                  onClick={() => {
                    onAddMaterial(item);
                    setPickerOpen(false);
                  }}
                >
                  <span className="ns-pill-kind">{KIND_LABEL[item.kind]}</span>
                  <span className="ns-ellipsis">{item.title}</span>
                  <span className="ns-word-stat ns-ellipsis">{item.path}</span>
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {book && useMaterials && (
        <div className="ns-materials-pills">
          {loadingMaterials ? (
            <span className="ns-word-stat">正在打分匹配关联设定笔记…</span>
          ) : materials.length === 0 ? (
            <span className="ns-word-stat">
              未自动命中关联设定，可点击右上角「+ 添加设定」手动挑选。
            </span>
          ) : (
            materials.map((item) => (
              <button
                key={item.path}
                type="button"
                className={`ns-material-pill ${item.selected ? "is-selected" : ""}`}
                title={`${item.path}（${MATCHED_BY_LABEL[item.matchedBy]}，分值 ${item.score}）`}
                onClick={() => onToggleMaterial(item.path)}
              >
                <span>{item.selected ? "✓" : "+"}</span>
                <span className="ns-pill-kind">{KIND_LABEL[item.kind]}</span>
                <span>{item.title}</span>
              </button>
            ))
          )}
        </div>
      )}

      <p className="ns-exp-helper">
        将发送扩写提示与光标前后局部章节内容，并在正文原位直接预览。
        {book && useMaterials && selectedCount > 0 ? ` 已选中 ${selectedCount} 份关联设定。` : ""}
      </p>
    </div>
  );
}
