export const APP_NAME = "Novel Studio";
export const APP_ID = "com.novelstudio.app";
export const APP_DATA_DIR_NAME = "novel-studio-app";
export const APP_VERSION_FALLBACK = "0.1.0";

export const BOOK_CONFIG_DIR = ".novel-studio";
export const BOARD_CONFIG_FILENAME = "board.json";
export const ORDER_CONFIG_FILENAME = "order.json";
export const BOOK_PREFS_FILENAME = "book.json";

export const MANUSCRIPT_DIR_NAME = "正文";
export const AGENTS_FILENAME = "AGENTS.md";
export const CREATION_LOG_FILENAME = "创作日志.md";

export const DEFAULT_MATERIAL_FOLDERS = [
  "设定",
  "人物",
  "人设",
  "大纲",
  "角色",
  "世界观",
  "资料"
] as const;

export const DEFAULT_MEMORY_TEMPLATE =
  "# 本书创作记忆\n\n## 当前创作进度\n- 当前所处卷/章：（未填写）\n\n## 主旨与风格偏好\n\n## 已确认决定\n\n## 待定建议\n";

export const DEFAULT_LOG_TEMPLATE =
  "# 创作日志\n\n> 按时间记录每轮创作里程碑、设定变更与会话压缩摘要。\n";
