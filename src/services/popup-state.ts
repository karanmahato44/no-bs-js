import type { UserScriptRecord } from "../domain/types";
import { mutationLock } from "./script-actions";
import { getScriptState, getScripts, isScriptMeta, targetsKey } from "./storage";

type ScriptTarget = Pick<UserScriptRecord, "id" | "meta">;

// A single JSON string costs less to transfer and store than nested session values.
const readTargets = async (): Promise<unknown> => {
  try {
    const result = await chrome.storage.session.get(targetsKey);
    const value = result[targetsKey];
    return typeof value === "string" ? JSON.parse(value) : null;
  } catch {
    return null;
  }
};

export const loadPopupState = async (activeUrl: Promise<string | null>) => {
  const [state, url, targets] = await Promise.all([
    getScriptState(),
    activeUrl,
    activeUrl.then((url) => (url === null ? null : readTargets())),
  ]);
  if (url === null || state.index.length === 0) {
    return { ...state, url, targets: [] };
  }
  if (
    Array.isArray(targets) &&
    targets.length === state.index.length &&
    targets.every(
      (target, i): target is ScriptTarget =>
        target?.id === state.index[i]?.id && isScriptMeta(target?.meta),
    )
  ) {
    return { ...state, url, targets };
  }

  // Writers invalidate the cache before changing sources. Hold a shared lock
  // from the source read through the cache fill, or skip the fill if busy.
  const records = await navigator.locks.request(
    mutationLock,
    { mode: "shared", ifAvailable: true },
    async (lock) => {
      const all = await getScripts(state.index.map((item) => item.id));
      const valid = all.filter((record) => record !== null);
      if (lock !== null && valid.length === all.length) {
        const snapshot = JSON.stringify(valid.map(({ id, meta }) => ({ id, meta })));
        // Large rule sets can exceed the session quota. The records still work.
        await chrome.storage.session.set({ [targetsKey]: snapshot }).catch(() => {});
      }
      return valid;
    },
  );
  return { ...state, url, targets: records };
};
