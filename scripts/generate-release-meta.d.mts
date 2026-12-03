import type { ReleaseMetaManifest } from "../src/shared/updater-types";

export interface GenerateReleaseMetaOptions {
  projectRoot?: string;
  dir?: string;
  outPath?: string;
  notesPath?: string;
  version?: string;
  publishedAt?: string;
  dryRun?: boolean;
  strict?: boolean;
}

export function classifyArtifactFilename(fileName: string): string | null;

export function generateReleaseMeta(
  options?: GenerateReleaseMetaOptions
): Promise<ReleaseMetaManifest>;
