import * as vscode from "vscode";

import { cellSyntaxPath } from "../scanning/notebook";
import type { TodoMatch } from "../types";

export const CELL_SCHEME = "vscode-notebook-cell";

/** The open notebook and cell index behind a cell document URI. */
export const cellOf = (uri: string): { notebook: string; cell: number } | undefined => {
  if (!uri.startsWith(`${CELL_SCHEME}:`)) {
    return undefined;
  }
  for (const notebook of vscode.workspace.notebookDocuments) {
    const cell = notebook.getCells().findIndex((item) => item.document.uri.toString() === uri);
    if (cell >= 0) {
      return { notebook: notebook.uri.toString(), cell };
    }
  }
  return undefined;
};

/** The text document a match lives in: the file itself, or its notebook cell. */
export const documentOf = async (match: TodoMatch): Promise<vscode.TextDocument> => {
  const uri = vscode.Uri.parse(match.uri);
  if (match.cell === undefined) {
    return vscode.workspace.openTextDocument(uri);
  }
  const notebook = await vscode.workspace.openNotebookDocument(uri);
  if (match.cell >= notebook.cellCount) {
    throw new Error(vscode.l10n.t("The notebook cell no longer exists."));
  }
  return notebook.cellAt(match.cell).document;
};

/** Opens the notebook, scrolls to the cell and puts the cursor on the TODO. */
export const showNotebookMatch = async (match: TodoMatch & { cell: number }): Promise<vscode.TextEditor> => {
  const notebook = await vscode.workspace.openNotebookDocument(vscode.Uri.parse(match.uri));
  const cell = Math.min(match.cell, notebook.cellCount - 1);
  const range = new vscode.NotebookRange(cell, cell + 1);
  const editor = await vscode.window.showNotebookDocument(notebook, { selections: [range], preserveFocus: false });
  editor.revealRange(range, vscode.NotebookEditorRevealType.InCenterIfOutsideViewport);
  return vscode.window.showTextDocument(notebook.cellAt(cell).document, { viewColumn: editor.viewColumn, preserveFocus: false });
};

/** The path whose extension picks a document's comment syntax; notebook cells use their language. */
export const syntaxPathOf = (document: vscode.TextDocument): string => {
  if (document.uri.scheme !== CELL_SCHEME) {
    return document.uri.fsPath || document.fileName;
  }
  const language = document.languageId;
  return cellSyntaxPath({ kind: language === "markdown" ? "markdown" : "code", language, text: "" });
};
