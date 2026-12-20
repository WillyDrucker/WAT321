// Builds `media/fonts/wat321-icons.woff` from every SVG in `media/svg/`
// and writes the name-to-codepoint map that `contributes.icons` in
// package.json follows. Run: npm run icons
//
// A glyph keeps the codepoint the map already gives it and a new SVG
// takes the next free one, so adding, removing, or renaming an icon
// never moves another. The map is read before the build and written
// after it, so a failed build leaves the old map in place.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import svgtofont from "svgtofont";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FONT_DIR = join(ROOT, "media", "fonts");
const FONT_NAME = "wat321-icons";
const MAP_PATH = join(FONT_DIR, `${FONT_NAME}.codepoints.json`);
/** Where the font's block of the Private Use Area starts. */
const FIRST_CODEPOINT = 0xe001;

const pinned = existsSync(MAP_PATH) ? JSON.parse(readFileSync(MAP_PATH, "utf8")) : {};
let nextFree =
  Math.max(FIRST_CODEPOINT - 1, ...Object.values(pinned).map((hex) => parseInt(hex, 16))) + 1;
const assigned = new Map();

await svgtofont({
  src: join(ROOT, "media", "svg"),
  dist: FONT_DIR,
  fontName: FONT_NAME,
  // Only the WOFF ships. The other formats are steps on the way to it.
  excludeFormat: ["eot", "woff2", "ttf", "svg", "symbol.svg"],
  generateInfoData: false,
  outSVGReact: false,
  outSVGReactNative: false,
  outSVGPath: false,
  website: null,
  css: false,
  typescript: false,
  classNamePrefix: "wat321",
  startUnicode: FIRST_CODEPOINT,
  getIconUnicode: (name) => {
    const codepoint = pinned[name] !== undefined ? parseInt(pinned[name], 16) : nextFree++;
    assigned.set(name, codepoint);
    return [String.fromCodePoint(codepoint)];
  },
  svgicons2svgfont: {
    fontHeight: 1000,
    normalize: true,
    centerHorizontally: true,
  },
});

const map = Object.fromEntries(
  [...assigned]
    .sort((a, b) => a[1] - b[1])
    .map(([name, codepoint]) => [name, codepoint.toString(16).toUpperCase()])
);
writeFileSync(MAP_PATH, `${JSON.stringify(map, null, 2)}\n`, "utf8");
console.log("codepoints:", map);
