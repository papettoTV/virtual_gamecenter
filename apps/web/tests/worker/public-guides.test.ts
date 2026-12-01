import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";
import { publicGuideResponse } from "../../src/worker/public-guides";

const paths = ["/about", "/guide", "/games/buzz-barrier", "/games/dot-wave", "/games/deep-sea-salvage"];

it.each(paths)("serves %s as readable initial HTML without starting the app", async path => {
  const response = await exports.default.fetch(`http://localhost${path}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("X-Robots-Tag")).toContain("noindex");
  const html = await response.text();
  expect(html).toContain('<html lang="ja">');
  expect(html.match(/<h1>/g)).toHaveLength(1);
  expect(html).toContain('<meta name="description"');
  expect(html).toContain(`rel="canonical" href="https://pulbase.com${path}"`);
  expect(html.match(/<script[^>]*>/g)).toEqual(['<script type="application/ld+json">']);
  expect(html).toContain('href="/"');
  if (path.startsWith("/games/")) {
    expect(html).toContain(`href="/?game=${path.split("/").at(-1)}"`);
    expect(html).toContain("観戦の見どころ");
  }
});

it("puts play and watch before the game artwork and only recommends other games", async () => {
  const html = await (await exports.default.fetch("http://localhost/games/buzz-barrier")).text();
  const artwork = html.indexOf('class="guide-hero-art"');
  const play = html.indexOf('href="/?game=buzz-barrier"');
  const watch = html.indexOf('href="/#showcase-buzz-barrier"');
  expect(play).toBeGreaterThan(-1);
  expect(watch).toBeGreaterThan(play);
  expect(artwork).toBeGreaterThan(watch);
  expect(html).not.toContain('href="/games/buzz-barrier"');
});

it("offers working jump links for the four getting-started topics", async () => {
  const html = await (await exports.default.fetch("http://localhost/guide")).text();
  for (const topic of ["play", "watch", "credits", "devices"]) {
    expect(html).toContain(`href="#${topic}"`);
    expect(html).toContain(`<section id="${topic}">`);
  }
});

it("lists only public canonical pages in production and hides the sitemap elsewhere", async () => {
  const sitemap = new Request("https://pulbase.com/sitemap.xml");
  const publicResponse = publicGuideResponse(sitemap, true)!;
  expect(publicResponse.headers.has("X-Robots-Tag")).toBe(false);
  const xml = await publicResponse.text();
  expect(xml.match(/<loc>/g)).toHaveLength(6);
  for (const path of paths) expect(xml).toContain(`<loc>https://pulbase.com${path}</loc>`);
  expect(publicGuideResponse(sitemap, false)?.status).toBe(404);
  expect(await publicGuideResponse(new Request("http://localhost/robots.txt"), false)!.text()).toContain("Disallow: /");
  expect(await publicGuideResponse(new Request("https://pulbase.com/robots.txt"), true)!.text()).toContain("Sitemap: https://pulbase.com/sitemap.xml");
});

it("redirects trailing slashes, returns a real 404 for unknown games and supports HEAD", async () => {
  const trailing = publicGuideResponse(new Request("http://localhost/guide/"), false)!;
  expect(trailing.status).toBe(308);
  expect(trailing.headers.get("Location")).toBe("/guide");
  expect(publicGuideResponse(new Request("http://localhost/games/unknown"), false)?.status).toBe(404);
  const head = publicGuideResponse(new Request("http://localhost/guide", { method: "HEAD" }), false)!;
  expect(head.status).toBe(200);
  expect(await head.text()).toBe("");
});

it.each(paths)("keeps %s useful without JavaScript and links directly to legal pages", async path => {
  const html = await publicGuideResponse(new Request(`https://pulbase.com${path}`), true)!.text();
  expect(html).toContain('href="/legal/terms"');
  expect(html).toContain('href="/legal/privacy"');
  expect(html).not.toContain('FAQPage');
  expect(html).not.toContain('/legal/terms.html');
  if (path.startsWith('/games/')) {
    expect(html).toContain('最初に目指すこと');
    expect(html).toContain('よくある失敗と対策');
    expect(html).toContain('<figcaption>参考プレイ画面：');
    expect(html).toMatch(/<small>v[^<]+<\/small>/);
    expect(html).toContain(`href="/#showcase-${path.split('/').at(-1)}"`);
  } else {
    for (const text of ['ゲスト', '無料', 'ソロプレイ', '試験対応', '公開']) expect(html).toContain(text);
  }
});
