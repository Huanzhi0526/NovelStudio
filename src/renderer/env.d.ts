/// <reference types="vite/client" />

import type { NovelBridgeApi } from "../preload/index";

declare global {
  interface Window {
    novelApi?: NovelBridgeApi;
  }
}

export {};
