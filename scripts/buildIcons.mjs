// Builds the icon font from the drawings in `media/svg`: `npm run icons`. The map beside the font says
// which character each icon is, and `contributes.icons` in package.json follows it.
//
// An icon keeps its character for good and a new one gets the next free one, so no change moves another
// icon. The map is written last, so a build that fails leaves the old one.
import { createReadStream, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import svg2ttf from "svg2ttf";
import { SVGIcons2SVGFontStream } from "svgicons2svgfont";
import ttf2woff from "ttf2woff";

const MEDIA = join(dirname(fileURLToPath(import.meta.url)), "..", "media");
const FONT = join(MEDIA, "fonts", "wat321-icons.woff");
const MAP = join(MEDIA, "fonts", "wat321-icons.codepoints.json");
/** The first character of the font's own block. */
const FIRST = 0xe001;

const known = existsSync(MAP) ? JSON.parse(readFileSync(MAP, "utf8")) : {};
let last = Math.max(FIRST - 1, ...Object.values(known).map((hex) => parseInt(hex, 16)));
const icons = readdirSync(join(MEDIA, "svg"))
  .filter((file) => file.endsWith(".svg"))
  .map((file) => {
    const name = basename(file, ".svg");
    return { name, path: join(MEDIA, "svg", file), codepoint: known[name] ? parseInt(known[name], 16) : ++last };
  })
  .sort((a, b) => a.codepoint - b.codepoint);

const font = new SVGIcons2SVGFontStream({ fontName: "wat321-icons", fontHeight: 1000, normalize: true, centerHorizontally: true, log() {} });
for (const { name, path, codepoint } of icons) {
  font.write(Object.assign(createReadStream(path), { metadata: { name, unicode: [String.fromCodePoint(codepoint)] } }));
}
font.end();
// A fixed date, so the same drawings always give the same file.
const ttf = svg2ttf(await text(font), { ts: 0 });
writeFileSync(FONT, ttf2woff(ttf.buffer));
writeFileSync(MAP, `${JSON.stringify(Object.fromEntries(icons.map(({ name, codepoint }) => [name, codepoint.toString(16).toUpperCase()])), null, 2)}\n`);
console.log(`${icons.length} icons in ${FONT}`);
