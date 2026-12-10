import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AshtrayButton, AshtrayImpact } from "./AshtraySonic";

export function createAshtrayPresentation(actionTarget: Element | null, effectTarget: Element | null) {
  let action: Root | undefined;
  let effect: Root | undefined;
  let shownMatch: string | undefined;
  return {
    showButton(used: boolean, connected: boolean, onThrow: () => void) {
      if (!actionTarget) return;
      action ??= createRoot(actionTarget);
      action.render(createElement(AshtrayButton, { used, connected, onThrow }));
    },
    play(matchId: string) {
      if (!effectTarget || shownMatch === matchId) return;
      shownMatch = matchId;
      effect ??= createRoot(effectTarget);
      effect.render(createElement(AshtrayImpact, { key: matchId }));
    },
    clearButton() {
      action?.render(null);
    },
    clear() {
      action?.render(null);
      effect?.render(null);
    },
    dispose() {
      action?.unmount();
      effect?.unmount();
    },
  };
}
