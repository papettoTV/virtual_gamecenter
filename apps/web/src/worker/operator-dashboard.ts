import { GAME_CATALOG } from "../domain/game";
import { listRankingEntries, MAX_RANKING_LIMIT } from "./ranking";
import { hashIdentifier } from "./identity-hash";
import { collectStartSloReport } from "./start-slo";
import { operationReportQuery, summarizeOperations, monthlyOperationReportQuery, operationMonthWindow, summarizeMonthlyOperations } from "../shared/operation-report.mjs";

export interface OperatorEnv {
  APP_ENV?: string;
  OPERATOR_ACCOUNT_IDS?: string;
  CLOUDFLARE_METRICS_TOKEN?: string;
  DB: D1Database;
}

const dashboardPath = "/operator/operations";
const rankingsPath = "/operator/rankings";
const apiPath = "/api/operator/operations";
const headers = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

async function collectRows(token: string, query: string, fetcher: typeof fetch) {
  if (!token) throw Error("metrics_unavailable");
  const response = await fetcher("https://api.cloudflare.com/client/v4/analytics/sql", {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/plain" },
    body: query, redirect: "manual", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw Error("metrics_unavailable");
  const reader = response.body?.getReader();
  if (!reader) throw Error("metrics_unavailable");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 64 * 1024) { await reader.cancel(); throw Error("metrics_unavailable"); }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const payload = JSON.parse(new TextDecoder().decode(bytes));
  if (payload.success === false || payload.errors?.length) throw Error("metrics_unavailable");
  return payload.data;
}

export async function collectOperationReport(token: string, fetcher: typeof fetch = fetch) {
  const rows = await collectRows(token, operationReportQuery(), fetcher);
  return { checkedAt: new Date().toISOString(), environment: "staging", windowMinutes: 20,
    countsAreEstimates: true, families: summarizeOperations(rows) };
}

export async function collectMonthlyOperationReport(token: string, fetcher: typeof fetch = fetch, now = new Date()) {
  const rows = await collectRows(token, monthlyOperationReportQuery(now), fetcher);
  return { checkedAt: now.toISOString(), environment: "staging", window: operationMonthWindow(now),
    provisional: true, countsAreEstimates: true, measurementBoundary: "server_operation_only",
    families: summarizeMonthlyOperations(rows) };
}

export async function handleOperatorRequest(request: Request, env: OperatorEnv, fetcher: typeof fetch = fetch): Promise<Response | null> {
  const url = new URL(request.url);
  const rankings = url.pathname === rankingsPath;
  if (url.pathname !== dashboardPath && url.pathname !== apiPath && !rankings) return null;
  const api = url.pathname === apiPath;
  const error = (status: number, message: string) => api
    ? Response.json({ error: message }, { status, headers })
    : page(`<h1>運営者専用</h1><p role="alert">${message}</p><p><a href="/">サイトに戻る</a> · Googleログイン後、この画面を開き直してください。</p>`, status);
  if (env.APP_ENV !== "staging") return error(404, "この環境では利用できません。");
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { ...headers, Allow: "GET" } });
  const topLevelNavigation = !api && request.headers.get("Sec-Fetch-Mode") === "navigate"
    && request.headers.get("Sec-Fetch-Dest") === "document";
  if (url.search || (request.headers.get("Sec-Fetch-Site") === "cross-site" && !topLevelNavigation)) return error(403, "アクセスできません。");
  const allowed = (env.OPERATOR_ACCOUNT_IDS ?? "").split(",").map(value => value.trim()).filter(Boolean);
  if (!allowed.length) return error(503, "運営者権限が設定されていません。");
  try {
    const token = /(?:^|;\s*)vgc_session=([^;]+)/.exec(request.headers.get("Cookie") ?? "")?.[1];
    if (!token || token.length > 128) return error(401, "Googleログインが必要です。");
    const session = await env.DB.prepare(`SELECT p.account_id,
      EXISTS (SELECT 1 FROM account_identities i WHERE i.account_id = p.account_id AND i.provider = 'google') AS google
      FROM player_sessions s JOIN players p ON p.id = s.player_id
      WHERE s.token_hash = ? AND datetime(s.expires_at) > CURRENT_TIMESTAMP AND p.deletion_requested_at IS NULL`)
      .bind(await hashIdentifier(token)).first<{ account_id: string | null; google: number }>();
    if (!session) return error(401, "Googleログインが必要です。");
    if (!session.google || !session.account_id || !allowed.includes(session.account_id)) return error(403, "運営者権限がありません。");
    if (rankings) return await rankingPage(env.DB);
    const report = await collectOperationReport(env.CLOUDFLARE_METRICS_TOKEN ?? "", fetcher);
    const monthly = await collectMonthlyOperationReport(env.CLOUDFLARE_METRICS_TOKEN ?? "", fetcher);
    const startSlo = await collectStartSloReport(env.DB);
    if (api) return Response.json({ ...report, monthly, startSlo }, { headers });
    const assessments: Record<string, string> = { not_instrumented: "計測開始待ち", insufficient_coverage: "計測期間不足", collecting: "集計中（月/確定待ち）",
      unresolved: "未確定データあり", coverage_gap: "計測の欠測あり", no_data: "判定対象なし", passed: "達成", failed: "未達" };
    const sloRows = startSlo.periods.map(value => `<tr><th scope="row">${value.month}</th><td>${value.requested}</td><td>${value.allowed}</td>
      <td>${value.succeeded}</td><td>${value.missing_response}</td><td>${value.rejected}</td><td>${value.pending}</td>
      <td>${value.successRate === null ? "—" : (value.successRate * 100).toFixed(2) + "%"}</td><td>${value.checkpoints}/${value.expectedCheckpoints}</td>
      <td>${assessments[value.assessment]}</td></tr>`).join("");
    const labels: Record<string, string> = { start: "ゲーム開始", login: "Googleログイン", credit: "無料クレジット付与" };
    const rows = Object.entries(report.families).map(([key, value]) => `<tr><th scope="row">${labels[key]}</th>
      <td>${value.eligible}</td><td>${value.succeeded}</td><td>${value.failed}</td>
      <td class="${value.warning ? "warning" : ""}">${value.failureRate === null ? "—（対象なし）" : (value.failureRate * 100).toFixed(1) + "%"}</td>
      <td>${value.rejected}</td><td>${value.cancelled}</td>
      <td>${value.warning ? "要確認" : value.failureRate === null ? "判定対象なし" : "通知条件なし"}</td></tr>`).join("");
    const monthlyRows = Object.entries(monthly.families).map(([key, value]) => `<tr><th scope="row">${labels[key]}</th>
      <td>${value.eligible}</td><td>${value.succeeded}</td><td>${value.failed}</td>
      <td>${value.successRate === null ? "—（対象なし）" : (value.successRate * 100).toFixed(2) + "%"}</td>
      <td>${value.target === null ? "未設定" : (value.target * 100).toFixed(0) + "%"}</td>
      <td>${value.targetGap === null ? "—" : (value.targetGap >= 0 ? "+" : "") + (value.targetGap * 100).toFixed(2) + "pt"}</td>
      <td class="${value.assessment === "below_reference" ? "warning" : ""}">${value.assessment === "no_eligible_data" ? "判定対象なし" : value.assessment === "target_not_set" ? "目標未設定" : value.assessment === "below_reference" ? "目標水準未満（参考）" : "目標水準以上（参考）"}</td></tr>`).join("");
    return page(`<header><div><p class="eyebrow">PULBASE / 運営者専用 / 検証環境</p><h1>処理結果モニター</h1></div><a class="button" href="${dashboardPath}">集計を更新</a></header>
      <nav><a href="${rankingsPath}">ゲームランキング</a></nav>
      <p>直近<strong>20分</strong>の推計件数・技術失敗率</p>
      <p>取得時刻：<time datetime="${report.checkedAt}">${report.checkedAt}</time>（UTC）</p>
      <div class="table"><table><caption>操作別の処理結果</caption><thead><tr><th scope="col">操作</th><th scope="col">判定対象</th><th scope="col">成功</th><th scope="col">技術失敗</th><th scope="col">失敗率</th><th scope="col">拒否</th><th scope="col">キャンセル</th><th scope="col">通知判定</th></tr></thead><tbody>${rows}</tbody></table></div>
      <section><h2>ゲーム開始SLO（受理済み要求）</h2>
      <p>目標98%。クレジット確定要求の永続受理から、開始許可をクライアントが受信し確認を返すまでを測定します。ソロは5秒、対戦は30秒以内に両者の確認が必要です。</p>
      <p>計測開始：${startSlo.coverageStartedAt ?? "未開始"}。日本時間の暦月・D1の実件数です。欠落は失敗、重複は1件、期限後の確認では成功に戻しません。</p>
      <p>月未終了・開始前を含む月・15分チェックの欠測・未確定・対象なしは達成扱いにしません。未受理の通信/DB障害、無課金継続、実際の描画開始はこのSLIの対象外で、別途監視が必要です。</p></section>
      <div class="table"><table><caption>正式な月間開始SLO（目標98%）</caption><thead><tr><th>月（JST）</th><th>受理</th><th>許可</th><th>受信確認</th><th>応答欠落</th><th>対象外</th><th>待機中</th><th>成功率</th><th>15分記録</th><th>正式判定</th></tr></thead><tbody>${sloRows}</tbody></table></div>
      <section><h2>今月のサーバー処理（参考）</h2><p>${monthly.window.month}（日本時間）。月初から取得時刻の5分前までの推計です。</p>
      <p>対象期間（UTC）：${monthly.window.from} 以上 〜 ${monthly.window.to} 未満</p>
      <p>成功率 = 成功 ÷（成功 + 技術失敗）。拒否・キャンセルを除外。開始の参考目標は98%、ログイン・無料付与の目標は未設定です。</p>
      <p>この参考表はサーバーの処理完了までを測り、月途中・計測開始前の空白・欠測・サンプリングがあります。月間SLOの達成判定ではありません。受信確認と正式判定は上の開始SLOを参照してください。隔離通知訓練を除外しますが、通常の検証用疎通は含みます。</p></section>
      <div class="table"><table><caption>今月の参考成功率・目標との差（pt = パーセントポイント）</caption><thead><tr><th scope="col">操作</th><th scope="col">判定対象</th><th scope="col">成功</th><th scope="col">技術失敗</th><th scope="col">成功率</th><th scope="col">参考目標</th><th scope="col">目標との差</th><th scope="col">参考評価</th></tr></thead><tbody>${monthlyRows}</tbody></table></div>
      <section><h2>参考集計の読み方</h2><p>失敗率 = 技術失敗 ÷（成功 + 技術失敗）。拒否・キャンセルは分母に含めません。</p>
      <p>技術失敗3件以上、かつ失敗率20%以上で「要確認」。対象なしは正常・復旧の証明ではありません。</p>
      <p>取り込みに数分の遅れやサンプリング・欠落があります。厳密な台帳件数、ユーザー数、月間SLOではありません。ゲーム開始はサーバー側の開始許可までを測ります。</p>
      <p>自動更新は行いません。「集計を更新」で再取得できます。本番の集計は対象外です。</p></section><a href="/operator/feedback">フィードバックを見る</a> · <a href="/">サイトに戻る</a>`);
  } catch {
    return error(503, rankings
      ? "ランキングを取得できませんでした。時間をおいて更新してください。"
      : "集計を取得できませんでした。時間をおいて更新してください。");
  }
}

async function rankingPage(db: D1Database): Promise<Response> {
  const scores = new Intl.NumberFormat("ja-JP");
  const sections = await Promise.all(GAME_CATALOG.map(async (game) => {
    const entries = await listRankingEntries(db, game.id, "score", MAX_RANKING_LIMIT);
    const title = escapeHtml(game.localizedTitle);
    const rows = entries.map((entry, index) => `<tr><th scope="row">${index + 1}</th>
      <td>${escapeHtml(entry.player_name)}</td><td>${scores.format(entry.score)}</td>
      <td>${(entry.play_time_ms / 1000).toFixed(3)}</td><td>${entry.cleared ? "クリア" : "未クリア"}</td>
      <td>${escapeHtml(entry.created_at)}</td></tr>`).join("");
    if (!rows) return `<section><h2>${title}</h2><p>ランキングの記録はまだありません。</p></section>`;
    return `<div class="table"><table><caption>${title}</caption><thead><tr>
      <th scope="col">順位</th><th scope="col">プレイヤー</th><th scope="col">スコア</th>
      <th scope="col">プレイ時間（秒）</th><th scope="col">結果</th><th scope="col">登録日時（UTC）</th>
      </tr></thead><tbody>${rows}</tbody></table></div>`;
  }));
  return page(`<header><div><p class="eyebrow">PULBASE / 運営者専用 / 検証環境</p><h1>ゲームランキング</h1></div>
    <a class="button" href="${rankingsPath}">ランキングを更新</a></header>
    <nav><a href="${dashboardPath}">処理結果モニター</a> · <a href="/operator/feedback">フィードバック</a></nav>
    <p>全バージョンを対象に、ゲームごとにスコア上位${MAX_RANKING_LIMIT}件を表示します。</p>
    ${sections.join("")}`, 200, "ゲームランキング");
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

function page(content: string, status = 200, title = "処理結果モニター"): Response {
  return new Response(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | PULBASE</title><style>
    :root{color-scheme:dark;font-family:system-ui,sans-serif;background:#080e1c;color:#edf4ff}body{max-width:1100px;margin:0 auto;padding:32px 20px;line-height:1.7}header{display:flex;align-items:center;justify-content:space-between;gap:20px}h1{font-size:clamp(24px,4vw,34px);margin:4px 0}.eyebrow{color:#6ae9ee;font-size:13px}a{color:#6ae9ee}.button{border:1px solid #57bccb;border-radius:8px;padding:10px 18px;text-decoration:none;white-space:nowrap}.table{overflow:auto;margin:26px 0;border:1px solid #30465e;border-radius:10px}table{border-collapse:collapse;width:100%;white-space:nowrap}caption{text-align:left;padding:14px;font-weight:bold;background:#142238}th,td{padding:15px 14px;text-align:right;border-bottom:1px solid #30465e}th:first-child{text-align:left}thead{background:#101d30}td.warning{color:#ffb398;font-weight:bold}section{padding:18px;background:#101a2a;border-radius:10px;margin-bottom:24px}h2{font-size:19px;margin:0}p{color:#b9c9df}@media(max-width:600px){body{padding:20px 12px}header{align-items:flex-start;flex-direction:column}th,td{padding:12px}}
    </style></head><body>${content}</body></html>`, { status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
}
