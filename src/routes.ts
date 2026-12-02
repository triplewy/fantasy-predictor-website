/**
 * Hash routing. The part after "#" never reaches the server, so every URL loads index.html
 * and works on GitHub Pages (refresh, bookmarks, shared links) without server rewrites.
 *   #/rankings/weekly              Weekly rankings, all positions (also #/rankings)
 *   #/rankings/weekly/qb … /dst    Weekly rankings filtered to a position tab (dst = D/ST)
 *   #/rankings/season              Season rankings, all positions
 *   #/rankings/season/qb … /dst    Season rankings filtered to a position tab (dst = D/ST)
 *   #/lineup-optimizer             Lineup optimizer
 *   #/compare                      Compare players
 *   #/compare?players=<id1>,<id2>  Compare specific players (up to 5, comma-separated IDs)
 *   #/compare?player=<id>          Compare players, adding that player on arrival
 */
export type Page = "rankings" | "lineup" | "compare";
export type RankingType = "weekly" | "season";
export type PositionFilter = "ALL" | "QB" | "RB" | "WR" | "TE" | "FLEX" | "K" | "DST";
export const maxComparePlayers = 5;

const positionSlugs: Record<PositionFilter, string> = {
  ALL: "",
  QB: "qb",
  RB: "rb",
  WR: "wr",
  TE: "te",
  FLEX: "flex",
  K: "k",
  DST: "dst",
};

const pageHashes: Record<Page, string> = {
  rankings: "#/rankings",
  lineup: "#/lineup-optimizer",
  compare: "#/compare",
};

// Older links, still honored.
const legacyHashes: Record<string, Page> = {
  "#/lineup": "lineup",
  "#/": "rankings",
};

const postSignInRouteKey = "fantasy-post-sign-in-route";

export function pageHref(page: Page): string {
  return pageHashes[page];
}

/** Route hashes start with "#/" (or are empty). Anything else — e.g. Supabase's
 * "#access_token=…" sign-in callback — isn't a route and must be left alone. */
function isRouteHash(hash: string) {
  return hash === "" || hash === "#" || hash.startsWith("#/");
}

type Route = { page: Page; rankingType: RankingType; position: PositionFilter };

function normalizeComparePlayerIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    if (result.length >= maxComparePlayers) break;
  }
  return result;
}

/** Parse a route hash (case-insensitive). Unknown routes and positions fall back to Weekly Rankings/All. */
function parseHash(hash: string): Route {
  const lower = hash.split("?")[0].toLowerCase();
  if (lower === pageHashes.lineup) return { page: "lineup", rankingType: "weekly", position: "ALL" };
  if (lower === pageHashes.compare) return { page: "compare", rankingType: "weekly", position: "ALL" };
  const rankings = lower.match(/^#\/rankings(?:\/(weekly|season))?(?:\/([a-z]+))?\/?$/);
  if (rankings) {
    const rankingType: RankingType = rankings[1] === "season" ? "season" : "weekly";
    const slug = rankings[2] ?? "";
    const position = (Object.keys(positionSlugs) as PositionFilter[]).find((key) => positionSlugs[key] === slug);
    return { page: "rankings", rankingType, position: position ?? "ALL" };
  }
  return { page: legacyHashes[lower] ?? "rankings", rankingType: "weekly", position: "ALL" };
}

function hashFor({ page, rankingType, position }: Route): string {
  if (page === "lineup") return pageHashes.lineup;
  if (page === "compare") return pageHashes.compare;
  const base = `${pageHashes.rankings}/${rankingType}`;
  return position === "ALL" ? base : `${base}/${positionSlugs[position]}`;
}

/** URL for Compare players, optionally with selected player IDs, e.g. "#/compare?players=4046,6794". */
export function compareHref(playerIds?: readonly string[]): string {
  const uniqueIds = normalizeComparePlayerIds(playerIds ?? []);
  if (uniqueIds.length === 0) return pageHashes.compare;
  return `${pageHashes.compare}?players=${uniqueIds.map(encodeURIComponent).join(",")}`;
}

/** URL to navigate to Compare players and add a single player to the current selection. */
export function compareAddPlayerHref(playerId: string): string {
  return `${pageHashes.compare}?player=${encodeURIComponent(playerId)}`;
}

/**
 * The `?players=<id1>,<id2>` query on #/compare, if present.
 * Returns `null` when the `players` param is absent.
 */
export function comparePlayersParam(hash: string = window.location.hash): string[] | null {
  if (parseHash(hash).page !== "compare") return null;
  const index = hash.indexOf("?");
  if (index === -1) return null;
  const params = new URLSearchParams(hash.slice(index + 1));
  if (!params.has("players")) return null;
  const rawIds = params.getAll("players").flatMap((value) => value.split(","));
  return normalizeComparePlayerIds(rawIds);
}

/** The `?player=<id>` query on #/compare, if any. */
export function comparePlayerParam(hash: string = window.location.hash): string | null {
  if (parseHash(hash).page !== "compare") return null;
  const index = hash.indexOf("?");
  if (index === -1) return null;
  const value = new URLSearchParams(hash.slice(index + 1)).get("player")?.trim();
  return value ? value : null;
}

/** Canonical hash for a route, preserving compare query params on #/compare. */
function canonicalHash(hash: string): string {
  const route = parseHash(hash);
  const canonical = hashFor(route);
  if (route.page !== "compare") return canonical;
  const addPlayer = comparePlayerParam(hash);
  const players = comparePlayersParam(hash);
  if (addPlayer) {
    return players && players.length > 0
      ? `${compareHref(players)}&player=${encodeURIComponent(addPlayer)}`
      : compareAddPlayerHref(addPlayer);
  }
  if (players && players.length > 0) {
    return compareHref(players);
  }
  return canonical;
}

function pageForHash(hash: string): Page {
  return parseHash(hash).page;
}

/** Update the compare URL without adding a history entry (e.g. normalizing or restoring saved picks). */
export function replaceComparePlayersHash(playerIds: readonly string[]) {
  const next = compareHref(playerIds);
  if (window.location.hash === next) return;
  const { pathname, search } = window.location;
  try {
    window.history.replaceState(window.history.state, "", `${pathname}${search}${next}`);
  } catch {
    // Ignore: the URL update is best-effort.
  }
}

/** Navigate to a compare URL, pushing a history entry so browser Back/Forward works. */
export function pushComparePlayersHash(playerIds: readonly string[]) {
  const next = compareHref(playerIds);
  if (window.location.hash === next) return;
  window.location.hash = next;
}

export function currentPage(): Page {
  return pageForHash(window.location.hash);
}

/** The Rankings type in the URL ("weekly" when none, or on another page). */
export function currentRankingType(): RankingType {
  return parseHash(window.location.hash).rankingType;
}

/** The Rankings position tab in the URL ("ALL" when none, or on another page). */
export function currentRankingsPosition(): PositionFilter {
  return parseHash(window.location.hash).position;
}

/** URL for a Rankings tab, e.g. "#/rankings/weekly/wr" or "#/rankings/season". */
export function rankingsHref(position: PositionFilter, rankingType: RankingType = "weekly"): string {
  return hashFor({ page: "rankings", rankingType, position });
}

function replaceHash(hash: string) {
  const { pathname, search } = window.location;
  window.history.replaceState(window.history.state, "", `${pathname}${search}${hash}`);
  // replaceState doesn't fire hashchange; notify the app so it re-reads the page.
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

/**
 * Rewrite the address bar to the canonical page hash without reloading: no hash, old
 * links and unknown routes go to their page. Sign-in callbacks are left untouched.
 */
export function normalizeLocation() {
  const { hash } = window.location;
  if (!isRouteHash(hash)) return;
  const canonical = canonicalHash(hash);
  if (hash !== canonical) replaceHash(canonical);
}

/** Before leaving for Google sign-in: remember the page to come back to. */
export function rememberRouteForSignIn() {
  try {
    sessionStorage.setItem(postSignInRouteKey, window.location.hash);
  } catch {
    // Without storage, sign-in just lands on Rankings.
  }
}

/** After sign-in completes (and Supabase has cleared its tokens from the URL). */
export function restoreRouteAfterSignIn() {
  let saved: string | null = null;
  try {
    saved = sessionStorage.getItem(postSignInRouteKey);
    sessionStorage.removeItem(postSignInRouteKey);
  } catch {
    // Ignore: fall through to normalizing.
  }
  if (saved && isRouteHash(saved) && isRouteHash(window.location.hash)) {
    replaceHash(canonicalHash(saved));
  } else {
    normalizeLocation();
  }
}
