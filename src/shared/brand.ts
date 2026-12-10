export const APP_NAME = "矢车菊";
export const APP_EN_NAME = "Centaurea";
export const APP_ID = "com.novelstudio.app";
export const APP_DATA_DIR_NAME = "novel-studio-app";
/** Stable Electron userData folder name inherited from v0.1.0 / v0.2.0 ("Novel Studio") for zero-loss upgrades. */
export const APP_USER_DATA_DIR_NAME = "Novel Studio";
export const APP_VERSION_FALLBACK = "1.0.0";
export const APP_REPO_OWNER = "Huanzhi0526";
export const APP_REPO_NAME = "NovelStudio";
export const APP_REPO_URL = `https://github.com/${APP_REPO_OWNER}/${APP_REPO_NAME}`;
export const APP_RELEASES_URL = `${APP_REPO_URL}/releases`;
export const APP_WEBSITE_URL = "https://huanzhi.me";
export const APP_LATEST_RELEASE_API_URL = `https://api.github.com/repos/${APP_REPO_OWNER}/${APP_REPO_NAME}/releases/latest`;
export const APP_LATEST_RELEASE_DOWNLOAD_BASE_URL = `${APP_RELEASES_URL}/latest/download`;
/** Built-in official HTTPS static release base URL hosted on huanzhi.me (ECS). */
export const APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL = "https://huanzhi.me/releases/latest";
/** Built-in domestic GitHub Release HTTPS mirror prefixes (used strictly as transport mirrors, verified against authoritative SHA-512). */
export const APP_DEFAULT_DOMESTIC_MIRROR_PREFIXES: readonly string[] = [
  "https://ghfast.top/",
  "https://gh-proxy.com/"
];

export const BOOK_CONFIG_DIR = ".novel-studio";
export const BOARD_CONFIG_FILENAME = "board.json";
export const BOARD_LEGACY_BACKUP_FILENAME = "board.legacy-backup.json";
export const ORDER_CONFIG_FILENAME = "order.json";
export const BOOK_PREFS_FILENAME = "book.json";
export const FORESHADOWS_CONFIG_FILENAME = "foreshadows.json";
export const CARDS_CONFIG_FILENAME = "cards.json";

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
