import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";

function resolveRendererChunk(id: string): string | undefined {
  if (!id.includes("node_modules")) return undefined;
  if (id.includes("/@xyflow/")) return "vendor-xyflow";
  if (
    id.includes("/force-graph/") ||
    id.includes("/d3-force") ||
    id.includes("/d3-quadtree/")
  ) {
    return "vendor-graph";
  }
  if (id.includes("/@codemirror/") || id.includes("/@lezer/")) return "vendor-codemirror";
  if (id.includes("/dockview")) return "vendor-dockview";
  if (
    id.includes("/react-markdown/") ||
    id.includes("/remark-") ||
    id.includes("/unified/") ||
    id.includes("/micromark") ||
    id.includes("/mdast-") ||
    id.includes("/hast-")
  ) {
    return "vendor-markdown";
  }
  if (id.includes("/react-arborist/")) return "vendor-arborist";
  if (id.includes("/@phosphor-icons/")) return "vendor-icons";
  if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("/zustand/")) {
    return "vendor-react";
  }
  return undefined;
}

export default defineConfig({
  main: {
    plugins: [
      externalizeDepsPlugin({
        exclude: [
          "@earendil-works/pi-agent-core",
          "@earendil-works/pi-ai",
          "docx"
        ]
      })
    ],
    resolve: {
      alias: {
        "@shared": resolve("src/shared"),
        "@main": resolve("src/main")
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        "@shared": resolve("src/shared")
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        "@shared": resolve("src/shared"),
        "@renderer": resolve("src/renderer")
      }
    },
    plugins: [react()],
    build: {
      rollupOptions: {
        output: {
          manualChunks: resolveRendererChunk
        }
      }
    }
  }
});
