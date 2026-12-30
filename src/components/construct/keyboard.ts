"use client";

import { useEffect } from "react";

/**
 * Whether the focus was last moved with the keyboard. After a click the focus stays
 * on the button, but the person is looking at the drawing. `:focus-visible` cannot
 * tell the two apart: browsers switch it on with the first key that is pressed.
 */
let byKeyboard = false;

export const focusIsByKeyboard = () => byKeyboard;

function setByKeyboard(value: boolean) {
  byKeyboard = value;
  document.documentElement.toggleAttribute("data-keyboard", value);
}

export function useKeyboardFocus() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab") setByKeyboard(true);
    };
    const onPointer = () => setByKeyboard(false);
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("pointerdown", onPointer, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("pointerdown", onPointer, { capture: true });
    };
  }, []);
}

/**
 * Whether something else has already used this key. A button that was clicked until there was nothing
 * left for it to do keeps the focus and swallows every key, though it does nothing with them.
 */
export const isTaken = (event: KeyboardEvent): boolean => event.defaultPrevented && !(event.target as Element).closest?.('button[aria-disabled="true"]');

/** The panel follows the drawing a little later, so its elements come and go within so many frames. */
const SETTLED = 20;

/**
 * Removing a focused element drops the focus on the page as a whole. Call this right
 * after, with the places to go to in order of preference.
 */
export function moveLostFocus(...selectors: string[]) {
  if (!byKeyboard) return;
  let frames = SETTLED;
  const look = () => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    const place = lost ? selectors.map((s) => document.querySelector<HTMLElement | SVGElement>(s)).find((e) => e !== null) : undefined;
    if (place) place.focus();
    else if (--frames > 0) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
