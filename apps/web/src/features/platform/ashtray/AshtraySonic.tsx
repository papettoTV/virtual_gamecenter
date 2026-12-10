import "./ashtray-sonic.css";

export function AshtrayButton({ used, connected, onThrow }: { used: boolean; connected: boolean; onThrow: () => void }) {
  return (
    <div className="platform-ashtray-action">
      <button type="button" className="platform-ashtray-button" data-used={used} disabled={used || !connected}
        aria-label={used ? "この筐体の灰皿は使用済み" : undefined} onClick={onThrow}>
        <span className="platform-ashtray-icon" aria-hidden="true" />
        {!used && <span><span className="platform-ashtray-phrase">灰皿を</span><span className="platform-ashtray-phrase">投げつける！</span></span>}
      </button>
    </div>
  );
}

export function AshtrayImpact() {
  return (
    <div className="platform-ashtray-impact" aria-hidden="true">
      <span className="platform-ashtray-trail" />
      <span className="platform-ashtray-disc"><i /><i /><i /><i /></span>
      <span className="platform-ashtray-burst"><i /><i /><i /></span>
    </div>
  );
}
