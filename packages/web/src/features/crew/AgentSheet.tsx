import type { Agent, AgentRole } from '@crewline/protocol';
import { useState } from 'react';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { crew, engineOf } from '../../state/select.ts';
import { toast } from '../../state/toast.ts';
import { useCan } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { Combobox } from '../../ui/Combobox.tsx';
import { confirm } from '../../ui/confirm.ts';
import { Sheet } from '../../ui/Dialog.tsx';
import { Problem } from '../../ui/Quiet.tsx';
import { Select } from '../../ui/Select.tsx';
import { Field, TextArea, TextField } from '../../ui/TextField.tsx';
import { Options } from '../settings/parts.tsx';
import { ROLE } from './roles.ts';
import { engineWords, isReady, modelName, sortEngines } from './engines.ts';

const ROLES = (Object.keys(ROLE) as AgentRole[]).map((value) => ({ value, label: ROLE[value].name, hint: ROLE[value].about }));

/** Adds an agent, or changes one. `start` fills in a new one. */
export function AgentSheet({ agent, start, onClose }: { agent: Agent | null; start?: { engine?: string; model?: string }; onClose: () => void }) {
  const data = useApp((s) => s.data), demo = useApp((s) => s.demo), can = useCan('admin');
  const engines = sortEngines(Object.values(data.engine), demo), usable = [...engines.found, ...(agent && !engines.found.some((e) => e.engine === agent.engine) ? engines.missing.filter((e) => e.engine === agent.engine) : [])];
  const [name, setName] = useState(agent?.name ?? ''), [role, setRole] = useState<AgentRole>(agent?.role ?? 'builder');
  const [engineId, setEngine] = useState<string>(agent?.engine ?? start?.engine ?? (usable.find(isReady) ?? usable[0])?.engine ?? '');
  const [model, setModel] = useState(agent?.model ?? start?.model ?? ''), [effort, setEffort] = useState(agent?.effort ?? ''), [instructions, setInstructions] = useState(agent?.instructions ?? '');
  const [busy, setBusy] = useState(false), [error, setError] = useState<{ field: string | null; text: string } | null>(null);

  const engine = engineOf(data, engineId), models = engine?.probe?.models ?? [], efforts = models.find((m) => m.id === model)?.efforts ?? [];
  const free = engine?.probe?.capabilities.models === 'free-text', fixed = engine?.probe?.capabilities.models === 'fixed';
  const others = crew(data).filter((a) => a.id !== agent?.id && a.role === (role === 'reviewer' ? 'builder' : 'reviewer'));
  const same = role !== 'planner' && others.length > 0 && others.every((a) => a.engine === engineId);

  const save = async (): Promise<void> => {
    if (!name.trim()) return setError({ field: 'name', text: 'Give it a name.' });
    if (!engineId) return setError({ field: null, text: 'Choose an engine first.' });
    setBusy(true); setError(null);
    const r = await act('agent.save', { ...(agent ? { id: agent.id } : {}), name: name.trim(), role, engine: engineId, model: model.trim() || null, effort: efforts.includes(effort) ? effort : null, instructions: instructions.trim() }, { quiet: true });
    setBusy(false);
    if (!r.ok) return setError({ field: r.error.field, text: r.error.message });
    toast(agent ? `Saved ${r.value.name}` : `${r.value.name} joined the crew`);
    onClose();
  };
  const leave = async (): Promise<void> => {
    if (!agent || !(await confirm({ title: `Take ${agent.name} off the crew?`, about: 'What it did stays in the history. You can add another agent at any time.', yes: 'Take off the crew', danger: true }))) return;
    const r = await act('agent.archive', { id: agent.id, archived: true });
    if (r.ok) { onClose(); toast(`${agent.name} left the crew`, { undo: () => void act('agent.archive', { id: agent.id, archived: false }) }); }
  };
  const pick = (id: string): void => { setEngine(id); setModel(''); setEffort(''); };

  if (!can && agent) return (
    <Sheet open onClose={onClose} title={agent.name} about={ROLE[agent.role].about}>
      <dl className="grid grid-cols-[7rem_1fr] gap-y-2.5">
        {[['Role', ROLE[agent.role].name], ['Engine', engine?.label ?? agent.engine], ['Model', modelName(engine, agent.model)], ['Instructions', agent.instructions || 'None']].map(([k, v]) => <div key={k} className="contents"><dt className="text-ink-3">{k}</dt><dd className="whitespace-pre-wrap">{v}</dd></div>)}
      </dl>
    </Sheet>
  );
  return (
    <Sheet open onClose={onClose} title={agent ? agent.name : 'Add an agent'} about={agent ? undefined : 'A name, a job, and the engine that does the work.'} footer={<>
      {agent && <><Button look="quiet" onClick={() => void act('agent.pause', { id: agent.id, paused: !agent.paused })}>{agent.paused ? 'Carry on' : 'Pause'}</Button><Button look="quiet" className="mr-auto" onClick={() => void leave()}>Take off the crew</Button></>}
      <Button look="main" busy={busy} onClick={() => void save()}>{agent ? 'Save' : 'Add'}</Button>
    </>}>
      <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {error && !error.field && <Problem>{error.text}</Problem>}
        <TextField label="Name" value={name} maxLength={40} autoFocus={!agent} onChange={(e) => setName(e.target.value)} error={error?.field === 'name' ? error.text : null} autoComplete="off" />
        <div><p aria-hidden className="mb-1 font-mid">Role</p><Options label="Role" value={role} onChange={setRole} choices={ROLES} /></div>
        <Field label="Engine" hint={same ? (role === 'reviewer' ? 'Your builders use this engine too. A reviewer on another one catches different mistakes.' : 'Your reviewers use this engine too. Two different ones catch more mistakes.') : engine && !isReady(engine) ? 'It can join now, and starts work once this engine is ready.' : undefined}>
          {({ id }) => <Select id={id} value={engineId || null} onChange={pick} choices={usable.map((e) => ({ value: e.engine as string, label: e.label, hint: isReady(e) ? undefined : engineWords(e).word }))} />}
        </Field>
        {fixed ? null : (
          <Field label="Model" hint={free ? 'Pick one, or type the exact name.' : !models.length ? 'Crewline finds the models once the engine is ready.' : undefined}>
            {({ id }) => <Combobox key={engineId} id={id} free={free || !models.length} value={model} onChange={(m) => { setModel(m); setEffort(''); }} empty={free ? 'Press Tab to use what you typed' : 'No model has that name'}
              choices={[{ value: '', label: 'Usual model', hint: `Whatever ${engine?.label ?? 'the engine'} uses by itself. New models come with updates of its program` }, ...models.map((m) => ({ value: m.id, label: m.label, hint: [m.label === m.id ? null : m.id, m.contextTokens ? `${Math.round(m.contextTokens / 1000)}k tokens of room` : null].filter(Boolean).join(', ') || undefined }))]} />}
          </Field>
        )}
        {efforts.length > 0 && (
          <Field label="How hard it thinks" hint="More takes longer and uses more tokens.">
            {({ id }) => <Select id={id} value={efforts.includes(effort) ? effort : ''} onChange={setEffort} choices={[{ value: '', label: 'As usual' }, ...efforts.map((x) => ({ value: x, label: x.charAt(0).toUpperCase() + x.slice(1) }))]} />}
          </Field>
        )}
        <TextArea label="Instructions" value={instructions} minRows={4} maxRows={14} maxLength={8000} onChange={(e) => setInstructions(e.target.value)} hint="Only for this agent. For everyone, use Settings." placeholder={role === 'reviewer' ? 'Look at error handling first.' : role === 'planner' ? 'Keep tasks under a day of work.' : 'Follow the style of the code around it.'} />
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}
