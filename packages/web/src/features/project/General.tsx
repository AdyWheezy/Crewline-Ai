import type { AgentRole, Project } from '@crewline/protocol';
import { useLocation } from 'wouter';
import { to } from '../../routes.ts';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { crew, engineName } from '../../state/select.ts';
import { prefs, setPrefs } from '../../state/prefs.ts';
import { toast } from '../../state/toast.ts';
import { useCan } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { confirm } from '../../ui/confirm.ts';
import { Select } from '../../ui/Select.tsx';
import { ROLE } from '../crew/roles.ts';
import { Edit, Item, Items, Options } from '../settings/parts.tsx';

export function General({ project: p }: { project: Project }) {
  const can = useCan('admin'), [, go] = useLocation(), save = (patch: Partial<Pick<Project, 'name' | 'defaultBranch'>>) => act('project.update', { id: p.id, ...patch }, { quiet: true });
  const local = p.source.kind === 'local', github = p.source.kind === 'remote' && /github/i.test(p.source.url);
  const keys = useApp((s) => Object.values(s.data.connection).some((c) => c.kind === 'github'));
  const away = async (): Promise<void> => {
    if (!(await confirm({ title: `Put ${p.name} away?`, about: 'It leaves the lists, and its history stays. Your repository is not touched. You can bring it back here.', yes: 'Put away' }))) return;
    const r = await act('project.archive', { id: p.id, archived: true });
    if (!r.ok) return;
    if (prefs.getState().projectId === p.id) setPrefs({ projectId: null });
    toast(`${p.name} is put away`, { undo: () => void act('project.archive', { id: p.id, archived: false }) });
    go(to.now());
  };
  return (
    <Items label="General">
      <Edit label="Name" value={p.name} required max={80} disabled={!can} onSave={(name) => save({ name })} hint={`Its jobs are numbered ${p.key}-1, ${p.key}-2 and so on.`} />
      <Item label="Source" about={local ? 'A folder where Crewline runs.' : 'Crewline keeps its own copy and pushes finished work back.'}><code className="block py-1.5 text-ink">{p.source.kind === 'local' ? p.source.path : p.source.url}</code></Item>
      <Edit label="Default branch" about="Where finished work goes." mono required value={p.defaultBranch} max={200} disabled={!can} onSave={(defaultBranch) => save({ defaultBranch })} />
      <Item label="When work is ready">
        <Options label="When work is ready" disabled={!can} value={p.landing} onChange={(landing) => void act('project.update', { id: p.id, landing }, { guess: [{ table: 'project', id: p.id, patch: { landing } }] })} choices={[
          { value: 'merge', label: `Merge it into ${p.defaultBranch}`, hint: local ? 'Crewline combines it with your latest work, runs the checks again, and moves the branch in your folder' : 'Crewline combines it with the latest version, runs the checks again, and pushes' },
          { value: 'pull_request', label: 'Open a pull request', hint: local ? 'Only for a project that comes from GitHub' : github ? (keys ? 'You merge it on GitHub' : 'You merge it on GitHub. This needs a GitHub key in Settings') : 'This only works with GitHub' },
        ]} />
      </Item>
      <Item label="Who does the work" about="You can still pick somebody else for one job.">
        <div className="flex flex-col gap-3">{(['builder', 'reviewer', 'planner'] as const).map((role) => <Who key={role} project={p} role={role} disabled={!can} />)}</div>
      </Item>
      {can && !p.isDemo && <Item label="Put away" about={p.archivedAt ? 'It takes no new jobs until you bring it back.' : 'For a project you are done with. Nothing is deleted.'}>
        {p.archivedAt ? <Button onClick={() => void act('project.archive', { id: p.id, archived: false })}>Bring it back</Button> : <Button onClick={() => void away()}>Put this project away</Button>}
      </Item>}
    </Items>
  );
}

const USUAL: Record<AgentRole, string> = { builder: 'Whoever is free', reviewer: 'Crewline picks one', planner: 'Crewline picks one' };
function Who({ project: p, role, disabled }: { project: Project; role: AgentRole; disabled: boolean }) {
  const data = useApp((s) => s.data), key = `${role}Id` as const, agents = crew(data).filter((a) => a.role === role);
  const set = (id: string): void => void act('project.update', { id: p.id, [key]: id || null }, { guess: [{ table: 'project', id: p.id, patch: { [key]: id || null } }] });
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1"><span className="w-20 text-ink-2">{ROLE[role].name}</span>
      <Select label={ROLE[role].name} className="w-64 max-w-full" disabled={disabled} value={p[key] ?? ''} onChange={set} choices={[{ value: '', label: USUAL[role] }, ...agents.map((a) => ({ value: a.id, label: a.name, hint: engineName(data, a.engine) }))]} />
    </div>
  );
}
