import { useEffect, useRef } from 'react';
import { useBlocker } from 'react-router';

/**
 * Guards a form with unsaved changes:
 *  - blocks in-app navigation (back arrow, sidebar links, Ctrl+K jumps, Esc) while `dirty`,
 *    so the caller can pop a Save / Don't save / Cancel dialog;
 *  - warns the browser on tab close / refresh / window close via `beforeunload`.
 * The localStorage draft (useFormCache) is the recovery net if they leave anyway.
 *
 * `dirty` is read through a ref, and `release()` clears it at once: a page that saves and then
 * navigates in the same tick (setDirty(false); navigate(...)) would otherwise still be blocked by
 * the previous render's `dirty`, popping "Save your changes?" for a record that is already saved.
 */
export function useUnsavedGuard(dirty: boolean) {
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirtyRef.current && currentLocation.pathname !== nextLocation.pathname);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  /** Call right after a successful save / delete, before navigating away. */
  const release = () => {
    dirtyRef.current = false;
  };
  return { ...blocker, release }; // copy: the router's idle blocker is a shared object
}
