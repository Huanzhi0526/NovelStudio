import { existsSync, realpathSync, rmSync } from "node:fs";
import { BOARD_CONFIG_FILENAME, BOOK_CONFIG_DIR, CARDS_CONFIG_FILENAME } from "../../shared/brand";
import type {
  BookCard,
  BookVisualBoard,
  StoryBoardEdge,
  StoryCanvasCardPlacement,
  StoryCanvasFrame
} from "../../shared/types";
import { DEFAULT_MAIN_PAGE_ID } from "./board-migration";
import { validateBoardV3 } from "./book-config-schema";
import { resolveBookConfigFile, writeBookConfigJson } from "./book-sandbox-fs";
import { validateCardCollection } from "./card-store";

export const STARTER_MAIN_PAGE_NAME = "主线白板";

/**
 * Builds the default "主线白板" onboarding template for newly created books:
 * 1 centered act frame ("第一卷 · 开篇立局", 880×360) containing 3 horizontally
 * connected starter sticky cards with concise whiteboard usage tips.
 */
export function createStarterWhiteboardData(
  nowIso = new Date().toISOString()
): { board: BookVisualBoard; cards: BookCard[] } {
  const cards: BookCard[] = [
    {
      id: "card-starter-1",
      title: "1. 开篇切入：主角处境与悬念",
      content:
        "写下主角开篇的日常处境、核心欲求与第一道悬念钩子。\n\n小贴士：滚轮直接缩放视图，按住鼠标中键（或空格+左键）平移画布。",
      color: "yellow",
      tags: [],
      origin: { kind: "manual" },
      createdAt: nowIso,
      updatedAt: nowIso
    },
    {
      id: "card-starter-2",
      title: "2. 冲突升级：初次破局与设定亮相",
      content:
        "记录打破日常的突发事件、初次对立交锋与关键世界观规则露出。\n\n小贴士：在空白处右键（或双击）即可快速新建卡片、画框或导入大纲。",
      color: "blue",
      tags: [],
      origin: { kind: "manual" },
      createdAt: nowIso,
      updatedAt: nowIso
    },
    {
      id: "card-starter-3",
      title: "3. 阶段高潮：伏笔回收与下卷钩子",
      content:
        "收束本卷核心冲突、兑现关键伏笔，并留出迈向下一卷的地图引子。\n\n小贴士：左键在空白处拖拽可框选多张连线卡片，一键导出为总纲新卡片。",
      color: "green",
      tags: [],
      origin: { kind: "manual" },
      createdAt: nowIso,
      updatedAt: nowIso
    }
  ];

  const frames: StoryCanvasFrame[] = [
    {
      id: "frame-starter-act1",
      title: "第一卷 · 开篇立局",
      color: "blue",
      position: { x: 60, y: 60 },
      size: { width: 880, height: 360 }
    }
  ];

  const placements: StoryCanvasCardPlacement[] = [
    {
      id: "pl-starter-1",
      cardId: "card-starter-1",
      position: { x: 100, y: 140 },
      size: { width: 230, height: 210 }
    },
    {
      id: "pl-starter-2",
      cardId: "card-starter-2",
      position: { x: 385, y: 140 },
      size: { width: 230, height: 210 }
    },
    {
      id: "pl-starter-3",
      cardId: "card-starter-3",
      position: { x: 670, y: 140 },
      size: { width: 230, height: 210 }
    }
  ];

  const edges: StoryBoardEdge[] = [
    {
      id: "edge-starter-1-2",
      source: "pl-starter-1",
      target: "pl-starter-2"
    },
    {
      id: "edge-starter-2-3",
      source: "pl-starter-2",
      target: "pl-starter-3"
    }
  ];

  const board: BookVisualBoard = {
    version: 3,
    updatedAt: nowIso,
    activePageId: DEFAULT_MAIN_PAGE_ID,
    pages: [
      {
        id: DEFAULT_MAIN_PAGE_ID,
        name: STARTER_MAIN_PAGE_NAME,
        edgeStyle: "polyline",
        frames,
        placements,
        edges
      }
    ]
  };

  return { board, cards };
}

/**
 * Seeds `.novel-studio/board.json` and `.novel-studio/cards.json` with the starter
 * whiteboard template ONLY when neither config file exists yet inside `bookRoot`.
 * Pre-validates both payloads and rolls back `cards.json` if `board.json` fails to write,
 * preventing partial orphaned starter files without ever overwriting existing data.
 */
export function seedStarterWhiteboardIfEmpty(bookRoot: string): void {
  const realBookRoot = realpathSync(bookRoot);
  const boardAbs = resolveBookConfigFile(realBookRoot, BOARD_CONFIG_FILENAME);
  const cardsAbs = resolveBookConfigFile(realBookRoot, CARDS_CONFIG_FILENAME);
  if (existsSync(boardAbs) || existsSync(cardsAbs)) {
    return;
  }

  const nowIso = new Date().toISOString();
  const { board, cards } = createStarterWhiteboardData(nowIso);
  const validatedBoard = validateBoardV3(board);
  const validatedCollection = validateCardCollection({
    version: 1,
    updatedAt: nowIso,
    cards
  });

  writeBookConfigJson(
    realBookRoot,
    CARDS_CONFIG_FILENAME,
    `${BOOK_CONFIG_DIR}/${CARDS_CONFIG_FILENAME}`,
    validatedCollection
  );
  try {
    writeBookConfigJson(
      realBookRoot,
      BOARD_CONFIG_FILENAME,
      `${BOOK_CONFIG_DIR}/${BOARD_CONFIG_FILENAME}`,
      validatedBoard
    );
  } catch (err) {
    try {
      rmSync(cardsAbs, { force: true });
    } catch {
      // best-effort rollback
    }
    throw err;
  }
}
