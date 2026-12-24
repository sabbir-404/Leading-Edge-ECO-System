import { useEffect, useRef } from 'react';

type ShortcutHandler = () => void;

interface ShortcutMap {
    [key: string]: ShortcutHandler;
}

/**
 * Global Keyboard Shortcut Hook
 * Uses a ref to hold the latest shortcuts so the event listener
 * is only added/removed ONCE, preventing listener accumulation.
 */
export const useKeyboardShortcuts = (shortcuts: ShortcutMap) => {
    // Always hold the latest shortcuts without re-registering the listener
    const shortcutsRef = useRef<ShortcutMap>(shortcuts);
    shortcutsRef.current = shortcuts;

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            const latestShortcuts = shortcutsRef.current;

            // Check if user is typing in an input/textarea/select
            const target = event.target as HTMLElement | null;
            const isInput = Boolean(
                target && (
                    target.tagName === 'INPUT' ||
                    target.tagName === 'TEXTAREA' ||
                    target.tagName === 'SELECT' ||
                    target.isContentEditable
                )
            );

            // Never navigate backward via global Escape while typing inside an input or while a modal/overlay is open
            if (event.key === 'Escape') {
                const hasOpenOverlay = Boolean(
                    document.querySelector('[role="dialog"], .modal-overlay, .le-make-modal-backdrop, .make-tutorial-overlay, .profile-modal-overlay')
                );
                if (!isInput && !hasOpenOverlay && latestShortcuts['Escape']) {
                    latestShortcuts['Escape']();
                }
                return;
            }

            // Other shortcuts shouldn't trigger if user is typing
            if (isInput) return;

            // Check combinations
            let keyStr = '';
            if (event.ctrlKey) keyStr += 'Ctrl+';
            if (event.altKey) keyStr += 'Alt+';
            if (event.shiftKey) keyStr += 'Shift+';
            keyStr += event.key;

            if (latestShortcuts[keyStr]) {
                event.preventDefault();
                latestShortcuts[keyStr]();
            } else if (latestShortcuts[event.key]) {
                event.preventDefault();
                latestShortcuts[event.key]();
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, []); // Empty deps — register listener ONCE, refs stay current
};
