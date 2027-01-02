import type { Engine } from '@crewline/protocol';
import { IconDots, IconRefresh } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'wouter';
import { useNow } from '../../lib/clock.ts';
import { cx } from '../../lib/cx.ts';
import { to } from '../../routes.ts';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { useCan } from '../../state/ui.ts';
import { Badge } from '../../ui/Badge.tsx';
import { Button } from '../../ui/Button.tsx';
import { IconButton } from '../../ui/IconButton.tsx';
import { Menu, MenuChoices, MenuItem, MenuLabel, MenuLine } from '../../ui/Menu.tsx';
import { StateMark } from '../../ui/StateMark.tsx';
import { Command, LINK, Out } from '../settings/parts.tsx';
import { KEYS, type KeyKind } from '../settings/keys.ts';
import { cannot, engineWords, howTo, isCustom, isReady, limitWords, signInWords } from './engines.ts';

/** Looks again at one engine. It starts the program, but never a model, so it costs nothing. */
export function CheckAgain({ engine, small = true, label = 'Check again' }: { engine: Engine; small?: boolean; label?: string }) {
  const [busy, setBusy] = useState(false), can = useCan('admin');
  if (!can) return null;
  return <Button size={small ? 'sm' : 'md'} busy={busy} icon={<IconRefresh size={14} />} onClick={() => { setBusy(true); void act('engine.check', { engine: engine.engine }).finally(() => setBusy(false)); }}>{label}</Button>;
}

/** One engine: whether it can work, how it is signed in, how much is left, what it can't do, and how to get it going. */
export function EngineRow({ engine: e, onEdit, brief }: { engine: Engine; /** Opens the form it was set up with. */ onEdit?: () => void; /** For the first run: only what is needed to start. */ brief?: boolean }) {
  const { mark, word } = engineWords(e), ready = isReady(e), how = signInWords(e), limits = ready ? e.limits : [], off = !e.enabled;
  const facts = [e.probe?.installed && e.probe.version && `Version ${e.probe.version}`, how].filter(Boolean).join('. ') || (isCustom(e) ? 'Added by you' : '');
  const no = e.probe?.installed ? cannot(e.probe.capabilities) : [];
  return (
    <li className="border-t py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
            <span className="font-mid">{e.label}</span>{e.tier === 'experimental' && <Badge>Experimental</Badge>}
            <span className={cx('inline-flex items-center gap-1.5', mark === 'fail' ? 'text-fail' : 'text-ink-2')}><StateMark mark={mark} />{word}</span>
          </p>
          {facts && <p className="text-small text-ink-3">{facts}</p>}
        </div>
        {!off && !brief && <CheckAgain engine={e} />}
        {!brief && <EngineMenu engine={e} onEdit={onEdit} />}
      </div>
      {limits.length > 0 && <Limits engine={e} />}
      {!off && <Fix engine={e} />}
      {!brief && no.length > 0 && (
        <details className="mt-2 text-small">
          <summary className="w-fit rounded-control text-ink-2 hover:text-ink pointer-coarse:min-h-11 pointer-coarse:py-3">What it can't do <span className="num text-ink-3">{no.length}</span></summary>
          <ul className="mt-1.5 flex max-w-[66ch] list-disc flex-col gap-1 pl-5 text-ink-2 marker:text-ink-3">{no.map((t) => <li key={t}>{t}</li>)}</ul>
        </details>
      )}
    </li>
  );
}

function Limits({ engine }: { engine: Engine }) {
  return (
    <ul aria-label={`Limits of ${engine.label}`} className="mt-2.5 grid max-w-2xl gap-x-8 gap-y-2.5 sm:grid-cols-2">
      {engine.limits.map((l) => <Limit key={l.name} limit={l} />)}
    </ul>
  );
}
function Limit({ limit: l }: { limit: Engine['limits'][number] }) {
  const words = useNow((now) => limitWords(l, now)), part = l.status === 'reached' ? 1 : l.usedFraction;
  return (
    <li className="text-small">
      <p className="flex flex-wrap justify-between gap-x-3"><span className="text-ink-2">{l.name}</span><span className={l.status === 'ok' ? 'text-ink-3' : 'font-mid text-ink'}>{words}</span></p>
      {part !== undefined && <span aria-hidden className="mt-1 block h-1 bg-line"><span className={cx('block h-full', l.status === 'ok' ? 'bg-ink-3' : 'bg-ink')} style={{ width: `${Math.min(100, Math.max(1, part * 100))}%` }} /></span>}
    </li>
  );
}

/** What is wrong and the exact command that puts it right. Signing in always happens in the engine's own program. */
export function Fix({ engine: e }: { engine: Engine }) {
  const problems = e.probe?.problems ?? [], team = useApp((s) => s.edition === 'team');
  if (!e.probe) return null;
  if (!e.probe.installed) {
    const way = howTo(e.setup.install), own = problems[0]?.message;
    return (
      <div className="mt-2 max-w-xl text-small text-ink-2">
        {isCustom(e) ? <p>{own}</p> : way && 'command' in way ? <><p className="mb-1.5">To install it, run this where Crewline runs:</p><Command text={way.command} /></> : way ? <p>Its makers explain <Out href={way.page}>how to install it</Out>.</p> : <p>{own}</p>}
        {!isCustom(e) && e.setup.signIn && <><p className="mt-2.5 mb-1.5">Then sign in, in its own program:</p><Command text={e.setup.signIn} /></>}
      </div>
    );
  }
  if (e.probe.auth === 'signed-out') return (
    <div className="mt-2 max-w-xl text-small text-ink-2">
      {e.setup.signIn ? <><p className="mb-1.5">Sign in with its own program, where Crewline runs. Crewline never sees your password or plan.</p><Command text={e.setup.signIn} /></> : <p>Sign in with its own program, where Crewline runs.</p>}
      {(e.engine === 'claude' || e.engine === 'codex') && <p className="mt-2">Or <Link href={to.settings('keys')} className={LINK}>use an API key</Link>. {team && 'A plan is for one person, so a shared server should use a key.'}</p>}
    </div>
  );
  if (!problems.length) return null;
  return <ul className="mt-2 flex max-w-xl flex-col gap-2 text-small text-ink-2">{problems.map((p) => <li key={p.code}><p>{p.message}</p>{p.fix && <Command text={p.fix} className="mt-1.5" />}</li>)}</ul>;
}

function EngineMenu({ engine: e, onEdit }: { engine: Engine; onEdit?: () => void }) {
  const owner = useCan('owner'), demo = useApp((s) => s.demo), connections = useApp((s) => s.data.connection);
  const keys = Object.values(connections).filter((c) => c.kind !== 'github' && c.kind !== 'openai-compatible'), picks = e.engine !== 'claude' && e.engine !== 'codex' && keys.length > 0;
  const save = (patch: { enabled?: boolean; provider?: string }): void => void act('engine.save', { engine: e.engine, enabled: e.enabled, ...patch });
  return (
    <Menu align="end" trigger={<IconButton size="sm" label={`More about ${e.label}`}><IconDots size={16} /></IconButton>}>
      {owner && !demo && onEdit && <MenuItem onClick={onEdit}>{isCustom(e) ? 'Change how it starts' : 'Change the model server'}</MenuItem>}
      {owner && !demo && <MenuItem onClick={() => save({ enabled: !e.enabled })} hint={e.enabled ? 'Its agents wait until it is on again' : undefined}>{e.enabled ? 'Turn off' : 'Turn on'}</MenuItem>}
      {e.setup.docs && <MenuItem onClick={() => window.open(e.setup.docs, '_blank', 'noreferrer')}>Read its documentation</MenuItem>}
      {e.setup.terms && <MenuItem onClick={() => window.open(e.setup.terms, '_blank', 'noreferrer')}>Read its terms</MenuItem>}
      {owner && !demo && picks && <><MenuLine /><MenuLabel>Which key it may use</MenuLabel>
        <MenuChoices label="Which key it may use" value={e.config.provider ?? ''} onChange={(provider) => save({ provider })} choices={[{ value: '', label: 'None', hint: 'It uses its own sign-in' }, ...keys.map((c) => ({ value: c.kind as string, label: KEYS[c.kind as KeyKind].name }))]} /></>}
    </Menu>
  );
}
