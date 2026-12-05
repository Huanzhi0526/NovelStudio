import {
  ArrowCounterClockwise,
  FileArchive,
  FolderOpen,
  FolderPlus,
  PuzzlePiece,
  Trash,
  UploadSimple
} from "@phosphor-icons/react";
import { useState } from "react";
import type { IpcResult, SkillPackageInfo, SkillsOverviewState } from "../../shared/types";
import { DropZoneBox, FlatSelect, PathToken, SwitchToggle } from "../components/ui";
import { useAssistantStore } from "../stores/assistant-store";
import { useSettingsStore } from "../stores/settings-store";
import { ModesConfigSection } from "./ModesConfigSection";
import "../styles/settings/modes-skills.css";

interface SkillsApiWithImportPath {
  importPath?: (
    path: string,
    bookKey?: string
  ) => Promise<IpcResult<{ imported: SkillPackageInfo | null; overview: SkillsOverviewState }>>;
}

export function SkillsManagerTab() {
  const skillsOverview = useSettingsStore((s) => s.skillsOverview);
  const importSkillFolder = useSettingsStore((s) => s.importSkillFolder);
  const importSkillZip = useSettingsStore((s) => s.importSkillZip);
  const deleteSkill = useSettingsStore((s) => s.deleteSkill);
  const setSkillGlobalEnabled = useSettingsStore((s) => s.setSkillGlobalEnabled);
  const setSkillBookEnabled = useSettingsStore((s) => s.setSkillBookEnabled);
  const resetBuiltinSkill = useSettingsStore((s) => s.resetBuiltinSkill);
  const openSkillsFolder = useSettingsStore((s) => s.openSkillsFolder);
  const loadSkills = useSettingsStore((s) => s.loadSkills);

  const runtime = useAssistantStore((s) => s.runtime);
  const bookKey = runtime?.bookKey && runtime.bookKey !== "__global__" ? runtime.bookKey : undefined;
  const bookTitle = runtime?.bookTitle;

  const [importingDrop, setImportingDrop] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const skills = skillsOverview?.skills ?? [];

  const handleResetBuiltin = async (skillId?: string, label?: string) => {
    setErrorMsg(null);
    setStatusMsg(null);
    const ok = await resetBuiltinSkill(skillId, bookKey);
    if (ok) {
      setStatusMsg(
        skillId ? `已将「${label ?? skillId}」恢复为官方默认预设。` : "已恢复全部官方默认预设技能。"
      );
    }
  };

  const handleDropSkillPaths = async (paths: string[]) => {
    const skillsApi = window.novelApi?.skills as SkillsApiWithImportPath | undefined;
    if (!skillsApi?.importPath) {
      setErrorMsg("当前版本主进程尚未提供路径直导接口，请点击上方按钮选择文件夹或 .zip。");
      return;
    }
    setImportingDrop(true);
    setErrorMsg(null);
    setStatusMsg(null);

    const importedNames: string[] = [];
    const errors: string[] = [];

    for (const droppedPath of paths) {
      const res = await skillsApi.importPath(droppedPath, bookKey);
      if (res.ok) {
        if (res.data.imported?.name) {
          importedNames.push(res.data.imported.name);
        }
      } else {
        errors.push(res.error);
      }
    }

    await loadSkills(bookKey);
    setImportingDrop(false);

    if (errors.length > 0) {
      setErrorMsg(errors.join("；"));
    }
    if (importedNames.length > 0) {
      setStatusMsg(`已导入技能包：${importedNames.join("、")}`);
    } else if (errors.length === 0) {
      setStatusMsg("技能包导入完成。");
    }
  };

  return (
    <div className="ns-settings-pane ns-modes-skills-pane">
      <ModesConfigSection />

      <div className="ns-settings-divider" />

      <div className="ns-settings-toolbar">
        <div>
          <h4>创作技能包</h4>
          <p>管理官方方法论预设与自定义技能包，支持直接拖入文件夹或 .zip 压缩包。</p>
        </div>
        <div className="ns-kb-toolbar-btns">
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            disabled={importingDrop}
            onClick={() => void handleResetBuiltin()}
            title="恢复全部 4 套官方默认预设技能（若曾删除或修改将重置）"
          >
            <ArrowCounterClockwise size={13} aria-hidden="true" />
            <span>恢复全部官方预设</span>
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-primary"
            disabled={importingDrop}
            onClick={() => void importSkillFolder(bookKey)}
          >
            <FolderPlus size={13} />
            <span>导入文件夹</span>
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            disabled={importingDrop}
            onClick={() => void importSkillZip(bookKey)}
          >
            <FileArchive size={13} />
            <span>导入 .zip</span>
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => void openSkillsFolder()}
            title={skillsOverview?.skillsDir}
          >
            <FolderOpen size={13} />
            <span>打开目录</span>
          </button>
        </div>
      </div>

      {statusMsg && <div className="ns-ref-banner is-success">{statusMsg}</div>}
      {errorMsg && <div className="ns-ref-banner is-error">{errorMsg}</div>}

      {skills.length === 0 ? (
        <DropZoneBox
          disabled={importingDrop}
          onDropPaths={(paths) => void handleDropSkillPaths(paths)}
          onMissingPaths={() =>
            setErrorMsg("未获取到本地路径，请点击上方「导入文件夹」或「导入 .zip」。")
          }
          ariaLabel="拖入技能文件夹或 .zip 压缩包以导入"
        >
          <PuzzlePiece size={24} className="ns-kb-empty-icon" />
          <div className="ns-settings-empty-card-title">
            {importingDrop ? "正在导入技能包…" : "拖入技能文件夹或 .zip 包"}
          </div>
          <p className="ns-ui-empty-plain-desc">
            将包含 SKILL.md 的目录或 .zip 压缩包拖入此处即可自动导入，或点击「恢复全部官方预设」找回默认技能。
          </p>
        </DropZoneBox>
      ) : (
        <>
          <DropZoneBox
            className="ns-skill-dropzone-compact"
            disabled={importingDrop}
            onDropPaths={(paths) => void handleDropSkillPaths(paths)}
            onMissingPaths={() =>
              setErrorMsg("未获取到本地路径，请点击上方「导入文件夹」或「导入 .zip」。")
            }
            ariaLabel="拖入新的技能文件夹或 .zip 压缩包"
          >
            <UploadSimple size={15} />
            <span>
              {importingDrop ? "正在导入技能包…" : "将新的技能文件夹或 .zip 压缩包拖放到此处快速导入"}
            </span>
          </DropZoneBox>

          <div className="ns-skills-list">
            {skills.map((skill) => {
              const bookOverrideValue =
                skill.enabledForBook === null ? "inherit" : skill.enabledForBook ? "on" : "off";
              const overrideOptions = [
                { value: "inherit", label: "跟随全局" },
                { value: "on", label: "本书强制启用" },
                { value: "off", label: "本书禁用" }
              ];

              return (
                <div key={skill.id} className="ns-skill-card">
                  <div className="ns-skill-head">
                    <div>
                      <div className="ns-skill-title">
                        <span>{skill.name}</span>
                        {skill.builtInPreset && <span className="ns-badge is-accent">官方预设</span>}
                        {skill.builtInPreset && (
                          <span
                            className="ns-badge"
                            title="官方预设仅在绑定它的创作模式下按需激活，不会在自由协作模式中额外占用上下文"
                          >
                            模式绑定触发
                          </span>
                        )}
                        {skill.customizedFromPreset && (
                          <span className="ns-badge is-warning">已自定义修改</span>
                        )}
                        <span className="ns-badge">{skill.id}</span>
                        <span className={`ns-badge ${skill.effectiveEnabled ? "is-success" : "is-muted"}`}>
                          {skill.effectiveEnabled ? "当前作品已启用" : "已停用"}
                        </span>
                      </div>
                      <div className="ns-skill-desc">{skill.description}</div>
                    </div>

                    <div className="ns-skill-head-actions">
                      {skill.builtInPreset && (
                        <button
                          type="button"
                          className="ns-btn ns-btn-compact"
                          onClick={() => void handleResetBuiltin(skill.id, skill.name)}
                          title="将此内置预设技能恢复为官方默认内容"
                        >
                          <ArrowCounterClockwise size={12} aria-hidden="true" />
                          <span>恢复默认</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="ns-icon-btn"
                        onClick={() => void deleteSkill(skill.id, bookKey)}
                        title="移除此技能包"
                      >
                        <Trash size={14} />
                      </button>
                    </div>
                  </div>

                  {skill.files.length > 0 && (
                    <div className="ns-skill-files">
                      {skill.files.slice(0, 6).map((f) => (
                        <PathToken key={f} mono>
                          {f}
                        </PathToken>
                      ))}
                      {skill.files.length > 6 && (
                        <span className="ns-muted-text">+{skill.files.length - 6}</span>
                      )}
                    </div>
                  )}

                  <div className="ns-skill-controls">
                    <SwitchToggle
                      size="sm"
                      checked={skill.enabledGlobally}
                      onChange={(checked) => void setSkillGlobalEnabled(skill.id, checked, bookKey)}
                      label="全局默认启用"
                    />

                    {bookKey && (
                      <div className="ns-skill-book-override">
                        <span className="ns-muted-text">《{bookTitle}》：</span>
                        <FlatSelect
                          compact
                          className="ns-kb-scope-select"
                          ariaLabel={`${skill.name} 本书启用策略`}
                          value={bookOverrideValue}
                          options={overrideOptions}
                          onChange={(val) => {
                            void setSkillBookEnabled(
                              bookKey,
                              skill.id,
                              val === "inherit" ? null : val === "on"
                            );
                          }}
                        />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
