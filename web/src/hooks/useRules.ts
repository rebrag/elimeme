import { useCallback, useEffect, useState } from "react";
import type { RulesEdit, RulesView } from "../../../src/dashboard/types.js";
import { api, ApiClientError } from "../api/client.js";

export interface RulesState {
  view: RulesView | null;
  error: string | null;
  saving: boolean;
  notice: string | null;
  reload: () => Promise<void>;
  /** Saves the structured edit; resolves true when the file changed. */
  save: (edit: Omit<RulesEdit, "etag">) => Promise<boolean>;
  saveRaw: (raw: string) => Promise<boolean>;
}

/** The wallet's rules as the dashboard sees them; `reloadKey` changes when the bot reports a new file mtime. */
export function useRules(reloadKey: string): RulesState {
  const [view, setView] = useState<RulesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(
    () =>
      api
        .rules()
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

  const attempt = useCallback(
    async (fn: (etag: string) => Promise<RulesView>): Promise<boolean> => {
      if (!view) return false;
      setSaving(true);
      setNotice(null);
      try {
        setView(await fn(view.etag));
        return true;
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 409) {
          setNotice("The rules changed elsewhere; reloaded them, please apply your change again.");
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

  const save = useCallback(
    (edit: Omit<RulesEdit, "etag">) => attempt((etag) => api.saveRules({ etag, ...edit })),
    [attempt],
  );
  const saveRaw = useCallback((raw: string) => attempt((etag) => api.saveRulesRaw(etag, raw)), [attempt]);

  return { view, error, saving, notice, reload, save, saveRaw };
}
