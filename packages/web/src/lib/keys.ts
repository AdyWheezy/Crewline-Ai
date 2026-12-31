/** Which keys were pressed, as text: 'j', '?', 'mod+k', 'mod+enter', 'g j'. `mod` is Ctrl, or Cmd on a Mac. */
export type KeyMap = Record<string, (event: KeyboardEvent) => void | false>;
export interface Pressed { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }

export function nameOf(e: Pressed): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta', 'Dead', 'Unidentified'].includes(e.key) || e.altKey) return null;
  const key = e.key === ' ' ? 'space' : e.key.toLowerCase();
  // For a letter, Shift is part of the name. For a sign it already made the sign, so it isn't.
  const shift = e.shiftKey && (key.length > 1 || key !== e.key) ? 'shift+' : '';
  return `${e.ctrlKey || e.metaKey ? 'mod+' : ''}${shift}${key}`;
}

/**
 * The page's keys. Later layers win, so what is open on top hears a key first; a handler that returns false lets it pass on.
 * Single keys never fire while someone is typing, and can be turned off altogether.
 */
export class Keys {
  #layers: (() => KeyMap)[] = [];
  #first: { key: string; at: number } | null = null;
  single = true;

  /** `read` gives the map as it is at that moment. `base` puts it under everything else. */
  add(read: () => KeyMap, base = false): () => void {
    if (base) this.#layers.unshift(read); else this.#layers.push(read);
    return () => { this.#layers = this.#layers.filter((m) => m !== read); };
  }
  /** Returns whether something used the key. */
  press(name: string, event: KeyboardEvent, typing: boolean, now = Date.now()): boolean {
    const combined = name.startsWith('mod+') || name === 'escape';
    if (!combined && (typing || !this.single)) { this.#first = null; return false; }
    const before = this.#first && now - this.#first.at < 1000 ? this.#first.key : null;
    this.#first = null;
    if (before && this.#run(`${before} ${name}`, event)) return true;
    if (this.#run(name, event)) return true;
    if (this.#layers.some((m) => Object.keys(m()).some((k) => k.startsWith(`${name} `)))) this.#first = { key: name, at: now };
    return false;
  }
  #run(name: string, event: KeyboardEvent): boolean {
    for (const layer of this.#layers.toReversed()) {
      const fn = layer()[name];
      if (fn && fn(event) !== false) return true;
    }
    return false;
  }
}
