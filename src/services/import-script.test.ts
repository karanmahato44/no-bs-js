import { afterEach, describe, expect, it, vi } from "vitest";

import { importUserScripts } from "./import-script";

const input = (name: string) => ({
  label: `${name}.js`,
  source: `// ==UserScript==
// @name ${name}
// @match https://example.test/*
// ==/UserScript==
void 0;`,
});

const setup = (enabled = true) => {
  const get = vi.fn().mockResolvedValue({
    scriptIndex: [{ id: "old", name: "old", position: 0, status: "disabled" }],
    settings: { enabled },
  });
  const set = vi.fn().mockResolvedValue(undefined);
  const userScripts = {
    getScripts: vi.fn().mockResolvedValue([]),
    register: vi.fn().mockResolvedValue(undefined),
    unregister: vi.fn().mockResolvedValue(undefined),
  };
  vi.stubGlobal("chrome", {
    runtime: {},
    userScripts,
    storage: {
      local: { get, set },
      session: { remove: vi.fn().mockResolvedValue(undefined) },
    },
  });
  return { get, set, userScripts };
};

afterEach(() => vi.unstubAllGlobals());

describe("batch import", () => {
  it("appends valid files in order with one state read, write and registration", async () => {
    const { get, set, userScripts } = setup();
    const result = await importUserScripts([
      input("first"),
      { label: "broken.js", source: "" },
      input("last"),
    ]);
    expect(result.errors).toEqual(["broken.js: missing userscript metadata block"]);
    expect(result.lastRecord?.meta.name).toBe("last");
    expect(get).toHaveBeenCalledExactlyOnceWith(["scriptIndex", "settings"]);
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0]?.[0].scriptIndex).toMatchObject([
      { name: "old", position: 0, status: "disabled" },
      { name: "first", position: 1 },
      { name: "last", position: 3 },
    ]);
    expect(userScripts.getScripts).not.toHaveBeenCalled();
    expect(userScripts.register).toHaveBeenCalledTimes(1);
    expect(userScripts.register.mock.calls[0]?.[0]).toMatchObject([
      { js: [{ code: input("first").source }] },
      { js: [{ code: input("last").source }] },
    ]);
  });

  it("isolates registration failures and keeps file errors in input order", async () => {
    const { userScripts } = setup();
    userScripts.register
      .mockRejectedValueOnce(new Error("batch rejected"))
      .mockRejectedValueOnce(new Error("invalid match"))
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("invalid glob"));
    const result = await importUserScripts([input("a"), input("b"), input("c")], ["read failed"]);
    expect(result.errors).toEqual(["read failed", "a.js: invalid match", "c.js: invalid glob"]);
    expect(result.lastRecord?.meta.name).toBe("c");
    expect(userScripts.getScripts).toHaveBeenCalledTimes(3);
  });

  it("bounds retries and drains every file after a large batch fails", async () => {
    const { userScripts } = setup();
    let active = 0;
    let peak = 0;
    userScripts.register.mockRejectedValueOnce(new Error("batch rejected"));
    userScripts.getScripts.mockImplementation(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      return [];
    });
    const inputs = Array.from({ length: 65 }, (_, i) => input(String(i)));
    const result = await importUserScripts(inputs);
    expect(result.errors).toEqual([]);
    expect(peak).toBeLessThanOrEqual(16);
    expect(active).toBe(0);
    expect(userScripts.getScripts).toHaveBeenCalledTimes(inputs.length);
    expect(userScripts.register).toHaveBeenCalledTimes(inputs.length + 1);
  });

  it("keeps the extension disabled and preserves single paste errors", async () => {
    const { set, userScripts } = setup(false);
    const result = await importUserScripts([{ label: "paste", source: "bad" }]);
    expect(result).toEqual({ lastRecord: null, errors: ["missing userscript metadata block"] });
    expect(set).not.toHaveBeenCalled();
    await importUserScripts([input("a"), input("b")]);
    expect(userScripts.register).not.toHaveBeenCalled();
    expect(userScripts.unregister).toHaveBeenCalledTimes(2);
  });
});
