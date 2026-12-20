import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  createScanner,
  findNodeAtLocation,
  parseTree,
  SyntaxKind,
  type Node,
  type ParseError,
} from "jsonc-parser";
import * as vscode from "vscode";
import { applicationScopedSettingKeys } from "../engine/extensionManifest";
import { writeFileAtomic } from "../engine/fs/atomicWrite";

/**
 * Strips application-scoped `wat321.*` settings from each folder's
 * `.vscode/settings.json` and a saved workspace file's `settings`.
 * Constraint: VS Code's config API refuses such a key at workspace
 * scope, so a value left there outlives every reset. history: a stale
 * workspace copy of the notifications mode shadowed the user's choice.
 */

/** A span of text to remove, `[start, end)`. */
type Span = [number, number];

/** The offset of the comma right after `offset`, past whitespace and
 * comments, or -1 when the next token is something else. */
function commaAfter(text: string, offset: number): number {
  const scanner = createScanner(text, true);
  scanner.setPosition(offset);
  return scanner.scan() === SyntaxKind.CommaToken ? scanner.getTokenOffset() : -1;
}

/** What removing one property takes out: the property itself, and one
 * comma, its own or else the one before it. Comments stay. A property
 * alone on its line takes the line with it. */
function removalSpans(text: string, siblings: Node[], index: number): Span[] {
  const property = siblings[index];
  let start = property.offset;
  let end = property.offset + property.length;
  const spans: Span[] = [];
  const ownComma = commaAfter(text, end);
  if (ownComma >= 0) {
    end = ownComma + 1;
  } else if (index > 0) {
    const previous = siblings[index - 1];
    const before = commaAfter(text, previous.offset + previous.length);
    if (before >= 0) spans.push([before, before + 1]);
  }
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const rest = /^[ \t]*(\r?\n)?/.exec(text.slice(end))?.[0] ?? "";
  const restOfLineBlank = rest.endsWith("\n") || end + rest.length === text.length;
  if (/^[ \t]*$/.test(text.slice(lineStart, start)) && restOfLineBlank) start = lineStart;
  end += rest.length;
  spans.push([start, end]);
  return spans;
}

/** Removes `keys` from the object at `path` of a JSONC file, the
 * object's own properties only, so a nested one of the same name stays.
 * A file that does not parse is left alone. Returns what to tell the
 * user, or null. */
function stripKeys(file: string, label: string, path: string[], keys: readonly string[]): string | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  if (text.trim() === "") return null;
  const original = text;
  // Each pass removes one property and parses again. A key written
  // twice takes two passes.
  for (let pass = 0; pass < 64; pass++) {
    const errors: ParseError[] = [];
    const root = parseTree(text, errors, { allowTrailingComma: true });
    if (errors.length > 0 || root === undefined) {
      return pass === 0
        ? `${label}, which is not valid settings JSON and was left alone`
        : `${label}, which could not be edited safely and was left alone`;
    }
    const container = path.length === 0 ? root : findNodeAtLocation(root, path);
    const siblings = container?.type === "object" ? (container.children ?? []) : [];
    const index = siblings.findIndex((p) => keys.includes(String(p.children?.[0]?.value)));
    if (index < 0) break;
    for (const [from, to] of removalSpans(text, siblings, index).sort((a, b) => b[0] - a[0])) {
      text = text.slice(0, from) + text.slice(to);
    }
  }
  if (text === original) return null;
  return writeFileAtomic(file, text) ? null : `${label}, which could not be written`;
}

/** Run from Reset. Never throws. Returns a line for each file that
 * resisted, and a folder with no settings file has nothing to say. */
export function healStaleApplicationScopeKeys(): string[] {
  const keys = applicationScopedSettingKeys();
  const problems: string[] = [];
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const label = `the settings file of "${folder.name}"`;
    const file = join(folder.uri.fsPath, ".vscode", "settings.json");
    const problem = stripKeys(file, label, [], keys);
    if (problem !== null) problems.push(problem);
  }
  const workspaceFile = vscode.workspace.workspaceFile;
  if (workspaceFile?.scheme === "file") {
    const label = `the workspace file "${basename(workspaceFile.fsPath)}"`;
    const problem = stripKeys(workspaceFile.fsPath, label, ["settings"], keys);
    if (problem !== null) problems.push(problem);
  }
  return problems;
}
