/**
 * One rule for "this is a phone or tablet": touch-first devices and iPads that report themselves as Macs.
 * Used for the render path, asset sizes and the frame governor, so that all of them agree.
 */
function detect(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return (
    /iPad|iPhone|iPod|CriOS|FxiOS|EdgiOS|Android/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1) ||
    (typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches))
  );
}

export const IS_PHONE = detect();
