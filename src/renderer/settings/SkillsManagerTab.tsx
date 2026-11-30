import { FileArchive, FolderOpen, FolderPlus, Puzzle, Trash2 } from "lucide-react";
import { useAssistantStore } from "../stores/assistant-store";
import { useSettingsStore } from "../stores/settings-store";

export function SkillsManagerTab() {
  const skillsOverview = useSettingsStore((s) => s.skillsOverview);
  const importSkillFolder = useSettingsStore((s) => s.importSkillFolder);
  const importSkillZip = useSettingsStore((s) => s.importSkillZip);
  const deleteSkill = useSettingsStore((s) => s.deleteSkill);
  const setSkillGlobalEnabled = useSettingsStore((s) => s.setSkillGlobalEnabled);
  const setSkillBookEnabled = useSettingsStore((s) => s.setSkillBookEnabled);
  const openSkillsFolder = useSettingsStore((s) => s.openSkillsFolder);

  const runtime = useAssistantStore((s) => s.runtime);
  const bookKey = runtime?.bookKey && runtime.bookKey !== "__global__" ? runtime.bookKey : undefined;
  const bookTitle = runtime?.bookTitle;

  const skills = skillsOverview?.skills ?? [];

  return (
    <div className="ns-settings-pane">
      <div className="ns-settings-toolbar">
        <div>
          <h4>开放创作技能包（Skills 容器）</h4>
          <p>
            软件出厂保持中立开放。你可随时导入包含标准 <code>SKILL.md</code> 与{" "}
            <code>references/*.md</code> 的技能文件夹或 <code>.zip</code> 压缩包。
          </p>
        </div>
        <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-primary"
            onClick={() => void importSkillFolder(bookKey)}
          >
            <FolderPlus size={12} />
            <span>导入文件夹</span>
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => void importSkillZip(bookKey)}
          >
            <FileArchive size={12} />
            <span>导入 .zip</span>
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => void openSkillsFolder()}
            title={skillsOverview?.skillsDir}
          >
            <FolderOpen size={12} />
            <span>打开目录</span>
          </button>
        </div>
      </div>

      {skills.length === 0 ? (
        <div className="ns-settings-empty-card">
          <Puzzle size={22} style={{ color: "var(--text-muted)" }} />
          <div>暂未导入任何自定义技能包</div>
          <p>
            点击上方「导入文件夹」或「导入 .zip」添加任意包含 <code>SKILL.md</code>{" "}
            的技能目录，启用后会自动同步至当前作品会话的 <code>.agents/skills/</code> 并只读放行。
          </p>
        </div>
      ) : (
        <div className="ns-skills-list">
          {skills.map((skill) => (
            <div key={skill.id} className="ns-skill-card">
              <div className="ns-skill-head">
                <div>
                  <div className="ns-skill-title">
                    <span>{skill.name}</span>
                    <span className="ns-badge">{skill.id}</span>
                    <span className={`ns-badge ${skill.effectiveEnabled ? "is-success" : "is-muted"}`}>
                      {skill.effectiveEnabled ? "当前作品已启用" : "已停用"}
                    </span>
                  </div>
                  <div className="ns-skill-desc">{skill.description}</div>
                </div>

                <button
                  type="button"
                  className="ns-icon-btn"
                  onClick={() => void deleteSkill(skill.id, bookKey)}
                  title="移除此技能包"
                >
                  <Trash2 size={14} />
                </button>
              </div>

              <div className="ns-skill-files">
                {skill.files.slice(0, 6).map((f) => (
                  <span key={f} className="ns-skill-file-chip">
                    {f}
                  </span>
                ))}
                {skill.files.length > 6 && (
                  <span className="ns-skill-file-chip">+{skill.files.length - 6}</span>
                )}
              </div>

              <div className="ns-skill-controls">
                <label className="ns-skill-check">
                  <input
                    type="checkbox"
                    checked={skill.enabledGlobally}
                    onChange={(e) => void setSkillGlobalEnabled(skill.id, e.target.checked, bookKey)}
                  />
                  <span>全局默认启用</span>
                </label>

                {bookKey && (
                  <label className="ns-skill-book-override">
                    <span>《{bookTitle}》单独覆盖：</span>
                    <select
                      className="ns-select-compact"
                      value={
                        skill.enabledForBook === null
                          ? "inherit"
                          : skill.enabledForBook
                            ? "on"
                            : "off"
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        void setSkillBookEnabled(
                          bookKey,
                          skill.id,
                          val === "inherit" ? null : val === "on"
                        );
                      }}
                    >
                      <option value="inherit">跟随全局</option>
                      <option value="on">本书强制启用</option>
                      <option value="off">本书禁用</option>
                    </select>
                  </label>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
