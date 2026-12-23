import { useEffect, useRef } from 'react';

/**
 * Keyboard shortcuts.
 *
 * Combos look like "ctrl+s", "alt+n", "shift+?", "f2", "escape", "/".
 * "mod" = Ctrl on Windows/Linux, ⌘ on Mac.
 * By default shortcuts without a modifier are ignored while typing in an input,
 * so "/" or "n" never steal keystrokes from a form field. Pass { inInputs: true } to override.
 */
export interface HotkeyOptions {
  inInputs?: boolean;
  enabled?: boolean;
  /** Keep firing when a modal dialog is open (dialogs set data-modal-open on <body>). */
  inModal?: boolean;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function matches(e: KeyboardEvent, combo: string): boolean {
  const parts = combo.toLowerCase().split('+');
  const key = parts.pop()!;
  const want = new Set(parts.map((p) => (p === 'mod' ? (isMac ? 'meta' : 'ctrl') : p)));
  if (want.has('ctrl') !== e.ctrlKey) return false;
  if (want.has('alt') !== e.altKey) return false;
  if (want.has('meta') !== e.metaKey) return false;
  // shift is implied for symbols like "?"; only enforce when listed or for letters
  if (want.has('shift') !== e.shiftKey && (want.has('shift') || /^[a-z]$/.test(key))) return false;
  const k = e.key.toLowerCase();
  if (k === key) return true;
  // Alt+letter yields special characters on some layouts; fall back to the physical key
  if (/^[a-z0-9]$/.test(key) && e.code.toLowerCase() === (/[0-9]/.test(key) ? `digit${key}` : `key${key}`)) return true;
  return (key === 'esc' && k === 'escape') || (key === 'del' && k === 'delete') || (key === 'enter' && k === 'enter');
}

export const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
};

export function useHotkeys(map: Record<string, (e: KeyboardEvent) => void>, deps: unknown[] = [], opts: HotkeyOptions = {}) {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    if (opts.enabled === false) return;
    const handler = (e: KeyboardEvent) => {
      if (!opts.inModal && document.body.dataset.modalOpen) return;
      // an open dropdown owns Enter/Escape/arrows
      if ((e.target as HTMLElement | null)?.dataset?.comboboxOpen && ['Enter', 'Escape', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      // inside a lookup field Alt+N means "create a new record for this field", not "new record" for the page
      if ((e.target as HTMLElement | null)?.getAttribute?.('role') === 'combobox' && e.altKey && e.code === 'KeyN') return;
      // an open "used before" list closes on Esc instead of the page going back
      if ((e.target as HTMLElement | null)?.dataset?.suggestOpen && e.key === 'Escape') return;
      for (const [combo, fn] of Object.entries(ref.current)) {
        for (const c of combo.split(',').map((x) => x.trim())) {
          if (!matches(e, c)) continue;
          const hasMod = /(ctrl|alt|meta|mod)\+/.test(c) || /^f\d+$/.test(c) || c === 'esc' || c === 'escape';
          if (!opts.inInputs && !hasMod && isTyping(e.target)) continue;
          // Enter on a focused button or link does what that button says, not the page's shortcut
          if (c === 'enter' && ['BUTTON', 'A'].includes((e.target as HTMLElement | null)?.tagName ?? '')) continue;
          e.preventDefault();
          // the most recently mounted screen handles a key once; the layout's copy must not fire too
          e.stopImmediatePropagation();
          fn(e);
          return;
        }
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts.enabled, opts.inInputs, opts.inModal, ...deps]);
}

/** Human label for a combo, e.g. "mod+s" → "Ctrl+S". */
export const keyLabel = (combo: string) =>
  combo
    .split('+')
    .map((p) => (p === 'mod' ? (isMac ? '⌘' : 'Ctrl') : p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1)))
    .join('+');

/** Global shortcut reference, shown with F1. Screens add their own sections. */
export const SHORTCUTS: { section: string; items: [string, string][] }[] = [
  {
    section: 'Anywhere',
    items: [
      ['mod+k', 'Search: screens, buyers, products, PI / invoice numbers, actions'],
      ['mod+shift+n', 'New in the current section (new CI inside invoices, etc.); Alt+N also works on a form'],
      ['mod+\\', 'Collapse / expand the sidebar'],
      ['alt+c', 'Switch company'],
      ['f1', 'Show keyboard shortcuts'],
      ['mod+p', 'Print this screen (on a saved document: its PDF)'],
      ['alt+p', 'Print the packing list (on a saved commercial invoice)'],
      ['alt+h', 'Go to home'],
      ['alt+l', 'Log out'],
    ],
  },
  {
    section: 'Lists',
    items: [
      ['/', 'Search'],
      ['↑ ↓', 'Move between rows'],
      ['enter', 'Open the selected row'],
      ['alt+n', 'New record'],
      ['del', 'Delete the selected row'],
      ['pageup pagedown', 'Previous / next page'],
      ['alt+e', 'Export to Excel (CSV)'],
      ['alt+1 … alt+3', 'Filter: all / own / shared'],
    ],
  },
  {
    section: 'Forms',
    items: [
      ['enter', 'Next field (like Tally)'],
      ['shift+enter', 'Previous field'],
      ['mod+s', 'Save'],
      ['mod+enter', 'Save (works inside text boxes too)'],
      ['mod+z', 'Undo the last change (also recovers a deleted line or term)'],
      ['mod+shift+z / mod+y', 'Redo'],
      ['esc', 'Close / back'],
      ['alt+d', 'Save current values as defaults for new records'],
      ['f2', 'Open the dropdown of the focused lookup field'],
      ['alt+n', 'In a lookup field: add a new record to its list (port, product, shipping line…)'],
    ],
  },
  {
    section: 'Orders and purchases',
    items: [
      ['↑ ↓ enter', 'Choose an order folder and open it'],
      ['alt+1 … alt+5', 'In an order file: lots / documents / plan / purchases / money'],
      ['alt+o', "In an order's Purchases tab: new purchase order"],
      ['alt+i', "In an order's Purchases tab: new purchase invoice"],
      ['alt+n', 'New purchase order / purchase invoice (on their lists)'],
      ['alt+a', 'In a purchase order: add an item line'],
    ],
  },
  {
    section: 'Freight quotations',
    items: [
      ['alt+n', 'New enquiry (on the enquiry list)'],
      ['alt+1 … alt+5', 'Enquiry list: all / open / awarded / closed / cancelled'],
      ['↑ ↓ enter', 'Choose an offer or enquiry and open it'],
      ['alt+s', 'Send the rate request / ask more contacts'],
      ['alt+k', 'Check mail now'],
      ['alt+r', 'Remind everyone who has not replied'],
      ['alt+b', 'Book the selected offer'],
      ['alt+q', 'In a conversation: add or correct the quote'],
      ['alt+1 … alt+3', 'In a conversation: counter offer / reply / reminder'],
      ['mod+enter', 'Send the mail / save / confirm'],
      ['/', 'In a mail text: insert a value (port, rate, name…)'],
    ],
  },
];
