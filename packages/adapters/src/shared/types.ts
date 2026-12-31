import type { EngineId } from '@crewline/protocol';

/** An engine somebody added themselves: any program that speaks the Agent Client Protocol. */
export interface CustomEngine { engine: EngineId; label: string; command: string; args: string[] }
