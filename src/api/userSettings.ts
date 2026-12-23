import type { Player, Position } from "./rankings";
import {
  isSavedLineup,
  lineupPresets,
  slotTypes,
  type LineupFormat,
  type SavedLineup,
} from "../lineup";
import {
  scoringPresets,
  scoringSettingFields,
  type ScoringFormat,
  type ScoringSettings,
} from "../scoring";
import { fetchAsUser, functionUrl } from "../supabase";

export type Bookmaker = "DraftKings" | "Kalshi";

export const bookmakers: readonly Bookmaker[] = ["DraftKings", "Kalshi"];
export const defaultBookmaker: Bookmaker = "DraftKings";

export type ScoringPreferences = {
  format: ScoringFormat;
  settings: ScoringSettings;
};

/**
 * Details are saved with each excluded ID so the Excluded players dropdown can list them
 * even if they're missing from a later week's projections.
 */
export type ExcludedPlayer = Pick<Player, "id" | "name" | "position" | "team">;
export type SavedRosterPlayer = Pick<Player, "id" | "name" | "position" | "team">;

export type UserPreferences = {
  bookmaker: Bookmaker;
  scoring: ScoringPreferences;
  excludedPlayers: ExcludedPlayer[];
  roster: SavedRosterPlayer[];
  lineupFormat: LineupFormat;
  lineup: SavedLineup | null;
};

export type UserPreferencesKey = keyof UserPreferences;

export const maxSlotsPerType = 4;

const validPositions: readonly Position[] = ["QB", "RB", "WR", "TE", "K"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isScoringFormat(value: unknown): value is ScoringFormat {
  return value === "PPR" || value === "Half PPR" || value === "Standard" || value === "Custom";
}

/**
 * Saved settings with any missing or invalid values (e.g. settings saved before the D/ST
 * fields existed) filled from the format's preset; PPR for Custom. Null if not an object.
 */
function completeScoringSettings(value: unknown, format: ScoringFormat): ScoringSettings | null {
  if (!isRecord(value)) return null;
  const settings: ScoringSettings = { ...scoringPresets[format === "Custom" ? "PPR" : format] };
  for (const { key } of scoringSettingFields) {
    const item = value[key];
    if (typeof item === "number" && Number.isFinite(item)) settings[key] = item;
  }
  return settings;
}

export function defaultScoringPreferences(): ScoringPreferences {
  return { format: "PPR", settings: { ...scoringPresets.PPR } };
}

export function defaultLineupFormat(): LineupFormat {
  return { ...lineupPresets[0].format };
}

function parseBookmaker(value: unknown): Bookmaker | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "draftkings") return "DraftKings";
  if (normalized === "kalshi") return "Kalshi";
  return null;
}

export function defaultUserPreferences(): UserPreferences {
  return {
    bookmaker: defaultBookmaker,
    scoring: defaultScoringPreferences(),
    excludedPlayers: [],
    roster: [],
    lineupFormat: defaultLineupFormat(),
    lineup: null,
  };
}

function parseScoringPreferences(value: unknown): ScoringPreferences | null {
  if (!isRecord(value) || !isScoringFormat(value.format)) return null;
  const settings = completeScoringSettings(value.settings, value.format);
  return settings ? { format: value.format, settings } : null;
}

function isPlayerSummary(value: unknown): value is ExcludedPlayer {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.team === "string" &&
    validPositions.some((position) => position === value.position)
  );
}

function parseExcludedPlayers(value: unknown): ExcludedPlayer[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(isPlayerSummary);
}

function parseRoster(value: unknown): SavedRosterPlayer[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(isPlayerSummary);
}

function parseLineupFormat(value: unknown): LineupFormat | null {
  if (!isRecord(value)) return null;
  const fallback = lineupPresets[0].format;
  return Object.fromEntries(
    slotTypes.map((slot) => {
      const count = value[slot];
      return [
        slot,
        typeof count === "number" && Number.isInteger(count) && count >= 0 && count <= maxSlotsPerType
          ? count
          : fallback[slot],
      ];
    }),
  ) as LineupFormat;
}

/** Parse the `settings` JSON object returned by `/functions/v1/user-settings`, filling missing fields with defaults. */
export function parseRemotePreferences(value: unknown): UserPreferences {
  const defaults = defaultUserPreferences();
  if (!isRecord(value)) return defaults;

  return {
    bookmaker: parseBookmaker(value.bookmaker) ?? defaults.bookmaker,
    scoring: parseScoringPreferences(value.scoring) ?? defaults.scoring,
    excludedPlayers: parseExcludedPlayers(value.excludedPlayers) ?? defaults.excludedPlayers,
    roster: parseRoster(value.roster) ?? defaults.roster,
    lineupFormat: parseLineupFormat(value.lineupFormat) ?? defaults.lineupFormat,
    lineup: value.lineup === null || isSavedLineup(value.lineup) ? value.lineup : defaults.lineup,
  };
}

export type RemoteUserSettings = {
  settings: UserPreferences;
  updatedAt: Date | null;
};

/**
 * Fetch the signed-in user's saved settings from `GET /functions/v1/user-settings`.
 * The API returns `{ settings: {}, updated_at: null }` when no row exists yet.
 */
export async function getUserSettings(signal?: AbortSignal): Promise<RemoteUserSettings> {
  const response = await fetchAsUser(functionUrl("user-settings"), signal);
  if (!response.ok) {
    throw new Error(`Could not load saved settings (server returned ${response.status}).`);
  }

  const data: unknown = await response.json();
  if (!isRecord(data) || !isRecord(data.settings)) {
    throw new Error("Could not load saved settings: the server returned an invalid response.");
  }

  const updatedAtRaw = typeof data.updated_at === "string" ? new Date(data.updated_at) : null;
  const updatedAt =
    updatedAtRaw && !Number.isNaN(updatedAtRaw.getTime()) ? updatedAtRaw : null;

  return {
    settings: parseRemotePreferences(data.settings),
    updatedAt,
  };
}

/**
 * Replace the signed-in user's settings via `PUT /functions/v1/user-settings`
 * (body: `{ settings: UserPreferences }`, last-write-wins, max 64 KB).
 */
export async function saveUserSettings(
  preferences: UserPreferences,
  signal?: AbortSignal,
): Promise<RemoteUserSettings> {
  const response = await fetchAsUser(functionUrl("user-settings"), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ settings: preferences }),
    signal,
  });
  if (!response.ok) {
    throw new Error(`Could not save settings (server returned ${response.status}).`);
  }

  const data: unknown = await response.json();
  if (!isRecord(data) || !isRecord(data.settings)) {
    return { settings: preferences, updatedAt: null };
  }

  const updatedAtRaw = typeof data.updated_at === "string" ? new Date(data.updated_at) : null;
  const updatedAt =
    updatedAtRaw && !Number.isNaN(updatedAtRaw.getTime()) ? updatedAtRaw : null;
  return {
    settings: parseRemotePreferences(data.settings),
    updatedAt,
  };
}
