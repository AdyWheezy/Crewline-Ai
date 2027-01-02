#!/usr/bin/env node
// For engines that can only start a local MCP server: passes each line on to Crewline and brings the answer back.
// It knows nothing itself. The address and the token of the run come in the environment.
import { createInterface } from 'node:readline';

const { CREWLINE_URL: url, CREWLINE_TOKEN: token } = process.env;
if (!url || !token) { process.stderr.write('CREWLINE_URL and CREWLINE_TOKEN are needed.\n'); process.exit(1); }

let busy = 0, ended = false;
// It ends by itself when nothing is left to do. Node on Windows can crash when it's told to end right after a request, so that is only for when something hangs.
const done = () => { if (ended && !busy) setTimeout(() => process.exit(0), 3000).unref(); };
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return;
  let id = null;
  busy++;
  try {
    const message = JSON.parse(line);
    id = message.id ?? null;
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` }, body: line });
    if (response.status === 202) return;
    if (!response.ok) await response.body?.cancel();
    if (!response.ok) throw new Error(response.status === 401 ? 'This run is over.' : `Crewline answered with ${response.status}.`);
    say(await response.json());
  } catch (err) {
    if (id !== null) say({ jsonrpc: '2.0', id, error: { code: -32000, message: `Crewline can't be reached: ${err.message}` } });
  } finally { busy--; done(); }
}).on('close', () => { ended = true; done(); });
