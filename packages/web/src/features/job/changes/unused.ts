/** In the build this stands in for the parts of the diff library that Crewline never uses: a second highlighter, and themes that aren't its own. */
const none = (): never => { throw new Error('This part is left out'); };
export class HighlightsHighlighter { constructor() { none(); } }
export const createOnigurumaEngine = none;
export default {};
