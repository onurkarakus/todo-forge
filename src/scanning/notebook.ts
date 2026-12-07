import type { SourceLocation, TodoMatch } from "../types";
import type { CompiledMatcher } from "../utils/regexBuilder";
import { parseLines, type ParseOptions } from "./parseLine";

/** A notebook cell as TodoForge needs it, from an .ipynb file on disk or an open notebook. */
export interface NotebookCellSource {
  kind: "code" | "markdown" | "raw";
  /** Language id of a code cell (`python`, `r`, `julia`…). */
  language: string;
  text: string;
}

export const isNotebookPath = (filePath: string): boolean => /\.ipynb$/i.test(filePath);

/** Language ids whose file extension differs from the id; other ids are used as the extension. */
const EXTENSIONS: Record<string, string> = {
  python: "py",
  julia: "jl",
  javascript: "js",
  typescript: "ts",
  csharp: "cs",
  "c#": "cs",
  fsharp: "fs",
  "f#": "fs",
  powershell: "ps1",
  shellscript: "sh",
  bash: "sh",
  kotlin: "kt",
  rust: "rs",
  ruby: "rb",
  markdown: "md",
};

/** A file name whose extension selects the comment syntax for a cell. */
export const cellSyntaxPath = (cell: NotebookCellSource): string => {
  const language = cell.kind === "markdown" ? "markdown" : cell.language.toLowerCase();
  return `cell.${EXTENSIONS[language] ?? language}`;
};

const textOf = (source: unknown): string => {
  if (typeof source === "string") {
    return source;
  }
  return Array.isArray(source) ? source.filter((part) => typeof part === "string").join("") : "";
};

interface IpynbCell {
  cell_type?: unknown;
  source?: unknown;
  metadata?: { vscode?: { languageId?: unknown } };
}

interface Ipynb {
  cells?: unknown;
  metadata?: { kernelspec?: { language?: unknown }; language_info?: { name?: unknown } };
}

/** Reads the cells of an .ipynb file (nbformat 4). Outputs are ignored. Undefined when the JSON is not a notebook. */
export const parseNotebook = (json: string): NotebookCellSource[] | undefined => {
  let data: Ipynb;
  try {
    data = JSON.parse(json) as Ipynb;
  } catch {
    return undefined;
  }
  if (!data || !Array.isArray(data.cells)) {
    return undefined;
  }
  const meta = data.metadata;
  const fallback = meta?.kernelspec?.language ?? meta?.language_info?.name;
  const language = typeof fallback === "string" ? fallback : "python";
  return (data.cells as IpynbCell[]).map((cell) => {
    const type = cell?.cell_type;
    const own = cell?.metadata?.vscode?.languageId;
    return {
      kind: type === "markdown" ? "markdown" : type === "code" ? "code" : "raw",
      language: typeof own === "string" ? own : language,
      text: textOf(cell?.source),
    };
  });
};

/** Finds TODOs in notebook cells. Lines are relative to the cell; `cell` is the cell index. */
export const scanNotebookCells = (
  cells: readonly NotebookCellSource[],
  location: SourceLocation,
  matcher: CompiledMatcher,
  options: ParseOptions,
): TodoMatch[] => {
  const matches: TodoMatch[] = [];
  cells.forEach((cell, index) => {
    if (cell.kind === "raw" || cell.text.length === 0) {
      return;
    }
    const cellLocation = { ...location, syntaxPath: cellSyntaxPath(cell) };
    for (const match of parseLines(cell.text.split(/\r?\n/), 0, cellLocation, matcher, options)) {
      matches.push({ ...match, id: `${match.id}#${index}`, cell: index });
    }
  });
  return matches;
};
