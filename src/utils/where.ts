import type { TodoMatch } from "../types";

/** `path:line`, or `path · cell n:line` for a notebook TODO (1-based numbers). */
export const whereOf = (match: TodoMatch, filePath: string = match.relativePath, cellWord = "cell"): string => {
  const line = match.line + 1;
  return match.cell === undefined ? `${filePath}:${line}` : `${filePath} · ${cellWord} ${match.cell + 1}:${line}`;
};
