import { LeaveGameConfirmation } from "./LeaveGameConfirmation";
import { GameVersion } from "./GameVersion";
import { gameHost } from "../../game-sdk/game-host";
import { useRef } from "react";
import { useMobilePlay } from "./use-mobile-play";
import "./mobile-play.css";
import "./spectator-presence.css";
import type { GameDefinition } from "../../domain/game";
import { DebugPanel, getGameUI } from "../../games/ui-registry";
import { navigate } from "../../shared/navigation";
import { LiveShareButton, ResultShareButton } from "../sharing/ShareActions";
import { ResultFeedbackButton } from "../feedback/ResultFeedbackButton";
import { BuzzPauseOverlay } from "../../games/graze-duel/ui/BuzzPauseOverlay";

export interface GameScreenProps {
  game: GameDefinition;
}

export function GameScreen({ game }: GameScreenProps) {
  const screen = useRef<HTMLElement>(null);
  const play = useMobilePlay(screen);
  const tapReady = game.id === "buzz-barrier" && play.mobile && play.ready;
  const keyboardStart = game.id === "buzz-barrier" && !play.mobile && play.ready ? "Space" : undefined;
  const ui = getGameUI(game.id);
  const { FrameIntro, SetIntro, ResultPresentation, ResultSummaryAction, AfterFrame, TouchActions, Settings, FooterAction, RetryAction } = ui;
  return (
    <section ref={screen} data-ready-start-key={keyboardStart} data-tap-ready={tapReady || undefined} data-invite-only={play.inviteOnly || undefined} data-game-id={game.id} data-mobile-play={play.active || undefined} className={`game-screen is-hidden${ui.screenClassName ? ` ${ui.screenClassName}` : ""}`} id="game-screen">
      <div className="spectator-banner is-hidden" id="spectator-banner">
        <div>
          <strong id="spectator-view-label">観戦中</strong>
          <span id="spectator-status-text">プレイヤーのゲーム状態をリアルタイム表示しています。</span>
        </div>
        <div className="spectator-crowd" id="spectator-crowd" aria-live="polite">
          <span className="spectator-crowd-pulse" aria-hidden="true" />
          <strong id="spectator-count">観戦者 1人</strong>
        </div>
        <button
          className="spectator-share-button"
          type="button"
          onClick={() => window.dispatchEvent(new Event("request-cabinet-share"))}
        >
          このライブを共有
        </button>
        <button className="spectator-switch-button is-hidden" id="spectator-switch-player" type="button">
          プレイヤーBを見る
        </button>
      </div>
      <div className="versus-status is-hidden" id="versus-status" role="status">
        対戦者が待っています。ゲーム停止時に確認できます。
      </div>
      <DebugPanel hidden={ui.debugPanelHidden} />

      <div className="game-frame">
        <GameVersion game={game} />
        <div className="spectator-presence-edge" id="player-crowd-pulse" aria-hidden="true" />
        {game.id === "deep-sea-salvage" && <p id="salvage-paused-spectators" className="spectator-presence-caption salvage-paused-spectators" hidden />}
        {!play.inviteOnly && <button
          className="cabinet-share-button game-share-button"
          type="button"
          aria-label="観戦用画面を共有"
          title="観戦用画面を共有"
          onClick={() => window.dispatchEvent(new Event("request-cabinet-share"))}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="18" cy="5" r="3" />
            <circle cx="6" cy="12" r="3" />
            <circle cx="18" cy="19" r="3" />
            <path d="m8.7 10.7 6.6-4.2M8.7 13.3l6.6 4.2" />
          </svg>
        </button>}
        <canvas id="game" width="960" height="640" aria-label={`${game.title} game canvas`} />
        {tapReady && <section className="buzz-ready-guide" aria-label="操作と遊び方">
          <h2>READY</h2><h3>操作</h3><p>ゲーム画面をスライドして移動</p>
          <h3>遊び方</h3><p>弾をかすめてゲージをため、<br />無敵シールドをボスに当てよう。</p>
          <p>ゲーム画面をタップして開始</p>
        </section>}
        {game.id === "buzz-barrier" && <button id="versus-sound-toggle" className="victory-sound-toggle" type="button" aria-pressed="false" hidden>ミュート</button>}
        {tapReady && <button className="touch-button buzz-ready-trigger" type="button" aria-label="ゲーム開始" data-ready-start=""
          onKeyDown={event => event.stopPropagation()}
          onKeyUp={event => event.stopPropagation()}
          onClick={() => {
            if (!document.querySelector(".platform-overlay, .share-overlay, .platform-profile-menu")) gameHost.requestPlay("start");
          }}>
          <span className="buzz-ready-icon" aria-hidden="true">▶</span>
        </button>}
        {game.id === "buzz-barrier" && <BuzzPauseOverlay compact={play.mobile || play.active} />}
        <FrameIntro game={game} />
        <SetIntro game={game} />
        <div className="versus-overlay is-hidden" id="versus-overlay" role="dialog" aria-modal="true">
          <div className="versus-overlay-panel">
            <p className="eyebrow" id="versus-eyebrow">Versus</p>
            <h2 id="versus-title">対戦</h2>
            <p id="versus-message" />
            {game.id === "buzz-barrier" && <p id="buzz-versus-peak" className="spectator-presence-caption" hidden />}
            <strong className="versus-countdown is-hidden" id="versus-countdown" />
            <div className="versus-actions">
              <button id="versus-secondary" type="button">いいえ</button>
              <button id="versus-danger" className="is-hidden" type="button">拒否する</button>
              <button id="versus-primary" className="platform-primary-button" type="button">はい</button>
            </div>
            <ResultShareButton placement="versus-result" />
          </div>
          {game.id === "buzz-barrier" && <div id="buzz-ashtray-action" />}
        </div>
        {game.id === "buzz-barrier" && <div id="buzz-ashtray-effect" />}
        <div className="ranking-submit ranking-overlay" id="ranking-submit-panel">
          <h2 id="ranking-submit-heading">プレイ結果</h2>
          <ResultPresentation game={game} />
          <div className="ranking-result-summary">
            <div id="ranking-result">ゲーム終了時にスコアを登録できます。</div>
            <ResultSummaryAction game={game} />
          </div>
          <p id="ranking-status" role="status" />
          {game.id !== "deep-sea-salvage" && <div className="ranking-registration-section">
            <h3>ランキング</h3>
            <div className="ranking-form">
              <input id="ranking-name" type="hidden" />
              <div className="ranking-name-summary">
                <span>登録名</span>
                <strong id="ranking-name-display">読み込み中</strong>
              </div>
              <button id="ranking-submit" type="button" disabled>ランキングに登録</button>
            </div>
            <div className="ranking-user-registration" id="ranking-user-registration" hidden>
              <button
                id="ranking-user-register"
                type="button"
                onClick={() => window.dispatchEvent(new Event("request-user-registration"))}
              >
                ユーザー登録で名前を変更できます ›
              </button>
            </div>
            <div className="ranking-submit-list">
              <RankingTable bodyId="ranking-submit-list" label="登録後のスコアランキング" />
            </div>
          </div>}
          <div className="ranking-next-actions">
            <RetryAction game={game} />
            <button id="ranking-another-game" className="clear-restart-button" type="button" onClickCapture={event => { event.stopPropagation(); navigate("/"); }}>別のゲームを探す</button>
          </div>
          <div className="ranking-secondary-actions">
            <ResultShareButton />
            <ResultFeedbackButton />
          </div>
        </div>
      </div>

      {game.id === "buzz-barrier" && <BuzzPauseOverlay compact={play.mobile || play.active} actionsOnly />}
      <LeaveGameConfirmation />
      <LiveShareButton />
      {play.available && !play.active && <button className="mobile-play-toggle touch-button" type="button" onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); play.toggle(); }}>
        全画面でプレイ
      </button>}

      <AfterFrame game={game} />

      <div className="spectator-game-actions">
        <button id="spectator-game-back" className="secondary-button" type="button" onClickCapture={event => { event.stopPropagation(); navigate("/"); }}>ほかのゲームを見る</button>
      </div>

      <div className="touch-controls" aria-label="スマホ操作">
        <div className="touch-actions">
          {game.id === "buzz-barrier" && <div className="buzz-mobile-status" aria-label="ゲームステータス">
            <span data-buzz-status="score" /><span data-buzz-status="time" />
            <span data-buzz-status="level" /><span data-buzz-status="lives" />
            <div className="buzz-mobile-gauge" data-buzz-status="gauge" role="meter" aria-label="レベルアップゲージ" aria-valuemin={0} aria-valuemax={1} aria-valuenow={0}>
              <span className="buzz-mobile-gauge-fill" aria-hidden="true" />
            </div>
          </div>}
          <TouchActions game={game} />
          <button id="touch-pause" className="touch-button" type="button">一時停止</button>
          {game.id === "deep-sea-salvage" && play.active && play.paused && <button
            className="mobile-play-leave secondary-button"
            type="button"
            onClickCapture={event => { event.stopPropagation(); navigate("/"); }}
          >別のゲームをする</button>}
        </div>
      </div>
      <Settings game={game} />

      {game.id !== "deep-sea-salvage" && <section className="ranking-panel">
        <div className="ranking-list">
          <h2>スコアランキング</h2>
          <RankingTable bodyId="ranking-list" label="スコアランキング" />
        </div>
      </section>}

      <div className="game-footer-actions">
        <FooterAction game={game} />
        <button id="game-back-to-arcade" className="secondary-button" type="button" data-return-to-arcade="" onClickCapture={event => { event.stopPropagation(); navigate("/"); }}>別のゲームをする</button>
      </div>
    </section>
  );
}

function RankingTable({ bodyId, label }: { bodyId: string; label: string }) {
  return (
    <div className="ranking-table-scroll">
      <table className="ranking-table" aria-label={label}>
        <thead>
          <tr>
            <th scope="col">順位</th>
            <th scope="col">ユーザー名</th>
            <th scope="col">スコア</th>
            <th scope="col">日時</th>
          </tr>
        </thead>
        <tbody id={bodyId} />
      </table>
    </div>
  );
}
