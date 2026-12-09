import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import type { Plugin } from "vite";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const palette = path("../../../packages/ui/src/brand.css");
const artwork = path("./dakia-mark.png");
const publicFile = (name: string) => path("../public/" + name);

async function save(name: string, data: Buffer) {
  const previous = await readFile(publicFile(name)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!previous?.equals(data)) await writeFile(publicFile(name), data);
}

// An ICO directory followed by one PNG for each browser-requested size.
function favicon(images: Buffer[]) {
  const directory = Buffer.alloc(6 + images.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(images.length, 4);
  let offset = directory.length;
  for (const [i, size] of [16, 32, 48].entries()) {
    const entry = 6 + i * 16;
    directory[entry] = directory[entry + 1] = size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(images[i].length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += images[i].length;
  }
  return Buffer.concat([directory, ...images]);
}

export function dakiaBrand(): Plugin {
  let color: string;
  async function generate() {
    const css = await readFile(palette, "utf8");
    const match = css.match(/^\s*--dakia-brand:\s*(#[\da-f]{6});/im);
    if (!match) throw new Error("Expected a six-digit --dakia-brand in brand.css");
    color = match[1];
    const rgb = [...Buffer.from(color.slice(1), "hex")];
    const master = await sharp(artwork).toColourspace("srgb")
      .linear([...rgb.map(channel => 1 - channel / 255), 1], [...rgb, 0]).png().toBuffer();
    const resize = (size: number) => sharp(master).resize(size).png().toBuffer();
    for (const [name, size] of [["dakia-icon-192.png", 192], ["apple-touch-icon.png", 180], ["favicon-32.png", 32]] as const) {
      await save(name, await resize(size));
    }
    await save("dakia-icon-512.png", master);
    await save("favicon.ico", favicon(await Promise.all([16, 32, 48].map(resize))));
    const maskable = await sharp({ create: { width: 512, height: 512, channels: 3, background: "white" } })
      .composite([{ input: await resize(280), gravity: "centre" }]).png().toBuffer();
    await save("dakia-maskable-512.png", maskable);
    const manifest = await readFile(publicFile("manifest.webmanifest"), "utf8");
    await save("manifest.webmanifest", Buffer.from(manifest.replace(/("theme_color":\s*)"[^"]*"/, '$1"' + color + '"')));
  }

  return {
    name: "dakia-brand",
    async buildStart() {
      this.addWatchFile(palette);
      this.addWatchFile(artwork);
      await generate();
    },
    async handleHotUpdate({ file, server }) {
      if (file !== palette && file !== artwork) return;
      await generate();
      server.ws.send({ type: "full-reload" });
      return [];
    },
    transformIndexHtml(html) { return html.replace("__DAKIA_BRAND__", color); },
  };
}
