import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const outputRoot = new URL("../pages-dist/", import.meta.url);

test("GitHub Pages output uses the repository subpath", async () => {
  const html = await readFile(new URL("index.html", outputRoot), "utf8");
  assert.match(html, /<title>OpenScoreTurn/);
  assert.match(html, /href="\/OpenScoreTurn\/manifest\.webmanifest"/);
  assert.match(html, /src="\/OpenScoreTurn\/assets\/index-[^"]+\.js"/);
  assert.match(html, /href="\/OpenScoreTurn\/assets\/index-[^"]+\.css"/);
  assert.match(html, /https:\/\/ulyculu123\.github\.io\/OpenScoreTurn\/og\.png/);
});

test("PWA manifest and offline assets are publishable", async () => {
  const [manifestText, worker] = await Promise.all([
    readFile(new URL("manifest.webmanifest", outputRoot), "utf8"),
    readFile(new URL("sw.js", outputRoot), "utf8"),
    access(new URL("pdf.worker.min.mjs", outputRoot)),
    access(new URL("icon-192.png", outputRoot)),
    access(new URL("icon-512.png", outputRoot)),
  ]);
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.start_url, "/OpenScoreTurn/");
  assert.equal(manifest.scope, "/OpenScoreTurn/");
  assert.equal(manifest.display, "standalone");
  assert.match(worker, /self\.registration\.scope/);
  assert.match(worker, /pdf\.worker\.min\.mjs/);
});
