import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSession } from "./AuthGate";
import {
  defaultUserPreferences,
  getUserSettings,
  saveUserSettings,
  type Bookmaker,
  type ExcludedPlayer,
  type SavedRosterPlayer,
  type ScoringPreferences,
  type UserPreferences,
  type UserPreferencesKey,
} from "./api/userSettings";
import type { LineupFormat, SavedLineup } from "./lineup";

export type SyncStatus = "idle" | "loading" | "saving" | "synced" | "error";

type Updater<T> = T | ((current: T) => T);

export type UserSettingsContextValue = {
  preferences: UserPreferences;
  syncStatus: SyncStatus;
  syncError: string | null;
  retrySync: () => void;
  setBookmaker: (next: Updater<Bookmaker>) => void;
  setScoring: (next: Updater<ScoringPreferences>) => void;
  setExcludedPlayers: (next: Updater<ExcludedPlayer[]>) => void;
  setRoster: (next: Updater<SavedRosterPlayer[]>) => void;
  setLineupFormat: (next: Updater<LineupFormat>) => void;
  setLineup: (next: Updater<SavedLineup | null>) => void;
};

const UserSettingsContext = createContext<UserSettingsContextValue | null>(null);

const saveDebounceMs = 600;
const backgroundRefreshCooldownMs = 15_000;

export function UserSettingsProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const userId = session?.user.id ?? null;

  const [preferences, setPreferences] = useState<UserPreferences>(defaultUserPreferences);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(userId ? "loading" : "idle");
  const [syncError, setSyncError] = useState<string | null>(null);
  const [hydrationNonce, setHydrationNonce] = useState(0);

  const preferencesRef = useRef<UserPreferences>(preferences);
  const dirtyKeysRef = useRef<Set<UserPreferencesKey>>(new Set());
  const isHydratedRef = useRef(false);
  const lastRemoteSyncAtRef = useRef(0);
  const saveTimerRef = useRef<number | null>(null);
  const saveAbortRef = useRef<AbortController | null>(null);
  const saveRevisionRef = useRef(0);

  const flushSave = useCallback(async () => {
    if (!userId) return;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    saveAbortRef.current?.abort();
    const controller = new AbortController();
    saveAbortRef.current = controller;
    const revision = ++saveRevisionRef.current;
    const snapshot = preferencesRef.current;

    setSyncStatus("saving");
    setSyncError(null);

    try {
      await saveUserSettings(snapshot, controller.signal);
      if (controller.signal.aborted || revision !== saveRevisionRef.current) return;
      dirtyKeysRef.current.clear();
      lastRemoteSyncAtRef.current = Date.now();
      setSyncStatus("synced");
    } catch (error: unknown) {
      if (controller.signal.aborted || revision !== saveRevisionRef.current) return;
      setSyncStatus("error");
      setSyncError(error instanceof Error ? error.message : "Could not sync settings.");
    }
  }, [userId]);

  const scheduleSave = useCallback(() => {
    if (!userId) return;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    setSyncStatus("saving");
    setSyncError(null);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flushSave();
    }, saveDebounceMs);
  }, [userId, flushSave]);

  const updateKey = useCallback(
    <K extends UserPreferencesKey>(key: K, updater: Updater<UserPreferences[K]>) => {
      const current = preferencesRef.current;
      const nextValue =
        typeof updater === "function"
          ? (updater as (prev: UserPreferences[K]) => UserPreferences[K])(current[key])
          : updater;
      if (Object.is(nextValue, current[key])) return;

      const next: UserPreferences = { ...current, [key]: nextValue };
      preferencesRef.current = next;
      setPreferences(next);
      dirtyKeysRef.current.add(key);

      // Wait for initial hydration to complete before pushing; hydration will flush dirty keys.
      if (isHydratedRef.current) {
        scheduleSave();
      }
    },
    [scheduleSave],
  );

  // Hydrate in-memory preferences from GET /functions/v1/user-settings on sign-in.
  useEffect(() => {
    if (!userId) {
      const defaults = defaultUserPreferences();
      preferencesRef.current = defaults;
      dirtyKeysRef.current.clear();
      isHydratedRef.current = false;
      setPreferences(defaults);
      setSyncStatus("idle");
      setSyncError(null);
      return;
    }

    const controller = new AbortController();
    isHydratedRef.current = false;
    setSyncStatus("loading");
    setSyncError(null);

    getUserSettings(controller.signal)
      .then(({ settings: remote }) => {
        if (controller.signal.aborted) return;
        isHydratedRef.current = true;
        lastRemoteSyncAtRef.current = Date.now();

        const current = preferencesRef.current;
        const merged: UserPreferences = { ...remote };
        for (const key of dirtyKeysRef.current) {
          (merged as Record<UserPreferencesKey, unknown>)[key] = current[key];
        }
        preferencesRef.current = merged;
        setPreferences(merged);

        if (dirtyKeysRef.current.size > 0) {
          void flushSave();
        } else {
          setSyncStatus("synced");
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setSyncStatus("error");
        setSyncError(error instanceof Error ? error.message : "Could not load saved settings.");
      });

    return () => {
      controller.abort();
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      saveAbortRef.current?.abort();
    };
  }, [userId, hydrationNonce, flushSave]);

  // Refresh from API when returning to this tab after edits on another device.
  useEffect(() => {
    if (!userId) return;
    let activeController: AbortController | null = null;

    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      if (!isHydratedRef.current) return;
      if (dirtyKeysRef.current.size > 0 || saveTimerRef.current !== null) return;
      if (Date.now() - lastRemoteSyncAtRef.current < backgroundRefreshCooldownMs) return;

      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;

      getUserSettings(controller.signal)
        .then(({ settings: remote }) => {
          if (controller.signal.aborted) return;
          if (dirtyKeysRef.current.size > 0 || saveTimerRef.current !== null) return;

          lastRemoteSyncAtRef.current = Date.now();
          preferencesRef.current = remote;
          setPreferences(remote);
        })
        .catch(() => {
          // Background refresh is best-effort; don't disturb the user on transient errors.
        });
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      activeController?.abort();
    };
  }, [userId]);

  const retrySync = useCallback(() => {
    if (!isHydratedRef.current) {
      setHydrationNonce((count) => count + 1);
    } else {
      void flushSave();
    }
  }, [flushSave]);

  const setBookmaker = useCallback(
    (next: Updater<Bookmaker>) => updateKey("bookmaker", next),
    [updateKey],
  );
  const setScoring = useCallback(
    (next: Updater<ScoringPreferences>) => updateKey("scoring", next),
    [updateKey],
  );
  const setExcludedPlayers = useCallback(
    (next: Updater<ExcludedPlayer[]>) => updateKey("excludedPlayers", next),
    [updateKey],
  );
  const setRoster = useCallback(
    (next: Updater<SavedRosterPlayer[]>) => updateKey("roster", next),
    [updateKey],
  );
  const setLineupFormat = useCallback(
    (next: Updater<LineupFormat>) => updateKey("lineupFormat", next),
    [updateKey],
  );
  const setLineup = useCallback(
    (next: Updater<SavedLineup | null>) => updateKey("lineup", next),
    [updateKey],
  );

  const value = useMemo<UserSettingsContextValue>(
    () => ({
      preferences,
      syncStatus,
      syncError,
      retrySync,
      setBookmaker,
      setScoring,
      setExcludedPlayers,
      setRoster,
      setLineupFormat,
      setLineup,
    }),
    [
      preferences,
      syncStatus,
      syncError,
      retrySync,
      setBookmaker,
      setScoring,
      setExcludedPlayers,
      setRoster,
      setLineupFormat,
      setLineup,
    ],
  );

  return <UserSettingsContext.Provider value={value}>{children}</UserSettingsContext.Provider>;
}

export function useUserSettings(): UserSettingsContextValue {
  const context = useContext(UserSettingsContext);
  if (!context) {
    throw new Error("useUserSettings must be used within a UserSettingsProvider.");
  }
  return context;
}
