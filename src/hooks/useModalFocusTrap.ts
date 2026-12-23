import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getVisibleFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
    const style = typeof window !== 'undefined' ? window.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    return true;
  });
}

interface UseModalFocusTrapOptions {
  isOpen: boolean;
  containerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  preferInputFocus?: boolean;
  shouldRestoreFocusRef?: RefObject<boolean>;
}

/**
 * Manages WCAG 2.1 dialog keyboard behavior in a single ordered lifecycle:
 * captures the triggering element BEFORE moving focus into the modal,
 * traps Tab / Shift+Tab inside the dialog, closes on Escape, and restores
 * focus to the triggering element when the dialog closes.
 */
export function useModalFocusTrap({
  isOpen,
  containerRef,
  onClose,
  preferInputFocus = true,
  shouldRestoreFocusRef,
}: UseModalFocusTrapOptions): void {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const container = containerRef.current;
    const initialFocusables = getVisibleFocusableElements(container);
    if (initialFocusables.length > 0) {
      const preferred = preferInputFocus
        ? initialFocusables.find((el) => el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')
        : undefined;
      (preferred ?? initialFocusables[0]).focus();
    } else if (container) {
      container.focus();
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab') return;

      const activeContainer = containerRef.current;
      if (!activeContainer) return;

      const focusable = getVisibleFocusableElements(activeContainer);
      if (focusable.length === 0) {
        event.preventDefault();
        activeContainer.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const activeEl = document.activeElement;
      const isInside = activeEl instanceof Node && activeContainer.contains(activeEl);

      if (event.shiftKey) {
        if (!isInside || activeEl === first || activeEl === activeContainer) {
          event.preventDefault();
          last.focus();
        }
      } else if (!isInside || activeEl === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (
        (!shouldRestoreFocusRef || shouldRestoreFocusRef.current !== false) &&
        previouslyFocused &&
        previouslyFocused.isConnected
      ) {
        previouslyFocused.focus();
      }
    };
  }, [isOpen, containerRef, preferInputFocus, shouldRestoreFocusRef]);
}
