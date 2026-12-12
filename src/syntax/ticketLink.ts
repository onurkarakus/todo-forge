import { parseMetadata } from "./metadata";

/**
 * Writes `#number` right after the tag and its metadata, where TodoForge reads
 * it as the sub-tag: `// TODO(onur): fix` → `// TODO(onur): #12 fix`. An
 * `@word` sub-tag right after the tag stays first.
 * Returns undefined when the tag is no longer at `column` or the line already
 * mentions that issue.
 */
export const insertIssueNumber = (line: string, column: number, tag: string, number: number): string | undefined => {
  if (line.slice(column, column + tag.length).toLowerCase() !== tag.toLowerCase()) {
    return undefined;
  }
  const end = column + tag.length;
  const after = line.slice(end);
  if (/^\w/.test(after)) {
    return undefined;
  }
  const token = `#${number}`;
  if (new RegExp(`${token}(?!\\d)`).test(after)) {
    return undefined;
  }
  let position = end + parseMetadata(after).length;
  // Keep an `@word` sub-tag next to the tag: `FIXME@urgent: fix` → `FIXME@urgent: #12 fix`.
  position += /^\s*@[\w-]+/.exec(line.slice(position))?.[0].length ?? 0;
  const separator = /^[\s:.-]*/.exec(line.slice(position))?.[0] ?? "";
  const head = line.slice(0, position + separator.length);
  const tail = line.slice(position + separator.length);
  if (tail.length === 0) {
    return `${head.replace(/\s+$/, "")} ${token}`;
  }
  return /\s$/.test(head) ? `${head}${token} ${tail}` : `${head} ${token} ${tail}`;
};
