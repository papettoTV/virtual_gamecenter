/** Distinguish the SPA fallback from real static HTML and asset redirects. */
export async function routePublicShell(asset: Response, url: URL, indexable: boolean): Promise<Response> {
  if (asset.status !== 200 || !asset.headers.get("content-type")?.includes("text/html")) return asset;
  if (!(await asset.clone().text()).includes('data-pulbase-shell="true"')) return asset;
  const home = url.pathname === "/";
  const temporary = /^\/cabinets\/[^/]+$/.test(url.pathname)
    || ["/labs/dot-wave", "/labs/mochi-duel", "/labs/buzz-barrier-three"].includes(url.pathname);
  if (!home && !temporary) {
    return new Response('<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ページが見つかりません | PULBASE</title><h1>ページが見つかりません</h1><a href="/">ゲーム一覧へ</a></html>', {
      status: 404,
      headers: { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex", "Cache-Control": "no-store" },
    });
  }
  const headers = new Headers(asset.headers);
  if (!indexable || temporary || url.searchParams.has("game")) {
    headers.set("X-Robots-Tag", "noindex, follow");
    headers.set("Cache-Control", "no-store");
  }
  return new Response(asset.body, { status: asset.status, headers });
}
