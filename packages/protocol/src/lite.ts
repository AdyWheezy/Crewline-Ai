import type { LogEvent } from './events.ts';
export type { FileState, Flag } from './domain.ts';
/** A log entry without the rows it carried. */
export type LogEventLite = Omit<LogEvent, 'changes'>;
