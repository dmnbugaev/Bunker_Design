// Генератор снежинок для сезонного снегопада (public/images/snowfall/).
//
// Источники — design-kit/referens/snow/*.webp: белые снежинки, снятые на
// белом фоне без альфа-канала (у i-6 «прозрачность» нарисована шахматкой).
// Извлечение прозрачности: снежинка светлее фона нет, поэтому альфа строится
// по инвертированной яркости (фон 255 → прозрачно, ядро снежинки → плотно),
// цвет всех пикселей — чистый белый. Порог floor подбирается по каждому
// снимку: он же вырезает шахматку i-6 (её тёмные клетки ≈234). Итог —
// lossless WebP с альфой, обрезанный по содержимому, длинная сторона 256.
//
// Запуск: node design-kit/tools/generate-snowfall.mjs [--preview]
//   --preview — дополнительно лист проверки на тёмном фоне (#1b1b1b) в /tmp.
// (sharp уже в devDependencies; вне деплоя — папка исключена .vercelignore).
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const srcDir = join(root, "design-kit", "referens", "snow");
const outDir = join(root, "public", "images", "snowfall");

// [исходник, слаг, floor, anchor]. floor — порог яркости: пиксели светлее
// прозрачны (фон и шахматка), anchor — яркость, ниже которой снежинка
// считается плотной (альфа = 1); между ними — линейный градиент мягкости.
const FLAKES = [
  ["i-4.webp", "snow-1", 240, 170],
  ["i-5.webp", "snow-2", 240, 208],
  ["i-6.webp", "snow-3", 230, 176], // шахматка: тёмные клетки ≈234
  ["i-7.webp", "snow-4", 246, 203],
  ["i-8.webp", "snow-5", 248, 230],
  ["i-9.webp", "snow-6", 246, 167],
];

const MAX_SIDE = 256; // частицы рисуются ≤90px, 256 хватит на retina-DPR 2+
const ALPHA_FLOOR = 4; // обрезка содержимого: альфа ниже — фон

async function cutout(srcPath, floor, anchor) {
  const { data, info } = await sharp(srcPath)
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const rgba = Buffer.alloc(width * height * 4);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let i = 0; i < width * height; i += 1) {
    const lum = data[i];
    // alpha = (floor - lum) / (floor - anchor): фон → 0, ядро → 1.
    const t = (floor - lum) / (floor - anchor);
    const alpha = t <= 0 ? 0 : t >= 1 ? 255 : Math.round(t * 255);
    rgba[i * 4] = 255;
    rgba[i * 4 + 1] = 255;
    rgba[i * 4 + 2] = 255;
    rgba[i * 4 + 3] = alpha;
    if (alpha > ALPHA_FLOOR) {
      const x = i % width;
      const y = (i / width) | 0;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) throw new Error(`пустая маска: ${srcPath}`);
  const pad = 2;
  const left = Math.max(0, minX - pad);
  const top = Math.max(0, minY - pad);
  const w = Math.min(width, maxX + pad + 1) - left;
  const h = Math.min(height, maxY + pad + 1) - top;
  return sharp(rgba, { raw: { width, height, channels: 4 } })
    .extract({ left, top, width: w, height: h })
    .resize(MAX_SIDE, MAX_SIDE, { fit: "inside" });
}

const preview = process.argv.includes("--preview");
await mkdir(outDir, { recursive: true });

for (const [srcName, slug, floor, anchor] of FLAKES) {
  const img = await cutout(join(srcDir, srcName), floor, anchor);
  const outPath = join(outDir, `${slug}.webp`);
  const info = await img
    .clone()
    .webp({ lossless: true, alphaQuality: 100, effort: 6 })
    .toFile(outPath);
  console.log(
    `${slug}.webp  ← ${srcName}  ${info.width}×${info.height}  ${(info.size / 1024).toFixed(1)} КБ`,
  );

  if (preview) {
    // Лист проверки: снежинка на фоне сайта (#1b1b1b), фрагмент в масштабе
    // 2× и пережатые тени — видно и остатки шахматки, и ореолы фона.
    const flat = await img
      .clone()
      .flatten({ background: "#1b1b1b" })
      .png()
      .toBuffer();
    const meta = await sharp(flat).metadata();
    const crop = await sharp(flat)
      .extract({
        left: Math.floor(meta.width / 4),
        top: Math.floor(meta.height / 4),
        width: Math.floor(meta.width / 2),
        height: Math.floor(meta.height / 2),
      })
      .resize(meta.width, meta.height, { fit: "inside" })
      .png()
      .toBuffer();
    const bright = await sharp(flat)
      .linear(1.6, 0) // пережатые тени: просмотреть едва заметный мусор
      .png()
      .toBuffer();
    await sharp({
      create: {
        width: meta.width * 3,
        height: meta.height,
        channels: 3,
        background: "#1b1b1b",
      },
    })
      .composite([
        { input: flat, left: 0, top: 0 },
        { input: crop, left: meta.width, top: 0 },
        { input: bright, left: meta.width * 2, top: 0 },
      ])
      .png()
      .toFile(`/tmp/snowfall-check-${slug}.png`);
  }
}
console.log("Готово:", outDir);
