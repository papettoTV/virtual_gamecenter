import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { FLING_SAMPLE_MS, flingDirection, flingExit, type FlingSample, type Point } from "./fling";
import "./ashtray-sonic.css";

const FLIGHT_MS = 260;
const RETURN_MS = 150;
const CONFIRM_MS = 2200;

type Drag = { pointer: number; start: FlingSample; home: Point; recent: FlingSample[] };
type Motion = { from: Point; to?: Point; duration?: number };

function sample(event: PointerEvent): FlingSample {
  return { x: event.clientX, y: event.clientY, time: event.timeStamp };
}

function position(drag: Drag, point: Point): Point {
  return { x: drag.home.x + point.x - drag.start.x, y: drag.home.y + point.y - drag.start.y };
}

export function AshtrayButton({ used, connected, onThrow }: { used: boolean; connected: boolean; onThrow: () => void }) {
  const active = useRef<Drag | null>(null);
  const motionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [motion, setMotion] = useState<Motion | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => () => {
    clearTimeout(motionTimer.current);
    clearTimeout(confirmTimer.current);
  }, []);

  function animate(from: Point, to: Point, duration: number) {
    clearTimeout(motionTimer.current);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setMotion(null);
      return;
    }
    setMotion({ from, to, duration });
    motionTimer.current = setTimeout(() => setMotion(null), duration);
  }

  function begin(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || active.current || !connected || used || pending) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const start = sample(event);
    const home = { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
    event.currentTarget.setPointerCapture(event.pointerId);
    clearTimeout(motionTimer.current);
    active.current = { pointer: event.pointerId, start, home, recent: [start] };
    setMotion({ from: home });
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const drag = active.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    const point = sample(event);
    drag.recent = drag.recent.filter(previous => point.time - previous.time <= FLING_SAMPLE_MS);
    drag.recent.push(point);
    setMotion({ from: position(drag, point) });
  }

  function finish(event: PointerEvent<HTMLButtonElement>, cancelled: boolean) {
    const drag = active.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    active.current = null;
    if (cancelled) {
      setMotion(null);
      return;
    }
    const release = sample(event);
    const from = position(drag, release);
    const direction = connected && !used ? flingDirection(drag.start, drag.recent, release) : null;
    if (!direction) {
      animate(from, drag.home, RETURN_MS);
      return;
    }
    animate(from, flingExit(from, direction, { width: window.innerWidth, height: window.innerHeight }), FLIGHT_MS);
    setPending(true);
    confirmTimer.current = setTimeout(() => setPending(false), CONFIRM_MS);
    onThrow();
  }

  const travelling = motion && {
    left: motion.from.x,
    top: motion.from.y,
    "--travel-x": `${(motion.to?.x ?? motion.from.x) - motion.from.x}px`,
    "--travel-y": `${(motion.to?.y ?? motion.from.y) - motion.from.y}px`,
    "--travel-time": `${motion.duration ?? 0}ms`,
  } as CSSProperties | null;

  return (
    <div className="platform-ashtray-action">
      {!used && <button type="button" className="platform-ashtray-button" data-travelling={Boolean(motion) || pending}
        disabled={!connected || pending} aria-label="灰皿をドラッグして投げる"
        onPointerDown={begin} onPointerMove={move} onPointerUp={event => finish(event, false)}
        onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)}>
        <span className="platform-ashtray-icon" aria-hidden="true" />
      </button>}
      {travelling && createPortal(
        <span aria-hidden="true" className="platform-ashtray-travelling" data-animate={Boolean(motion?.to)} style={travelling}>
          <span className="platform-ashtray-icon" />
        </span>,
        document.body,
      )}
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
