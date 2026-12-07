import fs from "node:fs/promises";
import path from "node:path";
import * as vscode from "vscode";

import { DOCUMENT_CHUNK_LINES, FULL_SCAN_PATH_THRESHOLD, LIVE_EDIT_DEBOUNCE_MS } from "../config/defaults";
import { readSettings } from "../config/settings";
import { createGitRunner, ignoredPaths } from "../git/gitService";
import { logError, logInfo } from "../logger";
import { enabledExcludeGlobs, mergeExcludes } from "../scanning/excludes";
import { INDEX_CACHE_FILE, indexCacheKey, readIndexCache, writeIndexCache } from "../scanning/indexCache";
import { createIndex, type IndexStore } from "../scanning/indexStore";
import { accumulateWindows, applyLineChanges, changeFromEdit, type LineWindow } from "../scanning/lineShift";
import { isNotebookPath, scanNotebookCells, type NotebookCellSource } from "../scanning/notebook";
import { compileParseOptions, type ParseOptions } from "../scanning/parseLine";
import { createPathFilter, type PathFilter } from "../scanning/pathFilter";
import { resolveRgPath } from "../scanning/rgPath";
import { scanLineSlice, scanRoots, type ScanRoot } from "../scanning/scanner";
import type { SourceLocation, TodoForgeSettings, TodoMatch } from "../types";
import { coalescePaths, type PathCoalescer } from "../utils/debounce";
import { errorMessage } from "../utils/errors";
import { relativePosix, toPosixPath } from "../utils/paths";

export interface ScanStats {
  lastScanMs: number;
  lastScanAt?: Date;
  files: number;
  /** Matches shown from the saved index before the first scan finished. */
  restoredFromCache: number;
  /** Time from start() to the restored tree data, in ms. */
  restoreMs?: number;
}

export interface EngineOptions {
  /** Workspace storage folder for the saved index. No folder, no cache. */
  storageDir?: string;
  /** Extension version; a new version never reads an older cache. */
  version?: string;
}

/** Saves are debounced so bursts of edits write the cache once. */
const CACHE_SAVE_DELAY_MS = 5_000;

export interface Engine {
  readonly index: IndexStore;
  readonly settings: TodoForgeSettings;
  readonly scanning: boolean;
  readonly stats: ScanStats;
  refresh: () => Promise<void>;
  findMatch: (id: string) => TodoMatch | undefined;
  /** Fires after the index or settings change, coalesced to one event per tick. */
  onDidUpdate: vscode.Event<void>;
  onDidChangeSettings: vscode.Event<TodoForgeSettings>;
  start: () => void;
  /** Path of the saved index, when the workspace has storage. */
  readonly cacheFile: string | undefined;
  /** Writes the saved index now (tests and shutdown). */
  saveCache: () => Promise<void>;
  dispose: () => void;
}

let cachedRgPath: string | undefined;

const rgBinary = (): string => {
  cachedRgPath ??= resolveRgPath();
  return cachedRgPath;
};

export const parseOptionsOf = (settings: TodoForgeSettings): ParseOptions => {
  return {
    tags: settings.tags,
    strictTags: settings.strictTags,
    caseSensitive: settings.caseSensitive,
    customRegex: settings.regexCustom,
    subTagRegex: settings.subTagRegex,
    markdownEnabled: settings.markdownEnabled,
    multiline: settings.multiline,
    multilineMaxLines: settings.multilineMaxLines,
    dotnetPatterns: settings.dotnetPatterns,
  };
};

const excludesOf = (settings: TodoForgeSettings): string[] => {
  if (!settings.useVsCodeExcludes) {
    return [...settings.excludeGlobs];
  }
  return mergeExcludes(
    settings.excludeGlobs,
    enabledExcludeGlobs(vscode.workspace.getConfiguration("files").get("exclude")),
    enabledExcludeGlobs(vscode.workspace.getConfiguration("search").get("exclude")),
  );
};

const openFilePaths = (): string[] => {
  const files = new Set<string>();
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      const input = tab.input;
      if ((input instanceof vscode.TabInputText || input instanceof vscode.TabInputNotebook) && input.uri.scheme === "file") {
        files.add(input.uri.fsPath);
      }
    }
  }
  return [...files];
};

const toUri = (absolute: string): string => vscode.Uri.file(absolute).toString();

const rootsForFiles = (files: readonly string[]): ScanRoot[] => {
  const buckets = new Map<string, string[]>();
  for (const file of files) {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file))?.uri.fsPath ?? path.dirname(file);
    const list = buckets.get(folder) ?? [];
    list.push(file);
    buckets.set(folder, list);
  }
  return [...buckets.entries()].map(([folder, grouped]) => ({ folder, files: grouped, toUri }));
};

const buildRoots = (settings: TodoForgeSettings): ScanRoot[] => {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (settings.scanMode === "currentFile") {
    const document = vscode.window.activeTextEditor?.document;
    if (!document || document.uri.scheme !== "file") {
      return [];
    }
    return rootsForFiles([document.uri.fsPath]);
  }
  if (settings.scanMode === "openFiles" || folders.length === 0) {
    return rootsForFiles(openFilePaths());
  }
  const roots: ScanRoot[] = folders.map((folder) => ({ folder: folder.uri.fsPath, toUri }));
  if (settings.scanMode === "workspaceAndOpen") {
    const outside = openFilePaths().filter((file) => !vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file)));
    roots.push(...rootsForFiles(outside));
  }
  return roots;
};

/** Cells of an open notebook in the shape the pure scanner reads. VS Code keeps raw cells as code cells of language `raw`. */
export const notebookCells = (notebook: vscode.NotebookDocument): NotebookCellSource[] => {
  return notebook.getCells().map((cell) => {
    const language = cell.document.languageId;
    const kind = cell.kind === vscode.NotebookCellKind.Markup ? "markdown" : language === "raw" ? "raw" : "code";
    return { kind, language, text: cell.document.getText() };
  });
};

export const locationFor = (document: { uri: vscode.Uri }): SourceLocation => {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  return {
    uri: document.uri.toString(),
    relativePath: folder ? relativePosix(folder.uri.fsPath, document.uri.fsPath) : toPosixPath(document.uri.fsPath),
    workspaceFolder: folder?.uri.fsPath,
  };
};

const SCAN_SECTIONS = [
  "todoforge.general",
  "todoforge.regex",
  "todoforge.dotnet",
  "todoforge.scanning",
  "todoforge.markdown.enabled",
  "files.exclude",
  "search.exclude",
];

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export const createEngine = (gitAllowed: () => boolean, engineOptions: EngineOptions = {}): Engine => {
  const index = createIndex();
  const updateEmitter = new vscode.EventEmitter<void>();
  const settingsEmitter = new vscode.EventEmitter<TodoForgeSettings>();
  const git = createGitRunner();
  let settings = readSettings().settings;
  let pathFilter: PathFilter = createPathFilter(excludesOf(settings), settings.includeGlobs);
  let scanning = false;
  let generation = 0;
  let scanAbort: AbortController | undefined;
  let coalescer: PathCoalescer | undefined;
  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  let fullScanTimer: ReturnType<typeof setTimeout> | undefined;
  let updateQueued = false;
  let headWatchers: vscode.Disposable[] = [];
  const editTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingWindows = new Map<string, LineWindow>();
  const stats: ScanStats = { lastScanMs: 0, files: 0, restoredFromCache: 0 };
  const cacheFile = engineOptions.storageDir ? path.join(engineOptions.storageDir, INDEX_CACHE_FILE) : undefined;
  let cacheTimer: ReturnType<typeof setTimeout> | undefined;
  let savedVersion = -1;
  let scannedOnce = false;
  let disposed = false;
  const disposables: vscode.Disposable[] = [updateEmitter, settingsEmitter];

  const fireUpdate = (): void => {
    if (updateQueued) {
      return;
    }
    updateQueued = true;
    setImmediate(() => {
      updateQueued = false;
      updateEmitter.fire();
    });
  };

  /** Only workspace scans are cached; open-file and current-file modes change with every tab. */
  const cacheable = (): boolean =>
    cacheFile !== undefined && (settings.scanMode === "workspace" || settings.scanMode === "workspaceAndOpen");

  const cacheKey = (): string =>
    indexCacheKey({
      version: engineOptions.version ?? "",
      options: parseOptionsOf(settings),
      scanMode: settings.scanMode,
      excludes: excludesOf(settings),
      includes: settings.includeGlobs,
      useGitignore: settings.useGitignore,
      maxFileSizeKb: settings.maxFileSizeKb,
      folders: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.toString()),
      trusted: gitAllowed(),
    });

  const saveCache = async (): Promise<void> => {
    if (cacheTimer) {
      clearTimeout(cacheTimer);
      cacheTimer = undefined;
    }
    if (!cacheFile || !scannedOnce || index.version === savedVersion) {
      return;
    }
    if (!cacheable()) {
      await fs.rm(cacheFile, { force: true });
      return;
    }
    const version = index.version;
    try {
      await writeIndexCache(cacheFile, cacheKey(), index.getAll());
      savedVersion = version;
    } catch (error) {
      logError("Could not save the TODO index", error);
    }
  };

  const scheduleSave = (): void => {
    if (!cacheFile || disposed || cacheTimer) {
      return;
    }
    cacheTimer = setTimeout(() => {
      cacheTimer = undefined;
      void saveCache();
    }, CACHE_SAVE_DELAY_MS);
  };

  /** Shows the saved index until the first scan finishes. A scan that already finished wins. */
  const restoreCache = async (started: number): Promise<void> => {
    if (!cacheFile || !cacheable()) {
      return;
    }
    const cached = await readIndexCache(cacheFile, cacheKey());
    if (!cached || cached.length === 0 || scannedOnce || disposed || index.version !== 0) {
      return;
    }
    index.replaceAll(cached);
    await overlayDirty();
    stats.restoredFromCache = cached.length;
    stats.restoreMs = Math.round(performance.now() - started);
    logInfo(`Restored ${cached.length} TODOs from the saved index in ${stats.restoreMs}ms; scanning in the background`);
    fireUpdate();
  };

  const inScope = (uri: vscode.Uri): boolean => {
    if (uri.scheme !== "file") {
      return false;
    }
    if (settings.scanMode === "currentFile") {
      return vscode.window.activeTextEditor?.document.uri.toString() === uri.toString();
    }
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder) {
      return settings.scanMode !== "workspace" || (vscode.workspace.workspaceFolders ?? []).length === 0;
    }
    return pathFilter.accepts(relativePosix(folder.uri.fsPath, uri.fsPath));
  };

  /** Text events for an .ipynb opened as JSON are skipped; notebook events and the file watcher cover it. */
  const textInScope = (uri: vscode.Uri): boolean => inScope(uri) && !isNotebookPath(uri.path);

  const scanNotebook = (notebook: vscode.NotebookDocument): void => {
    const options = parseOptionsOf(settings);
    const matches = scanNotebookCells(notebookCells(notebook), locationFor(notebook), compileParseOptions(options).matcher, options);
    index.setFile(notebook.uri.toString(), matches);
  };

  const scanDocument = async (document: vscode.TextDocument): Promise<void> => {
    const matches: TodoMatch[] = [];
    const location = locationFor(document);
    const options = parseOptionsOf(settings);
    for (let start = 0; start < document.lineCount; start += DOCUMENT_CHUNK_LINES) {
      const end = Math.min(document.lineCount, start + DOCUMENT_CHUNK_LINES);
      const lines: string[] = [];
      for (let line = start; line < end; line += 1) {
        lines.push(document.lineAt(line).text);
      }
      matches.push(...scanLineSlice(lines, start, location, options));
      await tick();
    }
    index.setFile(document.uri.toString(), matches);
  };

  const overlayDirty = async (): Promise<void> => {
    for (const document of vscode.workspace.textDocuments) {
      if (document.isDirty && textInScope(document.uri)) {
        await scanDocument(document);
      }
    }
    for (const notebook of vscode.workspace.notebookDocuments) {
      if (notebook.isDirty && inScope(notebook.uri)) {
        scanNotebook(notebook);
      }
    }
  };

  const runFullScan = async (): Promise<void> => {
    scanAbort?.abort();
    const abort = new AbortController();
    scanAbort = abort;
    const gen = ++generation;
    const read = readSettings();
    settings = read.settings;
    pathFilter = createPathFilter(excludesOf(settings), settings.includeGlobs);
    for (const problem of read.errors) {
      logError(problem);
    }
    scanning = true;
    fireUpdate();
    const started = performance.now();
    try {
      const output = await scanRoots({
        rgPath: rgBinary(),
        roots: buildRoots(settings),
        options: parseOptionsOf(settings),
        useGitignore: settings.useGitignore,
        maxFileSizeKb: settings.maxFileSizeKb,
        excludeGlobs: excludesOf(settings),
        includeGlobs: settings.includeGlobs,
        signal: abort.signal,
      });
      if (gen !== generation || abort.signal.aborted || output.cancelled) {
        return;
      }
      index.replaceAll(output.matches);
      await overlayDirty();
      if (output.errors.length > 0) {
        logError(output.errors.join("\n"));
        void vscode.window.showWarningMessage(vscode.l10n.t("TodoForge: {0}", output.errors[0] ?? ""));
      }
      stats.lastScanMs = Math.round(performance.now() - started);
      stats.lastScanAt = new Date();
      stats.files = new Set(output.matches.map((match) => match.uri)).size;
      scannedOnce = true;
      scheduleSave();
      logInfo(`Scan finished in ${stats.lastScanMs}ms with ${index.total()} matches in ${stats.files} files`);
    } catch (error) {
      logError("Scan failed", error);
      void vscode.window.showErrorMessage(vscode.l10n.t("TodoForge scan failed: {0}", errorMessage(error)));
    } finally {
      if (gen === generation) {
        scanning = false;
        fireUpdate();
      }
    }
  };

  /** Full scans report progress only inside the TodoForge view, never as a notification. */
  const refresh = (): Promise<void> => {
    return Promise.resolve(
      vscode.window.withProgress({ location: { viewId: "todoforge.tree" } }, () => runFullScan()),
    );
  };

  /** Drops gitignored and excluded paths before ripgrep sees them; rg searches explicit paths even when ignored. */
  const acceptedPaths = async (files: readonly string[]): Promise<string[]> => {
    const accepted = files.filter((file) => inScope(vscode.Uri.file(file)));
    if (!settings.useGitignore || !gitAllowed() || accepted.length === 0) {
      return accepted;
    }
    const byFolder = new Map<string, string[]>();
    for (const file of accepted) {
      const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file))?.uri.fsPath;
      if (!folder) {
        continue;
      }
      const list = byFolder.get(folder) ?? [];
      list.push(relativePosix(folder, file));
      byFolder.set(folder, list);
    }
    const ignored = new Set<string>();
    for (const [folder, relative] of byFolder) {
      for (const entry of await ignoredPaths(git, folder, relative)) {
        ignored.add(path.join(folder, ...entry.split("/")));
      }
    }
    return accepted.filter((file) => !ignored.has(file));
  };

  const incremental = async (paths: string[]): Promise<void> => {
    if (paths.length >= FULL_SCAN_PATH_THRESHOLD) {
      await refresh();
      return;
    }
    const present: string[] = [];
    for (const file of paths) {
      try {
        const stat = await fs.stat(file);
        if (stat.isFile()) {
          present.push(file);
        }
      } catch {
        index.removeFile(toUri(file));
      }
    }
    const accepted = await acceptedPaths(present);
    for (const file of present) {
      if (!accepted.includes(file)) {
        index.removeFile(toUri(file));
      }
    }
    if (accepted.length === 0) {
      fireUpdate();
      return;
    }
    const output = await scanRoots({
      rgPath: rgBinary(),
      roots: rootsForFiles(accepted),
      options: parseOptionsOf(settings),
      useGitignore: settings.useGitignore,
      maxFileSizeKb: settings.maxFileSizeKb,
      excludeGlobs: excludesOf(settings),
      includeGlobs: settings.includeGlobs,
      signal: new AbortController().signal,
    });
    if (output.cancelled) {
      return;
    }
    for (const file of accepted) {
      const uri = toUri(file);
      const open =
        vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri) ??
        vscode.workspace.notebookDocuments.find((notebook) => notebook.uri.toString() === uri);
      if (open?.isDirty) {
        continue;
      }
      index.setFile(uri, output.matches.filter((match) => match.uri === uri));
    }
    if (output.errors.length > 0) {
      logError(output.errors.join("\n"));
    }
    fireUpdate();
    scheduleSave();
  };

  const scheduleFullScan = (): void => {
    if (fullScanTimer) {
      clearTimeout(fullScanTimer);
    }
    fullScanTimer = setTimeout(() => {
      void refresh();
    }, Math.max(settings.debounceMs, 500));
  };

  const bindWatchers = (): void => {
    coalescer?.dispose();
    coalescer = coalescePaths(
      (paths) => {
        void incremental(paths);
      },
      settings.debounceMs,
      FULL_SCAN_PATH_THRESHOLD,
    );
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = undefined;
    }
    if (settings.autoRefreshIntervalSec > 0) {
      refreshTimer = setInterval(() => {
        void refresh();
      }, settings.autoRefreshIntervalSec * 1000);
    }
    for (const watcher of headWatchers) {
      watcher.dispose();
    }
    headWatchers = [];
    // One recursive watcher per workspace folder, and none at all when only open
    // or current files are scanned (editor events cover those).
    if (settings.scanMode === "workspace" || settings.scanMode === "workspaceAndOpen") {
      for (const folder of vscode.workspace.workspaceFolders ?? []) {
        const files = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, "**/*"));
        headWatchers.push(
          files,
          files.onDidCreate(onFileEvent),
          files.onDidChange(onFileEvent),
          files.onDidDelete(onFileDelete),
        );
      }
    }
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const head = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, ".git/HEAD"));
      headWatchers.push(
        head,
        head.onDidChange(() => {
          if (settings.refreshOnGitHeadChange) {
            scheduleFullScan();
          }
        }),
        head.onDidCreate(() => {
          if (settings.refreshOnGitHeadChange) {
            scheduleFullScan();
          }
        }),
      );
    }
  };

  const onFileEvent = (uri: vscode.Uri): void => {
    // Build output (bin, obj, node_modules) and .git churn stop here, before any I/O.
    if (!inScope(uri) || settings.scanMode === "currentFile" || settings.scanMode === "openFiles") {
      return;
    }
    coalescer?.push(uri.fsPath);
  };

  const onFileDelete = (uri: vscode.Uri): void => {
    if (uri.scheme !== "file") {
      return;
    }
    const deleted = uri.toString();
    for (const [pending, timer] of editTimers) {
      if (pending === deleted || pending.startsWith(`${deleted}/`)) {
        clearTimeout(timer);
        editTimers.delete(pending);
        pendingWindows.delete(pending);
      }
    }
    const removed = index.removeUnder(deleted);
    if (removed > 0) {
      fireUpdate();
      scheduleSave();
    }
  };

  disposables.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      const document = event.document;
      if (event.contentChanges.length === 0 || !textInScope(document.uri)) {
        return;
      }
      const uri = document.uri.toString();
      const changes = event.contentChanges.map((change) =>
        changeFromEdit(change.range.start.line, change.range.end.line, change.text),
      );
      index.setFile(uri, applyLineChanges(index.getFile(uri), changes));
      const window = accumulateWindows(pendingWindows.get(uri), changes, 5, document.lineCount);
      if (window) {
        pendingWindows.set(uri, window);
      }
      const existing = editTimers.get(uri);
      if (existing) {
        clearTimeout(existing);
      }
      editTimers.set(
        uri,
        setTimeout(() => {
          const slice = pendingWindows.get(uri);
          pendingWindows.delete(uri);
          editTimers.delete(uri);
          // A buffer closed or a file deleted since the edit must not add its TODOs back.
          if (!slice || document.isClosed) {
            return;
          }
          const lines: string[] = [];
          for (let line = slice.start; line < slice.end && line < document.lineCount; line += 1) {
            lines.push(document.lineAt(line).text);
          }
          index.mergeWindow(
            uri,
            slice.start,
            slice.end,
            scanLineSlice(lines, slice.start, locationFor(document), parseOptionsOf(settings)),
          );
          fireUpdate();
          scheduleSave();
        }, Math.min(LIVE_EDIT_DEBOUNCE_MS, 150)),
      );
      fireUpdate();
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      // A closed dirty buffer reverts to what is on disk.
      if (document.isDirty && inScope(document.uri) && settings.scanMode !== "openFiles") {
        coalescer?.push(document.uri.fsPath);
      }
    }),
    vscode.workspace.onDidChangeNotebookDocument((event) => {
      const notebook = event.notebook;
      const edited = event.contentChanges.length > 0 || event.cellChanges.some((change) => change.document);
      if (!edited || !inScope(notebook.uri)) {
        return;
      }
      // Notebooks are small next to source files: the whole notebook is rescanned once typing pauses.
      const uri = notebook.uri.toString();
      clearTimeout(editTimers.get(uri));
      editTimers.set(
        uri,
        setTimeout(() => {
          editTimers.delete(uri);
          if (notebook.isClosed) {
            return;
          }
          scanNotebook(notebook);
          fireUpdate();
          scheduleSave();
        }, LIVE_EDIT_DEBOUNCE_MS),
      );
    }),
    vscode.workspace.onDidCloseNotebookDocument((notebook) => {
      if (notebook.isDirty && inScope(notebook.uri) && settings.scanMode !== "openFiles") {
        coalescer?.push(notebook.uri.fsPath);
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        !event.affectsConfiguration("todoforge") &&
        !event.affectsConfiguration("files.exclude") &&
        !event.affectsConfiguration("search.exclude")
      ) {
        return;
      }
      settings = readSettings().settings;
      pathFilter = createPathFilter(excludesOf(settings), settings.includeGlobs);
      settingsEmitter.fire(settings);
      // View settings (grouping, colors, status bar, git) repaint without a rescan.
      const rescan =
        SCAN_SECTIONS.some((section) => event.affectsConfiguration(section));
      if (rescan) {
        bindWatchers();
        void refresh();
      } else {
        fireUpdate();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      bindWatchers();
      void refresh();
    }),
    vscode.window.onDidChangeActiveTextEditor(() => {
      if (settings.scanMode === "currentFile") {
        void refresh();
      }
    }),
    vscode.window.tabGroups.onDidChangeTabs((event) => {
      if (
        (settings.scanMode === "openFiles" || settings.scanMode === "workspaceAndOpen") &&
        (event.opened.length > 0 || event.closed.length > 0)
      ) {
        scheduleFullScan();
      }
    }),
  );

  let startup: ReturnType<typeof setTimeout> | undefined;

  return {
    index,
    get settings() {
      return settings;
    },
    get scanning() {
      return scanning;
    },
    stats,
    refresh,
    findMatch: (id) => index.getAll().find((match) => match.id === id),
    onDidUpdate: updateEmitter.event,
    onDidChangeSettings: settingsEmitter.event,
    get cacheFile() {
      return cacheFile;
    },
    saveCache,
    start: () => {
      const started = performance.now();
      bindWatchers();
      // The saved index is read first (a few ms) so the tree is never empty while the scan runs.
      void restoreCache(started)
        .catch((error: unknown) => logError("Could not read the saved TODO index", error))
        .finally(() => {
          if (!disposed) {
            startup = setTimeout(() => {
              void refresh();
            }, 0);
          }
        });
    },
    dispose: () => {
      disposed = true;
      if (cacheTimer) {
        clearTimeout(cacheTimer);
      }
      if (startup) {
        clearTimeout(startup);
      }
      if (fullScanTimer) {
        clearTimeout(fullScanTimer);
      }
      if (refreshTimer) {
        clearInterval(refreshTimer);
      }
      for (const timer of editTimers.values()) {
        clearTimeout(timer);
      }
      coalescer?.dispose();
      scanAbort?.abort();
      for (const watcher of headWatchers) {
        watcher.dispose();
      }
      for (const disposable of disposables) {
        disposable.dispose();
      }
    },
  };
};
