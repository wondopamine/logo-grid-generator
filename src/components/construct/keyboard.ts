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
 * Removing a focused element drops the focus on the page as a whole. Call this right
 * after, with the places to go to in order of preference.
 */
export function moveLostFocus(...selectors: string[]) {
  if (!byKeyboard) return;
  requestAnimationFrame(() => {
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    for (const selector of selectors) {
      const element = document.querySelector<HTMLElement | SVGElement>(selector);
      if (!element) continue;
      element.focus();
      return;
    }
  });
}
