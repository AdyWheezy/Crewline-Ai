import { emptyState, withoutTree, ZERO, type Agent, type Candidate, type Capabilities, type CheckDef, type CheckResult, type Contract, type Counters, type Criterion, type Decision, type Engine, type EngineId,
  type Finding, type HoldKind, type Job, type Landing, type Member, type Message, type Phase, type Plan, type Probe, type Project, type Review, type Row, type Run, type Settings, type Snapshot, type Step, type TableName, type Tables, type Task } from '@crewline/protocol';

/**
 * Made-up work, so every screen can be designed and tested without a server. Used by /preview in development, never in a build.
 * All names, companies and code are fictional.
 */
export const SAMPLES = {
  busy: 'A full day: every kind of thing that can need you',
  quiet: 'Agents working, nothing needs you',
  still: 'Nothing working, nothing waiting',
  first: 'A project, and nothing asked for yet',
  empty: 'No project yet',
  bare: 'No project yet, and no engine is ready',
  team: 'Four people sharing one server',
  viewer: 'Someone who can only look',
  many: 'Three hundred jobs',
  demo: 'The demo, with its banner',
  lost: 'The connection is gone',
  frozen: 'Merging stopped because the main branch broke',
} as const;
export type SampleName = keyof typeof SAMPLES;

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
type Loose<T> = Omit<T, keyof Row> & Partial<Row>;

export function sample(name: SampleName = 'busy', now = Date.now()): Snapshot {
  const at = (msAgo: number): string => new Date(now - msAgo).toISOString();
  const state = emptyState();
  const add = <K extends TableName>(table: K, id: string, ageMs: number, row: Loose<Tables[K]>): Tables[K] => {
    const full = { id, version: 1, createdAt: at(ageMs), updatedAt: at(Math.min(ageMs, 2 * MIN)), ...row } as unknown as Tables[K];
    (state[table] as Record<string, Tables[K]>)[id] = full;
    return full;
  };

  const settings = add('settings', 'set_main', 40 * DAY, { maxRunning: 6, maxPerProject: 3, quietMinutes: 10, dailyBudgetUsd: null, instructions: '' }) as Settings;
  const team = name === 'team' || name === 'viewer';
  const me = add('member', 'mem_robin', 40 * DAY, { name: 'Robin Vale', email: team ? 'robin@example.com' : null, role: name === 'viewer' ? 'viewer' : 'owner', disabledAt: null, lastSeenAt: at(MIN) }) as Member;
  if (team) {
    add('member', 'mem_sam', 30 * DAY, { name: 'Sam Okoro', email: 'sam@example.com', role: 'admin', disabledAt: null, lastSeenAt: at(4 * MIN) });
    add('member', 'mem_ines', 20 * DAY, { name: 'Inês Duarte', email: 'ines@example.com', role: 'member', disabledAt: null, lastSeenAt: at(3 * HOUR) });
    add('member', 'mem_noor', 12 * DAY, { name: 'Noor Haddad', email: 'noor@example.com', role: 'viewer', disabledAt: null, lastSeenAt: at(2 * DAY) });
  }

  // ---------------------------------------------------------------- engines and crew
  const can = (p: Partial<Capabilities>): Capabilities => ({ resume: 'yes', approvals: 'interactive', systemPrompt: 'append', mcp: { stdio: true, http: true }, models: 'listed', steer: true, usage: 'per-model', cost: 'reported', readOnly: 'enforced', ignoresRepoConfig: 'yes', ...p });
  const probe = (p: Partial<Probe>, c: Partial<Capabilities> = {}): Probe => ({ installed: true, versionOk: true, auth: 'subscription', capabilities: can(c), models: [], problems: [], ...p });
  const engine = (id: EngineId, label: string, p: Probe, more: Partial<Engine> = {}): void => {
    add('engine', id, 40 * DAY, { engine: id, label, tier: 'supported', enabled: p.installed, config: {}, setup: { install: `npm install -g ${id}`, signIn: `${id} login`, docs: 'https://example.com/docs' }, probe: p, probedAt: at(20 * MIN), limits: [], ...more } as Loose<Engine>);
  };
  engine('claude', 'Claude', probe({ version: '3.4.1', models: [{ id: 'opus', label: 'Opus', efforts: ['medium', 'high'] }, { id: 'sonnet', label: 'Sonnet' }] }), { limits: [{ name: 'Five hours', status: 'warning', usedFraction: 0.82, resetsAt: at(-100 * MIN) }, { name: 'Week', status: 'ok', usedFraction: 0.31, resetsAt: at(-3 * DAY) }] });
  engine('codex', 'Codex', probe({ version: '1.22.0', models: [{ id: 'standard', label: 'Standard', efforts: ['low', 'medium', 'high'] }] }, { steer: false, cost: 'none' }), { limits: [{ name: 'Week', status: 'ok', usedFraction: 0.12 }] });
  engine('opencode', 'OpenCode', probe({ installed: false, auth: 'unknown', problems: [{ code: 'missing', message: "OpenCode isn't installed on this server.", fix: 'npm install -g @opencode/cli' }] }, { models: 'free-text' }));
  engine('demo', 'Demo', probe({ version: '2.0.0', auth: 'local' }, { cost: 'none' }), { tier: 'demo', enabled: name === 'demo' });
  const gone = (label: string, fix: string): Probe => probe({ installed: false, auth: 'unknown', problems: [{ code: 'not-installed', message: `${label} isn't installed, or Crewline can't find it.`, fix }] });
  engine('acp:gemini', 'Gemini CLI', gone('Gemini CLI', 'npm install -g @google/gemini-cli'), { tier: 'experimental', enabled: true, setup: { install: 'npm install -g @google/gemini-cli', docs: 'https://example.com/docs' } });
  engine('acp:goose', 'Goose', gone('Goose', 'See https://example.com/install'), { tier: 'experimental', enabled: true, setup: { install: 'See https://example.com/install', docs: 'https://example.com/docs' } });
  if (name === 'bare') {
    Object.assign(state.engine.claude!, { probe: gone('Claude', 'npm install -g claude'), limits: [] });
    Object.assign(state.engine.codex!, { enabled: true, probe: probe({ version: '1.22.0', auth: 'signed-out', problems: [{ code: 'signed-out', message: 'Codex is signed out.', fix: 'codex login' }] }), limits: [] });
  }
  if (name === 'busy' || name === 'team') {
    add('connection', 'con_github', 30 * DAY, { kind: 'github', label: 'GitHub', hint: '…x7Qd', baseUrl: null, ok: true, checkedAt: at(3 * HOUR), problem: null });
    add('connection', 'con_openai', 30 * DAY, { kind: 'openai', label: 'OpenAI', hint: '…88fA', baseUrl: null, ok: false, checkedAt: at(3 * DAY), problem: "OpenAI didn't accept this key." });
  }
  const agent = (id: string, who: string, role: Agent['role'], engineId: EngineId, model: string | null, more: Partial<Agent> = {}): void => {
    add('agent', id, 40 * DAY, { name: who, role, engine: engineId, model, effort: null, instructions: '', access: role === 'builder' ? 'workspace-write' : 'read-only', paused: false, archivedAt: null, ...more });
  };
  agent('agt_atlas', 'Atlas', 'builder', 'claude', 'opus');
  agent('agt_scout', 'Scout', 'builder', 'codex', 'standard');
  agent('agt_birch', 'Birch', 'builder', 'claude', 'sonnet', { paused: true });
  agent('agt_quill', 'Quill', 'reviewer', 'codex', 'standard', { effort: 'high' });
  agent('agt_wren', 'Wren', 'planner', 'claude', 'opus');

  const done = (): Snapshot => ({ seq: 4200, state, me, edition: team ? 'team' : 'solo', version: '2.0.0', demo: name === 'demo', settings });
  if (name === 'empty' || name === 'bare') { state.agent = {}; return done(); }

  // ---------------------------------------------------------------- projects
  const check = (id: string, label: string, command: string, required = true, approvedBy: string | null = 'mem_robin'): CheckDef => ({ id, name: label, command, required, timeoutSec: 600, version: 1, approvedBy });
  const project = (id: string, label: string, key: string, more: Partial<Project> = {}): void => {
    add('project', id, 38 * DAY, { name: label, key, source: { kind: 'remote', url: `https://git.example.com/fernhill/${label.toLowerCase().replace(/\W+/g, '-')}.git` }, defaultBranch: 'main', landing: 'merge',
      checkWith: { preset: 'important', protectedPaths: ['src/payments/**'], dependencies: true }, setup: { command: 'npm ci', approvedBy: 'mem_robin', timeoutSec: 600 },
      checks: [check('chk_test', 'Tests', 'npm test'), check('chk_types', 'Types', 'npm run typecheck'), check('chk_lint', 'Lint', 'npm run lint', false)], testPaths: ['**/*.test.ts'], exclusivePaths: ['package-lock.json'], notes: ['Money is always in cents.'],
      instructions: '', builderId: 'agt_atlas', reviewerId: 'agt_quill', plannerId: 'agt_wren', isDemo: name === 'demo', frozenReason: null, jobCount: 119, archivedAt: null, ...more });
  };
  project('prj_shop', 'Storefront', 'SHOP', name === 'frozen' ? { frozenReason: 'Tests failed on main after SHOP-117 merged.' } : {});
  if (name === 'first') return done();
  project('prj_app', 'Courier app', 'APP', { jobCount: 41, checks: [check('chk_apptest', 'Tests', 'npm test'), check('chk_appe2e', 'Browser tests', 'npm run e2e', false, null)] });

  // ---------------------------------------------------------------- jobs
  const usage = (input: number, output: number, costUsd: number | null): Job['usage'] => ({ input, output, cacheRead: input * 6, cacheWrite: Math.round(input / 3), costUsd, costBasis: costUsd === null ? null : 'provider-reported' });
  const crit = (id: string, text: string, proof: Criterion['proof'] = 'test'): Criterion => ({ id, text, proof });
  const contract = (goal: string, acceptance: Criterion[], more: Partial<Contract> = {}): Contract => ({ goal, acceptance, outOfScope: [], expectedPaths: [], provides: [], consumes: [], risk: 'normal', ...more });
  const planOf = (goal: string, tasks: [string, Contract, string[]?][], more: Partial<Plan> = {}): Plan => ({ version: 1, goal, acceptance: tasks.flatMap(([, c]) => c.acceptance), tasks: tasks.map(([title, c, dependsOn], i) => ({ key: `t${i + 1}`, title, contract: c, dependsOn: dependsOn ?? [] })), decisions: [], notDoing: [], approvedBy: 'mem_robin', ...more });
  const job = (id: string, num: number, ageMs: number, title: string, more: Partial<Job> = {}): Job => add('job', id, ageMs, { projectId: 'prj_shop', num, title, ask: title, state: 'active', ownerId: 'mem_robin', paused: false, planMode: 'auto', builderId: null, baseBranch: 'main', summary: null, plan: null, attachments: [], usage: usage(21_000, 4200, 0.42), budgetUsd: null, budgetTokens: null, doneAt: null, ...more });
  let n = 0;
  const task = (id: string, jobId: string, title: string, phase: Phase, more: Omit<Partial<Task>, 'hold'> & { hold?: [HoldKind, string, number?]; repairs?: number } = {}): Task => {
    const { hold, repairs, ...rest } = more, parent = state.job[jobId]!;
    const counters: Counters = { ...ZERO, attempts: phase === 'draft' || phase === 'ready' ? 0 : 1, repairs: repairs ?? 0 };
    return add('task', id, now - Date.parse(parent.createdAt) - 2 * MIN, {
      projectId: parent.projectId, jobId, num: ++n, title, contract: contract(title, [crit('a1', title)]), contractVersion: 1, phase, counters, dependsOn: [], builderId: 'agt_atlas', reviewerId: 'agt_quill',
      attemptId: null, candidateId: null, branch: phase === 'draft' || phase === 'ready' ? null : `crewline/${state.project[parent.projectId]!.key.toLowerCase()}-${parent.num}`, checklist: [], activity: null, activityAt: null, feedback: [],
      doneAt: phase === 'done' ? parent.doneAt ?? at(HOUR) : null, landedSha: phase === 'done' ? '9f2c1ab04d7e' : null, ...rest,
      hold: hold ? { kind: hold[0], reason: hold[1], since: at(hold[2] ?? 12 * MIN), until: null } : null,
    });
  };
  const run = (id: string, kind: Run['kind'], t: Task | null, jobId: string, agentId: string, ageMs: number, more: Partial<Run> = {}): Run => {
    const a = state.agent[agentId]!, over = more.status === 'ended';
    return add('run', id, ageMs, { kind, projectId: state.job[jobId]!.projectId, jobId, taskId: t?.id ?? null, attemptId: null, candidateId: null, agentId, agentName: a.name, engine: a.engine, model: a.model, epoch: 1, status: 'running', outcome: over ? 'completed' : null, error: null, failure: null,
      session: null, pid: null, leaseUntil: null, startedAt: at(ageMs), endedAt: over ? at(ageMs * 0.6) : null, lastEventAt: at(over ? ageMs * 0.6 : 40_000), steps: 14, usage: usage(12_000, 2600, a.engine === 'codex' ? null : 0.21), ...more });
  };
  const decide = (id: string, kind: Decision['kind'], ageMs: number, t: Task | null, jobId: string | null, title: string, detail: string, options: Decision['options'], more: Partial<Decision> = {}): Decision =>
    add('decision', id, ageMs, { kind, projectId: jobId ? state.job[jobId]!.projectId : 'prj_shop', jobId, taskId: t?.id ?? null, runId: null, candidateId: t?.candidateId ?? null, title, detail, options, suggested: options[0]?.id ?? null, allowText: true, payload: null, status: 'open', snoozedUntil: null, answer: null, ...more });
  const candidate = (id: string, t: Task, files: Candidate['files'], summary: string, more: Partial<Candidate> = {}): Candidate => add('candidate', id, 14 * MIN, {
    taskId: t.id, jobId: t.jobId, attemptId: `att_${t.id.slice(4)}`, n: 1, baseSha: '4c1e0b7f2a90', headSha: 'b81d3f6c5e22', treeSha: `tree${id}`, contractVersion: 1, summary, files, added: files.reduce((a, f) => a + f.added, 0), removed: files.reduce((a, f) => a + f.removed, 0),
    commits: 3, flags: [], claims: [], startHere: [], voided: false, ...more });
  const result = (id: string, t: Task, c: Candidate, checkId: string, label: string, status: CheckResult['status'], more: Partial<CheckResult> = {}): void => { add('check_result', id, 13 * MIN, { projectId: t.projectId, taskId: t.id, checkId, checkVersion: 1, name: label, treeSha: c.treeSha, on: 'candidate', status, flaky: false, reused: false, exitCode: status === 'pass' ? 0 : 1, ms: 41_200, tail: null, logId: 'log1', ...more }); };
  const review = (id: string, t: Task, c: Candidate, findings: Finding[], criteria: Review['criteria'], more: Partial<Review> = {}): void => { add('review', id, 12 * MIN, { taskId: t.id, candidateId: c.id, runId: `run_${id.slice(4)}`, reviewerId: 'agt_quill', reviewerName: 'Quill', engine: 'codex', round: 1, status: 'done', verdict: 'clear', criteria, findings, ...more }); };
  const landing = (id: string, t: Task, c: Candidate, ageMs: number, approvedBy: string | null, rule: string, more: Partial<Landing> = {}): void => { add('landing', id, ageMs, { projectId: t.projectId, taskId: t.id, candidateId: c.id, target: 'main', expectedBase: null, combinedSha: '9f2c1ab04d7e', status: 'landed', reason: null, approvedBy, rule, prUrl: null, revertedBy: null, landedAt: at(ageMs), ...more }); };
  const say = (id: string, jobId: string, ageMs: number, from: Message['from'], text: string, more: Partial<Message> = {}): void => { add('message', id, ageMs, { jobId, taskId: null, from, text, attachments: [], delivery: null, ...more }); };
  const ROBIN = { kind: 'person' as const, id: 'mem_robin', name: 'Robin Vale' }, ATLAS = { kind: 'agent' as const, id: 'agt_atlas', name: 'Atlas' }, CREW = { kind: 'system' as const, id: 'system', name: 'Crewline' };

  const asking = name === 'busy' || name === 'team' || name === 'viewer' || name === 'many' || name === 'demo' || name === 'lost' || name === 'frozen';
  if (asking) {
    // Ready to merge, with everything a review can show: shown, not shown, a finding, a flag.
    const taxGoal = contract('Round tax once on the order total', [crit('a1', 'Totals match the tax table for 1 to 50 items'), crit('a2', 'Refunds use the same rounding'), crit('a3', 'Old orders keep their saved totals', 'person')], { risk: 'high', expectedPaths: ['src/orders/**'] });
    job('job_tax', 101, 2 * HOUR, 'Fix tax rounding on multi-item orders', { ask: 'Orders with three or more items are sometimes 1 or 2 cents too high. The tax has to be rounded once, on the total. Refunds as well.', summary: 'Tax is now rounded once on the order total, not on each line. Orders with three or more items were up to 2 cents too high.', plan: planOf('Tax is right to the cent on every order', [['Round tax once, on the total', taxGoal], ['Same rounding for refunds', contract('Refunds', [crit('b1', 'Refunds use the same rounding')])]]), usage: usage(48_000, 9100, 1.12) });
    const taxTask = task('tsk_tax1', 'job_tax', 'Round tax once, on the total', 'approving', { contract: taxGoal, candidateId: 'cnd_tax1', attemptId: 'att_tax1', activity: 'Quill finished the review', activityAt: at(12 * MIN), checklist: [{ text: 'Find where tax is rounded', done: true }, { text: 'Round once on the total', done: true }, { text: 'Test 1 to 50 items', done: true }] });
    const c = candidate('cnd_tax1', taxTask, [{ path: 'src/orders/tax.ts', change: 'modified', added: 6, removed: 4 }, { path: 'src/orders/refund.ts', change: 'modified', added: 3, removed: 3 }, { path: 'src/orders/tax.test.ts', change: 'added', added: 54, removed: 0 }],
      'Tax is now rounded once on the order total, not on each line. Orders with three or more items were up to 2 cents too high.', { flags: ['protected-path'], claims: [{ criterionId: 'a1', checkId: 'chk_test', files: ['src/orders/tax.test.ts'], note: '' }, { criterionId: 'a2', checkId: 'chk_test', files: ['src/orders/refund.ts'], note: 'Uses the same function' }], startHere: [{ path: 'src/orders/tax.ts', why: 'The rounding itself' }] });
    // The new test was also run on the code as it was, where it fails. That is what makes the first line proven.
    result('res_tax0', taxTask, c, 'chk_test', 'Tests', 'pass', { on: 'base', treeSha: c.baseSha }); result('res_taxw', taxTask, c, 'chk_test', 'Tests', 'fail', { on: 'without', treeSha: withoutTree(c, state.project.prj_shop!.testPaths) });
    result('res_tax1', taxTask, c, 'chk_test', 'Tests', 'pass'); result('res_tax2', taxTask, c, 'chk_types', 'Types', 'pass', { ms: 8200 }); result('res_tax3', taxTask, c, 'chk_lint', 'Lint', 'fail', { tail: 'src/orders/tax.test.ts\n  12:7  warning  Unexpected any', ms: 2100 });
    review('rev_tax1', taxTask, c, [{ id: 'f1', severity: 'advice', file: 'src/orders/refund.ts', line: 18, claim: 'A refund made before this change could differ from the new total by one cent.', evidence: { kind: 'reasoning', detail: 'Saved refunds are recalculated when the order is opened.' }, topic: 'correctness', confirmed: null, answer: null, waivedBy: null }],
      [{ id: 'a1', met: true, evidence: 'The table test covers every count.' }, { id: 'a2', met: true, evidence: 'refund.ts calls orderTax' }, { id: 'a3', met: false, evidence: 'No test opens an old order.' }]);
    run('run_tax1', 'build', taxTask, 'job_tax', 'agt_atlas', 100 * MIN, { status: 'ended', candidateId: 'cnd_tax1', steps: 42 }); run('run_tax2', 'review', taxTask, 'job_tax', 'agt_quill', 20 * MIN, { status: 'ended', steps: 11 });
    const refund = task('tsk_tax2', 'job_tax', 'Same rounding for refunds', 'done', { candidateId: 'cnd_tax2' });
    landing('lnd_tax2', refund, candidate('cnd_tax2', refund, [{ path: 'src/orders/refund.ts', change: 'modified', added: 9, removed: 3 }], 'Refunds share the rounding.'), 40 * MIN, null, 'Small, low risk, and shown to work');
    say('msg_tax1', 'job_tax', 110 * MIN, ROBIN, 'Please keep the saved totals on old orders as they are.', { delivery: 'delivered' }); say('msg_tax2', 'job_tax', 108 * MIN, ATLAS, "Old orders keep `savedTotal`. I only changed how a **new** total is worked out, in `src/orders/tax.ts`."); say('msg_tax3', 'job_tax', 12 * MIN, CREW, 'Quill finished the review: 1 note, nothing blocking.');
    decide('dec_tax', 'land', 12 * MIN, taxTask, 'job_tax', 'Merge “Round tax once, on the total”?', 'Why you are asked: touches a protected path.\n\nWorth a look:\n- Touches a protected path', [{ id: 'merge', label: 'Merge' }, { id: 'changes', label: 'Ask for changes', needsText: true }, { id: 'drop', label: 'Leave it out', hint: 'The branch is kept for 14 days' }]);

    // A plan with a question in it.
    const search = (id: string, t: string, shown: string): Contract => contract(t, [crit(id, shown)]);
    job('job_search', 112, 46 * MIN, 'Move search to its own service', { state: 'plan_ready', ask: 'Search slows the whole shop down when the catalogue is rebuilt. Move it out.', plan: planOf('Rebuilding the catalogue no longer slows the shop', [['Search service with its own index', search('a1', 'A small service that answers searches from an index of its own.', 'It finds the same products as the shop does today')], ['Send catalogue changes to it', search('b1', 'The shop tells the service when a product is added, changed or removed.', 'A new price can be found within a minute'), ['t1']], ['Shop asks the new service', search('c1', 'The search box asks the service instead of the shop database.', 'Searching still works while the catalogue is rebuilt'), ['t1']], ['Fall back when search is down', search('d1', 'The shop uses its old search when the service does not answer.', 'With the service stopped, a search still gives results'), ['t3']], ['Remove the old index', search('e1', 'The old index and the job that rebuilt it are no longer needed.', 'Nothing in the shop reads the old index'), ['t2', 't3']]], { approvedBy: null, notDoing: ['Changing how results are ranked'], decisions: ['The shop calls it over HTTP, so it can be deployed by itself.'] }) });
    decide('dec_search', 'plan', 40 * MIN, null, 'job_search', 'The plan is ready: 5 tasks', 'Search moves out in five steps. The shop keeps working after each one.', [{ id: 'start', label: 'Start' }, { id: 'changes', label: 'Ask for changes', needsText: true }, { id: 'drop', label: 'Cancel the job' }], { payload: { planVersion: 1 } });

    job('job_login', 115, 70 * MIN, 'Let people sign in with a passkey');
    const login = task('tsk_login', 'job_login', 'Passkey sign-in', 'building', { hold: ['question', 'Atlas has a question', 6 * MIN], activity: 'Atlas asked a question', activityAt: at(6 * MIN) });
    run('run_login', 'build', login, 'job_login', 'agt_atlas', 60 * MIN, { status: 'ended' });
    decide('dec_login', 'question', 6 * MIN, login, 'job_login', 'Should a passkey replace the password, or work beside it?', 'If it replaces the password, people who lose their phone need another way in. Beside it is safer, and can be changed later.', [{ id: 'beside', label: 'Work beside it', hint: 'Safer. Suggested' }, { id: 'replace', label: 'Replace the password' }], { suggested: 'beside' });

    job('job_maps', 38, 35 * MIN, 'Show the courier on a map', { projectId: 'prj_app', ownerId: team ? 'mem_ines' : 'mem_robin' });
    const maps = task('tsk_maps', 'job_maps', 'Live courier position', 'building', { builderId: 'agt_scout', hold: ['permission', 'Scout wants to run a command', 3 * MIN] });
    run('run_maps', 'build', maps, 'job_maps', 'agt_scout', 30 * MIN);
    decide('dec_maps', 'permission', 3 * MIN, maps, 'job_maps', 'Allow Scout to do this?', 'This reaches the internet, so a person has to allow it.\n\ncurl -fsSL https://tiles.example.com/sample.zip -o fixtures/tiles.zip', [{ id: 'allow', label: 'Allow once' }, { id: 'allow_task', label: 'Allow for this task' }, { id: 'deny', label: "Don't allow" }], { runId: 'run_maps', payload: { command: 'curl -fsSL https://tiles.example.com/sample.zip -o fixtures/tiles.zip', cwd: 'courier-app' }, suggested: null });

    job('job_images', 109, 5 * HOUR, 'Make product pictures load faster', { budgetUsd: 5, usage: usage(210_000, 38_000, 4.96) });
    const images = task('tsk_images', 'job_images', 'Resize pictures on upload', 'building', { hold: ['stuck', 'The checks still fail after three repairs', 25 * MIN], repairs: 3, feedback: [{ from: 'check', text: 'Tests failed: resize keeps the colour profile', at: at(25 * MIN) }] });
    decide('dec_images', 'stuck', 25 * MIN, images, 'job_images', '“Resize pictures on upload” is stuck', 'The checks still fail after three repairs.\n\nThe last thing it was told:\nTests failed: resize keeps the colour profile', [{ id: 'retry', label: 'Try again' }, { id: 'hint', label: 'Give a hint', needsText: true }, { id: 'drop', label: 'Leave it out', hint: 'The branch is kept for 14 days' }]);
    decide('dec_e2e', 'check', 50 * MIN, null, null, 'Use “Browser tests” as a check?', 'Found in package.json. Crewline runs a check only after someone has approved its command.', [{ id: 'approve', label: 'Use it' }, { id: 'refuse', label: "Don't use it" }], { projectId: 'prj_app', allowText: false, payload: { command: 'npm run e2e', checkId: 'chk_appe2e' } });
  }
  if (name === 'frozen') decide('dec_frozen', 'frozen', 8 * MIN, null, null, 'Tests fail on main, so nothing merges', 'SHOP-117 merged 9 minutes ago and Tests failed on main right after. Work goes on, but merging waits.', [{ id: 'revert', label: 'Undo the last merge' }, { id: 'fix', label: 'Start a fix' }, { id: 'unfreeze', label: 'It works again' }], { allowText: false });

  if (name !== 'still') {
    job('job_carts', 116, 64 * MIN, 'Add saved carts to checkout', { usage: usage(96_000, 18_000, 2.31) });
    const doing: [string, string, Phase, string, Omit<Partial<Task>, 'hold'>?][] = [['a', 'Save a cart to the account', 'reviewing', 'Quill is reviewing the saved cart table'], ['b', 'Show saved carts at checkout', 'proving', 'Crewline is running the cart tests'], ['c', 'Merge two carts into one', 'building', 'Scout is writing the merge rules', { builderId: 'agt_scout' }], ['d', 'Tell people when a price changed', 'ready', 'Waiting for “Show saved carts at checkout”', { dependsOn: ['tsk_cartsb'] }]];
    doing.forEach(([k, title, phase, activity, more], i) => task(`tsk_carts${k}`, 'job_carts', title, phase, { activity, activityAt: at((i + 1) * 50_000), ...more }));
    run('run_carts', 'build', state.task.tsk_cartsc!, 'job_carts', 'agt_scout', 20 * MIN); run('run_cartsr', 'review', state.task.tsk_cartsa!, 'job_carts', 'agt_quill', 4 * MIN);

    job('job_speed', 114, 38 * MIN, 'Speed up product search');
    task('tsk_speed1', 'job_speed', 'Cache the filters', 'building', { repairs: 2, activity: 'A check failed twice. Atlas is fixing it before asking you', activityAt: at(2 * MIN), feedback: [{ from: 'check', text: 'Tests failed: filters keep their order', at: at(3 * MIN) }] });
    task('tsk_speed2', 'job_speed', 'Fewer queries on the list page', 'done');
    run('run_speed', 'build', state.task.tsk_speed1!, 'job_speed', 'agt_atlas', 9 * MIN);

    job('job_coupons', 118, 24 * MIN, 'Write tests for the coupon rules');
    task('tsk_coupons', 'job_coupons', 'Tests for the coupon rules', 'building', { builderId: 'agt_scout', activity: 'Scout edited src/coupons/rules.test.ts', activityAt: at(14 * MIN) });

    job('job_dark', 40, 3 * MIN, 'Dark theme for the delivery screen', { projectId: 'prj_app', state: 'planning', ownerId: team ? 'mem_sam' : 'mem_robin' });
    run('run_dark', 'plan', null, 'job_dark', 'agt_wren', 2 * MIN);
    job('job_export', 108, 9 * HOUR, 'Export orders to a spreadsheet', { paused: true });
    task('tsk_export', 'job_export', 'Export orders', 'building', { hold: ['paused', 'Paused by you', 4 * HOUR] });
    job('job_limit', 39, 80 * MIN, 'Translate the courier app into Welsh', { projectId: 'prj_app' });
    Object.assign(task('tsk_limit', 'job_limit', 'Welsh texts', 'building').hold = { kind: 'limit', reason: 'Usage limit reached', since: at(20 * MIN), until: at(-100 * MIN) });
  }

  // ---------------------------------------------------------------- merged
  const merged = (id: string, num: number, ago: number, title: string, tasks: number, size: [number, number], by: string | null, rule: string, more: Partial<Job> = {}): void => {
    job(id, num, ago + 3 * HOUR, title, { state: 'done', doneAt: at(ago), updatedAt: at(ago), summary: `${title}.`, ...more });
    for (let i = 0; i < tasks; i++) {
      const t = task(`tsk_${id.slice(4)}${i}`, id, tasks > 1 ? `${title}, part ${i + 1}` : title, 'done', { candidateId: `cnd_${id.slice(4)}${i}` });
      landing(`lnd_${id.slice(4)}${i}`, t, candidate(`cnd_${id.slice(4)}${i}`, t, [{ path: `src/${id.slice(4)}/part${i + 1}.ts`, change: 'modified', added: Math.round(size[0] / tasks), removed: Math.round(size[1] / tasks) }], title), ago, by, rule);
    }
  };
  merged('job_empty', 113, 2.2 * HOUR, 'Redesign the empty cart page', 3, [212, 87], null, 'Checks and review passed, and nothing was flagged');
  merged('job_docs', 111, 3 * HOUR, 'Document the checkout API', 1, [48, 2], null, 'Small, low risk, and shown to work');
  merged('job_sdk', 110, 20 * HOUR, 'Upgrade the payment SDK', 2, [38, 51], 'mem_robin', 'You approve every merge');
  merged('job_typo', 107, 2 * DAY, 'Fix the spelling on the returns page', 1, [3, 3], null, 'Small, low risk, and shown to work');
  merged('job_push', 37, 3 * DAY, 'Send a push message when the courier is near', 2, [320, 41], 'mem_robin', 'You approve every merge', { projectId: 'prj_app' });
  job('job_ai', 103, 6 * DAY, 'Suggest products from past orders', { state: 'dropped', doneAt: null });
  if (name === 'many') for (let i = 0; i < 300; i++) {
    const words = ['Fix', 'Add', 'Rework', 'Document', 'Speed up', 'Test'][i % 6]!, thing = ['the order list', 'stock alerts', 'the returns form', 'price history', 'the address book', 'gift cards', 'the admin menu'][i % 7]!;
    merged(`job_x${i}`, 500 + i, (4 + i) * DAY / 4, `${words} ${thing}`, 1 + (i % 3), [10 + i, i % 40], i % 2 ? 'mem_robin' : null, 'Small, low risk, and shown to work');
  }
  return done();
}

/** What an agent did in one run, for the work view. */
export function sampleSteps(runId: string, now = Date.now()): Step[] {
  const step = (n: number, kind: Step['kind'], title: string, more: Partial<Step> = {}): Step => ({ runId, n, at: new Date(now - (14 - n) * 45_000).toISOString(), kind, tool: null, name: null, title, body: null, status: kind === 'tool' ? 'ok' : null, exitCode: null, ms: kind === 'tool' ? 240 + n * 130 : null, ...more });
  if (runId === 'run_cartsr') return [
    step(1, 'notice', 'Started in a copy it can only read'), step(2, 'message', 'I start with what was asked: a cart has to survive signing out, and an old one must not come back.'),
    step(3, 'tool', 'Read db/migrations/018-saved-carts.sql', { tool: 'read', name: 'Read' }), step(4, 'tool', 'Read src/carts/save.ts', { tool: 'read', name: 'Read' }), step(5, 'tool', 'Read src/carts/save.test.ts', { tool: 'read', name: 'Read' }),
    step(6, 'message', 'The table keeps one cart for each person, so saving twice replaces the first. That is what the plan says.'),
    step(7, 'tool', 'npm test -- carts', { tool: 'execute', name: 'Bash', exitCode: 0, ms: 6100, body: '31 tests, 31 pass' }), step(8, 'note', 'Robin Vale: Look at what happens to an item that is no longer sold.'),
    step(9, 'tool', 'Search for “discontinued”', { tool: 'search', name: 'Grep', body: 'src/carts/save.ts:41' }), step(10, 'message', 'It is left out when the cart is opened again, and the customer is told. I am checking that a test covers it.'),
    step(11, 'tool', 'npm test -- carts/discontinued', { tool: 'execute', name: 'Bash', status: 'running', ms: null }),
  ];
  return [
    step(1, 'notice', 'Started in a clean copy of main'), step(2, 'message', "I'll look at how the total is worked out first."),
    step(3, 'tool', 'Read src/orders/tax.ts', { tool: 'read', name: 'Read' }), step(4, 'tool', 'Search for “round(”', { tool: 'search', name: 'Grep', body: 'src/orders/tax.ts:12\nsrc/orders/refund.ts:18' }),
    step(5, 'reasoning', 'Each line is rounded and then added up, so the error grows with the number of items.'), step(6, 'plan', 'Round once on the total'),
    step(7, 'tool', 'Edit src/orders/tax.ts', { tool: 'edit', name: 'Edit', body: '-  return items.reduce((t, i) => t + round(i.price * rate), 0)\n+  const net = items.reduce((t, i) => t + i.price, 0)\n+  return round(net * rate)' }),
    step(8, 'tool', 'npm test -- tax', { tool: 'execute', name: 'Bash', status: 'failed', exitCode: 1, ms: 8200, body: 'not ok 14 - 3 items at 7.25%\n  expected 1087, got 1088' }), step(9, 'message', 'One test expected the old total. The new number is right: 14.99 × 3 at 7.25% is 3.26.'),
    step(10, 'tool', 'npm test -- tax', { tool: 'execute', name: 'Bash', exitCode: 0, ms: 7900, body: '54 tests, 54 pass' }), step(11, 'note', 'Robin Vale: Please keep the saved totals on old orders as they are.'),
    step(12, 'tool', 'git commit -m "Round tax once, on the total"', { tool: 'execute', name: 'Bash', exitCode: 0 }), step(13, 'tool', 'npm test', { tool: 'execute', name: 'Bash', status: 'running', ms: null }),
  ];
}
export const SAMPLE_PATCH = `diff --git a/src/orders/tax.ts b/src/orders/tax.ts
--- a/src/orders/tax.ts
+++ b/src/orders/tax.ts
@@ -9,8 +9,9 @@ import { round } from './money.ts';
 
 /** Tax for a whole order, in cents. */
 export function orderTax(items: Item[], rate: number): number {
-  return items.reduce((t, i) => t + round(i.price * rate), 0);
+  const net = items.reduce((t, i) => t + i.price, 0);
+  return round(net * rate);
 }
 
-export const refundTax = (items: Item[], rate: number) =>
-  items.map((i) => round(i.price * rate));
+/** A refund is rounded the same way as the order it belongs to. */
+export const refundTax = (items: Item[], rate: number) => orderTax(items, rate);
`;
