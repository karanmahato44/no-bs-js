import { describeError } from "../domain/error-message";
import { parseUserScriptMeta, type ParseError } from "../domain/metadata";
import { err, ok, type Result, type UserScriptRecord } from "../domain/types";
import { createScriptId } from "./id";
import {
  syncScriptRegistration,
  toRegisteredUserScript,
  userScriptsAvailable,
} from "./registration";
import { getScriptState, saveScripts } from "./storage";

export type ImportInput = { label: string; source: string };

export const createImportedUserScript = (
  source: string,
  position: number,
): Result<UserScriptRecord, ParseError> => {
  const parsed = parseUserScriptMeta(source);
  if (!parsed.ok) {
    return err(parsed.error);
  }

  return ok({
    id: createScriptId(),
    source,
    meta: parsed.value,
    status: "enabled",
    position,
  });
};

// The caller holds the mutation lock until registration finishes.
export const importUserScripts = async (
  inputs: readonly ImportInput[],
  initialErrors: readonly string[] = [],
) => {
  const errors = [...initialErrors];
  if (inputs.length === 0) return { lastRecord: null, errors };

  const { index, enabled } = await getScriptState();
  const records: UserScriptRecord[] = [];
  const labels: string[] = [];
  for (const [offset, { source, label }] of inputs.entries()) {
    const result = createImportedUserScript(source, index.length + offset);
    if (result.ok) {
      records.push(result.value);
      labels.push(label);
    } else {
      const message = result.error.message;
      errors.push(
        inputs.length === 1 && initialErrors.length === 0 && label === "paste"
          ? message
          : `${label}: ${message}`,
      );
    }
  }

  if (records.length > 0) {
    await saveScripts(records, index);
    await registerImports(records, labels, enabled, errors);
  }
  return { lastRecord: records.at(-1) ?? null, errors };
};

const registerImports = async (
  records: readonly UserScriptRecord[],
  labels: readonly string[],
  extensionEnabled: boolean,
  errors: string[],
): Promise<void> => {
  if (records.length > 1 && extensionEnabled && userScriptsAvailable()) {
    try {
      // Imported records have new UUIDs. No lookup is needed on success.
      await chrome.userScripts.register(records.map(toRegisteredUserScript));
      return;
    } catch {
      // Recheck each ID so valid files still load and errors keep their labels.
    }
  }

  // Bound outstanding API requests even when a large batch fails.
  const batchSize = 16;
  for (let start = 0; start < records.length; start += batchSize) {
    const batch = records.slice(start, start + batchSize);
    const results = await Promise.allSettled(
      batch.map((record) => syncScriptRegistration(record, { extensionEnabled })),
    );
    for (const [offset, result] of results.entries()) {
      const message =
        result.status === "rejected" ? describeError(result.reason) : result.value?.message;
      if (message !== undefined) errors.push(`${labels[start + offset]}: ${message}`);
    }
  }
};
