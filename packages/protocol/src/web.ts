import type { Member } from './domain.ts';
import type { Edition } from './events.ts';

/**
 * What the browser and the server say to each other outside the commands and the socket frames.
 *
 *   POST /api/<command>   the input as JSON. 200 with the command's output as JSON (null when there is none)
 *   GET  /api/me          200 Me, or 401 Refusal with `next`: what the sign-in screen should show
 *   POST /auth/<step>     AuthStep. 200 Me and a cookie, except sign-out: 200 null
 *   GET  /files/<id>      an attachment. Pictures are shown, anything else is downloaded
 *   GET  /live            the WebSocket. It closes with 4401 after `bye: signed-out`
 *
 * Any answer that isn't 200 is a Refusal. Links carry their secret after the #, so it never reaches a log:
 *   /#link=<secret>   sign in          /#join=<secret>   accept an invite          /#setup=<code>   become the owner
 *
 * To answer a decision with words only, send `option: 'text'` with the text. It works where `allowText` is true.
 */
export interface Me {
  member: Member; edition: Edition; version: string; demo: boolean;
  /** What people type where Crewline runs to start the demo. It depends on how this one was started. */
  tryDemo: string;
}

export type RefusalCode = 'signed-out' | 'not-allowed' | 'not-found' | 'conflict' | 'invalid' | 'refused' | 'too-many' | 'too-large' | 'solo' | 'failed';
export interface Refusal {
  /** One plain sentence to show as it is. */
  error: string; code: RefusalCode;
  /** The field that was wrong, for example "checks.0.name". Only with 'invalid'. */
  field?: string;
  /** Seconds to wait. Only with 'too-many'. */
  retryAfter?: number;
  /** Only with 'signed-out'. 'setup': nobody owns this server yet, 'password': email and password, 'link': only a link from the terminal works. */
  next?: 'setup' | 'password' | 'link'; edition?: Edition;
  /** What prints a new sign-in link, where Crewline runs. Not with `next: 'setup'`, because starting it printed the code. */
  getLink?: string;
}

export interface AuthSteps {
  /** Swap a one-time link for a session. */
  link: { secret: string };
  password: { email: string; password: string };
  /** The first person. The code is printed where the server runs. Solo needs no email or password. */
  setup: { code: string; name: string; email?: string; password?: string };
  /** Accept an invite. */
  join: { secret: string; name: string; email: string; password: string };
  /** Set or change your password. `current` is needed unless you came in with a link in the last ten minutes. */
  'new-password': { current?: string; password: string };
  'sign-out': { everywhere?: boolean };
}
export type AuthStep = keyof AuthSteps;
export const LIVE_PATH = '/live';
export const SIGNED_OUT = 4401;
