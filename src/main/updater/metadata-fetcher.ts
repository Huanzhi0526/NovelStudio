import type { UpdateChannelMode, UpdateSourcePreferences } from "../../shared/types";
import {
  buildVersionReleaseUrl,
  compareSemver,
  normalizeReleaseNotes,
  parseLatestYamlToManifest,
  parseReleaseMetaJson,
  parseSemverParts,
  sanitizeReleaseUrl
} from "./release-manifest-parser";
import {
  buildMetadataCheckPlan,
  fetchWithSafeRedirects,
  resolveManifestAsset,
  type DnsLookupImpl,
  type MetadataSourceCandidate
} from "./update-source-resolver";
import {
  METADATA_TIMEOUT_MS,
  QUICK_SUPERSEDE_TIMEOUT_MS,
  type ParsedMetadataOutcome
} from "./updater-types";

export interface MetadataFetchContext {
  currentVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  env: NodeJS.ProcessEnv;
  fetchImpl: typeof fetch;
  lookupImpl?: DnsLookupImpl;
  verifyDns: boolean;
  signal?: AbortSignal;
}

export async function fetchMetadataCandidate(
  ctx: MetadataFetchContext,
  candidate: MetadataSourceCandidate,
  timeoutMs = METADATA_TIMEOUT_MS
): Promise<{ outcome: ParsedMetadataOutcome | null; isNotFound: boolean }> {
  const headers: Record<string, string> = {
    "User-Agent": `Novel-Studio/${ctx.currentVersion}`
  };
  if (candidate.format === "github-api") {
    headers["Accept"] = "application/vnd.github+json";
  }

  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const onParentAbort = () => {
    controller.abort(ctx.signal?.reason ?? new Error("更新检查已取消"));
  };
  if (ctx.signal) {
    if (ctx.signal.aborted) {
      onParentAbort();
    } else {
      ctx.signal.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      const err = new Error(`${candidate.label} 请求超时（>${timeoutMs}ms）`);
      controller.abort(err);
      reject(err);
    }, timeoutMs);
    timeoutId.unref?.();
  });

  const runFetch = async (): Promise<{ outcome: ParsedMetadataOutcome | null; isNotFound: boolean }> => {
    const res = await fetchWithSafeRedirects(candidate.url, {
      fetchImpl: ctx.fetchImpl,
      headers,
      signal: controller.signal,
      allowQueryOnRedirect: candidate.format !== "github-api",
      authoritativeOnly: candidate.trustLevel === "authoritative",
      verifyDns: ctx.verifyDns,
      lookupImpl: ctx.lookupImpl,
      fieldLabel: candidate.label
    });

    if (res.status === 404) {
      void res.body?.cancel().catch(() => {});
      return { outcome: null, isNotFound: true };
    }
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      throw new Error(`${candidate.label} HTTP ${res.status}`);
    }

    if (candidate.format === "release-meta") {
      const json = await res.json();
      const manifest = parseReleaseMetaJson(json);
      if (!manifest) {
        throw new Error(`${candidate.label} release-meta.json 格式无效`);
      }
      return {
        isNotFound: false,
        outcome: {
          version: manifest.version,
          releaseName: manifest.tag || `v${manifest.version}`,
          releaseNotes: manifest.releaseNotes,
          releaseDate: manifest.publishedAt,
          releaseUrl: buildVersionReleaseUrl(manifest.version),
          manifest
        }
      };
    }

    if (candidate.format === "latest-yml") {
      const text = await res.text();
      const manifest = parseLatestYamlToManifest(text);
      if (!manifest) {
        throw new Error(`${candidate.label} YAML 清单格式无效`);
      }
      return {
        isNotFound: false,
        outcome: {
          version: manifest.version,
          releaseName: `v${manifest.version}`,
          releaseDate: manifest.publishedAt,
          releaseUrl: buildVersionReleaseUrl(manifest.version),
          manifest
        }
      };
    }

    const data = (await res.json()) as {
      tag_name?: string;
      name?: string;
      body?: string;
      published_at?: string;
      html_url?: string;
      prerelease?: boolean;
      draft?: boolean;
    };
    const latestVersion = String(data.tag_name ?? "").trim().replace(/^v/i, "");
    if (!latestVersion || data.draft || data.prerelease) {
      return { outcome: null, isNotFound: true };
    }
    if (!parseSemverParts(latestVersion)) {
      throw new Error(`${candidate.label} 返回的版本号格式无效`);
    }
    return {
      isNotFound: false,
      outcome: {
        version: latestVersion,
        releaseName: data.name?.trim() || `v${latestVersion}`,
        releaseNotes: normalizeReleaseNotes(data.body),
        releaseDate: data.published_at,
        releaseUrl: sanitizeReleaseUrl(data.html_url || buildVersionReleaseUrl(latestVersion))
      }
    };
  };

  const fetchPromise = runFetch();
  // Prevent unhandled rejection if timeout fires first and fetch settles later
  fetchPromise.catch(() => {});

  try {
    return await Promise.race([fetchPromise, timeoutPromise]);
  } finally {
    ctx.signal?.removeEventListener("abort", onParentAbort);
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
  }
}

export type TieredCheckResolution =
  | { kind: "stale" }
  | { kind: "matched"; outcome: ParsedMetadataOutcome; candidate: MetadataSourceCandidate }
  | { kind: "not-found" }
  | { kind: "failed"; error: unknown };

export async function runTieredMetadataCheck(params: {
  ctx: MetadataFetchContext;
  prefs: UpdateSourcePreferences;
  channelMode: UpdateChannelMode;
  isStale: () => boolean;
}): Promise<TieredCheckResolution> {
  const { ctx, prefs, isStale } = params;
  const plan = buildMetadataCheckPlan(prefs, ctx.platform);
  let lastError: unknown = null;
  let sawNotFoundOnly = false;
  let fallbackAuthoritative: {
    outcome: ParsedMetadataOutcome;
    candidate: MetadataSourceCandidate;
  } | null = null;
  let notAvailableAuthoritative: {
    outcome: ParsedMetadataOutcome;
    candidate: MetadataSourceCandidate;
  } | null = null;

  const resolvedReleaseMetaKinds = new Set<string>();
  let probedGithubSupersede = false;

  for (const candidate of plan.authoritative) {
    if (isStale()) return { kind: "stale" };
    if (candidate.format === "latest-yml" && resolvedReleaseMetaKinds.has(candidate.kind)) {
      continue;
    }

    let timeoutMs = METADATA_TIMEOUT_MS;
    const hasOfficialNotAvailable =
      notAvailableAuthoritative?.candidate.kind === "official-custom" && !fallbackAuthoritative;
    if (hasOfficialNotAvailable) {
      if (plan.channelMode === "official-custom") {
        break;
      }
      if (plan.channelMode === "auto" && candidate.kind === "github-direct") {
        if (probedGithubSupersede || candidate.format !== "release-meta") {
          break;
        }
        probedGithubSupersede = true;
        timeoutMs = QUICK_SUPERSEDE_TIMEOUT_MS;
      }
    }

    try {
      const { outcome, isNotFound } = await fetchMetadataCandidate(ctx, candidate, timeoutMs);
      if (isStale()) return { kind: "stale" };
      if (outcome) {
        const cmp = compareSemver(outcome.version, ctx.currentVersion);
        if (cmp <= 0) {
          if (candidate.format === "release-meta") {
            resolvedReleaseMetaKinds.add(candidate.kind);
          }
          // Do not short-circuit on a lagging primary manifest; allow newer authoritative sources (e.g. GitHub) to supersede it.
          if (
            !notAvailableAuthoritative ||
            compareSemver(outcome.version, notAvailableAuthoritative.outcome.version) > 0
          ) {
            notAvailableAuthoritative = { outcome, candidate };
          }
          if (probedGithubSupersede) break;
          continue;
        }
        const resolvedAsset = outcome.manifest
          ? resolveManifestAsset(outcome.manifest, {
              platform: ctx.platform,
              arch: ctx.arch,
              env: ctx.env
            })
          : null;
        if (resolvedAsset) {
          const enrichedOutcome: ParsedMetadataOutcome =
            !outcome.releaseNotes &&
            fallbackAuthoritative?.outcome.releaseNotes &&
            fallbackAuthoritative.outcome.version === outcome.version
              ? { ...outcome, releaseNotes: fallbackAuthoritative.outcome.releaseNotes }
              : outcome;
          return { kind: "matched", outcome: enrichedOutcome, candidate };
        }
        if (fallbackAuthoritative === null) {
          fallbackAuthoritative = { outcome, candidate };
        } else if (
          !fallbackAuthoritative.outcome.releaseNotes &&
          outcome.releaseNotes &&
          fallbackAuthoritative.outcome.version === outcome.version
        ) {
          const existingOutcome: ParsedMetadataOutcome = fallbackAuthoritative.outcome;
          fallbackAuthoritative = {
            candidate: fallbackAuthoritative.candidate,
            outcome: { ...existingOutcome, releaseNotes: outcome.releaseNotes }
          };
        }
        if (probedGithubSupersede) break;
        continue;
      }
      if (isNotFound) {
        sawNotFoundOnly = true;
      }
      if (probedGithubSupersede) break;
    } catch (err) {
      lastError = err;
      if (probedGithubSupersede) break;
    }
  }

  if (isStale()) return { kind: "stale" };
  if (fallbackAuthoritative) {
    return {
      kind: "matched",
      outcome: fallbackAuthoritative.outcome,
      candidate: fallbackAuthoritative.candidate
    };
  }
  if (notAvailableAuthoritative) {
    return {
      kind: "matched",
      outcome: notAvailableAuthoritative.outcome,
      candidate: notAvailableAuthoritative.candidate
    };
  }
  if (sawNotFoundOnly && !lastError) {
    return { kind: "not-found" };
  }

  for (const mirrorCandidate of plan.mirrors) {
    if (isStale()) return { kind: "stale" };
    try {
      const { outcome } = await fetchMetadataCandidate(ctx, mirrorCandidate);
      if (isStale()) return { kind: "stale" };
      if (outcome) {
        return { kind: "matched", outcome, candidate: mirrorCandidate };
      }
    } catch (err) {
      lastError = err;
    }
  }

  if (isStale()) return { kind: "stale" };
  return { kind: "failed", error: lastError };
}
