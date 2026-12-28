import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

// Imports go one way. A feature stands on shared and engine, shared on engine, engine on nothing, and no
// feature reaches into another. Only what starts the extension may use all of them.
const FEATURES = ["usage", "sessionTokens", "epicHandshake", "openCodeRoutes", "bridgeInstall", "bridgeServer"];
const START = ["**/extension", "**/providerSetup", "**/providerSettings", "**/reset/**"];

function mayNotImport(files, folders, message) {
  const group = [...folders.map((folder) => `**/${folder}/**`), ...START];
  return { files: [files], rules: { "no-restricted-imports": ["error", { patterns: [{ group, message }] }] } };
}

export default defineConfig(
  { ignores: ["out/**", "dist/**", "TEMP/**", "AIDOCS/**", "WDDOCS/**", ".claude/**"] },
  js.configs.recommended,
  {
    files: ["src/**/*.ts"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["src/**"],
    // In the bridge's server stdout is the line to Claude, and one stray word breaks it.
    rules: { "no-console": "error", eqeqeq: "error" },
  },
  {
    files: ["**/*.mjs", "**/*.cjs"],
    languageOptions: { globals: Object.fromEntries(["process", "console", "Buffer", "URL", "TextDecoder", "WebSocket", "fetch", "AbortController", "AbortSignal", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "structuredClone", "performance", "queueMicrotask"].map((name) => [name, "readonly"])) },
    rules: { "no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrors: "none" }], "no-empty": ["error", { allowEmptyCatch: true }] },
  },
  { files: ["**/*.cjs"], languageOptions: { sourceType: "commonjs", globals: { require: "readonly", module: "writable", __dirname: "readonly", __filename: "readonly" } } },
  mayNotImport("src/engine/**", ["shared", ...FEATURES], "engine imports engine only. Move what it needs into engine, or hand it in."),
  mayNotImport("src/shared/**", FEATURES, "shared never imports a feature. Go through an engine event, or hand it in."),
  ...FEATURES.map((feature) =>
    mayNotImport(`src/${feature}/**`, FEATURES.filter((other) => other !== feature), "a feature never imports another one. Go through engine, shared or a VS Code command.")
  )
);
