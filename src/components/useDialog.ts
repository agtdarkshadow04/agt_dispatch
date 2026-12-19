import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/** The open dialogs, innermost last: only the innermost one handles Escape and Tab, so a dialog opened from another closes alone. */
const openDialogs: symbol[] = [];

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal behaviour shared by every dialog (A11Y-2): Escape closes, Tab is trapped, initial focus is set, focus returns
 * to the opener, page scroll is locked. A dialog opened from another one takes the keys until it closes. `active` is for dialogs that stay mounted while closed. `onClose` is read from a
 * ref, so a new callback on each render never re-runs the effect (which would move focus back to the opener and then
 * to the initial focus again).
 */
export function useDialog(
  dialogRef: RefObject<HTMLElement | null>,
  initialFocusRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  active = true,
) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (!active) return undefined;
    const token = Symbol('dialog');
    openDialogs.push(token);
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (keyEvent: KeyboardEvent) => {
      if (openDialogs[openDialogs.length - 1] !== token) return;
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault();
        onCloseRef.current();
        return;
      }
      if (keyEvent.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter((element) => !element.closest('[hidden]'));
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      // The dialog itself may hold focus (an initial focus on the container).
      if (keyEvent.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
        keyEvent.preventDefault();
        last.focus();
      } else if (!keyEvent.shiftKey && document.activeElement === last) {
        keyEvent.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    const frame = requestAnimationFrame(() => initialFocusRef.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', handleKeyDown);
      openDialogs.splice(openDialogs.indexOf(token), 1);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus();
    };
  }, [dialogRef, initialFocusRef, active]);
}
