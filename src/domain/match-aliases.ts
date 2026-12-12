export const expandMatchPatterns = (patterns: readonly string[]): string[] => {
  const expanded: string[] = [];

  for (const pattern of patterns) {
    expanded.push(pattern);
    expanded.push(...expandKnownMovedHost(pattern));
  }

  return expanded;
};

const noAliases: readonly string[] = [];

export const expandKnownMovedHost = (pattern: string): readonly string[] => {
  if (!pattern.includes("nepalstock.com.np/")) return noAliases;
  const separatorIndex = pattern.indexOf("://");
  if (separatorIndex === -1) {
    return noAliases;
  }

  const scheme = pattern.slice(0, separatorIndex);
  const rest = pattern.slice(separatorIndex + 3);
  const slashIndex = rest.indexOf("/");
  if (slashIndex === -1) {
    return noAliases;
  }

  const host = rest.slice(0, slashIndex);
  const path = rest.slice(slashIndex);

  if (host === "nepalstock.com.np") {
    return [`${scheme}://nepalstock.com${path}`];
  }

  if (host === "www.nepalstock.com.np") {
    return [`${scheme}://www.nepalstock.com${path}`, `${scheme}://nepalstock.com${path}`];
  }

  return noAliases;
};
