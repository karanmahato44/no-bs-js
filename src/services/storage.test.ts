import { afterEach, describe, expect, it, vi } from "vitest";

import type { ScriptId } from "../domain/types";
import { loadPopupState } from "./popup-state";
import { deleteScript, getScripts, listScriptIndex, saveScript } from "./storage";

const legacyRecord = {
  id: "script-1",
  source: "console.log(1);",
  sourceHash: "unused",
  meta: {
    name: "one",
    namespace: "legacy",
    version: "1.0.0",
    description: "legacy fields",
    matches: ["https://example.com/*"],
    excludeMatches: [],
    includeGlobs: [],
    excludeGlobs: [],
    grants: ["none"],
    runAt: "document_idle",
  },
  status: "enabled",
  position: 0,
  createdAt: 1,
  updatedAt: 2,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("storage decoding", () => {
  it("batch-loads records in order and strips legacy fields", async () => {
    const get = vi.fn().mockResolvedValue({
      "script:script-1": legacyRecord,
      "script:missing": null,
    });
    vi.stubGlobal("chrome", { storage: { local: { get } } });

    const records = await getScripts(["script-1", "missing"] as ScriptId[]);

    expect(get).toHaveBeenCalledWith(["script:script-1", "script:missing"]);
    expect(records).toEqual([
      {
        id: "script-1",
        source: "console.log(1);",
        meta: {
          name: "one",
          matches: ["https://example.com/*"],
          excludeMatches: [],
          includeGlobs: [],
          excludeGlobs: [],
          runAt: "document_idle",
        },
        status: "enabled",
        position: 0,
      },
      null,
    ]);
  });

  it("strips legacy index fields", async () => {
    const get = vi.fn().mockResolvedValue({
      scriptIndex: [
        {
          id: "script-1",
          name: "one",
          namespace: "legacy",
          status: "enabled",
          position: 0,
          updatedAt: 2,
        },
      ],
    });
    vi.stubGlobal("chrome", { storage: { local: { get } } });

    await expect(listScriptIndex()).resolves.toEqual([
      { id: "script-1", name: "one", status: "enabled", position: 0 },
    ]);
  });

  it("filters invalid entries and restores stable position order", async () => {
    const item = { id: "a", name: "a", status: "enabled", position: 1 };
    const get = vi.fn().mockResolvedValue({
      scriptIndex: [item, null, { ...item, id: "b", position: 0 }, { ...item, id: "c" }],
    });
    vi.stubGlobal("chrome", { storage: { local: { get } } });
    expect((await listScriptIndex()).map(({ id }) => id)).toEqual(["b", "a", "c"]);
  });
});

describe("popup snapshot", () => {
  const activeUrl = Promise.resolve("https://example.com/");

  const setup = () => {
    const local: Record<string, unknown> = {
      scriptIndex: [{ id: legacyRecord.id, name: "one", status: "enabled", position: 0 }],
      "script:script-1": legacyRecord,
    };
    const session: Record<string, unknown> = {};
    const area = (data: Record<string, unknown>) => ({
      get: vi.fn(async (keys: string | string[]) =>
        Object.fromEntries(
          (typeof keys === "string" ? [keys] : keys).map((key) => [key, data[key]]),
        ),
      ),
      set: vi.fn(async (changes: Record<string, unknown>) => {
        Object.assign(data, structuredClone(changes));
      }),
      remove: vi.fn(async (key: string) => {
        delete data[key];
      }),
    });
    const storage = { local: area(local), session: area(session) };
    vi.stubGlobal("chrome", { storage });
    const request = vi.fn(
      (_name: string, _options: unknown, fn: (lock: object | null) => Promise<unknown>) => fn({}),
    );
    vi.stubGlobal("navigator", { locks: { request } });
    return { local, session, storage, request };
  };

  it("reuses rules without storing source and reads current status every time", async () => {
    const { local, session, storage } = setup();
    const first = await loadPopupState(activeUrl);
    expect(first.targets[0]?.meta.matches).toEqual(legacyRecord.meta.matches);
    expect(JSON.stringify(session)).not.toContain(legacyRecord.source);
    local["settings"] = { enabled: false };
    local["scriptIndex"] = [{ id: legacyRecord.id, name: "one", status: "disabled", position: 0 }];
    storage.local.get.mockClear();
    const next = await loadPopupState(activeUrl);
    expect(next.enabled).toBe(false);
    expect(next.index[0]?.status).toBe("disabled");
    expect(next.targets[0]?.meta).toEqual(first.targets[0]?.meta);
    expect(storage.local.get).toHaveBeenCalledExactlyOnceWith(["scriptIndex", "settings"]);
  });

  it("invalidates cached rules on edits and deletions", async () => {
    const { session } = setup();
    await loadPopupState(activeUrl);
    const [record] = await getScripts([legacyRecord.id as ScriptId]);
    if (!record) throw new Error("missing record");
    const matches = ["https://new.example/*"];
    await saveScript({ ...record, meta: { ...record.meta, matches } });
    expect(session).toEqual({});
    expect((await loadPopupState(activeUrl)).targets[0]?.meta.matches).toEqual(matches);
    await deleteScript(record.id);
    expect(session).toEqual({});
    expect((await loadPopupState(activeUrl)).targets).toEqual([]);
  });

  it("skips cache fills during writes and skips sources if the tab has no URL", async () => {
    const { storage, request } = setup();
    expect((await loadPopupState(Promise.resolve(null))).targets).toEqual([]);
    expect(storage.local.get).toHaveBeenCalledTimes(1);
    expect(storage.session.get).not.toHaveBeenCalled();
    request.mockImplementationOnce((_name, _options, fn) => fn(null));
    expect((await loadPopupState(activeUrl)).targets).toHaveLength(1);
    expect(request).toHaveBeenCalledWith(
      "script-mutation",
      { mode: "shared", ifAvailable: true },
      expect.any(Function),
    );
    expect(storage.session.set).not.toHaveBeenCalled();
  });

  it("recovers from bad cache data, session quota errors and missing records", async () => {
    const { local, session, storage } = setup();
    session["scriptTargets"] = JSON.stringify([{ id: legacyRecord.id, meta: {} }]);
    storage.session.set.mockRejectedValueOnce(new Error("quota"));
    expect((await loadPopupState(activeUrl)).targets).toHaveLength(1);
    delete local["script:script-1"];
    expect((await loadPopupState(activeUrl)).targets).toEqual([]);
    expect(storage.session.set).toHaveBeenCalledTimes(1);
  });
});
