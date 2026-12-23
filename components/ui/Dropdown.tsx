import React, { useState, useRef, useEffect } from 'react';

interface DropdownProps {
  trigger: React.ReactNode;
  children: React.ReactNode;
  direction?: 'up' | 'down';
  align?: 'left' | 'right';
}

import ReactDOM from 'react-dom';

function getEnabledMenuItems(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled]):not([aria-disabled="true"])'),
  ).filter((el) => {
    if (el.hasAttribute('hidden')) return false;
    const style = typeof window !== 'undefined' ? window.getComputedStyle(el) : null;
    return !style || (style.display !== 'none' && style.visibility !== 'hidden');
  });
}

export const Dropdown: React.FC<DropdownProps> = ({ trigger, children, direction = 'down', align = 'right' }) => {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const initialFocusModeRef = useRef<'first' | 'last'>('first');
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const focusTrigger = React.useCallback(() => {
    const triggerEl = triggerRef.current?.querySelector<HTMLElement>(
      'button, a[href], [role="button"], [tabindex]:not([tabindex="-1"])',
    );
    triggerEl?.focus();
  }, []);

  // Handle click outside only while menu is open
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (
        triggerRef.current &&
        !triggerRef.current.contains(event.target as Node) &&
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  // Calculate position
  const updatePosition = React.useCallback(() => {
    if (isOpen && triggerRef.current && dropdownRef.current) {
      const triggerRect = triggerRef.current.getBoundingClientRect();
      const dropdownRect = dropdownRef.current.getBoundingClientRect();
      const scrollTop = window.scrollY || document.documentElement.scrollTop;
      const scrollLeft = window.scrollX || document.documentElement.scrollLeft;

      // Default: align right edge of dropdown with right edge of trigger
      let left = align === 'left'
        ? triggerRect.left + scrollLeft
        : triggerRect.right + scrollLeft - dropdownRect.width;

      // Default: appear below
      let top = triggerRect.bottom + scrollTop + 4;
      const effectiveDirection: 'up' | 'down' = direction;

      if (direction === 'up') {
        top = triggerRect.top + scrollTop - dropdownRect.height - 4;
      }

      // Auto-flip if dropdown would overflow viewport
      const viewportTop = scrollTop + 4;
      const viewportBottom = scrollTop + window.innerHeight - 4;
      const wouldOverflowBottom = top + dropdownRect.height > viewportBottom;
      const wouldOverflowTop = top < viewportTop;

      if (effectiveDirection === 'down' && wouldOverflowBottom) {
        const upTop = triggerRect.top + scrollTop - dropdownRect.height - 4;
        if (upTop >= viewportTop) {
          top = upTop;
        }
      } else if (effectiveDirection === 'up' && wouldOverflowTop) {
        const downTop = triggerRect.bottom + scrollTop + 4;
        if (downTop + dropdownRect.height <= viewportBottom) {
          top = downTop;
        }
      }

      // Safety check: prevent going off-screen left
      if (left < scrollLeft + 4) {
        left = scrollLeft + 4;
      }
      // Safety check: prevent going off-screen right
      if (left + dropdownRect.width > window.innerWidth + scrollLeft - 4) {
        left = window.innerWidth + scrollLeft - dropdownRect.width - 4;
      }

      setCoords({ top, left });
    }
  }, [isOpen, direction, align]);

  // Initial calculation and listeners
  React.useLayoutEffect(() => {
    if (isOpen) {
      updatePosition();
      window.addEventListener('scroll', updatePosition, true);
      window.addEventListener('resize', updatePosition);
      return () => {
        window.removeEventListener('scroll', updatePosition, true);
        window.removeEventListener('resize', updatePosition);
      };
    }
  }, [isOpen, updatePosition]);

  // ARIA menu keyboard navigation & focus management while open
  useEffect(() => {
    if (!isOpen) return;

    const items = getEnabledMenuItems(dropdownRef.current);
    if (items.length > 0) {
      const target = initialFocusModeRef.current === 'last' ? items[items.length - 1] : items[0];
      target.focus();
    }
    initialFocusModeRef.current = 'first';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setIsOpen(false);
        focusTrigger();
        return;
      }

      if (event.key === 'Tab') {
        setIsOpen(false);
        return;
      }

      const enabledItems = getEnabledMenuItems(dropdownRef.current);
      if (enabledItems.length === 0) return;

      const currentIdx = enabledItems.indexOf(document.activeElement as HTMLElement);

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % enabledItems.length;
        enabledItems[nextIdx].focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        const prevIdx = currentIdx <= 0 ? enabledItems.length - 1 : currentIdx - 1;
        enabledItems[prevIdx].focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        enabledItems[0].focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        enabledItems[enabledItems.length - 1].focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, focusTrigger]);

  const handleTriggerKeyDown = (event: React.KeyboardEvent, existingHandler?: React.KeyboardEventHandler) => {
    existingHandler?.(event);
    if (event.defaultPrevented) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      initialFocusModeRef.current = 'first';
      setIsOpen(true);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      initialFocusModeRef.current = 'last';
      setIsOpen(true);
    }
  };

  return (
    <>
       <div className="inline-block" ref={triggerRef}>
        {React.isValidElement<{
          onClick?: React.MouseEventHandler;
          onKeyDown?: React.KeyboardEventHandler;
          'aria-expanded'?: boolean;
          'aria-haspopup'?: string;
          tabIndex?: number;
        }>(trigger)
          ? React.cloneElement(trigger, {
              onClick: (e: React.MouseEvent) => {
                initialFocusModeRef.current = 'first';
                setIsOpen((prev) => !prev);
                // Call the original onClick if it exists
                if (trigger.props.onClick) {
                  trigger.props.onClick(e);
                }
              },
              onKeyDown: (e: React.KeyboardEvent) => handleTriggerKeyDown(e, trigger.props.onKeyDown),
              'aria-expanded': isOpen,
              'aria-haspopup': 'menu',
              tabIndex: 0,
            })
          : (
            <span
              onClick={() => {
                initialFocusModeRef.current = 'first';
                setIsOpen((prev) => !prev);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  initialFocusModeRef.current = 'first';
                  setIsOpen((prev) => !prev);
                  return;
                }
                handleTriggerKeyDown(e);
              }}
              tabIndex={0}
              role="button"
              aria-haspopup="menu"
              aria-expanded={isOpen}
            >
              {trigger}
            </span>
          )}
      </div>
      {isOpen && ReactDOM.createPortal(
        <div
          ref={dropdownRef}
          role="region"
          aria-label="Dropdown menu"
          style={{
            top: coords.top,
            left: coords.left,
            position: 'absolute',
            zIndex: 9999
          }}
          className="w-auto min-w-[14rem] rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-lg ring-1 ring-black/5 focus:outline-none"
          onClick={() => setIsOpen(false)}
        >
          <div className="py-1" role="menu" aria-orientation="vertical">
            {children}
          </div>
        </div>,
        document.body
      )}
    </>
  );
};

export const DropdownItem: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement>> = (props) => {
  return (
    <button
      {...props}
      className="block w-full text-left px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 focus:bg-slate-100 dark:focus:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed"
      role="menuitem"
    />
  );
};
