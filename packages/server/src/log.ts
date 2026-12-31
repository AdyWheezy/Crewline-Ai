export type Level = 'info' | 'warn' | 'error';
export type Log = (level: Level, message: string, extra?: Record<string, unknown>) => void;
export interface LogOptions {
  /** Usually the vault's. Runs over the whole line, just before it is written. */
  redact?: (text: string) => string;
  write?: (line: string) => void;
  /** One JSON object per line, for log collectors. */
  json?: boolean;
  now?: () => Date;
}

const SECRET_NAME = /(secret|token|password|passwd|authorization|cookie|api_?key|private_?key|credential)s?$/i;

/** One line per thing that happened. Values are cut short and secrets are hidden, so a log can be shared when asking for help. */
export function createLog({ redact = (t) => t, write = (line) => { process.stderr.write(`${line}\n`); }, json = false, now = () => new Date() }: LogOptions = {}): Log {
  return (level, message, extra = {}) => {
    const at = now().toISOString();
    const facts = Object.entries(extra).filter(([, v]) => v !== undefined).map(([k, v]): [string, unknown] => [k, SECRET_NAME.test(k) ? '[hidden]' : plain(v)]);
    const line = json ? JSON.stringify({ at, level, message, ...Object.fromEntries(facts) })
      : [at, level.padEnd(5), oneLine(message), ...facts.map(([k, v]) => `${k}=${typeof v === 'string' && !/[\s"=]/.test(v) && v ? v : JSON.stringify(v)}`)].join(' ');
    // Logging must never be the thing that stops the server.
    try { write(redact(line)); } catch { /* nowhere left to say it */ }
  };
}

const oneLine = (text: string): string => text.replace(/[\r\n]+/g, ' | ');
const short = (text: string): string => (text.length > 2000 ? `${text.slice(0, 2000)}...` : text);
function plain(value: unknown): unknown {
  if (value instanceof Error) return short(value.stack ?? `${value.name}: ${value.message}`);
  if (typeof value === 'string') return short(value);
  if (typeof value !== 'object' || value === null) return typeof value === 'bigint' ? String(value) : value;
  try {
    const text = JSON.stringify(value, (k, v: unknown) => (k && SECRET_NAME.test(k) ? '[hidden]' : v instanceof Error ? v.message : typeof v === 'bigint' ? String(v) : v));
    return text.length > 2000 ? short(text) : JSON.parse(text);
  } catch { return '[unreadable]'; }
}
