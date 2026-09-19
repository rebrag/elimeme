import { useCallback, useEffect, useState } from "react";
import type { SettingsSeeds, SettingsView } from "../../../src/dashboard/types.js";
import { api, ApiClientError } from "../api/client.js";

export interface SettingsState {
  view: SettingsView | null;
  error: string | null;
  saving: boolean;
  /** A note about the last save: a conflict that forced a reload, or a validation message. */
  notice: string | null;
  reload: () => Promise<void>;
  save: (patch: Partial<SettingsSeeds>) => Promise<boolean>;
}

/**
 * The settings file as the dashboard sees it. `reloadKey` should change whenever the running bot reports a new
 * applied revision, so a save made elsewhere (another dashboard, a hand edit) shows up here without a refresh.
 */
export function useSettings(reloadKey: string): SettingsState {
  const [view, setView] = useState<SettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // State only changes inside the response callbacks, never synchronously in the effect.
  const reload = useCallback(
    () =>
      api
        .settings()
        .then((next) => {
          setView(next);
          setError(null);
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err))),
    [],
  );

  useEffect(() => {
    void reload();
  }, [reload, reloadKey]);

  const save = useCallback(
    async (patch: Partial<SettingsSeeds>): Promise<boolean> => {
      if (!view) return false;
      setSaving(true);
      setNotice(null);
      try {
        setView(await api.saveSettings(view.settings.revision, patch));
        return true;
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 409) {
          setNotice("Settings changed elsewhere; reloaded them, please apply your change again.");
          await reload();
        } else {
          setNotice(err instanceof Error ? err.message : String(err));
        }
        return false;
      } finally {
        setSaving(false);
      }
    },
    [view, reload],
  );

  return { view, error, saving, notice, reload, save };
}
