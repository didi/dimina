// Keep focus observation in the native container: DOM focus alone does not ask ArkWeb to show the IME.
function focusScript(onBlur: string): string {
  return `(() => {
  if (window.__diminaKeyboardFocus) return;
  const state = window.__diminaKeyboardFocus = { revision: 0 };
  document.addEventListener('focusin', () => {
    state.revision++;
    DiminaRenderBridge.requestKeyboard(state.revision);
  }, true);
  document.addEventListener('focusout', () => { state.revision++; ${onBlur} }, true);
})();`;
}

export const DMP_KEYBOARD_FOCUS_SCRIPT: string = focusScript('')

export function embeddedKeyboardFocusScript(webViewId: number): string {
  // Switching DOM inputs need not blur the ArkWeb view or resize the IME.
  // Reset synchronously, before the next input sends its own optional bottom.
  return focusScript(`if (window === window.top) DiminaRenderBridge.invoke({
    type: 'invokeAPI', target: 'container',
    body: { name: 'adjustPosition', bridgeId: ${webViewId}, params: {} }
  });`)
}

// All coordinates are in window-relative vp, before the Web content is moved.
export function embeddedKeyboardOverlap(top: number, height: number, windowHeight: number, inset: number): number {
  if (!Number.isFinite(top) || !Number.isFinite(height) || !Number.isFinite(windowHeight) || !Number.isFinite(inset) ||
    height <= 0 || windowHeight <= 0 || inset <= 0) return 0
  const keyboardTop = Math.max(0, windowHeight - inset)
  return Math.max(0, Math.min(top + height, windowHeight) - Math.max(top, keyboardTop))
}

export function embeddedKeyboardShift(bottom: number | undefined, overlap: number): number {
  if (bottom === undefined || !Number.isFinite(bottom)) return 0
  return Math.min(0, Math.max(0, bottom) - overlap)
}

export function keyboardFocusCheck(revision: number): string {
  return `(() => {
    const e = document.activeElement;
    if (window.__diminaKeyboardFocus?.revision !== ${revision} || !document.hasFocus()
      || !e || !e.isConnected || e.disabled || e.readOnly || e.inputMode === 'none'
      || !e.getClientRects().length) return false;
    return e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT'
      && ['text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(e.type));
  })()`;
}
