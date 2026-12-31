import type { Role } from '@crewline/protocol';
import { createStore } from 'zustand/vanilla';
import { useEffect, useRef } from 'react';
import type { KeyMap } from '../lib/keys.ts';
import { Keys, nameOf } from '../lib/keys.ts';
import { useApp } from './hooks.ts';
import { prefs } from './prefs.ts';

/** What is open on top of the page, and its title. */
export const ui = createStore<{ menu: boolean; keys: boolean; title: string }>(() => ({ menu: false, keys: false, title: '' }));
export const openMenu = (): void => ui.setState({ menu: true });

/** The page's name in the browser tab. The count of what needs you is added in front. */
export function useTitle(title: string): void {
  useEffect(() => { ui.setState({ title }); }, [title]);
}

export const keys = new Keys();
const TYPING = 'input:not([type=checkbox]):not([type=radio]):not([type=button]), textarea, select, [contenteditable=true]';
const ON_TOP = '[role=dialog], [role=alertdialog], [role=menu], [role=listbox]';
export function listenForKeys(): () => void {
  const onKey = (e: KeyboardEvent): void => {
    const name = nameOf(e), from = e.target as HTMLElement | null;
    if (!name || e.defaultPrevented || e.isComposing) return;
    // An open menu or dialog has the keyboard to itself, except for Ctrl+K.
    if (name !== 'mod+k' && (from?.closest?.(ON_TOP) || document.querySelector('[role=dialog], [role=menu]'))) return;
    keys.single = prefs.getState().keys;
    if (keys.press(name, e, !!from?.closest?.(TYPING))) e.preventDefault();
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}
/** Adds keys while the component is on screen: `useKeys({ r: askForChanges, 'g j': … })`. What appeared last wins. Return false to pass. */
export function useKeys(map: KeyMap, { on = true, base = false } = {}): void {
  const now = useRef(map);
  now.current = map;
  useEffect(() => (on ? keys.add(() => now.current, base) : undefined), [on, base]);
}

const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };
/** Whether this person may do something that needs at least `role`. */
export const useCan = (role: Role): boolean => useApp((s) => !!s.me && RANK[s.me.role] >= RANK[role]);
