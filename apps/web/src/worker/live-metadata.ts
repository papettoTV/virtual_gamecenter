import { socialImageMetadata } from "./social-image";
import { getGameDefinition } from "../domain/game";

function escape(value: string) {
  return value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}

export function rewriteLivePage(shell: Response, url: URL): Response {
  const game = getGameDefinition(url.searchParams.get("game"));
  if (!game) return shell;
  const canonical = new URL(url.pathname, url.origin);
  canonical.searchParams.set("game", game.id); canonical.searchParams.set("watch", "1");
  const title = `${game.title}の観戦 | PULBASE`;
  const description = "この筐体のプレイを観戦できます。開始前・終了後は筐体の状況をご案内します。";
  const metadata = `<link rel="canonical" href="${escape(canonical.href)}"><title>${escape(title)}</title><meta name="description" content="${escape(description)}"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:type" content="website"><meta property="og:url" content="${escape(canonical.href)}">${socialImageMetadata(game.id, url.origin)}<meta name="twitter:card" content="summary_large_image">`;
  const headers = new Headers(shell.headers);
  for (const key of ["content-length", "etag", "last-modified", "content-encoding"]) headers.delete(key);
  headers.set("Cache-Control", "no-store");
  return new HTMLRewriter()
    .on('title, meta[name="description"], meta[property^="og:"], meta[name^="twitter:"], link[rel="canonical"]', { element(element) { element.remove(); } })
    .on("#home-initial", { element(element) { element.remove(); } })
    .on("head", { element(element) { element.append(metadata, { html: true }); } })
    .transform(new Response(shell.body, { status: shell.status, headers }));
}

/** Resolve the shared brand card against the actual staging or production host. */
export function rewriteBrandPage(shell: Response, url: URL): Response {
  if (!shell.headers.get("content-type")?.includes("text/html")) return shell;
  const image = new URL("/brand/social-card.png", url.origin).href;
  const headers = new Headers(shell.headers);
  for (const key of ["content-length", "etag", "last-modified", "content-encoding"]) headers.delete(key);
  return new HTMLRewriter()
    .on('meta[property="og:image"], meta[name="twitter:image"]', {
      element(element) { element.setAttribute("content", image); },
    })
    .transform(new Response(shell.body, { status: shell.status, headers }));
}
