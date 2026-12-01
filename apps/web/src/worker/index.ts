import { authorizeRequest, type BasicAuthEnv } from "./auth";
import { handleCabinetDirectoryRequest } from "./cabinet-directory";
import { CabinetRoom } from "./cabinet-room";
import { getPlayerConnectionIdentity, handlePlatformRequest } from "./platform";
import { handleRankingRequest } from "./ranking";
import { getSharedResult, handleSharedResultsRequest } from "./shared-results";
import { renderLiveImage, renderResultImage } from "./result-image";
import { handleSharingEvent } from "./sharing-events";
import { rewriteBrandPage, rewriteLivePage } from "./live-metadata";
import { getGameDefinition } from "../domain/game";
import { isGameModeAvailable, GAME_MODE_UNAVAILABLE } from "../domain/play-mode-policy";
import { handleDataLifecycleRequest, runRetention } from "./data-lifecycle";
import { isDeveloperAuthAvailable } from "./google-auth";
import { boundRequestBody, clientAddressKey, limitRequest, WEBHOOK_BODY_LIMIT } from "./request-protection";
import { recordUsage } from "./usage-monitor";
import { AbuseGuard } from "./abuse-guard";
import { distributedBudget, distributedError } from "./distributed-protection";
import { hashIdentifier } from "./identity-hash";
import { recoveryResponse, type RecoveryBinding } from "./recovery-control";
import { secureResponse } from "./response-security";
import { WorkerEntrypoint } from "cloudflare:workers";
import { activateSessionSweeps } from "./session-maintenance";
import { handleOperatorRequest } from "./operator-dashboard";
import { handleFeedback } from "./feedback";
import { publicGuideResponse } from "./public-guides";
import { routePublicShell } from "./public-shell";
import { settleStartAttempts, recordStartSloCoverage } from "./start-slo";

export { CabinetRoom, AbuseGuard };

interface WorkerEnv extends Env, BasicAuthEnv {
  PUBLIC_BETA_ENABLED?: string;
  LOCAL_MULTIPLAYER_ENABLED?: string;
  OPERATOR_ACCOUNT_IDS?: string;
  SECURITY_EVENTS?: AnalyticsEngineDataset;
  RECOVERY_CONTROL?: RecoveryBinding;
  ASSETS: Fetcher;
  DB: D1Database;
  CABINET_ROOMS: DurableObjectNamespace<CabinetRoom>;
}

const CABINET_SOCKET_PATH = /^\/api\/cabinets\/([a-zA-Z0-9-]+)\/ws$/;

export class SessionMaintenance extends WorkerEntrypoint<WorkerEnv> {
  async activate(cursor = "") {
    if (this.env.APP_ENV !== "staging") return { visited: 0, next: null, error: "staging_maintenance_only" };
    return activateSessionSweeps(this.env.DB, this.env.CABINET_ROOMS, cursor);
  }
}

const handler = {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const gatewayEnvironment = request.headers.get("X-Pulbase-Gateway-Environment");
    if (gatewayEnvironment && gatewayEnvironment !== env.APP_ENV) {
      return Response.json({ error: "backend_environment_mismatch" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    if (env.RECOVERY_CONTROL) {
      try {
        if (!await env.RECOVERY_CONTROL.getByName("global").isOpen()) return recoveryResponse(request);
      } catch { return recoveryResponse(request); }
    }
    const requiresOrigin = url.pathname.startsWith("/api/")
      && (request.headers.get("Upgrade")?.toLowerCase() === "websocket" || !["GET", "HEAD", "OPTIONS"].includes(request.method))
      && url.pathname !== "/api/platform/stripe/webhook";
    const origin = request.headers.get("Origin");
    if (requiresOrigin && (origin ? origin !== url.origin : env.APP_ENV !== "local")) {
      return Response.json({ error: "invalid_origin" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    const protection = await limitRequest(request, env);
    if (protection) return protection;
    if (url.pathname.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      const bounded = await boundRequestBody(request, url.pathname === "/api/platform/stripe/webhook" ? WEBHOOK_BODY_LIMIT : undefined);
      if (bounded instanceof Response) return bounded;
      request = bounded;
    }
    const distributed = await distributedBudget(request, env);
    if (distributed) return distributed;
    const requireBasicForAll = env.APP_ENV === "production";
    const publicBeta = requireBasicForAll && env.PUBLIC_BETA_ENABLED === "true"
      && gatewayEnvironment === "production" && url.origin === "https://pulbase.com"
      && !/^\/(?:operator|api\/operator|api\/platform\/dev)(?:\/|$)/.test(url.pathname);
    if (requireBasicForAll && !publicBeta) {
      const error = await authorizeRequest(request, env);
      if (error) return error;
    }
    const liveImage = /^\/share\/live\/([^/]+)\/image\.png$/.exec(url.pathname);
    if (liveImage && request.method === "GET") {
      return getGameDefinition(liveImage[1]) ? renderLiveImage(liveImage[1]!) : Response.json({ error: "unknown_game" }, { status: 404 });
    }
    const resultImage = /^\/results\/([^/]+)\/image\.png$/.exec(url.pathname);
    if (resultImage && request.method === "GET") {
      const result = await getSharedResult(env.DB, resultImage[1]!);
      return result ? renderResultImage(result) : Response.json({ error: "result_not_found" }, { status: 404 });
    }
    if (request.method === "GET" && /^\/(?:api\/results|results)\/[^/]+$/.test(url.pathname)) {
      return (await handleSharedResultsRequest(request, env.DB, env))!;
    }
    if (url.pathname === "/api/platform/sharing/events") return handleSharingEvent(request, env.DB);
    if (url.pathname === "/api/platform/stripe/webhook") {
      const platformResponse = await handlePlatformRequest(request, env.DB, env);
      return platformResponse ?? Response.json({ error: "not_found" }, { status: 404 });
    }

    if (!requireBasicForAll) {
      const error = await authorizeRequest(request, env);
      if (error) return error;
    }
    const guideResponse = publicGuideResponse(request, publicBeta);
    if (guideResponse) return guideResponse;
    const feedbackResponse = await handleFeedback(request, env);
    if (feedbackResponse) return feedbackResponse;
    const operatorResponse = await handleOperatorRequest(request, env);
    if (operatorResponse) return operatorResponse;
    if (url.pathname === "/analytics.js" && request.method === "GET" && env.APP_ENV === "staging") {
      const asset = await env.ASSETS.fetch(request);
      if (!asset.ok) return asset;
      const headers = new Headers(asset.headers);
      headers.delete("content-length");
      headers.delete("etag");
      headers.set("Cache-Control", "no-store");
      return new Response("window.PULBASE_ANALYTICS_DISABLED = true;\n" + await asset.text(), { headers });
    }
    if (url.pathname === "/api/platform/dev/retention") {
      if (request.method !== "POST" || request.headers.get("Origin") !== url.origin || !isDeveloperAuthAvailable(url, env)) return Response.json({ error: "forbidden" }, { status: 403 });
      await runRetention(env.DB, env.CABINET_ROOMS, env.DELETION_AUDIT);
      return Response.json({ ok: true });
    }
    const lifecycleResponse = await handleDataLifecycleRequest(request, env.DB, env.CABINET_ROOMS, env.DELETION_AUDIT);
    if (lifecycleResponse) return lifecycleResponse;
    const sharedResultResponse = await handleSharedResultsRequest(request, env.DB, env);
    if (sharedResultResponse) return sharedResultResponse;

    const cabinetMatch = url.pathname.match(CABINET_SOCKET_PATH);
    if (cabinetMatch) {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      if (url.searchParams.has("mode") && !isGameModeAvailable(url.searchParams.get("mode"), env)) {
        return Response.json({ error: GAME_MODE_UNAVAILABLE }, { status: 403 });
      }
      const cabinetId = cabinetMatch[1]!;
      if (env.APP_ENV !== "local" && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(cabinetId)) return Response.json({ error: "invalid_cabinet_id" }, { status: 400 });
      if (!getGameDefinition(url.searchParams.get("gameId"))) return Response.json({ error: "unknown_game" }, { status: 404 });
      const headers = new Headers(request.headers);
      headers.delete("X-Pulbase-Admission");
      const ip = await clientAddressKey(request, env.APP_ENV);
      let admission: string | undefined;
      if (env.APP_ENV !== "local" || ip) {
        try {
          if (!env.ABUSE_GUARDS || !ip) return distributedError();
          const identity = await getPlayerConnectionIdentity(request, env.DB);
          const player = identity ? await hashIdentifier(`${env.APP_ENV}:player:${identity.playerId}`) : undefined;
          admission = crypto.randomUUID();
          const decision = await env.ABUSE_GUARDS.getByName("admission").admit(admission, cabinetId, ip, player);
          if (!decision.success) return distributedError(decision);
          headers.set("X-Pulbase-Admission", admission);
        } catch { return distributedError(); }
      }
      const roomId = env.CABINET_ROOMS.idFromName(cabinetId);
      try {
        const response = await env.CABINET_ROOMS.get(roomId).fetch(new Request(request, { headers }));
        if (response.status !== 101 && admission) await env.ABUSE_GUARDS.getByName("admission").release(admission, cabinetId);
        return response;
      } catch {
        if (admission) await env.ABUSE_GUARDS.getByName("admission").release(admission, cabinetId).catch(() => {});
        return distributedError();
      }
    }

    if (url.pathname === "/api/ranking") {
      return handleRankingRequest(request, env.DB);
    }

    const cabinetDirectoryResponse = await handleCabinetDirectoryRequest(request, env.DB);
    if (cabinetDirectoryResponse) return cabinetDirectoryResponse;

    const platformResponse = await handlePlatformRequest(request, env.DB, env, env.CABINET_ROOMS, env.APP_ENV === "staging" ? env.SECURITY_EVENTS : undefined);
    if (platformResponse) return platformResponse;

    if (url.pathname === "/api/health") {
      return Response.json({ ok: true, runtime: "cloudflare-workers" });
    }

    const assetRequest = request.method === "HEAD" ? new Request(request, { method: "GET" }) : request;
    const assets = await routePublicShell(await env.ASSETS.fetch(assetRequest), url, publicBeta);
    if (request.method === "HEAD") return new Response(null, { status: assets.status, headers: assets.headers });
    if (request.method === "GET" && /^\/cabinets\/[^/]+$/.test(url.pathname) && assets.headers.get("content-type")?.includes("text/html")) return rewriteLivePage(assets, url);
    return rewriteBrandPage(assets, url);
  },
  async scheduled(event: ScheduledController, env: WorkerEnv, ctx: Pick<ExecutionContext, "waitUntil">): Promise<void> {
    if (event.cron === "0,15,30,45 * * * *") {
      if (env.APP_ENV === "staging") ctx.waitUntil(recordStartSloCoverage(env.DB, event.scheduledTime));
      if (env.USAGE_MONITOR_ENABLED === "true" && env.USAGE_METRICS) {
        ctx.waitUntil(recordUsage(env.METRICS_ACCOUNT_ID, env.CLOUDFLARE_METRICS_TOKEN ?? "", env.USAGE_METRICS));
      }
      return;
    }
    if (event.cron === "0 * * * *") {
      if (env.RECOVERY_CONTROL) {
        try { if (!await env.RECOVERY_CONTROL.getByName("global").isOpen()) return; }
        catch { return; }
      }
      ctx.waitUntil((async () => {
        let sloFailed = false;
        if (env.APP_ENV === "staging") {
          try { await settleStartAttempts(env.DB); } catch { sloFailed = true; }
        }
        await runRetention(env.DB, env.CABINET_ROOMS, env.DELETION_AUDIT);
        if (sloFailed) throw Error("start_slo_maintenance_failed");
      })());
    }
  },
} satisfies ExportedHandler<WorkerEnv>;

export default {
  ...handler,
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return secureResponse(request, await handler.fetch(request, env));
  },
} satisfies ExportedHandler<WorkerEnv>;
