import { describe, expect, it } from "vitest";

import {
  expandMatchPatterns,
  matchChromePattern,
  scriptMatchesUrl,
  scriptUrlMatchState,
} from "./url-match";
import type { ParsedUserScriptMeta } from "./types";

describe("matchChromePattern", () => {
  it("matches wildcard subdomains", () => {
    expect(matchChromePattern("https://*.reddit.com/*", "https://old.reddit.com/r/all")).toBe(true);
  });

  it("matches all urls", () => {
    expect(matchChromePattern("*://*/*", "https://example.com/x")).toBe(true);
  });

  it("preserves origin boundaries, literal characters and wildcard semantics", () => {
    const pattern = "https://example.test:8443/*";
    expect(matchChromePattern(pattern, "https://example.test:8443/")).toBe(true);
    expect(matchChromePattern(pattern, "https://example.test:8443/a?b#c")).toBe(true);
    expect(matchChromePattern(pattern, "https://example.test:8443/line\nwrap")).toBe(false);
    expect(matchChromePattern(pattern, "https://exampleXtest:8443/")).toBe(false);
    expect(matchChromePattern("https://example.test/*", "https://example.test.org/")).toBe(false);
    expect(matchChromePattern("https://example.test/a?/*", "https://example.test/ab/x")).toBe(true);
  });
});

describe("scriptMatchesUrl", () => {
  it("honors exclude globs", () => {
    const meta: ParsedUserScriptMeta = {
      name: "x",
      matches: ["https://*.reddit.com/*"],
      excludeMatches: [],
      includeGlobs: [],
      excludeGlobs: ["https://old.reddit.com/*"],
      runAt: "document_idle",
    };

    expect(scriptMatchesUrl(meta, "https://www.reddit.com/r/all")).toBe(true);
    expect(scriptMatchesUrl(meta, "https://old.reddit.com/r/all")).toBe(false);
    expect(scriptUrlMatchState(meta, "https://old.reddit.com/r/all")).toBe("excluded");
  });
});

describe("expandMatchPatterns", () => {
  it("adds current nepalstock host alias", () => {
    expect(expandMatchPatterns(["https://nepalstock.com.np/*"])).toContain(
      "https://nepalstock.com/*",
    );
  });

  it("keeps path, scheme and order for moved hosts only", () => {
    expect(
      expandMatchPatterns([
        "*://www.nepalstock.com.np/a/*",
        "https://other.test/nepalstock.com.np/",
      ]),
    ).toEqual([
      "*://www.nepalstock.com.np/a/*",
      "*://www.nepalstock.com/a/*",
      "*://nepalstock.com/a/*",
      "https://other.test/nepalstock.com.np/",
    ]);
  });
});
