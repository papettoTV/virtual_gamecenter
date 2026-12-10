import { DurableObject } from "cloudflare:workers";
import {
  assignCabinetRole,
  createCabinetState,
  reduceCabinetState,
  type CabinetRole,
  type CabinetState,
  type DotWavePlayer,
} from "../domain/cabinet";
import {
  enqueueChallenge,
  getChallengePosition,
  MAX_CHALLENGE_QUEUE_SIZE,
  removeChallenge,
  type ChallengeQueueEntry,
} from "../domain/challenge-queue";
import { syncCabinetDirectory } from "./cabinet-directory";
import { releaseCreditReservationForCabinet, validatePlayReservation } from "./credit-reservations";
import type {
  ClientMessage,
  GameEvent,
  ServerMessage,
  VersusSeat,
  VersusTerminalReport,
} from "../shared/protocol";
import { getGameDefinition } from "../domain/game";
import { isGameModeAvailable, isSoloOrSpectatorCommand, GAME_MODE_UNAVAILABLE, GAME_MODE_UNAVAILABLE_MESSAGE } from "../domain/play-mode-policy";
import { getPlayerConnectionIdentity, getPlayerIdentityById } from "./platform";
import { CABINET_CONNECTION_LIMIT, CABINET_IP_CONNECTION_LIMIT, clientAddressKey, protectionError, WS_MESSAGE_LIMIT } from "./request-protection";
import { hashIdentifier } from "./identity-hash";
import { recordIdleRevocation } from "./revocation-metrics";
import { observeOperation, operationMetrics, type OperationOutcome } from "./operation-metrics";
import { acknowledgeStart, allowStartReceipt, type StartReceipt } from "./start-slo";

export const SESSION_SWEEP_INTERVAL_MS = 60_000;

interface ConnectionAttachment {
  startReceipt?: StartReceipt & { seat: 1 | 2 };
  admissionId?: string;
  clientId: string;
  role: CabinetRole;
  playerId?: string;
  sessionHash?: string;
  sessionCheckedAt?: number;
  revoked?: boolean;
  dotWaveCredit?: boolean;
  continuationCredit?: boolean;
  streamAuthorized?: boolean;
  clientAddressKey?: string;
  traffic?: { since: number; messages: number; bytes: number; controls: number };
  controlTraffic?: { since: number; count: number };
  dotWavePlayer?: DotWavePlayer;
}

interface PendingChallenge {
  challengerClientId: string;
  reservationId: string;
}

interface VersusMatch {
  id: string;
  hostClientId: string;
  challengerClientId: string;
  challengerReservationId: string;
  dotWavePayerClientId?: string;
  hostReady: boolean;
  challengerReady: boolean;
  hostReport: VersusTerminalReport | null;
  challengerReport: VersusTerminalReport | null;
  winner: VersusSeat | "draw" | null;
  resultReason: string;
  ashtrayEnabled?: boolean;
  rematchRequesterClientId: string | null;
  rematchReservationId: string | null;
}

interface StoredCabinetRoom {
  cabinetId: string;
  state: CabinetState;
  pendingChallenge: PendingChallenge | null;
  challengeQueue: ChallengeQueueEntry[];
  versusMatch: VersusMatch | null;
  resultPlayerIds?: [string | null, string | null];
  soloRun?: { playerId: string; disconnectedAt: number | null } | null;
}

export class CabinetRoom extends DurableObject<Env & { LOCAL_MULTIPLAYER_ENABLED?: string }> {
  private cabinetId = "";
  private state: CabinetState = createCabinetState("");
  private latestKeyframe: Extract<ServerMessage, { type: "viewerKeyframe" }> | null = null;
  private latestMotionFrame: Extract<ServerMessage, { type: "viewerMotionFrame" }> | null = null;
  private eventsSinceKeyframe: Array<Extract<ServerMessage, { type: "viewerEvents" }>> = [];
  private eventBufferBytes = 0;
  private pendingChallenge: PendingChallenge | null = null;
  private challengeQueue: ChallengeQueueEntry[] = [];
  private versusMatch: VersusMatch | null = null;
  private resultPlayerIds: [string | null, string | null] = [null, null];
  private soloRun: { playerId: string; disconnectedAt: number | null } | null = null;
  private readonly ready: Promise<void>;
  private recoverySuspended = false;

  constructor(ctx: DurableObjectState, env: Env & { LOCAL_MULTIPLAYER_ENABLED?: string }) {
    super(ctx, env);
    this.ready = this.ctx.blockConcurrencyWhile(async () => {
      this.recoverySuspended = await this.ctx.storage.get<boolean>("recoverySuspended") ?? false;
      const stored = await this.ctx.storage.get<StoredCabinetRoom>("cabinet");
      if (stored) {
        this.cabinetId = stored.cabinetId;
        this.state = stored.state;
        if (this.state.gameId === "graze-duel") this.state.gameId = "buzz-barrier";
        this.state.challengeQueueCount = stored.challengeQueue?.length ?? 0;
        this.pendingChallenge = stored.pendingChallenge ?? null;
        this.challengeQueue = stored.challengeQueue ?? [];
        this.versusMatch = stored.versusMatch ?? null;
        this.resultPlayerIds = stored.resultPlayerIds ?? [null, null];
        this.soloRun = stored.soloRun ?? null;
        const missingChallenge = this.state.status === "challengePending" && !this.pendingChallenge;
        const missingMatch = ["versusReady", "versusPlaying", "result"].includes(this.state.status) && !this.versusMatch;
        if (missingChallenge || missingMatch) {
          this.state = {
            ...this.state,
            status: this.state.playerCount > 0 ? "occupied" : "empty",
            readyCount: 0,
          };
        }
      }
    }).then(async () => {
      await this.scheduleNextAlarm();
      if (env.APP_ENV === "local") return;
      for (const socket of this.ctx.getWebSockets()) {
        const attachment = this.attachment(socket);
        if (attachment.admissionId || attachment.revoked || socket.readyState !== WebSocket.OPEN) continue;
        try {
          const id = crypto.randomUUID();
          const ip = attachment.clientAddressKey ?? await hashIdentifier(`${env.APP_ENV}:legacy:unknown`);
          const player = attachment.playerId ? await hashIdentifier(`${env.APP_ENV}:player:${attachment.playerId}`) : undefined;
          const decision = await env.ABUSE_GUARDS.getByName("admission").admit(id, this.cabinetId, ip, player);
          if (decision.success) socket.serializeAttachment({ ...this.attachment(socket), admissionId: id });
          else await this.closeLimitedSocket(socket, 1008, "全筐体の接続上限を超えました。");
        } catch { await this.closeLimitedSocket(socket, 1013, "接続制限の確認に失敗しました。"); }
      }
    });
  }

  async fetch(request: Request): Promise<Response> {
    await this.ready;
    if (this.recoverySuspended) return Response.json({ error: "service_maintenance" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const url = new URL(request.url);
    this.cabinetId = url.pathname.split("/").at(-2) ?? this.cabinetId;
    const requestedGame = getGameDefinition(url.searchParams.get("gameId"));
    if (!requestedGame) return Response.json({ error: "unknown_game" }, { status: 404 });
    const addressKey = await clientAddressKey(request, this.env.APP_ENV);
    const connections = this.ctx.getWebSockets().filter(socket => socket.readyState === WebSocket.OPEN);
    if (connections.length >= CABINET_CONNECTION_LIMIT || (addressKey && connections.filter(socket => this.attachment(socket).clientAddressKey === addressKey).length >= CABINET_IP_CONNECTION_LIMIT)) return protectionError("cabinet_connections_limited", 429);
    if (this.state.cabinetId && this.state.gameId !== requestedGame.id) {
      return Response.json({ error: "cabinet_game_mismatch" }, { status: 409 });
    }
    if (!this.state.cabinetId) {
      this.state = createCabinetState(this.cabinetId, requestedGame.id);
      await this.persistState();
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const identity = await getPlayerConnectionIdentity(request, this.env.DB);
    if (identity && this.ctx.getWebSockets().filter(socket => this.attachment(socket).sessionHash === identity.sessionHash && socket.readyState === WebSocket.OPEN).length >= 4) return protectionError("session_connections_limited", 429);
    if (identity) await this.env.DB.prepare("INSERT INTO player_cabinets (player_id, cabinet_id) VALUES (?, ?) ON CONFLICT(player_id, cabinet_id) DO UPDATE SET updated_at = CURRENT_TIMESTAMP").bind(identity.playerId, this.cabinetId).run();
    const accepting = this.ctx.getWebSockets().filter(socket => socket.readyState === WebSocket.OPEN);
    if (accepting.length >= CABINET_CONNECTION_LIMIT || (addressKey && accepting.filter(socket => this.attachment(socket).clientAddressKey === addressKey).length >= CABINET_IP_CONNECTION_LIMIT)) return protectionError("cabinet_connections_limited", 429);
    if (identity && accepting.filter(socket => this.attachment(socket).sessionHash === identity.sessionHash).length >= 4) return protectionError("session_connections_limited", 429);
    if (this.recoverySuspended) return Response.json({ error: "service_maintenance" }, { status: 503 });
    this.ctx.acceptWebSocket(server);
    const attachment: ConnectionAttachment = {
      admissionId: request.headers.get("X-Pulbase-Admission") ?? undefined,
      clientId: crypto.randomUUID(),
      role: "visitor",
      playerId: identity?.playerId,
      sessionHash: identity?.sessionHash,
      sessionCheckedAt: Date.now(),
      clientAddressKey: addressKey,
      ...(requestedGame.id === "dot-wave" ? { dotWavePlayer: { name: identity?.playerName ?? "ゲスト", wins: 0 } } : {}),
    };
    server.serializeAttachment(attachment);
    await this.scheduleNextAlarm();
    if (identity) {
      try {
        if (!await this.connectionSessionActive(attachment)) await this.disconnectRevokedSocket(server);
      } catch {
        await this.disconnectRevokedSocket(server);
      }
      if (this.attachment(server).revoked) return new Response(null, { status: 101, webSocket: client });
    }
    this.send(server, { type: "connected", clientId: attachment.clientId });
    this.send(server, { type: "cabinetState", state: this.state });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket: WebSocket, rawMessage: string | ArrayBuffer): Promise<void> {
    await this.ready;
    if (this.recoverySuspended) return;
    if (typeof rawMessage !== "string") {
      await this.closeLimitedSocket(socket, 1003, "テキストメッセージのみ利用できます。");
      return;
    }

    const attachmentBefore = this.attachment(socket);
    if (attachmentBefore.revoked) return;
    const messageLimit = attachmentBefore.role === "player" || this.getMatchSeat(attachmentBefore.clientId) ? WS_MESSAGE_LIMIT : 16 * 1024;
    const bytes = rawMessage.length > messageLimit ? messageLimit + 1 : new TextEncoder().encode(rawMessage).byteLength;
    const now = Date.now();
    const traffic = attachmentBefore.traffic && now - attachmentBefore.traffic.since < 1000 ? attachmentBefore.traffic : { since: now, messages: 0, bytes: 0, controls: 0 };
    traffic.messages += 1; traffic.bytes += bytes;
    socket.serializeAttachment({ ...attachmentBefore, traffic });
    if (bytes > messageLimit || traffic.messages > 120 || traffic.bytes > 1024 * 1024) {
      await this.closeLimitedSocket(socket, bytes > messageLimit ? 1009 : 1008, "メッセージのサイズまたは頻度が上限を超えました。");
      return;
    }

    let message: ClientMessage;
    try {
      message = JSON.parse(rawMessage) as ClientMessage;
    } catch {
      this.send(socket, { type: "error", message: "メッセージを読み取れませんでした。" });
      return;
    }

    if (!message || typeof message !== "object" || typeof message.type !== "string") {
      this.send(socket, { type: "error", message: "メッセージ形式が正しくありません。" });
      return;
    }
    if (!["gameKeyframe", "gameMotionFrame", "gameEvents", "versusProgress"].includes(message.type)) {
      const previous = this.attachment(socket).controlTraffic;
      const controlTraffic = previous && now - previous.since < 10_000 ? previous : { since: now, count: 0 };
      controlTraffic.count += 1;
      socket.serializeAttachment({ ...this.attachment(socket), controlTraffic });
      if (controlTraffic.count > 30) {
        await this.closeLimitedSocket(socket, 1008, "操作の頻度が上限を超えました。");
        return;
      }
    }
    socket.serializeAttachment({ ...this.attachment(socket), traffic });
    const current = this.attachment(socket);
    if (current.revoked) return;
    const streaming = ["gameKeyframe", "gameEvents", "gameMotionFrame", "versusProgress"].includes(message.type);
    if (current.playerId && (!streaming || Date.now() - (current.sessionCheckedAt ?? 0) >= 5000)) {
      let active = false;
      try { active = await this.connectionSessionActive(current); }
      catch { await this.disconnectRevokedSocket(socket); return; }
      if (!active) {
        await this.disconnectRevokedSocket(socket);
        return;
      }
      if (this.attachment(socket).revoked) return;
      socket.serializeAttachment({ ...this.attachment(socket), sessionCheckedAt: Date.now() });
    }

    const requestedMode = "mode" in message ? message.mode : undefined;
    const requestedPurpose = "purpose" in message ? message.purpose : undefined;
    if ((!isGameModeAvailable("versus", this.env) && !isSoloOrSpectatorCommand(message.type))
      || (requestedMode !== undefined && !isGameModeAvailable(requestedMode, this.env))
      || (message.type === "startSolo" && requestedPurpose !== undefined && requestedPurpose !== "solo")) {
      this.send(socket, { type: "error", code: GAME_MODE_UNAVAILABLE, message: GAME_MODE_UNAVAILABLE_MESSAGE });
      return;
    }

    if (message.type === "joinCabinet") {
      if (message.gameId !== this.state.gameId) {
        this.send(socket, { type: "error", message: "筐体のゲームが一致しません。" });
        return;
      }
      await this.join(socket, message.watch === true);
      return;
    }
    if (message.type === "leaveCabinet") {
      if (this.attachment(socket).role === "player") this.soloRun = null;
      await this.leave(socket);
      return;
    }

    const attachment = this.attachment(socket);
    if (message.type === "startReceipt") {
      const expected = attachment.startReceipt;
      if (this.env.APP_ENV !== "staging" || !expected || !attachment.playerId
        || (attachment.role !== "player" && !this.getMatchSeat(attachment.clientId))
        || message.attemptId !== expected.attemptId || message.token !== expected.token) return;
      try { await acknowledgeStart(this.env.DB, expected, expected.seat); }
      catch { console.warn("start_slo_receipt_failed"); }
      return;
    }
    if (message.type === "refreshDotWaveProfile") {
      if (this.state.gameId !== "dot-wave" || !attachment.playerId) return;
      const identity = await getPlayerIdentityById(this.env.DB, attachment.playerId);
      if (!this.liveConnection(attachment)) return;
      const current = this.attachment(socket);
      socket.serializeAttachment({ ...current, dotWavePlayer: { name: identity.playerName, wins: current.dotWavePlayer?.wins ?? 0 } });
      await this.persistState();
      this.broadcastState();
      return;
    }
    if (message.type === "clockPing" && Number.isFinite(message.sentAt)) {
      this.send(socket, { type: "clockPong", sentAt: message.sentAt, serverAt: Date.now() });
      return;
    }
    if (message.type === "dotWaveResult") {
      // DOT WAVE has one shared arena, simulated by the current cabinet host.
      if (this.state.gameId !== "dot-wave" || this.state.status !== "versusPlaying" || this.versusMatch?.id !== message.matchId || this.getMatchSeat(attachment.clientId) !== "host") return;
      if (!Array.isArray(message.hp) || message.hp.length !== 2 || !message.hp.every(hp => Number.isInteger(hp) && hp >= 0 && hp <= 100) || !Number.isInteger(message.turn) || message.turn < 1 || (!message.hp.includes(0) && message.turn < 20)) return;
      const [host, challenger] = message.hp;
      this.completeVersusResult(host === challenger ? "draw" : host > challenger ? "host" : "challenger", "DOT WAVEの対戦が終了しました。", true);
      await this.persistState();
      return;
    }
    if (message.type === "throwAshtray") {
      this.throwAshtray(socket, attachment, message.matchId);
      return;
    }
    if (message.type === "dotWaveReturn") {
      if (this.state.gameId === "dot-wave" && this.state.status === "result" && this.versusMatch?.id === message.matchId && this.getMatchSeat(attachment.clientId)) await this.endVersus("勝者が残り、敗者は観戦に戻りました。");
      return;
    }
    if (message.type === "requestChallenge") {
      await this.requestChallenge(socket, attachment, message.reservationId);
      return;
    }
    if (message.type === "cancelChallenge") {
      await this.cancelChallenge(attachment, "申込をキャンセルしました。");
      return;
    }
    if (message.type === "respondChallenge") {
      await this.respondChallenge(attachment, message.accept);
      return;
    }
    if (message.type === "versusReady") {
      await this.markVersusReady(attachment, message.matchId);
      return;
    }
    if (message.type === "versusProgress") {
      this.relayVersusProgress(attachment, message);
      return;
    }
    if (message.type === "versusAttack") {
      this.relayVersusAttack(attachment, message);
      return;
    }
    if (message.type === "versusTerminal") {
      await this.handleVersusTerminal(attachment, message.matchId, message.report);
      return;
    }
    if (message.type === "requestRematch") {
      await this.requestRematch(attachment, message.matchId, message.reservationId);
      return;
    }
    if (message.type === "respondRematch") {
      await this.respondRematch(attachment, message.matchId, message.accept);
      return;
    }
    if (message.type === "declineRematch") {
      await this.declineRematch(attachment, message.matchId);
      return;
    }

    if (attachment.role !== "player") return;

    if (message.type === "startSolo") {
      await observeOperation(operationMetrics(this.env), "solo_start", async (): Promise<OperationOutcome> => {
        if (this.versusMatch) return "rejected";
        const resuming = this.soloRun && this.soloRun.playerId === attachment.playerId && this.soloRun.disconnectedAt !== null
          && Date.now() - this.soloRun.disconnectedAt <= 120_000;
        if (message.reservationId || (!attachment.continuationCredit && !resuming)) {
          if (!await this.validateCredit(attachment, message.reservationId, "captured", "solo", true)) {
            this.send(socket, { type: "error", message: "プレイ用クレジットを確認できませんでした。" });
            return "rejected";
          }
        }
        if (!this.liveConnection(attachment) || this.versusMatch) return "rejected";
        socket.serializeAttachment({ ...attachment, dotWaveCredit: true, continuationCredit: false, streamAuthorized: true });
        this.soloRun = { playerId: attachment.playerId!, disconnectedAt: null };
        this.state = reduceCabinetState(this.state, { type: "START_SOLO" });
        await this.persistState();
        this.broadcastState();
        const startReceipt = await this.prepareStartReceipt(message.reservationId, [{ socket, seat: 1 }]);
        if (!this.liveConnection(attachment)) return "rejected";
        if (this.state.gameId === "dot-wave") this.send(socket, { type: "dotWaveSoloStarted" });
        this.send(socket, { type: "soloStarted", reservationId: message.reservationId ?? null, ...(startReceipt ? { startReceipt } : {}) });
        return "success";
      }, outcome => outcome, this.state.gameId);
      return;
    }
    if (message.type === "stopSolo") {
      if (this.versusMatch) return;
      if (this.state.gameId === "dot-wave" && this.pendingChallenge) return;
      this.soloRun = null;
      socket.serializeAttachment({ ...attachment, dotWaveCredit: false, continuationCredit: false });
      this.state = reduceCabinetState(this.state, { type: "STOP_SOLO" });
      await this.persistState();
      this.broadcastState();
      return;
    }
    if (message.type === "gameKeyframe") {
      if (!attachment.streamAuthorized && !attachment.dotWaveCredit) return;
      if (Date.now() - this.state.updatedAt > 5000) {
        this.state = { ...this.state, updatedAt: Date.now() };
        await syncCabinetDirectory(this.env.DB, this.state);
      }
      if (!this.liveConnection(attachment)) return;
      this.latestKeyframe = {
        type: "viewerKeyframe",
        snapshot: message.snapshot,
        seq: message.seq,
      };
      this.eventsSinceKeyframe = [];
      this.eventBufferBytes = 0;
      this.broadcast(this.latestKeyframe, "spectator");
      return;
    }
    if (message.type === "gameEvents") {
      if (!attachment.streamAuthorized && !attachment.dotWaveCredit) return;
      const viewerEvents: Extract<ServerMessage, { type: "viewerEvents" }> = {
        type: "viewerEvents",
        events: message.events as GameEvent[],
        seq: message.seq,
      };
      if (this.latestKeyframe) {
        this.eventsSinceKeyframe.push(viewerEvents);
        this.eventBufferBytes += new TextEncoder().encode(JSON.stringify(viewerEvents)).byteLength;
        if (this.eventsSinceKeyframe.length > 100 || this.eventBufferBytes > 2 * 1024 * 1024) {
          this.latestKeyframe = null;
          this.latestMotionFrame = null;
          this.eventsSinceKeyframe = [];
          this.eventBufferBytes = 0;
        }
      }
      this.broadcast(viewerEvents, "spectator");
      return;
    }
    if (message.type === "gameMotionFrame") {
      if (!attachment.streamAuthorized && !attachment.dotWaveCredit) return;
      this.latestMotionFrame = {
        type: "viewerMotionFrame",
        frame: message.frame,
        seq: message.seq,
      };
      this.broadcast(this.latestMotionFrame, "spectator");
    }
  }

  async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
    try {
      // Complete the transport handshake before asynchronous room/DB cleanup.
      // 1005/1006 are event-only codes and must never be sent on the wire.
      if (socket.readyState !== WebSocket.CLOSED) {
        socket.close(code === 1005 ? 1000 : code === 1006 ? 1011 : code, reason);
      }
      await this.ready;
      if (!this.recoverySuspended) await this.leave(socket);
    } finally {
      await this.releaseAdmission(socket);
    }
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    try {
      await this.ready;
      if (!this.recoverySuspended) await this.leave(socket);
    } finally {
      await this.releaseAdmission(socket);
    }
  }

  private async requestChallenge(
    socket: WebSocket,
    attachment: ConnectionAttachment,
    reservationId: string,
  ): Promise<void> {
    const alreadyApplied = this.pendingChallenge?.challengerClientId === attachment.clientId || this.challengeQueue.some(entry => entry.clientId === attachment.clientId) || Boolean(this.getMatchSeat(attachment.clientId));
    if (alreadyApplied && (this.pendingChallenge?.reservationId === reservationId || this.challengeQueue.some(entry => entry.clientId === attachment.clientId && entry.reservationId === reservationId))) return;
    if (!await this.validateCredit(attachment, reservationId, "active", "versus")) {
      this.send(socket, { type: "error", message: "対戦用クレジットを確認できませんでした。" });
      return;
    }
    if (!this.liveConnection(attachment)) return;
    const soloResult = this.state.gameId === "dot-wave" && this.state.status === "occupied"
      && (this.latestKeyframe?.snapshot.engine as { phase?: string } | undefined)?.phase === "finished";
    const challengeOpen = soloResult || [
      "soloPlaying",
      "challengePending",
      "versusReady",
      "versusPlaying",
      "result",
    ].includes(this.state.status);
    if (attachment.role !== "spectator" || !challengeOpen || alreadyApplied) {
      await this.releaseReservation(reservationId);
      this.send(socket, { type: "challengeRejected", reservationId, reason: "現在は対戦を申し込めません。" });
      return;
    }
    const hostSocket = this.findSocketByRole("player");
    if (!hostSocket) {
      await this.releaseReservation(reservationId);
      this.send(socket, { type: "challengeRejected", reservationId, reason: "プレイヤーが見つかりません。" });
      return;
    }

    if (!this.pendingChallenge && !this.versusMatch && (this.state.status === "soloPlaying" || soloResult)) {
      if (soloResult) this.state = reduceCabinetState(this.state, { type: "START_SOLO" });
      this.pendingChallenge = {
        challengerClientId: attachment.clientId,
        reservationId,
      };
      this.state = reduceCabinetState(this.state, { type: "CHALLENGE_REQUESTED" });
      this.send(socket, { type: "challengePending", reservationId });
      this.send(hostSocket, { type: "challengeReceived" });
    } else {
      const nextQueue = enqueueChallenge(this.challengeQueue, {
        clientId: attachment.clientId,
        reservationId,
        createdAt: Date.now(),
      });
      if (!nextQueue) {
        await this.releaseReservation(reservationId);
        this.send(socket, {
          type: "challengeRejected",
          reservationId,
          reason: "対戦申し込み待ちは5人で満員です。",
        });
        return;
      }
      this.challengeQueue = nextQueue;
      this.syncQueueCount();
      this.send(socket, {
        type: "challengeQueued",
        reservationId,
        position: this.challengeQueue.length,
        waitingCount: this.challengeQueue.length,
      });
    }
    await this.persistState();
    this.broadcastState();
  }

  private async cancelChallenge(
    attachment: ConnectionAttachment,
    reason: string,
  ): Promise<void> {
    const challenge = this.pendingChallenge;
    if (challenge?.challengerClientId === attachment.clientId) {
      this.sendToClient(challenge.challengerClientId, {
        type: "challengeRejected",
        reservationId: challenge.reservationId,
        reason,
      });
      await this.releaseReservation(challenge.reservationId);
      if (this.pendingChallenge !== challenge) return;
      this.pendingChallenge = null;
      this.state = reduceCabinetState(this.state, { type: "CHALLENGE_CANCELLED" });
      await this.promoteNextChallenge();
      await this.persistState();
      this.broadcastState();
      return;
    }

    const removal = removeChallenge(this.challengeQueue, attachment.clientId);
    if (!removal.removed) return;
    this.challengeQueue = removal.queue;
    this.syncQueueCount();
    this.sendToClient(attachment.clientId, {
      type: "challengeRejected",
      reservationId: removal.removed.reservationId,
      reason,
    });
    await this.releaseReservation(removal.removed.reservationId);
    await this.persistState();
    this.broadcastState();
  }

  private async respondChallenge(
    attachment: ConnectionAttachment,
    accept: boolean,
  ): Promise<void> {
    const challenge = this.pendingChallenge;
    if (!challenge || attachment.role !== "player") return;
    if (!accept) {
      this.sendToClient(challenge.challengerClientId, {
        type: "challengeRejected",
        reservationId: challenge.reservationId,
        reason: "対戦を拒否されました。",
      });
      await this.releaseReservation(challenge.reservationId);
      if (this.pendingChallenge !== challenge || !this.liveConnection(attachment)) return;
      this.pendingChallenge = null;
      this.state = reduceCabinetState(this.state, { type: "CHALLENGE_CANCELLED" });
      await this.promoteNextChallenge();
      await this.persistState();
      this.broadcastState();
      return;
    }

    const matchId = crypto.randomUUID();
    this.versusMatch = {
      id: matchId,
      hostClientId: attachment.clientId,
      challengerClientId: challenge.challengerClientId,
      challengerReservationId: challenge.reservationId,
      hostReady: false,
      challengerReady: false,
      hostReport: null,
      challengerReport: null,
      winner: null,
      resultReason: "",
      rematchRequesterClientId: null,
      rematchReservationId: null,
    };
    this.pendingChallenge = null;
    this.state = reduceCabinetState(this.state, { type: "CHALLENGE_ACCEPTED" });
    this.soloRun = null;
    await this.persistState();
    this.sendToClient(attachment.clientId, {
      type: "challengeAccepted",
      matchId,
      seat: "host",
      reservationId: null,
    });
    this.sendToClient(challenge.challengerClientId, {
      type: "challengeAccepted",
      matchId,
      seat: "challenger",
      reservationId: challenge.reservationId,
    });
    this.broadcastState();
  }

  private async markVersusReady(
    attachment: ConnectionAttachment,
    matchId: string,
  ): Promise<void> {
    await observeOperation(operationMetrics(this.env), "versus_start", () => this.prepareVersusStart(attachment, matchId), outcome => outcome, this.state.gameId);
  }

  private async prepareVersusStart(attachment: ConnectionAttachment, matchId: string): Promise<OperationOutcome> {
    const match = this.versusMatch;
    if (!match || match.id !== matchId || this.state.status !== "versusReady") return "noop";
    const seat = this.getMatchSeat(attachment.clientId);
    if (attachment.clientId === (match.dotWavePayerClientId ?? match.challengerClientId) && !(seat === "host" ? match.hostReady : match.challengerReady) && !await this.validateCredit(attachment, match.challengerReservationId, "captured", "versus", true)) return "rejected";
    if (!this.liveConnection(attachment) || this.versusMatch !== match || match.id !== matchId || this.state.status !== "versusReady") return "rejected";
    if (seat === "host") match.hostReady = true;
    if (seat === "challenger") match.challengerReady = true;
    if (!seat) return "noop";

    const readyCount = Number(match.hostReady) + Number(match.challengerReady);
    this.state = reduceCabinetState(this.state, { type: "VERSUS_READY", readyCount });
    const readyState: ServerMessage = {
      type: "versusReadyState",
      matchId,
      hostReady: match.hostReady,
      challengerReady: match.challengerReady,
    };
    this.sendToMatch(readyState);
    if (readyCount === 2) {
      this.state = reduceCabinetState(this.state, { type: "VERSUS_STARTED" });
      await this.persistState();
      const recipients = this.ctx.getWebSockets().flatMap(socket => {
        const seat = this.getMatchSeat(this.attachment(socket).clientId);
        return seat ? [{ socket, seat: (seat === "host" ? 1 : 2) as 1 | 2 }] : [];
      });
      const startReceipt = await this.prepareStartReceipt(match.challengerReservationId, recipients);
      if (this.versusMatch !== match || !this.liveConnection(attachment)) return "rejected";
      this.sendToMatch({
        type: "versusCountdown",
        matchId,
        startsAt: Date.now() + 3000,
        ...(startReceipt ? { startReceipt } : {}),
      });
    }
    if (readyCount !== 2) await this.persistState();
    this.broadcastState();
    return readyCount === 2 ? "success" : "noop";
  }

  private relayVersusProgress(
    attachment: ConnectionAttachment,
    message: Extract<ClientMessage, { type: "versusProgress" }>,
  ): void {
    const match = this.versusMatch;
    if (!match || match.id !== message.matchId || this.state.status !== "versusPlaying") return;
    const opponentId = this.getOpponentClientId(attachment.clientId);
    if (!opponentId) return;
    this.sendToClient(opponentId, {
      type: "versusOpponentProgress",
      matchId: message.matchId,
      seq: message.seq,
      progress: message.progress,
    });
  }

  private relayVersusAttack(
    attachment: ConnectionAttachment,
    message: Extract<ClientMessage, { type: "versusAttack" }>,
  ): void {
    const match = this.versusMatch;
    if (!match || match.id !== message.matchId || this.state.status !== "versusPlaying") return;
    const opponentId = this.getOpponentClientId(attachment.clientId);
    if (!opponentId) return;
    this.sendToClient(opponentId, {
      type: "versusAttack",
      matchId: message.matchId,
      attackId: message.attackId,
      level: message.level,
      bossAttack: message.bossAttack,
    });
  }

  private async handleVersusTerminal(
    attachment: ConnectionAttachment,
    matchId: string,
    report: VersusTerminalReport,
  ): Promise<void> {
    const match = this.versusMatch;
    if (!match || match.id !== matchId || this.state.status !== "versusPlaying") return;
    const seat = this.getMatchSeat(attachment.clientId);
    if (!seat) return;
    if (seat === "host") match.hostReport = report;
    else match.challengerReport = report;

    if (report.reason === "lifeLost" || report.reason === "disconnect") {
      this.completeVersusResult(
        seat === "host" ? "challenger" : "host",
        report.reason === "disconnect" ? "相手が切断しました。" : "相手が残機を失いました。",
        this.state.gameId === "buzz-barrier" && report.reason === "lifeLost",
      );
    } else {
      const opponentReport = seat === "host" ? match.challengerReport : match.hostReport;
      if (opponentReport?.reason === "cleared") {
        const winner = this.compareClearedReports(match.hostReport!, match.challengerReport!);
        this.completeVersusResult(winner, winner === "draw" ? "同点です。" : "両者クリア後のスコア差です。", this.state.gameId === "buzz-barrier");
      } else {
        this.sendToMatch({ type: "versusClearWaiting", matchId });
      }
    }
    await this.persistState();
  }

  private async requestRematch(
    attachment: ConnectionAttachment,
    matchId: string,
    reservationId: string,
  ): Promise<void> {
    const match = this.versusMatch;
    if (!match || match.id !== matchId || this.state.status !== "result") {
      await this.releaseReservation(reservationId, attachment.playerId ?? "");
      return;
    }
    const loserId = this.getLoserClientId();
    const winnerId = this.getWinnerClientId();
    if (!loserId || !winnerId || attachment.clientId !== loserId || match.rematchReservationId) {
      await this.releaseReservation(reservationId, attachment.playerId ?? "");
      return;
    }
    if (!await this.validateCredit(attachment, reservationId, "active", "versus")) {
      this.sendToClient(attachment.clientId, { type: "rematchRejected", matchId, reservationId });
      return;
    }
    if (!this.liveConnection(attachment) || this.versusMatch !== match || match.id !== matchId || this.state.status !== "result") return;
    match.rematchRequesterClientId = loserId;
    match.rematchReservationId = reservationId;
    this.sendToClient(winnerId, {
      type: "rematchRequested",
      matchId,
      deadline: Date.now() + 10000,
    });
    await this.persistState();
  }

  private async respondRematch(
    attachment: ConnectionAttachment,
    matchId: string,
    accept: boolean,
  ): Promise<void> {
    const match = this.versusMatch;
    if (!match || match.id !== matchId || attachment.clientId !== this.getWinnerClientId()) return;
    if (!match.rematchReservationId || !match.rematchRequesterClientId) return;
    if (!accept) {
      this.sendToClient(match.rematchRequesterClientId, {
        type: "rematchRejected",
        matchId,
        reservationId: match.rematchReservationId,
      });
      await this.endVersus("再挑戦を拒否しました。");
      return;
    }

    const requesterId = match.rematchRequesterClientId;
    const reservationId = match.rematchReservationId;
    {
      match.id = crypto.randomUUID();
      matchId = match.id;
      match.dotWavePayerClientId = requesterId;
      match.challengerReservationId = reservationId;
      this.latestKeyframe = null;
    }
    match.hostReady = false;
    match.challengerReady = false;
    match.hostReport = null;
    match.challengerReport = null;
    match.winner = null;
    match.resultReason = "";
    match.rematchRequesterClientId = null;
    match.rematchReservationId = null;
    this.state = reduceCabinetState(this.state, { type: "CHALLENGE_ACCEPTED" });
    this.sendToClient(match.hostClientId, {
      type: "challengeAccepted",
      matchId,
      seat: "host",
      reservationId: requesterId === match.hostClientId ? reservationId : null,
    });
    this.sendToClient(match.challengerClientId, {
      type: "challengeAccepted",
      matchId,
      seat: "challenger",
      reservationId: requesterId === match.challengerClientId ? reservationId : null,
    });
    await this.persistState();
    this.broadcastState();
  }

  private async declineRematch(
    attachment: ConnectionAttachment,
    matchId: string,
  ): Promise<void> {
    const match = this.versusMatch;
    if (!match || match.id !== matchId) return;
    const canDecline =
      attachment.clientId === this.getLoserClientId()
      || (match.winner === "draw" && attachment.clientId === match.hostClientId);
    if (!canDecline) return;
    await this.endVersus("再挑戦しませんでした。");
  }

  private throwAshtray(socket: WebSocket, attachment: ConnectionAttachment, matchId: string): void {
    if (this.state.status !== "result"
      || this.versusMatch?.id !== matchId || !this.versusMatch.ashtrayEnabled
      || attachment.clientId !== this.getLoserClientId() || !attachment.playerId) return;
    const winnerId = this.getWinnerClientId();
    const winnerSocket = winnerId ? this.findSocketByClientId(winnerId) : null;
    if (!winnerSocket) return;
    const key = `cabinet-ashtray:${attachment.playerId}`;
    const consumed = this.ctx.storage.transactionSync(() => {
      if (this.ctx.storage.kv.get(key)) return false;
      this.ctx.storage.kv.put(key, true);
      return true;
    });
    this.send(socket, { type: "ashtrayUsed", matchId });
    if (consumed) this.send(winnerSocket, { type: "ashtrayImpact", matchId });
  }

  private completeVersusResult(winner: VersusSeat | "draw", reason: string, allowAshtray = false): void {
    const match = this.versusMatch;
    if (!match || this.state.status === "result") return;
    if (this.state.gameId === "dot-wave" && this.state.status === "versusPlaying" && winner !== "draw") {
      for (const seat of ["host", "challenger"] as const) {
        const socket = this.findSocketByClientId(seat === "host" ? match.hostClientId : match.challengerClientId);
        if (!socket) continue;
        const attachment = this.attachment(socket);
        const player = attachment.dotWavePlayer ?? {name: "ゲスト", wins: 0};
        socket.serializeAttachment({...attachment, dotWavePlayer: {...player, wins: seat === winner ? player.wins + 1 : 0}});
      }
    }
    if (this.state.gameId === "dot-wave") {
      this.syncDotWavePlayers();
      this.state.dotWaveResultPlayers = this.state.dotWavePlayers;
      this.resultPlayerIds = [match.hostClientId, match.challengerClientId].map(clientId => {
        const socket = this.findSocketByClientId(clientId);
        return socket ? this.attachment(socket).playerId ?? null : null;
      }) as [string | null, string | null];
    }
    match.winner = winner;
    match.resultReason = reason;
    match.ashtrayEnabled = allowAshtray && winner !== "draw";
    this.state = reduceCabinetState(this.state, { type: "VERSUS_RESULT" });
    const result: Extract<ServerMessage, { type: "versusResult" }> = {
      type: "versusResult",
      matchId: match.id,
      winner,
      reason,
      host: match.hostReport,
      challenger: match.challengerReport,
    };
    if (match.ashtrayEnabled) {
      const winnerId = this.getWinnerClientId();
      const loserId = this.getLoserClientId();
      if (winnerId) this.sendToClient(winnerId, result);
      const loserSocket = loserId ? this.findSocketByClientId(loserId) : null;
      if (loserSocket) {
        const { playerId } = this.attachment(loserSocket);
        const ashtray = playerId ? this.ctx.storage.kv.get(`cabinet-ashtray:${playerId}`) ? "used" : "ready" : undefined;
        this.send(loserSocket, { ...result, ashtray });
      }
    } else {
      this.sendToMatch(result);
    }
    this.broadcastState();
  }

  private compareClearedReports(
    host: VersusTerminalReport,
    challenger: VersusTerminalReport,
  ): VersusSeat | "draw" {
    if (host.score !== challenger.score) return host.score > challenger.score ? "host" : "challenger";
    const hostTime = host.clearTimeMs ?? Number.POSITIVE_INFINITY;
    const challengerTime = challenger.clearTimeMs ?? Number.POSITIVE_INFINITY;
    if (hostTime !== challengerTime) return hostTime < challengerTime ? "host" : "challenger";
    return "draw";
  }

  private async endVersus(reason: string): Promise<void> {
    const match = this.versusMatch;
    if (!match) return;
    await this.releaseReservation(match.challengerReservationId);
    if (match.rematchReservationId) {
      await this.releaseReservation(match.rematchReservationId);
    }
    if (this.versusMatch !== match) return;
    const winnerId = this.getWinnerClientId() ?? match.hostClientId;
    const loserId = winnerId === match.hostClientId ? match.challengerClientId : match.hostClientId;
    const winnerSocket = this.findSocketByClientId(winnerId);
    const loserSocket = this.findSocketByClientId(loserId);

    if (winnerSocket && this.attachment(winnerSocket).role !== "player") {
      winnerSocket.serializeAttachment({ ...this.attachment(winnerSocket), role: "player" } satisfies ConnectionAttachment);
      this.send(winnerSocket, { type: "roleChanged", role: "player" });
    }
    if (winnerSocket) winnerSocket.serializeAttachment({ ...this.attachment(winnerSocket), dotWaveCredit: true, continuationCredit: true });
    if (loserSocket && this.state.gameId === "dot-wave") loserSocket.serializeAttachment({ ...this.attachment(loserSocket), dotWaveCredit: false });
    if (loserSocket && this.attachment(loserSocket).role !== "spectator") {
      loserSocket.serializeAttachment({ ...this.attachment(loserSocket), role: "spectator" } satisfies ConnectionAttachment);
      this.send(loserSocket, { type: "roleChanged", role: "spectator" });
    }

    if (winnerSocket) this.send(winnerSocket, { type: "versusEnded", matchId: match.id, nextRole: "player", reason });
    if (loserSocket) this.send(loserSocket, { type: "versusEnded", matchId: match.id, nextRole: "spectator", reason });
    this.versusMatch = null;
    this.state = reduceCabinetState(this.state, { type: "VERSUS_ENDED" });
    this.latestKeyframe = null;
    this.latestMotionFrame = null;
    this.eventsSinceKeyframe = [];
    this.eventBufferBytes = 0;
    await this.promoteNextChallenge();
    await this.persistState();
    this.broadcastState();
  }

  private async promoteNextChallenge(): Promise<void> {
    if (!isGameModeAvailable("versus", this.env)) return;
    if (this.pendingChallenge || this.versusMatch || this.state.status !== "soloPlaying") return;
    while (this.challengeQueue.length > 0) {
      if (this.pendingChallenge || this.versusMatch || this.state.status !== "soloPlaying") return;
      const nextChallenge = this.challengeQueue.shift()!;
      this.syncQueueCount();
      const challengerSocket = this.findSocketByClientId(nextChallenge.clientId);
      if (!challengerSocket) {
        await this.releaseReservation(nextChallenge.reservationId);
        continue;
      }
      const hostSocket = this.findSocketByRole("player");
      if (!hostSocket) {
        await this.releaseReservation(nextChallenge.reservationId);
        this.send(challengerSocket, {
          type: "challengeRejected",
          reservationId: nextChallenge.reservationId,
          reason: "プレイヤーが筐体を離れました。",
        });
        continue;
      }
      this.pendingChallenge = {
        challengerClientId: nextChallenge.clientId,
        reservationId: nextChallenge.reservationId,
      };
      this.state = reduceCabinetState(this.state, { type: "CHALLENGE_REQUESTED" });
      this.send(challengerSocket, {
        type: "challengePending",
        reservationId: nextChallenge.reservationId,
      });
      this.send(hostSocket, { type: "challengeReceived" });
      return;
    }
  }

  private syncQueueCount(): void {
    this.state = {
      ...this.state,
      challengeQueueCount: this.challengeQueue.length,
      updatedAt: Date.now(),
    };
  }

  private async releaseReservation(reservationId: string, playerId?: string): Promise<void> {
    try {
      await releaseCreditReservationForCabinet(this.env.DB, reservationId, this.cabinetId, playerId);
    } catch {
      console.error("challenge_reservation_release_failed");
    }
  }

  private async prepareStartReceipt(reservationId: string | undefined, recipients: Array<{ socket: WebSocket; seat: 1 | 2 }>): Promise<StartReceipt | undefined> {
    if (this.env.APP_ENV !== "staging" || !reservationId) return;
    try {
      const receipt = await allowStartReceipt(this.env.DB, reservationId, recipients.length);
      if (!receipt) return;
      for (const { socket, seat } of recipients) {
        const current = this.attachment(socket);
        if (!current.revoked && socket.readyState === WebSocket.OPEN) socket.serializeAttachment({ ...current, startReceipt: { ...receipt, seat } });
      }
      return receipt;
    } catch { console.warn("start_slo_allow_failed"); return; }
  }

  private async validateCredit(attachment: ConnectionAttachment, reservationId: unknown, status: "active" | "captured", mode: string, consume = false): Promise<boolean> {
    if (typeof reservationId !== "string" || !attachment.sessionHash || !this.liveConnection(attachment)) return false;
    if (await this.ctx.storage.get(`dot-credit:${reservationId}`)) return false;
    if (!this.liveConnection(attachment)) return false;
    const usageId = consume ? crypto.randomUUID() : undefined;
    const valid = await validatePlayReservation(this.env.DB, reservationId, attachment.playerId, this.cabinetId, this.state.gameId, mode, status, usageId, attachment.sessionHash);
    if (valid && !this.liveConnection(attachment)) {
      if (usageId) {
        await this.env.DB.prepare("DELETE FROM credit_reservation_uses WHERE reservation_id = ? AND usage_id = ?").bind(reservationId, usageId).run();
      }
      await this.releaseReservation(reservationId, attachment.playerId);
      return false;
    }
    return valid;
  }

  private getMatchSeat(clientId: string): VersusSeat | null {
    const match = this.versusMatch;
    if (!match) return null;
    if (clientId === match.hostClientId) return "host";
    if (clientId === match.challengerClientId) return "challenger";
    return null;
  }

  private getOpponentClientId(clientId: string): string | null {
    const match = this.versusMatch;
    if (!match) return null;
    if (clientId === match.hostClientId) return match.challengerClientId;
    if (clientId === match.challengerClientId) return match.hostClientId;
    return null;
  }

  private getWinnerClientId(): string | null {
    const match = this.versusMatch;
    if (!match || !match.winner || match.winner === "draw") return null;
    return match.winner === "host" ? match.hostClientId : match.challengerClientId;
  }

  private getLoserClientId(): string | null {
    const match = this.versusMatch;
    const winnerId = this.getWinnerClientId();
    if (!match || !winnerId) return null;
    return winnerId === match.hostClientId ? match.challengerClientId : match.hostClientId;
  }

  private async join(socket: WebSocket, watch = false): Promise<void> {
    const current = this.attachment(socket);
    if (!watch && !current.playerId) {
      this.send(socket, { type: "error", message: "プレイするにはプレイヤー情報が必要です。" });
      return;
    }
    if (current.role !== "visitor") await this.leave(socket);
    if (!this.liveConnection(this.attachment(socket))) return;

    const role = watch ? "spectator" : assignCabinetRole(this.state);
    if (role === "player" && this.soloRun?.playerId !== current.playerId) this.soloRun = null;
    socket.serializeAttachment({ ...this.attachment(socket), role } satisfies ConnectionAttachment);
    this.state = reduceCabinetState(
      this.state,
      role === "player" ? { type: "PLAYER_JOINED" } : { type: "SPECTATOR_JOINED" },
    );
    await this.persistState();

    this.send(socket, {
      type: "joinedCabinet", clientId: current.clientId, role,
      ...(isGameModeAvailable("versus", this.env) && { versusAvailable: true as const }),
    });
    if (role === "spectator") this.replayCurrentGame(socket);
    this.broadcastState();
  }

  private async leave(socket: WebSocket): Promise<void> {
    let attachment = this.attachment(socket);
    if (attachment.role === "visitor") return;

    if (this.pendingChallenge?.challengerClientId === attachment.clientId) {
      await this.releaseReservation(this.pendingChallenge.reservationId);
      this.pendingChallenge = null;
      this.state = reduceCabinetState(this.state, { type: "CHALLENGE_CANCELLED" });
      await this.promoteNextChallenge();
    } else if (this.pendingChallenge && attachment.role === "player") {
      this.sendToClient(this.pendingChallenge.challengerClientId, {
        type: "challengeRejected",
        reservationId: this.pendingChallenge.reservationId,
        reason: "プレイヤーが筐体を離れました。",
      });
      await this.releaseReservation(this.pendingChallenge.reservationId);
      this.pendingChallenge = null;
      this.state = reduceCabinetState(this.state, { type: "CHALLENGE_CANCELLED" });
    }

    const queuedRemoval = removeChallenge(this.challengeQueue, attachment.clientId);
    if (queuedRemoval.removed) {
      this.challengeQueue = queuedRemoval.queue;
      this.syncQueueCount();
      await this.releaseReservation(queuedRemoval.removed.reservationId);
    }

    if (this.getMatchSeat(attachment.clientId)) {
      const seat = this.getMatchSeat(attachment.clientId)!;
      const match = this.versusMatch!;
      if (seat === "host") {
        match.hostReport = { reason: "disconnect", score: 0, clearTimeMs: null, matchElapsedMs: 0 };
      } else {
        match.challengerReport = { reason: "disconnect", score: 0, clearTimeMs: null, matchElapsedMs: 0 };
      }
      this.completeVersusResult(seat === "host" ? "challenger" : "host", "相手が切断しました。");
      await this.endVersus("対戦相手が切断しました。");
      attachment = this.attachment(socket);
    }

    if (attachment.role === "player") {
      if (this.soloRun && this.soloRun.playerId === attachment.playerId) this.soloRun.disconnectedAt = Date.now();
      for (const queued of this.challengeQueue) {
        await this.releaseReservation(queued.reservationId);
      }
      this.challengeQueue = [];
      this.syncQueueCount();
      this.state = reduceCabinetState(this.state, { type: "PLAYER_LEFT" });
      delete this.state.dotWaveResultPlayers;
      this.latestKeyframe = null;
      this.latestMotionFrame = null;
      this.eventsSinceKeyframe = [];
      this.eventBufferBytes = 0;
      this.broadcast({ type: "playerLeft" }, "spectator");
    } else {
      this.state = reduceCabinetState(this.state, { type: "SPECTATOR_LEFT" });
    }

    socket.serializeAttachment({ ...attachment, role: "visitor", ...(attachment.dotWavePlayer ? { dotWavePlayer: {...attachment.dotWavePlayer, wins: 0} } : {}) } satisfies ConnectionAttachment);
    await this.persistState();
    this.broadcastState();
  }

  private replayCurrentGame(socket: WebSocket): void {
    if (!this.latestKeyframe) return;
    const messages = [
      this.latestKeyframe,
      ...this.eventsSinceKeyframe,
      this.latestMotionFrame,
    ]
      .filter((message): message is NonNullable<typeof message> => Boolean(message))
      .sort((left, right) => left.seq - right.seq);
    for (const message of messages) this.send(socket, message);
  }

  private broadcast(message: ServerMessage, role?: CabinetRole): void {
    for (const socket of this.ctx.getWebSockets()) {
      if (role && this.attachment(socket).role !== role) continue;
      this.send(socket, message);
    }
  }

  private syncDotWavePlayers(): void {
    if (this.state.gameId !== "dot-wave") return;
    const host = this.versusMatch ? this.findSocketByClientId(this.versusMatch.hostClientId) : this.findSocketByRole("player");
    const challenger = this.versusMatch ? this.findSocketByClientId(this.versusMatch.challengerClientId) : null;
    const player = (socket: WebSocket | null): DotWavePlayer | null => socket ? this.attachment(socket).dotWavePlayer ?? {name: "ゲスト", wins: 0} : null;
    this.state.dotWavePlayers = [player(host), player(challenger)];
  }

  private broadcastState(): void {
    this.syncDotWavePlayers();
    this.broadcast({ type: "cabinetState", state: this.state });
    this.broadcastChallengeQueueStatuses();
  }

  private broadcastChallengeQueueStatuses(): void {
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = this.attachment(socket);
      let status: "none" | "pending" | "queued" | "matched" = "none";
      if (this.pendingChallenge?.challengerClientId === attachment.clientId) status = "pending";
      else if (this.getChallengePosition(attachment.clientId)) status = "queued";
      else if (this.getMatchSeat(attachment.clientId)) status = "matched";
      this.send(socket, {
        type: "challengeQueueStatus",
        waitingCount: this.challengeQueue.length,
        capacity: MAX_CHALLENGE_QUEUE_SIZE,
        position: getChallengePosition(this.challengeQueue, attachment.clientId),
        status,
      });
    }
  }

  private getChallengePosition(clientId: string): number | null {
    return getChallengePosition(this.challengeQueue, clientId);
  }

  private sendToMatch(message: ServerMessage): void {
    const match = this.versusMatch;
    if (!match) return;
    this.sendToClient(match.hostClientId, message);
    this.sendToClient(match.challengerClientId, message);
  }

  private sendToClient(clientId: string, message: ServerMessage): void {
    const socket = this.findSocketByClientId(clientId);
    if (socket) this.send(socket, message);
  }

  private findSocketByClientId(clientId: string): WebSocket | null {
    for (const socket of this.ctx.getWebSockets()) {
      if (this.attachment(socket).clientId === clientId && !this.attachment(socket).revoked && socket.readyState === WebSocket.OPEN) return socket;
    }
    return null;
  }

  private findSocketByRole(role: CabinetRole): WebSocket | null {
    for (const socket of this.ctx.getWebSockets()) {
      if (this.attachment(socket).role === role && !this.attachment(socket).revoked && socket.readyState === WebSocket.OPEN) return socket;
    }
    return null;
  }

  private send(socket: WebSocket, message: ServerMessage): void {
    if (this.attachment(socket).revoked || socket.readyState !== WebSocket.OPEN) return;
    if (
      (message.type === "viewerMotionFrame" || message.type === "viewerKeyframe")
      && socket.bufferedAmount > 512 * 1024
    ) {
      return;
    }
    socket.send(JSON.stringify(message));
  }

  private attachment(socket: WebSocket): ConnectionAttachment {
    return socket.deserializeAttachment() as ConnectionAttachment;
  }

  private liveConnection(attachment: ConnectionAttachment): boolean {
    const socket = this.findSocketByClientId(attachment.clientId);
    if (!socket) return false;
    const current = this.attachment(socket);
    return current.playerId === attachment.playerId && current.sessionHash === attachment.sessionHash && current.role === attachment.role;
  }

  async suspendForRecovery(): Promise<void> {
    await this.ready;
    await this.ctx.blockConcurrencyWhile(async () => {
      this.recoverySuspended = true;
      await this.ctx.storage.put("recoverySuspended", true);
      await this.ctx.storage.deleteAlarm();
      for (const socket of this.ctx.getWebSockets()) {
        const attachment = this.attachment(socket);
        socket.serializeAttachment({ ...attachment, role: "visitor", revoked: true });
        try { await this.releaseAdmission(socket); }
        finally { socket.close(1012, "メンテナンスのため接続を終了します。"); }
      }
    });
  }

  async resetAfterRecovery(): Promise<void> {
    await this.ready;
    if (!this.recoverySuspended) throw Error("recovery_not_suspended");
    this.state = createCabinetState(this.cabinetId, this.state.gameId);
    this.latestKeyframe = null;
    this.latestMotionFrame = null;
    this.eventsSinceKeyframe = [];
    this.eventBufferBytes = 0;
    this.pendingChallenge = null;
    this.challengeQueue = [];
    this.versusMatch = null;
    this.resultPlayerIds = [null, null];
    this.soloRun = null;
    await this.persistState();
    await this.ctx.storage.deleteAlarm();
  }

  async recoveryStatus() {
    await this.ready;
    return { suspended: this.recoverySuspended, status: this.state.status, players: this.state.playerCount,
      connections: this.ctx.getWebSockets().filter(socket => socket.readyState === WebSocket.OPEN && !this.attachment(socket).revoked).length,
      hasReplay: Boolean(this.latestKeyframe || this.latestMotionFrame || this.eventsSinceKeyframe.length) };
  }

  async resumeAfterRecovery(): Promise<void> {
    const status = await this.recoveryStatus();
    if (status.status !== "empty" || status.players || status.connections || status.hasReplay) throw Error("recovery_room_not_empty");
    await this.ctx.storage.put("recoverySuspended", false);
    this.recoverySuspended = false;
  }

  async removePlayerData(playerId: string): Promise<void> {
    await this.ready;
    if (!this.state.cabinetId && !this.ctx.getWebSockets().length) return;
    for (const socket of this.ctx.getWebSockets()) {
      if (this.attachment(socket).playerId !== playerId) continue;
      await this.leave(socket);
      await this.releaseAdmission(socket);
      socket.serializeAttachment({ clientId: this.attachment(socket).clientId, role: "visitor" });
      socket.close(1000, "プレイヤーデータが削除されました。");
    }
    for (const index of [0, 1] as const) {
      if (this.resultPlayerIds[index] !== playerId) continue;
      this.resultPlayerIds[index] = null;
      if (this.state.dotWaveResultPlayers) this.state.dotWaveResultPlayers[index] = null;
    }
    await this.persistState();
    this.broadcastState();
  }

  async revokeSession(playerId: string, sessionHash: string): Promise<void> {
    await this.ready;
    const sockets = this.ctx.getWebSockets().filter(socket => {
      const attachment = this.attachment(socket);
      return attachment.playerId === playerId && (!attachment.sessionHash || attachment.sessionHash === sessionHash);
    });
    await Promise.all(sockets.map(socket => this.disconnectRevokedSocket(socket)));
  }

  private async connectionSessionActive(attachment: ConnectionAttachment): Promise<boolean> {
    if (!attachment.playerId || !attachment.sessionHash) return false;
    return Boolean(await this.env.DB.prepare(
      `SELECT 1 AS active FROM player_sessions WHERE token_hash = ? AND player_id = ? AND datetime(expires_at) > CURRENT_TIMESTAMP
       AND EXISTS (SELECT 1 FROM players WHERE id = player_sessions.player_id AND deletion_requested_at IS NULL)`,
    ).bind(attachment.sessionHash, attachment.playerId).first());
  }

  private async disconnectRevokedSocket(socket: WebSocket): Promise<void> {
    const attachment = this.attachment(socket);
    if (attachment.revoked) {
      if (socket.readyState === WebSocket.OPEN) {
        try { await this.releaseAdmission(socket); }
        finally { socket.close(1008, "セッションが無効になりました。"); }
      }
      return;
    }
    socket.serializeAttachment({ ...attachment, revoked: true });
    if (attachment.role === "player") this.soloRun = null;
    try {
      await this.leave(socket);
    } finally {
      try { await this.releaseAdmission(socket); }
      finally {
        socket.serializeAttachment({ clientId: attachment.clientId, admissionId: attachment.admissionId, role: "visitor", revoked: true } satisfies ConnectionAttachment);
        socket.close(1008, "セッションが無効になりました。");
      }
    }
  }

  private async closeLimitedSocket(socket: WebSocket, code: number, reason: string): Promise<void> {
    const attachment = this.attachment(socket);
    if (attachment.revoked) return;
    socket.serializeAttachment({ ...attachment, revoked: true });
    await this.releaseAdmission(socket);
    if (attachment.role === "player") this.soloRun = null;
    await this.leave(socket);
    socket.serializeAttachment({ clientId: attachment.clientId, role: "visitor", revoked: true });
    socket.close(code, reason);
  }

  async expireIdleData(cabinetId?: string): Promise<void> {
    await this.ready;
    if (this.recoverySuspended) return;
    if (this.ctx.getWebSockets().length || (this.state.cabinetId && this.state.updatedAt > Date.now() - 86400000)) return;
    if (!this.cabinetId && cabinetId) this.cabinetId = cabinetId;
    await this.env.DB.prepare("DELETE FROM cabinet_directory WHERE cabinet_id = ?").bind(this.cabinetId).run();
    await this.env.DB.prepare("DELETE FROM player_cabinets WHERE cabinet_id = ?").bind(this.cabinetId).run();
    await this.ctx.storage.deleteAll();
    this.state = createCabinetState("");
    this.latestKeyframe = null;
    this.latestMotionFrame = null;
    this.eventsSinceKeyframe = [];
    this.eventBufferBytes = 0;
    this.pendingChallenge = null;
    this.challengeQueue = [];
    this.versusMatch = null;
    this.resultPlayerIds = [null, null];
    this.soloRun = null;
  }

  async alarm(): Promise<void> {
    await this.ready;
    try {
      if (!this.recoverySuspended) await this.sweepSessions();
      await this.expireIdleData();
    } finally {
      await this.scheduleNextAlarm();
    }
  }

  async activateSessionSweep(): Promise<void> {
    await this.ready;
    await this.scheduleNextAlarm();
  }

  private async sweepSessions(): Promise<void> {
    const sockets = this.ctx.getWebSockets().filter(socket => socket.readyState === WebSocket.OPEN
      && (this.attachment(socket).revoked || this.attachment(socket).playerId));
    if (!sockets.length) return;
    const snapshots = sockets.map(socket => ({ socket, attachment: this.attachment(socket) }));
    const hashes = [...new Set(snapshots.map(item => item.attachment.sessionHash).filter((hash): hash is string => Boolean(hash)))];
    const active = new Map<string, string>();
    let checkFailed = false;
    try {
      if (hashes.length) {
        const rows = await this.env.DB.prepare(
          `SELECT token_hash, player_id FROM player_sessions WHERE token_hash IN (${hashes.map(() => "?").join(",")})
           AND datetime(expires_at) > CURRENT_TIMESTAMP
           AND EXISTS (SELECT 1 FROM players WHERE id = player_sessions.player_id AND deletion_requested_at IS NULL)`,
        ).bind(...hashes).all<{ token_hash: string; player_id: string }>();
        for (const row of rows.results) active.set(row.token_hash, row.player_id);
      }
    } catch { checkFailed = true; }
    const revoked = snapshots.filter(item => item.attachment.revoked
      ? item.socket.readyState === WebSocket.OPEN && this.attachment(item.socket).clientId === item.attachment.clientId
      : this.liveConnection(item.attachment) && (checkFailed || !item.attachment.sessionHash || active.get(item.attachment.sessionHash) !== item.attachment.playerId));
    const results = await Promise.allSettled(revoked.map(item => this.disconnectRevokedSocket(item.socket)));
    const cleanupFailures = results.filter(result => result.status === "rejected").length;
    const summary = { checked: sockets.length, closed: revoked.length, checkFailed, cleanupFailures };
    if (checkFailed || cleanupFailures) console.warn("idle_session_sweep_incomplete", { checkFailed, cleanupFailures });
    if (this.env.APP_ENV === "staging" && (revoked.length || checkFailed || cleanupFailures)) recordIdleRevocation(this.env.SECURITY_EVENTS, summary);
  }

  private async scheduleNextAlarm(): Promise<void> {
    if (this.recoverySuspended) return;
    const authenticated = !this.recoverySuspended && this.ctx.getWebSockets().some(socket => socket.readyState === WebSocket.OPEN
      && (this.attachment(socket).revoked || this.attachment(socket).playerId));
    const next = authenticated ? Date.now() + SESSION_SWEEP_INTERVAL_MS
      : this.state.cabinetId ? Date.now() + 86400000 : null;
    const current = await this.ctx.storage.getAlarm();
    if (next !== null && (current === null || next < current)) await this.ctx.storage.setAlarm(next);
  }

  async activeAdmissionIds(): Promise<string[]> {
    await this.ready;
    return this.ctx.getWebSockets().filter(socket => socket.readyState === WebSocket.OPEN && !this.attachment(socket).revoked)
      .map(socket => this.attachment(socket).admissionId).filter((id): id is string => Boolean(id));
  }

  private async releaseAdmission(socket: WebSocket): Promise<void> {
    const id = this.attachment(socket).admissionId;
    if (id && this.env.ABUSE_GUARDS) {
      try { await this.env.ABUSE_GUARDS.getByName("admission").release(id, this.cabinetId); } catch { }
    }
  }

  private async persistState(): Promise<void> {
    this.syncDotWavePlayers();
    await this.ctx.storage.put("cabinet", {
      cabinetId: this.cabinetId,
      state: this.state,
      pendingChallenge: this.pendingChallenge,
      challengeQueue: this.challengeQueue,
      versusMatch: this.versusMatch,
      resultPlayerIds: this.resultPlayerIds,
      soloRun: this.soloRun,
    } satisfies StoredCabinetRoom);
    await syncCabinetDirectory(this.env.DB, this.state);
    await this.scheduleNextAlarm();
  }
}
