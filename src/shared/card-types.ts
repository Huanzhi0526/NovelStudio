export type BookCardColor = "yellow" | "blue" | "green" | "pink" | "purple" | "gray";

export const BOOK_CARD_COLORS: readonly BookCardColor[] = [
  "yellow",
  "blue",
  "green",
  "pink",
  "purple",
  "gray"
] as const;

export function isBookCardColor(value: unknown): value is BookCardColor {
  return typeof value === "string" && (BOOK_CARD_COLORS as readonly string[]).includes(value);
}

export function normalizeCardColor(raw?: unknown): BookCardColor {
  if (isBookCardColor(raw)) return raw;
  if (typeof raw !== "string") return "yellow";
  const clean = raw.trim().toLowerCase();
  switch (clean) {
    case "1":
    case "cobalt":
    case "sky":
      return "blue";
    case "2":
    case "emerald":
    case "mint":
      return "green";
    case "3":
    case "violet":
    case "lavender":
      return "purple";
    case "4":
    case "amber":
    case "gold":
      return "yellow";
    case "5":
    case "rose":
    case "red":
      return "pink";
    case "6":
    case "slate":
    case "neutral":
      return "gray";
    default:
      return "yellow";
  }
}

export type BookCardOrigin =
  | { kind: "manual" }
  | {
      kind: "doc-excerpt";
      relPath: string;
      anchorSnippet: string;
      createdAtLine?: number;
    }
  | {
      kind: "doc-whole";
      relPath: string;
    }
  | {
      kind: "storyline-export";
      pageId: string;
      pageName: string;
      nodeIds: string[];
      sparklinePoints?: Array<{ x: number; y: number }>;
    };

export interface BookCard {
  id: string;
  title: string;
  content: string;
  color: BookCardColor;
  tags: string[];
  pinnedTop?: boolean;
  origin: BookCardOrigin;
  createdAt: string;
  updatedAt: string;
}

export interface BookCardCollection {
  version: 1;
  updatedAt: string;
  cards: BookCard[];
}

export interface BookCardUpsertInput {
  id?: string;
  title: string;
  content?: string;
  color?: BookCardColor;
  tags?: string[];
  pinnedTop?: boolean;
  origin?: BookCardOrigin;
}

export interface BookCardChangedEvent {
  bookRoot: string;
  bookId?: string;
  collection: BookCardCollection;
}

export interface ExportCardToMdResult {
  relPath: string;
  title: string;
  card?: BookCard;
  collection?: BookCardCollection;
}
