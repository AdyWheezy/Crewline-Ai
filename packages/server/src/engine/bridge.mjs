#!/usr/bin/env node
// For engines that can only start a local MCP server: passes each line on to Crewline and brings the answer back.
// It knows nothing itself. The address and the token of the run come in the environment.
import { createInterface } from 'node:readline';

const { CREWLINE_URL: url, CREWLINE_TOKEN: token } = process.env;
if (!url || !token) { process.stderr.write('CREWLINE_URL and CREWLINE_TOKEN are needed.\n'); process.exit(1); }

let busy = 0, ended = false;
const done = () => { if (ended && !busy) process.exit(0); };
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
    if (!response.ok) throw new Error(response.status === 401 ? 'This run is over.' : `Crewline answered with ${response.status}.`);
    say(await response.json());
  } catch (err) {
    if (id !== null) say({ jsonrpc: '2.0', id, error: { code: -32000, message: `Crewline can't be reached: ${err.message}` } });
  } finally { busy--; done(); }
}).on('close', () => { ended = true; done(); });
