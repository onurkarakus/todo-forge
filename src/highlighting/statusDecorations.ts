import * as vscode from "vscode";

import type { TodoMatch } from "../types";
import { parseStatusStyles, type StatusStyle } from "./statusStyles";

/**
 * Paints TODOs by `~status` in the visible editors, for example done TODOs
 * struck through. Only the tag and the text after it are styled, never code.
 */
export interface StatusDecorations extends vscode.Disposable {
  paint: () => void;
}

const decorationFor = (style: StatusStyle): vscode.TextEditorDecorationType =>
  vscode.window.createTextEditorDecorationType({
    textDecoration: style.strikethrough ? "line-through" : undefined,
    opacity: style.opacity !== undefined ? String(style.opacity) : undefined,
    color: style.color === undefined ? undefined : style.themeColor ? new vscode.ThemeColor(style.color) : style.color,
    fontStyle: style.italic ? "italic" : undefined,
  });

export const createStatusDecorations = (
  matchesFor: (uri: string) => readonly TodoMatch[],
  enabled: () => boolean,
): StatusDecorations => {
  let key = "";
  let decorations = new Map<string, vscode.TextEditorDecorationType>();

  const clear = (): void => {
    for (const decoration of decorations.values()) {
      decoration.dispose();
    }
    decorations = new Map();
  };

  const load = (): void => {
    const raw = vscode.workspace.getConfiguration("todoforge").get<unknown>("highlighting.statusStyles");
    const next = JSON.stringify(raw ?? null);
    if (next === key) {
      return;
    }
    key = next;
    clear();
    for (const [status, style] of parseStatusStyles(raw)) {
      decorations.set(status, decorationFor(style));
    }
  };

  const paint = (): void => {
    load();
    if (decorations.size === 0) {
      return;
    }
    for (const editor of vscode.window.visibleTextEditors) {
      const ranges = new Map<string, vscode.Range[]>();
      for (const match of enabled() ? matchesFor(editor.document.uri.toString()) : []) {
        const status = match.kind === "tag" ? match.meta?.status : undefined;
        if (!status || !decorations.has(status) || match.line >= editor.document.lineCount) {
          continue;
        }
        const end = Math.max(match.endColumn, match.column + match.tag.length);
        const list = ranges.get(status) ?? [];
        list.push(new vscode.Range(match.line, match.column, match.line, end));
        ranges.set(status, list);
      }
      for (const [status, decoration] of decorations) {
        editor.setDecorations(decoration, ranges.get(status) ?? []);
      }
    }
  };

  const subscriptions = [
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("todoforge.highlighting.statusStyles")) {
        paint();
      }
    }),
    vscode.window.onDidChangeVisibleTextEditors(() => paint()),
  ];

  return {
    paint,
    dispose: () => {
      for (const subscription of subscriptions) {
        subscription.dispose();
      }
      clear();
    },
  };
};
