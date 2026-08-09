import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const manifest = {
  name: "OpenScoreTurn｜本地自动翻谱",
  short_name: "OpenScoreTurn",
  description: "导入 PDF，教一次翻页路径，之后由设备本地聆听并自动跟谱。",
  start_url: "/OpenScoreTurn/",
  scope: "/OpenScoreTurn/",
  display: "standalone",
  background_color: "#111830",
  theme_color: "#111830",
  orientation: "any",
  icons: [
    { src: "icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
};

await writeFile(
  resolve("pages-dist", "manifest.webmanifest"),
  `${JSON.stringify(manifest, null, 2)}\n`,
  "utf8",
);

console.log("Finalized GitHub Pages PWA assets.");
