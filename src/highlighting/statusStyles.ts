/**
 * `todoforge.highlighting.statusStyles`: how a TODO looks by its `~status`.
 * Pure, so the setting can be checked without VS Code.
 */

export interface StatusStyle {
  strikethrough: boolean;
  /** 0.1 to 1; undefined keeps the text as it is. */
  opacity?: number;
  /** A CSS color or a theme color id such as `charts.yellow`. */
  color?: string;
  /** True when `color` is a theme color id rather than a CSS color. */
  themeColor: boolean;
  italic: boolean;
}

const THEME_COLOR = /^[a-z][a-zA-Z]*(\.[a-zA-Z]+)+$/;

/** Reads the setting into one style per status, lower case and without `~`. Styles that change nothing are left out. */
export const parseStatusStyles = (raw: unknown): Map<string, StatusStyle> => {
  const styles = new Map<string, StatusStyle>();
  if (!raw || typeof raw !== "object") {
    return styles;
  }
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const status = key.trim().replace(/^~/, "").toLowerCase();
    if (!/^[a-z][\w-]{0,30}$/.test(status) || !value || typeof value !== "object") {
      continue;
    }
    const record = value as Record<string, unknown>;
    const opacity = typeof record.opacity === "number" && record.opacity >= 0.1 && record.opacity < 1 ? record.opacity : undefined;
    const color = typeof record.color === "string" && record.color.trim() ? record.color.trim() : undefined;
    const style: StatusStyle = {
      strikethrough: record.strikethrough === true,
      opacity,
      color,
      themeColor: color !== undefined && THEME_COLOR.test(color),
      italic: record.italic === true,
    };
    if (style.strikethrough || style.opacity !== undefined || style.color !== undefined || style.italic) {
      styles.set(status, style);
    }
  }
  return styles;
};
