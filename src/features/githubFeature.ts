import * as vscode from "vscode";

import { createIssueDrafts, type IssueDrafts } from "./githubDraft";
import { applyLineEdits } from "./githubLink";
import { apiModeFor, initGitHub, repoFromText } from "./githubSession";
import { createIssueSync, statusConfigFor, type IssueSync } from "./githubSync";
import { createIssueViews } from "./issueView";
import { createProjectBoard } from "./projectBoard";

import type { GitContext } from "../git/gitContext";
import { KNOWN_STATUSES, writeStatus } from "../syntax/status";
import type { TodoMatch } from "../types";
import type { GitHubRepo } from "../utils/github";
import { issueKey, linkedIssueNumber } from "../utils/issueSync";

/**
 * Everything for GitHub issues beyond the 1.6 browser form: the issue draft,
 * `~status` markers and how they look, open/closed sync, the in-editor issue
 * view and the project board. Nothing here talks to GitHub unless
 * `todoforge.github.mode` is `api` for the folder; the status markers and
 * their look work offline.
 */

export interface GitHubFeatureDeps {
  context: vscode.ExtensionContext;
  all: () => readonly TodoMatch[];
  matchesFor: (uri: string) => readonly TodoMatch[];
  git: GitContext;
  openTodo: (id: string) => Promise<void>;
  /** Re-renders the tree, hovers and CodeLens after a status shown changed without a file edit. */
  refresh: () => void;
}

export interface GitHubFeature extends vscode.Disposable {
  drafts: IssueDrafts;
  sync: IssueSync;
  /** The status shown for a TODO, including one that came from GitHub but was not written to the file. */
  statusOf: (match: TodoMatch) => string | undefined;
  /** Whether `api` mode is on for the TODO's folder, so links to the in-editor issue view make sense. */
  apiFor: (match: TodoMatch) => boolean;
  /** Paints status styles (for example done TODOs struck through) in the visible editors. */
  paint: () => void;
  setStatus: (matches: readonly TodoMatch[]) => Promise<void>;
  viewIssue: (match: TodoMatch) => Promise<void>;
  viewIssueNumber: (repository: string, number: number) => Promise<void>;
  openProject: () => Promise<void>;
}

export const API_CONTEXT = "todoforge.githubApi";

interface StatusStyle {
  strikethrough?: boolean;
  opacity?: number;
  color?: string;
  italic?: boolean;
}

const folderOf = (match: TodoMatch): vscode.Uri | undefined =>
  match.workspaceFolder ? vscode.Uri.file(match.workspaceFolder) : undefined;

const decorationFor = (style: StatusStyle): vscode.TextEditorDecorationType | undefined => {
  const options: vscode.DecorationRenderOptions = {};
  if (style.strikethrough) {
    options.textDecoration = "line-through";
  }
  if (typeof style.opacity === "number" && style.opacity > 0 && style.opacity < 1) {
    options.opacity = String(style.opacity);
  }
  if (typeof style.color === "string" && style.color.trim()) {
    const color = style.color.trim();
    options.color = /^[a-z]+(\.[a-zA-Z]+)+$/.test(color) ? new vscode.ThemeColor(color) : color;
  }
  if (style.italic) {
    options.fontStyle = "italic";
  }
  return Object.keys(options).length > 0 ? vscode.window.createTextEditorDecorationType(options) : undefined;
};

export const createGitHubFeature = (deps: GitHubFeatureDeps): GitHubFeature => {
  initGitHub(String((deps.context.extension.packageJSON as { version?: unknown }).version ?? ""));
  const drafts = createIssueDrafts();
  const disposables: vscode.Disposable[] = [drafts];
  let decorations = new Map<string, vscode.TextEditorDecorationType>();
  let styleKey = "";

  const sync = createIssueSync({
    all: deps.all,
    git: deps.git,
    memento: deps.context.workspaceState,
    onDidChangeOverlay: () => {
      deps.refresh();
      paint();
    },
  });
  disposables.push(sync);

  const statusOf = (match: TodoMatch): string | undefined => sync.statusOf(match);
  const apiFor = (match: TodoMatch): boolean => apiModeFor(folderOf(match));

  const updateApiContext = (): void => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const on = folders.length > 0 ? folders.some((folder) => apiModeFor(folder.uri)) : apiModeFor(undefined);
    void vscode.commands.executeCommand("setContext", API_CONTEXT, on);
  };

  const loadStyles = (): void => {
    const styles = vscode.workspace.getConfiguration("todoforge").get<Record<string, StatusStyle>>("highlighting.statusStyles") ?? {};
    const key = JSON.stringify(styles);
    if (key === styleKey) {
      return;
    }
    styleKey = key;
    for (const decoration of decorations.values()) {
      decoration.dispose();
    }
    decorations = new Map();
    for (const [status, style] of Object.entries(styles)) {
      const decoration = style && typeof style === "object" ? decorationFor(style) : undefined;
      if (decoration) {
        decorations.set(status.toLowerCase().replace(/^~/, ""), decoration);
      }
    }
  };

  function paint(): void {
    loadStyles();
    for (const editor of vscode.window.visibleTextEditors) {
      const ranges = new Map<string, vscode.Range[]>();
      if (decorations.size > 0) {
        for (const match of deps.matchesFor(editor.document.uri.toString())) {
          if (match.kind !== "tag") {
            continue;
          }
          const status = statusOf(match);
          if (!status || !decorations.has(status) || match.line >= editor.document.lineCount) {
            continue;
          }
          const end = Math.max(match.endColumn, match.column + match.tag.length);
          const list = ranges.get(status) ?? [];
          list.push(new vscode.Range(match.line, match.column, match.line, end));
          ranges.set(status, list);
        }
      }
      for (const [status, decoration] of decorations) {
        editor.setDecorations(decoration, ranges.get(status) ?? []);
      }
    }
  }

  const setStatus = async (matches: readonly TodoMatch[]): Promise<void> => {
    const editable = matches.filter((match) => match.kind === "tag");
    if (editable.length === 0) {
      void vscode.window.showInformationMessage(vscode.l10n.t("Only comment TODOs can carry a status."));
      return;
    }
    const first = editable[0] as TodoMatch;
    const config = statusConfigFor(folderOf(first));
    const current = statusOf(first);
    const labels: Record<string, string> = {
      todo: vscode.l10n.t("To do"),
      backlog: vscode.l10n.t("Backlog"),
      doing: vscode.l10n.t("Doing"),
      done: vscode.l10n.t("Done"),
    };
    const values = [...new Set<string>([...KNOWN_STATUSES, config.close, config.reopen])];
    type Item = vscode.QuickPickItem & { value: string | undefined };
    const items: Item[] = values.map((value) => ({
      label: `~${value}`,
      description: labels[value] ?? "",
      detail: config.mode === "tag" && (value === config.close || value === config.reopen) ? vscode.l10n.t("Changes the tag to {0}", value.toUpperCase()) : undefined,
      picked: value === current,
      value,
    }));
    items.push({ label: vscode.l10n.t("No status"), description: "", value: undefined });
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: current ? vscode.l10n.t("Status (now ~{0})", current) : vscode.l10n.t("Status"),
    });
    if (!picked) {
      return;
    }
    const changed = await applyLineEdits(
      editable.map((match) => ({
        match,
        change: (line: string) => writeStatus(line, match.column, match.tag, picked.value, statusConfigFor(folderOf(match))),
      })),
      false,
    );
    if (changed.length > 0) {
      sync.statusChanged(changed);
    }
  };

  const views = createIssueViews({
    todosFor: async (repo, number) => {
      const key = issueKey(`${repo.owner}/${repo.name}`, number);
      const found: TodoMatch[] = [];
      for (const match of deps.all()) {
        const linked = linkedIssueNumber(match);
        if (linked !== number) {
          continue;
        }
        const link = await sync.linkedIssue(match);
        if (link && issueKey(`${link.repo.owner}/${link.repo.name}`, link.number) === key) {
          found.push(match);
        }
      }
      return found;
    },
    openTodo: deps.openTodo,
    onDidChangeState: () => {
      void sync.sync({ silent: true });
    },
  });
  disposables.push(views);

  const repoFor = async (): Promise<{ repo: GitHubRepo; folder?: vscode.Uri } | undefined> => {
    const active = vscode.window.activeTextEditor?.document.uri;
    const folder = (active ? vscode.workspace.getWorkspaceFolder(active) : undefined) ?? vscode.workspace.workspaceFolders?.[0];
    const configured = (vscode.workspace.getConfiguration("todoforge", folder?.uri).get<string>("github.repository") ?? "").trim();
    if (configured) {
      const repo = repoFromText(configured);
      return repo ? { repo, folder: folder?.uri } : undefined;
    }
    const match = deps.all().find((item) => !folder || item.workspaceFolder === folder.uri.fsPath);
    const repo = match ? await sync.repoOf(match) : undefined;
    if (repo) {
      return { repo, folder: folder?.uri };
    }
    void vscode.window.showInformationMessage(
      vscode.l10n.t("TodoForge could not tell the GitHub repository. Set todoforge.github.repository, for example owner/name."),
    );
    return undefined;
  };

  const board = createProjectBoard({ repoFor, openIssue: (repo, number) => views.show(repo, number) });
  disposables.push(board);

  const viewIssue = async (match: TodoMatch): Promise<void> => {
    const link = await sync.linkedIssue(match);
    if (!link) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("This TODO has no GitHub issue number. Create an issue for it first, or write the number like TODO(#12)."),
      );
      return;
    }
    if (!apiFor(match)) {
      void vscode.window.showInformationMessage(vscode.l10n.t("Set todoforge.github.mode to api to see issues inside VS Code."));
      return;
    }
    await views.show(link.repo, link.number);
  };

  const viewIssueNumber = async (repository: string, number: number): Promise<void> => {
    const repo = repoFromText(repository);
    if (repo && Number.isInteger(number) && number > 0) {
      await views.show(repo, number);
    }
  };

  updateApiContext();
  disposables.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("todoforge.github.mode")) {
        updateApiContext();
      }
      if (event.affectsConfiguration("todoforge.highlighting.statusStyles") || event.affectsConfiguration("todoforge.github")) {
        deps.refresh();
        paint();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => updateApiContext()),
    vscode.workspace.onDidGrantWorkspaceTrust(() => updateApiContext()),
    vscode.window.onDidChangeVisibleTextEditors(() => paint()),
  );

  return {
    drafts,
    sync,
    statusOf,
    apiFor,
    paint,
    setStatus,
    viewIssue,
    viewIssueNumber,
    openProject: () => board.show(),
    dispose: () => {
      for (const decoration of decorations.values()) {
        decoration.dispose();
      }
      decorations.clear();
      for (const disposable of disposables) {
        disposable.dispose();
      }
    },
  };
};
