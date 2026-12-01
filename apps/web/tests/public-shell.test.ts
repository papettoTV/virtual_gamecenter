import { describe, expect, it } from "vitest";
import { routePublicShell } from "../src/worker/public-shell";

const shell = () => new Response('<html><div id="root" data-pulbase-shell="true"></div></html>', { headers: { "Content-Type": "text/html" } });
const route = (path: string, indexable = true) => routePublicShell(shell(), new URL(path, "https://pulbase.com"), indexable);

describe("public SPA routing", () => {
  it("indexes only the public home and preserves play query without redirect", async () => {
    expect((await route("/")).headers.get("X-Robots-Tag")).toBeNull();
    for (const path of ["/?game=buzz-barrier", "/?game=", "/cabinets/abc?game=buzz-barrier&watch=1", "/labs/dot-wave"]) {
      const response = await route(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("Location")).toBeNull();
      expect(response.headers.get("X-Robots-Tag")).toBe("noindex, follow");
    }
    expect((await route("/", false)).headers.get("X-Robots-Tag")).toContain("noindex");
  });
  it("returns 404 for unknown paths, including missing asset paths", async () => {
    for (const path of ["/seo-review-missing", "/missing.js", "/operator/missing", "/cabinets/a/b"]) {
      const response = await route(path);
      expect(response.status).toBe(404);
      expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
      expect(await response.text()).not.toContain('id="root"');
    }
  });
  it("preserves real static files, redirects and errors", async () => {
    for (const response of [new Response("legal page", { headers: { "Content-Type": "text/html" } }), new Response("js"), new Response(null, { status: 308, headers: { Location: "/legal/terms.html" } }), new Response("unavailable", { status: 503 })]) {
      expect(await routePublicShell(response, new URL("https://pulbase.com/legal/terms.html"), true)).toBe(response);
    }
  });
});
