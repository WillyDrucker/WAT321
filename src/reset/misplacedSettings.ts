import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createScanner, parseTree, SyntaxKind, type Node, type ParseError } from "jsonc-parser";
import * as vscode from "vscode";
import { applicationScopedSettingKeys } from "../engine/extensionManifest";
import { writeFileAtomic } from "../engine/fs/atomicWrite";

/**
 * Takes the settings that only count for the user out of folder and workspace files.
 * FRICTION: VS Code's API refuses such a key at workspace scope, so a copy left there outlives
 * every reset. One of the notifications mode once overrode the user's own choice for good.
 */

/** Run from Reset. Returns a line for each file that resisted, and never throws. */
export function removeMisplacedSettings(): string[] {
  const problems = (vscode.workspace.workspaceFolders ?? []).map((folder) =>
    cleanFile(join(folder.uri.fsPath, ".vscode", "settings.json"), `the settings file of "${folder.name}"`, (root) => [root])
  );
  const workspaceFile = vscode.workspace.workspaceFile;
  if (workspaceFile?.scheme === "file") {
    problems.push(
      cleanFile(workspaceFile.fsPath, `the workspace file "${basename(workspaceFile.fsPath)}"`, (root) =>
        propertiesOf(root)
          .filter((property) => keyOf(property) === "settings")
          .flatMap((property) => property.children?.[1] ?? [])
      )
    );
  }
  return problems.filter((problem) => problem !== null);
}

/** Cleans the objects `settingsIn` picks out of one file. Returns what to tell the user, or null. */
function cleanFile(file: string, label: string, settingsIn: (root: Node) => Node[]): string | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? null : `${label}, which could not be read`;
  }
  const cleaned = withoutMisplaced(text, settingsIn);
  if (cleaned === null) return `${label}, which is not valid settings JSON and was left alone`;
  if (cleaned === text || writeFileAtomic(file, cleaned)) return null;
  return `${label}, which could not be written`;
}

/** Takes out one property at a time and parses again, so a key that's there twice goes twice. Null
 * when the text isn't valid. */
function withoutMisplaced(text: string, settingsIn: (root: Node) => Node[]): string | null {
  const misplaced = applicationScopedSettingKeys();
  for (;;) {
    const errors: ParseError[] = [];
    const root = parseTree(text, errors, { allowTrailingComma: true, allowEmptyContent: true });
    if (errors.length > 0) return null;
    if (root === undefined) return text;
    const found = settingsIn(root)
      .map(propertiesOf)
      .map((siblings) => ({ siblings, index: siblings.findIndex((p) => misplaced.includes(keyOf(p))) }))
      .find(({ index }) => index >= 0);
    if (found === undefined) return text;
    text = withoutProperty(text, found.siblings, found.index);
  }
}

/** The text without one property and its comma, and without its line when nothing else is on it.
 * The library's own `modify` would take the user's comments beside it as well. */
function withoutProperty(text: string, siblings: Node[], index: number): string {
  const start = siblings[index].offset;
  const end = start + siblings[index].length;
  const ownComma = commaAfter(text, end);
  const previous = siblings[index - 1];
  // The last property has no comma of its own, so the one before it goes.
  const comma = ownComma >= 0 || previous === undefined ? ownComma : commaAfter(text, previous.offset + previous.length);

  let before = text.slice(0, start);
  let after = text.slice(end);
  if (comma >= end) after = without(after, comma - end);
  else if (comma >= 0) before = without(before, comma);

  const lineStart = before.lastIndexOf("\n") + 1;
  const lineRest = /^.*(\n|$)/.exec(after)?.[0] ?? "";
  if ((before.slice(lineStart) + lineRest).trim() === "") return before.slice(0, lineStart) + after.slice(lineRest.length);
  return ownComma >= 0 ? before + after.replace(/^[ \t]+/, "") : before.trimEnd() + after;
}

function without(text: string, at: number): string {
  return text.slice(0, at) + text.slice(at + 1);
}

/** Where the comma after `offset` is, past blanks and comments, or -1 without one. */
function commaAfter(text: string, offset: number): number {
  const scanner = createScanner(text, true);
  scanner.setPosition(offset);
  return scanner.scan() === SyntaxKind.CommaToken ? scanner.getTokenOffset() : -1;
}

function propertiesOf(node: Node): Node[] {
  return node.type === "object" ? (node.children ?? []) : [];
}

function keyOf(property: Node): string {
  return String(property.children?.[0]?.value);
}
