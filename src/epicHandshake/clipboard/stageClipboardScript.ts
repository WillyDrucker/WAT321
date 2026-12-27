import { nextImagePath, saveClipboardImage } from "./clipboardImage";

/**
 * The script that Claude runs to put an image from the clipboard into a prompt for Codex:
 * `node ~/.wat321/epic-handshake/bin/stage-clipboard.mjs [out.png]`. It prints where the image is.
 */
async function main(): Promise<void> {
  const out = process.argv[2] || nextImagePath();
  const problem = await saveClipboardImage(out);
  if (problem === null) {
    process.stdout.write(`${out}\n`);
  } else {
    process.stderr.write(`stage-clipboard: ${problem}\n`);
    process.exitCode = 1;
  }
}

void main();
