export const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n(${text.length - max} more characters left out)` : text);
export function oneLine(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
export const list = (items: string[]): string => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

const THANKS = String.raw`(?:many|much|big)?\s*(?:thanks|thank you|thx|cheers)(?: (?:so|very) much| a lot| again| all)*|great|nice|perfect|lovely|awesome|excellent|brilliant|wonderful|cool|super|well done|(?:great|good|nice|excellent) (?:job|work)|(?:that |this |it )?looks (?:good|great|nice)|lgtm`;
const GO_ON = 'ok|okay|yes|yep|yeah|sure|fine|please|(?:please )?(?:go on|go ahead|carry on|keep going|continue|proceed|resume)|sounds good';
const plain = (text: string): string => text.replace(/[\p{P}\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]/gu, ' ').replace(/\s+/g, ' ').trim();
const only = (text: string, words: string): boolean => text.length <= 120 && new RegExp(`^(?:(?:${words})(?: |$))+$`, 'i').test(plain(text));
/** Kind words and nothing else. Anything that might ask for something is not one. */
export const isThanks = (text: string): boolean => only(text, THANKS) || (!plain(text) && /\p{Extended_Pictographic}/u.test(text));
/** Says to carry on as it is, and nothing about what to do differently. */
export const isGoOn = (text: string): boolean => only(text, `${THANKS}|${GO_ON}`);

export const problem = (err: unknown): string => (err instanceof Error ? err.message : String(err));
export { isGlob, matches, matchesAny } from '@crewline/protocol';
