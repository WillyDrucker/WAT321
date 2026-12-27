import { readFileSync } from "node:fs";

/**
 * JSON from outside: files of the CLIs and of other versions, settings people edit, answers of a server.
 * Any of it can be missing, half written or of another shape. So a reader gets an object or null, and asks
 * for each field by its type.
 */

export type JsonObject = Record<string, unknown>;

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whatever JSON a text holds, or undefined when it holds none. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function parseJsonObject(text: string): JsonObject | null {
  const parsed = parseJson(text);
  return isJsonObject(parsed) ? parsed : null;
}

/** The object in a file, or null when there's none to read. */
export function readJsonObject(path: string): JsonObject | null {
  try {
    return parseJsonObject(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** The objects of a text with one in each line, in at most `maxLines` lines. What is none is left out: a
 * piece of a file can begin in the middle of a line, and its last one can be half written. */
export function* jsonLines(text: string, maxLines = Infinity): Generator<JsonObject> {
  for (const line of text.split("\n", maxLines === Infinity ? undefined : maxLines)) {
    const entry = parseJsonObject(line);
    if (entry !== null) yield entry;
  }
}

/** The same from the end, so whoever looks for the newest stops early. */
export function* jsonLinesNewestFirst(text: string): Generator<JsonObject> {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const entry = parseJsonObject(lines[i]);
    if (entry !== null) yield entry;
  }
}

/** The field's text, or null when it holds none. */
export function textIn(object: JsonObject | null | undefined, key: string): string | null {
  const value = object?.[key];
  return typeof value === "string" && value !== "" ? value : null;
}

/** The field's number, or null when it holds no finite one. */
export function numberIn(object: JsonObject | null | undefined, key: string): number | null {
  const value = object?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The time in a field, in ms, or null when it holds none. */
export function timeIn(object: JsonObject | null | undefined, key: string): number | null {
  const at = Date.parse(textIn(object, key) ?? "");
  return Number.isNaN(at) ? null : at;
}

/** The object in a field, or null when it holds none. */
export function objectIn(object: JsonObject | null | undefined, key: string): JsonObject | null {
  const value = object?.[key];
  return isJsonObject(value) ? value : null;
}

/** The objects of the list in a field. Whatever else is in it is left out. */
export function objectsIn(object: JsonObject | null | undefined, key: string): JsonObject[] {
  const value = object?.[key];
  return Array.isArray(value) ? value.filter(isJsonObject) : [];
}
