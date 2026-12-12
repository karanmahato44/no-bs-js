import "./style.css";

import { describeError } from "../domain/error-message";
import type { ScriptId, ScriptIndexItem, UserScriptRecord } from "../domain/types";
import type { ImportInput } from "../services/import-script";
import { setScriptEnabled, withScriptMutation } from "../services/script-actions";
import {
  syncScriptRegistration,
  unregisterScript,
  userScriptsAvailable,
} from "../services/registration";
import {
  deleteScript,
  getScript,
  getScripts,
  listScriptIndex,
  onPendingOptionsScriptId,
  onScriptsChanged,
  saveScript,
  takePendingOptionsScriptId,
} from "../services/storage";
import type { ZipTextEntry } from "../services/export-zip";

const elements = {
  fileInput: byId<HTMLInputElement>("fileInput"),
  pasteButton: byId<HTMLButtonElement>("pasteButton"),
  exportAllButton: byId<HTMLButtonElement>("exportAllButton"),
  pastePanel: byId<HTMLElement>("pastePanel"),
  pasteSource: byId<HTMLTextAreaElement>("pasteSource"),
  pasteImportButton: byId<HTMLButtonElement>("pasteImportButton"),
  pasteCancelButton: byId<HTMLButtonElement>("pasteCancelButton"),
  errorPanel: byId<HTMLElement>("errorPanel"),
  scripts: byId<HTMLElement>("scripts"),
  detailEmpty: byId<HTMLElement>("detailEmpty"),
  detailPanel: byId<HTMLElement>("detailPanel"),
  copyButton: byId<HTMLButtonElement>("copyButton"),
  editButton: byId<HTMLButtonElement>("editButton"),
  saveButton: byId<HTMLButtonElement>("saveButton"),
  cancelEditButton: byId<HTMLButtonElement>("cancelEditButton"),
  exportButton: byId<HTMLButtonElement>("exportButton"),
  deleteButton: byId<HTMLButtonElement>("deleteButton"),
  scriptSource: byId<HTMLElement>("scriptSource"),
  scriptEditor: byId<HTMLTextAreaElement>("scriptEditor"),
};

let selectedId: ScriptId | null = null;
let selectedRecord: UserScriptRecord | null = null;
let copyResetTimer: number | null = null;
let selectionRevision = 0;
const scriptRows = new Map<
  ScriptId,
  { row: HTMLElement; title: HTMLButtonElement; toggle: HTMLInputElement; item: ScriptIndexItem }
>();
const scriptSearchParam = "script";

type ImportReadResult = { input: ImportInput; error: null } | { input: null; error: string };

const boot = async (): Promise<void> => {
  if (!userScriptsAvailable()) {
    showError("chrome.userScripts unavailable. enable user scripts/developer mode.");
  }

  elements.fileInput.addEventListener("change", () => {
    void runAction(handleFileImport);
  });
  elements.pasteButton.addEventListener("click", () => {
    void runAction(handlePasteImport);
  });
  elements.exportAllButton.addEventListener("click", () => {
    void runAction(handleExportAll);
  });
  elements.pasteImportButton.addEventListener("click", () => {
    void runAction(handlePasteSubmit);
  });
  elements.pasteCancelButton.addEventListener("click", () => {
    clearError();
    hidePastePanel();
  });
  elements.copyButton.addEventListener("click", () => {
    void runAction(handleCopy);
  });
  elements.editButton.addEventListener("click", () => {
    void runAction(startEdit);
  });
  elements.saveButton.addEventListener("click", () => {
    void runAction(handleSaveEdit);
  });
  elements.cancelEditButton.addEventListener("click", () => {
    void runAction(cancelEdit);
  });
  elements.scriptEditor.addEventListener("keydown", handleEditorKeydown);
  elements.exportButton.addEventListener("click", () => {
    void runAction(handleExport);
  });
  elements.deleteButton.addEventListener("click", () => {
    void runAction(handleDelete);
  });
  elements.scripts.addEventListener("click", (event) => {
    if (event.target instanceof HTMLButtonElement) {
      const id = event.target.value as ScriptId;
      void runAction(() => loadScriptSelection(id, true));
    }
  });
  elements.scripts.addEventListener("change", (event) => {
    if (event.target instanceof HTMLInputElement) {
      const toggle = event.target;
      void runAction(() => handleToggle(toggle));
    }
  });
  window.addEventListener("popstate", () => {
    void runAction(restoreSelectedScriptFromUrl);
  });
  onPendingOptionsScriptId(() => {
    void runAction(async () => {
      await restorePendingSelectedScript();
    });
  });

  let indexChanged = false;
  onScriptsChanged((changes) => {
    if (changes.index !== undefined) {
      indexChanged = true;
      renderList(changes.index);
    }
    if (selectedId === null || !changes.records.has(selectedId)) {
      return;
    }
    selectionRevision += 1;
    const record = changes.records.get(selectedId) ?? null;
    const sourceChanged = record?.source !== selectedRecord?.source;
    selectedRecord = record;
    if (record === null) {
      setSelectedId(null);
      syncSelectedScriptUrl(null);
      renderEmpty();
    } else if (sourceChanged && elements.scriptEditor.hidden && elements.pastePanel.hidden) {
      renderDetail(record);
    }
  });

  const index = await listScriptIndex();
  if (!indexChanged) {
    renderList(index);
  }

  if (!(await restorePendingSelectedScript())) {
    await restoreSelectedScriptFromUrl();
  }
};

const handleFileImport = async (): Promise<void> => {
  const files = Array.from(elements.fileInput.files ?? []);
  if (files.length === 0) {
    return;
  }

  try {
    const reads = await Promise.all(files.map(readImportFile));
    const inputs: ImportInput[] = [];
    const errors: string[] = [];
    for (const result of reads) {
      if (result.input === null) {
        errors.push(result.error);
      } else {
        inputs.push(result.input);
      }
    }
    await withScriptMutation(() =>
      importSources(inputs, { clearPaste: false, initialErrors: errors }),
    );
  } finally {
    elements.fileInput.value = "";
  }
};

const handlePasteImport = (): void => {
  clearError();
  elements.detailEmpty.hidden = true;
  elements.detailPanel.hidden = true;
  elements.pastePanel.hidden = false;
  elements.pasteSource.focus();
};

const handlePasteSubmit = async (): Promise<void> => {
  const source = elements.pasteSource.value;
  if (source.trim().length === 0) {
    showError("source empty");
    return;
  }

  await withScriptMutation(() => importSources([{ label: "paste", source }], { clearPaste: true }));
};

const hidePastePanel = (): void => {
  elements.pastePanel.hidden = true;
  elements.pasteSource.value = "";
  if (selectedRecord === null) {
    renderEmpty();
  } else {
    renderDetail(selectedRecord);
  }
};

const readImportFile = async (file: File): Promise<ImportReadResult> => {
  try {
    return { input: { label: file.name, source: await file.text() }, error: null };
  } catch (error) {
    return { input: null, error: `${file.name}: ${describeError(error)}` };
  }
};

const importSources = async (
  inputs: readonly ImportInput[],
  options: { clearPaste: boolean; initialErrors?: readonly string[] },
): Promise<void> => {
  const { importUserScripts } = await import("../services/import-script");
  const { lastRecord, errors } = await importUserScripts(inputs, options.initialErrors);
  if (lastRecord !== null) {
    selectionRevision += 1;
    setSelectedId(lastRecord.id);
    selectedRecord = lastRecord;
    syncSelectedScriptUrl(lastRecord.id);
    if (options.clearPaste) {
      elements.pasteSource.value = "";
    }
    renderDetail(lastRecord);
  }

  if (errors.length > 0) {
    showError(errors.join("\n"));
  }
};

const handleCopy = async (): Promise<void> => {
  const source = getVisibleSource();
  if (source === null) {
    return;
  }

  await navigator.clipboard.writeText(source);
  flashButton(elements.copyButton, "copied");
};

const handleExport = (): void => {
  if (selectedRecord === null) {
    return;
  }

  const source = getVisibleSource() ?? selectedRecord.source;
  downloadBlob(new Blob([source], { type: "text/javascript" }), userScriptFileName(selectedRecord));
};

const handleExportAll = async (): Promise<void> => {
  const scriptIndex = await listScriptIndex();
  if (scriptIndex.length === 0) {
    showError("no scripts");
    return;
  }

  const [records, { createZipBlob }] = await Promise.all([
    getScripts(scriptIndex.map((item) => item.id)),
    import("../services/export-zip"),
  ]);
  const missing: string[] = [];
  const usedNames = new Set<string>();
  const entries: ZipTextEntry[] = [];

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record == null) {
      const item = scriptIndex[index];
      missing.push(item?.name ?? `script ${index + 1}`);
    } else {
      entries.push({ path: userScriptFileName(record, usedNames), content: record.source });
    }
  }

  if (entries.length === 0) {
    showError("no scripts");
    return;
  }

  downloadBlob(createZipBlob(entries), "no-bs-js-userscripts.zip");
  if (missing.length > 0) {
    showError(`missing scripts: ${missing.join(", ")}`);
  }
};

const startEdit = (): void => {
  clearError();
  if (selectedRecord === null) {
    return;
  }

  elements.scriptEditor.value = selectedRecord.source;
  elements.scriptSource.textContent = "";
  setEditMode(true);
  elements.scriptEditor.focus();
};

const cancelEdit = (): void => {
  clearError();
  setEditMode(false);
  if (selectedRecord !== null) {
    renderDetail(selectedRecord);
  }
};

const handleSaveEdit = async (): Promise<void> => {
  if (selectedRecord === null) {
    return;
  }

  const id = selectedRecord.id;
  const source = elements.scriptEditor.value;
  await withScriptMutation(async () => {
    const [current, { updateScriptSource }] = await Promise.all([
      getScript(id),
      import("../services/edit-script"),
    ]);
    if (current === null) {
      throw new Error("script not found");
    }
    const updated = updateScriptSource(current, source);
    if (!updated.ok) {
      showError(updated.error.message);
      return;
    }

    await saveScript(updated.value);
    const error = await syncScriptRegistration(updated.value);
    if (error !== null) {
      showError(error.message);
    }

    if (selectedId === id) {
      selectedRecord = updated.value;
      renderDetail(updated.value);
    }
  });
};

const handleEditorKeydown = (event: KeyboardEvent): void => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    void runAction(handleSaveEdit);
    return;
  }

  if (event.key === "Escape") {
    event.preventDefault();
    void runAction(cancelEdit);
  }
};

const getVisibleSource = (): string | null => {
  if (selectedRecord === null) {
    return null;
  }

  return elements.scriptEditor.hidden ? selectedRecord.source : elements.scriptEditor.value;
};

const handleDelete = async (): Promise<void> => {
  if (selectedRecord === null) {
    return;
  }

  if (!window.confirm(`delete ${selectedRecord.meta.name}?`)) {
    return;
  }

  const id = selectedRecord.id;
  await withScriptMutation(async () => {
    const error = await unregisterScript(id);
    if (error !== null) {
      throw new Error(error.message);
    }
    await deleteScript(id);
  });
};

const setSelectedId = (id: ScriptId | null): void => {
  if (selectedId === id) {
    return;
  }
  const previous = selectedId === null ? undefined : scriptRows.get(selectedId);
  const next = id === null ? undefined : scriptRows.get(id);
  if (previous !== undefined) previous.row.dataset["selected"] = "false";
  if (next !== undefined) next.row.dataset["selected"] = "true";
  selectedId = id;
};

const renderList = (index: readonly ScriptIndexItem[]): void => {
  let current = elements.scripts.firstElementChild;
  for (const item of index) {
    let entry = scriptRows.get(item.id);
    if (entry === undefined) {
      entry = createScriptButton(item);
      scriptRows.set(item.id, entry);
    }
    if (entry.item.name !== item.name) {
      entry.title.textContent = item.name;
      entry.toggle.setAttribute("aria-label", `enable ${item.name}`);
    }
    if (entry.item.status !== item.status && !entry.toggle.disabled) {
      entry.toggle.checked = item.status === "enabled";
    }
    entry.item = item;
    if (current !== entry.row) {
      elements.scripts.insertBefore(entry.row, current);
    } else {
      current = current.nextElementSibling;
    }
  }
  while (current !== null) {
    const removed = current;
    current = removed.nextElementSibling;
    scriptRows.delete((removed.firstElementChild as HTMLButtonElement).value as ScriptId);
    removed.remove();
  }
};

const createScriptButton = (item: ScriptIndexItem) => {
  const row = document.createElement("div");
  row.className = "script-row";
  row.dataset["selected"] = item.id === selectedId ? "true" : "false";

  const title = document.createElement("button");
  title.className = "script-select";
  title.type = "button";
  title.value = item.id;
  title.textContent = item.name;

  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  toggle.value = item.id;
  toggle.checked = item.status === "enabled";
  toggle.setAttribute("aria-label", `enable ${item.name}`);

  row.append(title, toggle);
  return { row, title, toggle, item };
};

const handleToggle = async (toggle: HTMLInputElement): Promise<void> => {
  const id = toggle.value as ScriptId;
  toggle.disabled = true;
  try {
    await setScriptEnabled(id, toggle.checked);
  } finally {
    toggle.checked = scriptRows.get(id)?.item.status === "enabled";
    toggle.disabled = false;
  }
};

const restoreSelectedScriptFromUrl = async (): Promise<void> => {
  const id = selectedScriptIdFromUrl();
  if (id === null) {
    setSelectedId(null);
    selectedRecord = null;
    selectionRevision += 1;
    renderEmpty();
    return;
  }

  await loadScriptSelection(id, false);
};

const restorePendingSelectedScript = async (): Promise<boolean> => {
  const id = await takePendingOptionsScriptId();
  if (id === null) {
    return false;
  }

  await loadScriptSelection(id, true);
  return true;
};

const loadScriptSelection = async (id: ScriptId, syncUrl: boolean): Promise<void> => {
  const revision = ++selectionRevision;
  setSelectedId(id);
  selectedRecord = null;
  renderEmpty();
  if (syncUrl) {
    syncSelectedScriptUrl(id);
  }
  const record = await getScript(id);
  if (revision !== selectionRevision) {
    return;
  }
  if (record === null) {
    setSelectedId(null);
    selectedRecord = null;
    syncSelectedScriptUrl(null);
    renderEmpty();
    showError("script not found");
    return;
  }

  selectedRecord = record;
  renderDetail(record);
};

const selectedScriptIdFromUrl = (): ScriptId | null => {
  const value = new URL(window.location.href).searchParams.get(scriptSearchParam);
  return value === null || value.length === 0 ? null : (value as ScriptId);
};

const syncSelectedScriptUrl = (id: ScriptId | null): void => {
  const url = new URL(window.location.href);
  if (id === null) {
    url.searchParams.delete(scriptSearchParam);
  } else {
    url.searchParams.set(scriptSearchParam, id);
  }
  window.history.replaceState(null, "", url);
};

const renderDetail = (record: UserScriptRecord): void => {
  elements.detailEmpty.hidden = true;
  elements.pastePanel.hidden = true;
  elements.detailPanel.hidden = false;
  elements.scriptSource.textContent = record.source;
  setEditMode(false);
};

const renderEmpty = (): void => {
  elements.pastePanel.hidden = true;
  elements.detailEmpty.hidden = false;
  elements.detailPanel.hidden = true;
  elements.scriptSource.textContent = "";
  setEditMode(false);
};

const setEditMode = (editing: boolean): void => {
  elements.scriptSource.hidden = editing;
  elements.scriptEditor.hidden = !editing;
  elements.editButton.hidden = editing;
  elements.saveButton.hidden = !editing;
  elements.cancelEditButton.hidden = !editing;
  if (!editing) {
    elements.scriptEditor.value = "";
  }
};

const runAction = async (action: () => void | Promise<void>): Promise<void> => {
  clearError();
  try {
    await action();
  } catch (error) {
    showError(describeError(error));
  }
};

const showError = (message: string): void => {
  elements.errorPanel.textContent = message;
  elements.errorPanel.hidden = false;
};

const clearError = (): void => {
  elements.errorPanel.textContent = "";
  elements.errorPanel.hidden = true;
};

const flashButton = (button: HTMLButtonElement, label: string): void => {
  const original = button.textContent ?? "";
  button.textContent = label;

  if (copyResetTimer !== null) {
    window.clearTimeout(copyResetTimer);
  }

  copyResetTimer = window.setTimeout(() => {
    button.textContent = original;
    copyResetTimer = null;
  }, 900);
};

const downloadBlob = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
};

const userScriptFileName = (record: UserScriptRecord, usedNames?: Set<string>): string => {
  const base = fileSafeName(record.meta.name);
  let name = `${base}.user.js`;
  if (usedNames === undefined) {
    return name;
  }

  for (let suffix = 2; usedNames.has(name); suffix += 1) {
    name = `${base}-${suffix}.user.js`;
  }

  usedNames.add(name);
  return name;
};

const fileSafeName = (name: string): string => {
  const safe = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return safe.length === 0 ? "script" : safe;
};

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`missing element #${id}`);
  }
  return element as T;
}

void boot().catch((error: unknown) => {
  showError(describeError(error));
});
