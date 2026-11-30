import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import QRCode from "qrcode";

const logoPaths = {
  sintonia: "logo-sintonia-360-escrita.png",
  especial: "logo-especial-10-anos-lipe.svg",
  ghve: "logo-ghve-branca.svg",
  rl: "logo-rl-producoes.svg",
} as const;

type BrandKey = keyof typeof logoPaths;

async function readLogo(key: BrandKey): Promise<Buffer> {
  return readFile(path.join(process.cwd(), "public", "assets", "logos", logoPaths[key]));
}

async function pngLogo(key: BrandKey, width: number): Promise<Buffer> {
  return sharp(await readLogo(key)).trim().resize({ width, withoutEnlargement: true }).png().toBuffer();
}

export async function emailBrandAttachments() {
  const specs: Array<[BrandKey, number]> = [
    ["sintonia", 230], ["especial", 320], ["ghve", 150], ["rl", 150],
  ];
  return Promise.all(specs.map(async ([key, width]) => ({
    filename: `${key}.png`,
    content: await pngLogo(key, width),
    contentType: "image/png",
    contentId: `brand-${key}`,
  })));
}

export async function brandedTicketQrBuffer(payload: string, size = 600): Promise<Buffer> {
  const qr = await QRCode.toBuffer(payload, {
    width: size,
    margin: 3,
    errorCorrectionLevel: "H",
    color: { dark: "#07090d", light: "#ffffff" },
  });
  const diameter = Math.round(size * 0.19);
  const outer = diameter + Math.round(size * 0.024);
  const center = Math.round((size - outer) / 2);
  const medallion = Buffer.from(`<svg width="${outer}" height="${outer}" xmlns="http://www.w3.org/2000/svg"><circle cx="${outer / 2}" cy="${outer / 2}" r="${outer / 2}" fill="#ffffff"/><circle cx="${outer / 2}" cy="${outer / 2}" r="${diameter / 2}" fill="#0b1930"/></svg>`);
  const logo = await sharp(await readLogo("especial"))
    .trim()
    .resize({ width: Math.round(diameter * 0.82), height: Math.round(diameter * 0.82), fit: "inside" })
    .png().toBuffer();
  const meta = await sharp(logo).metadata();
  return sharp(qr).composite([
    { input: medallion, left: center, top: center },
    { input: logo, left: Math.round((size - (meta.width || 0)) / 2), top: Math.round((size - (meta.height || 0)) / 2) },
  ]).png().toBuffer();
}
