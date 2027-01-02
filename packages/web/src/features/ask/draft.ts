const KEY = 'crewline.ask';
/** What was being written survives a reload, in this tab only. */
export const draft = (): string => { try { return sessionStorage.getItem(KEY) ?? ''; } catch { return ''; } };
export const saveDraft = (text: string): void => { try { if (text) sessionStorage.setItem(KEY, text); else sessionStorage.removeItem(KEY); } catch { /* storage is off */ } };
