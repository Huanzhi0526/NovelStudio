import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "dockview/dist/styles/dockview.css";
import "@xyflow/react/dist/style.css";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/ui-controls.css";
import "./styles/home-cards.css";
import "./styles/workbench.css";
import "./styles/editor.css";
import "./styles/assistant-settings.css";
import "./styles/channels.css";
import "./styles/board-canvas.css";
import "./styles/m5-features.css";
import "./styles/m5-modals.css";
import "./styles/kb.css";
import { App } from "./App";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
