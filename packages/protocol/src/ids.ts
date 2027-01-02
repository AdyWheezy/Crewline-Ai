import type { TableName } from './domain.ts';
const PREFIX: Record<TableName | 'step' | 'file', string> = { member: 'mem', project: 'prj', agent: 'agt', engine: 'eng', connection: 'con', job: 'job', task: 'tsk', attempt: 'att', run: 'run',
  candidate: 'cnd', check_result: 'res', review: 'rev', landing: 'lnd', decision: 'dec', message: 'msg', settings: 'set', step: 'stp', file: 'fil' };
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
let last = 0;
/** Sortable by time: 9 characters of clock, then 9 random. */
export function newId(table: keyof typeof PREFIX, now = Date.now()): string {
  last = Math.max(now, last + 1);
  let t = last, head = '';
  for (let i = 0; i < 9; i++) { head = ABC[t % 32] + head; t = Math.floor(t / 32); }
  const r = crypto.getRandomValues(new Uint8Array(9));
  return `${PREFIX[table]}_${head}${Array.from(r, (b) => ABC[b % 32]).join('')}`;
}
export const CHECK_ID = (): string => newId('step').replace('stp', 'chk');
