import { useEffect, useState } from "react";
import {
  BookOpen,
  FolderOpen,
  Moon,
  Palette,
  ShieldCheck,
  Sparkles,
  Sun
} from "lucide-react";
import { APP_NAME, APP_VERSION_FALLBACK } from "../shared/brand";
import type { AppInfo, ThemeMode } from "../shared/types";

interface ThemeOption {
  id: ThemeMode;
  label: string;
  desc: string;
  icon: typeof Sun;
}

const THEME_OPTIONS: readonly ThemeOption[] = [
  { id: "light", label: "温润纸墨", desc: "日间清爽纸面", icon: Sun },
  { id: "sepia", label: "护眼微黄", desc: "长篇沉浸阅读", icon: Palette },
  { id: "dark", label: "深夜墨韵", desc: "低眩光夜间码字", icon: Moon }
];

export function App() {
  const [theme, setTheme] = useState<ThemeMode>("light");
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    let active = true;
    const bridge = window.novelApi;
    if (!bridge) return;
    void bridge.getAppInfo().then((res) => {
      if (active && res.ok) {
        setAppInfo(res.data);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div
      style={{
        minHeight: "100%",
        display: "flex",
        flexDirection: "column",
        backgroundColor: "var(--bg-canvas)",
        color: "var(--text-primary)"
      }}
    >
      <header
        style={{
          height: "48px",
          padding: "0 20px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          borderBottom: "1px solid var(--border-subtle)",
          backgroundColor: "var(--bg-surface)"
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <BookOpen size={18} style={{ color: "var(--accent-primary)" }} />
          <span style={{ fontWeight: 600, fontSize: "14px", letterSpacing: "0.01em" }}>
            {appInfo?.appName ?? APP_NAME}
          </span>
          <span
            style={{
              fontSize: "11px",
              padding: "2px 8px",
              borderRadius: "var(--radius-pill)",
              backgroundColor: "var(--accent-soft)",
              color: "var(--accent-text)",
              fontFamily: "var(--font-mono)"
            }}
          >
            v{appInfo?.version ?? APP_VERSION_FALLBACK}
          </span>
        </div>

        <div
          role="group"
          aria-label="主题预览切换"
          style={{ display: "flex", alignItems: "center", gap: "6px" }}
        >
          {THEME_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = theme === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                className="ns-btn"
                onClick={() => setTheme(opt.id)}
                aria-pressed={active}
                style={{
                  height: "28px",
                  padding: "0 10px",
                  fontSize: "12px",
                  backgroundColor: active ? "var(--bg-active)" : "var(--bg-surface)",
                  borderColor: active ? "var(--accent-primary)" : "var(--border-default)",
                  color: active ? "var(--accent-text)" : "var(--text-secondary)"
                }}
              >
                <Icon size={13} />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      </header>

      <main
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "32px 24px"
        }}
      >
        <section
          style={{
            width: "100%",
            maxWidth: "760px",
            backgroundColor: "var(--bg-surface)",
            border: "1px solid var(--border-default)",
            borderRadius: "var(--radius-lg)",
            boxShadow: "var(--shadow-md)",
            padding: "32px"
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "12px" }}>
            <span
              style={{
                width: "36px",
                height: "36px",
                borderRadius: "var(--radius-md)",
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent-primary)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center"
              }}
            >
              <Sparkles size={18} />
            </span>
            <div>
              <h1 style={{ margin: 0, fontSize: "20px", fontWeight: 650 }}>
                {APP_NAME} 桌面创作工作台
              </h1>
              <p style={{ margin: "2px 0 0", fontSize: "13px", color: "var(--text-secondary)" }}>
                纯本地 Markdown 底座 · 左文右脑 AI 协同 · 正文沙盒只读守护
              </p>
            </div>
          </div>

          <div
            style={{
              marginTop: "20px",
              padding: "16px 18px",
              borderRadius: "var(--radius-md)",
              backgroundColor: "var(--bg-elevated)",
              border: "1px solid var(--border-subtle)",
              fontFamily: "var(--font-editor)",
              fontSize: "15px",
              lineHeight: 1.85,
              color: "var(--text-primary)"
            }}
          >
            <p style={{ margin: 0, textIndent: "2em" }}>
              雨落青瓦，灯火初明。所有的章节、人物小传与世界观设定都将以纯文本 Markdown
              的形式安静躺在你的本地文件夹中；而创作助手只会在设定区与看板层为你整理脉络，绝不越界触碰你的正文原稿。
            </p>
          </div>

          <div
            style={{
              marginTop: "20px",
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
              gap: "12px"
            }}
          >
            <div
              style={{
                padding: "14px",
                borderRadius: "var(--radius-md)",
                border: "1px solid var(--border-subtle)",
                backgroundColor: "var(--bg-elevated)"
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px", fontWeight: 600, fontSize: "13px" }}>
                <FolderOpen size={15} style={{ color: "var(--accent-primary)" }} />
                <span>单书沙盒已就绪</span>
              </div>
              <p style={{ margin: "6px 0 0", fontSize: "12px", color: "var(--text-secondary)" }}>
                支持 VaultBookAdapter 边界锁定与 .novel-studio 看板配置校验。
              </p>
            </div>

            <div
              style={{
                padding: "14px",
                borderRadius: "var(--radius-md)",
                border: "1px solid var(--border-subtle)",
                backgroundColor: "var(--bg-elevated)"
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px", fontWeight: 600, fontSize: "13px" }}>
                <ShieldCheck size={15} style={{ color: "var(--color-success)" }} />
                <span>跨平台密钥库</span>
              </div>
              <p style={{ margin: "6px 0 0", fontSize: "12px", color: "var(--text-secondary)" }}>
                SecretVault 支持 safeStorage 与 AES-256-GCM 优雅降级。
              </p>
            </div>
          </div>

          <div
            style={{
              marginTop: "22px",
              paddingTop: "16px",
              borderTop: "1px solid var(--border-subtle)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "12px",
              fontSize: "12px",
              color: "var(--text-muted)"
            }}
          >
            <span>
              当前主题：{THEME_OPTIONS.find((t) => t.id === theme)?.label}（{THEME_OPTIONS.find((t) => t.id === theme)?.desc}）
            </span>
            <span style={{ fontFamily: "var(--font-mono)" }}>
              {appInfo
                ? `${appInfo.platform}/${appInfo.arch} · Electron ${appInfo.electronVersion} · Node ${appInfo.nodeVersion}`
                : "Milestone 0 Design Foundation"}
            </span>
          </div>
        </section>
      </main>
    </div>
  );
}
