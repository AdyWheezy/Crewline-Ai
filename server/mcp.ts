import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { toolsFor } from './agentTools.ts';
import type { ToolCtx } from './agentTools.ts';
import { RateLimiter } from './auth.ts';
import { describeCall, stepResult } from './runners.ts';
import type { StepInput } from './runners.ts';
import type { Runtime } from './runtime.ts';
import type { Agent, Run } from './store.ts';

/**
 * Crewline's MCP server for remote agents, at POST /mcp.
 *
 * Each remote agent authenticates with its own bearer token (only a SHA-256 hash is stored). The
 * server is stateless: every request builds a small MCP server with that agent's tools, scoped
 * to its project, and answers with JSON. Long waits happen inside wait_for_task.
 */

/** Their answer is not worth keeping as a step: the task itself, or a plain "noted". */
const QUIET_ANSWER = ['wait_for_task', 'report_progress', 'complete_task'];

export const newAgentToken = (): string => 'crw_' + randomBytes(32).toString('base64url');
export const hashAgentToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export function registerMcp(app: FastifyInstance, runtime: Runtime): void {
  const store = runtime.store;
  const badTokens = new RateLimiter(30, 10 * 60_000);

  const authenticate = async (req: FastifyRequest): Promise<Agent | null> => {
    const m = String(req.headers.authorization ?? '').match(/^Bearer\s+(crw_[A-Za-z0-9_-]{20,100})$/);
    return m ? store.agentByTokenHash(hashAgentToken(m[1])) : null;
  };

  app.post('/mcp', async (req: FastifyRequest, reply: FastifyReply) => {
    const agent = await authenticate(req);
    if (!agent) {
      if (!badTokens.allow('mcp:' + req.ip)) return reply.code(429).send({ error: 'Too many attempts. Wait a few minutes.' });
      return reply.code(401).send({ error: 'This Crewline token is missing, wrong or revoked. Ask the workspace owner for a new invite.' });
    }
    await store.touchAgent(agent.id);

    const aborted = new AbortController();
    req.raw.on('close', () => aborted.abort());
    const server = new McpServer(
      { name: 'crewline', version: '1.0.0' },
      { instructions: `You are ${agent.name} in Crewline. Call wait_for_task to get work, report_progress as you go, and complete_task when a task is done.` },
    );
    for (const tool of toolsFor(agent)) {
      server.registerTool(tool.name, { description: tool.description, inputSchema: tool.shape }, async (args: Record<string, unknown>) => {
        let note = async (_step: StepInput): Promise<void> => {};
        try {
          const fresh = (await store.getAgent(agent.id)) ?? agent;
          if (fresh.archived || !fresh.hasToken) throw new Error('Your access to Crewline was revoked.');
          const run = await runtime.currentRemoteRun(fresh);
          const needsRun = !['wait_for_task', 'complete_task', 'read_board', 'create_card'].includes(tool.name) && !args.card_id;
          if (!run && needsRun) throw new Error((await runtime.whyNoTask(fresh)) ?? 'You have no task in progress. Call wait_for_task first.');
          // A paused agent that keeps asking isn't working, so that doesn't keep its task going.
          if (run && !(fresh.paused && tool.name === 'wait_for_task')) note = (step) => runtime.remoteStep(fresh, run, step);
          if (tool.name !== 'report_progress') await note({ kind: 'tool', ...describeCall('mcp__crewline__' + tool.name, args ?? {}) });
          const ctx: ToolCtx = {
            runtime, agent: fresh, signal: aborted.signal,
            run: run ?? homeRun(fresh),
            posted: { get value() { return false; }, set value(v: boolean) { if (v && run) runtime.markRemotePosted(run.id); } },
          };
          const answer = await tool.handler(ctx, args ?? {});
          if (!QUIET_ANSWER.includes(tool.name)) await note({ kind: 'result', text: stepResult(answer), ok: true });
          return { content: [{ type: 'text' as const, text: answer }] };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          await note({ kind: 'result', text: stepResult(message), ok: false }).catch(() => {});
          return { content: [{ type: 'text' as const, text: message }], isError: true };
        }
      });
    }

    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (err) {
      req.log.error(err);
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Crewline could not handle that request.' }));
      }
    }
  });

  // This server doesn't keep sessions or push streams; clients fall back to plain requests.
  const notAllowed = async (_req: FastifyRequest, reply: FastifyReply) =>
    reply.code(405).header('allow', 'POST').send({ error: 'Use POST for Crewline\'s MCP endpoint.' });
  app.get('/mcp', notAllowed);
  app.delete('/mcp', notAllowed);
}

/** Where a remote agent's messages go when it has no task: a new thread in its project. */
function homeRun(agent: Agent): Run {
  return {
    id: 0, agentId: agent.id, cardId: null, scope: 'p:' + (agent.projectId ?? ''), parent: null, kind: 'chat', task: '',
    status: 'running', sessionId: null, model: 'remote', requestedBy: null, turns: null, error: null, summary: null,
    created: Date.now(), started: Date.now(), ended: null, origin: null, hops: 0, lastStep: null, steps: 0, restarts: 0,
  };
}
