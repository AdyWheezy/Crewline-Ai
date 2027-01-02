import { useState } from 'react';
import { signIn, ApiError } from '../../lib/api.ts';
import { allowNotify, canNotify } from '../../lib/notify.ts';
import { act } from '../../state/act.ts';
import { leaveNow } from '../../state/boot.ts';
import { useApp, usePrefs } from '../../state/hooks.ts';
import { setPrefs } from '../../state/prefs.ts';
import { toast } from '../../state/toast.ts';
import { Button } from '../../ui/Button.tsx';
import { confirm } from '../../ui/confirm.ts';
import { Switch } from '../../ui/Switch.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { Edit, Item, Items, Options } from './parts.tsx';

export function You() {
  const me = useApp((s) => s.me)!, team = useApp((s) => s.edition === 'team'), theme = usePrefs((p) => p.theme), keys = usePrefs((p) => p.keys), notify = usePrefs((p) => p.notify), [no, setNo] = useState(!canNotify());
  const ask = async (on: boolean): Promise<void> => { const ok = on && (await allowNotify()); setPrefs({ notify: ok }); setNo(on && !ok); };
  return (
    <Items label="You">
      <Edit label="Your name" required max={60} value={me.name} onSave={(name) => act('me.update', { name }, { quiet: true })} hint={team ? 'Everyone on this server sees it.' : 'Used on the work you approve.'} />
      <Item label="Look" about="Only in this browser."><Options label="Look" value={theme} onChange={(t) => setPrefs({ theme: t })} choices={[{ value: 'system', label: 'Same as this device' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} /></Item>
      <Item label="Notifications" about="Only in this browser.">
        {no ? <p className="text-ink-2">This browser doesn't allow them here. You can change that in its settings for this site, and then load this page again.</p> : <Switch on={notify} onChange={(on) => void ask(on)} about="Only while Crewline is out of sight.">Tell me when something needs me</Switch>}
      </Item>
      <Item label="Keyboard" about="Only in this browser."><Switch on={keys} onChange={(on) => setPrefs({ keys: on })} about="Such as J and K to move between rows. Press ? to see them all.">Single-letter shortcuts</Switch></Item>
      {team && <Password />}
      {team && <Item label="Signed in elsewhere" about="Useful after you lost a phone or used someone else's computer."><Button onClick={() => void confirm({ title: 'Sign out everywhere?', about: 'This browser too. You can sign in again at once.', yes: 'Sign out everywhere' }).then((ok) => { if (ok) void leaveNow(true); })}>Sign out everywhere</Button></Item>}
    </Items>
  );
}

function Password() {
  const [open, setOpen] = useState(false), [current, setCurrent] = useState(''), [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const close = (): void => { setOpen(false); setCurrent(''); setPassword(''); setError(null); };
  const save = async (): Promise<void> => {
    if (password.length < 12) return setError('Use at least 12 characters.');
    setBusy(true); setError(null);
    try { await signIn('new-password', { current, password }); close(); toast('Your password is changed'); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'That did not work. Try again.'); } finally { setBusy(false); }
  };
  return (
    <Item label="Password">
      {!open ? <Button onClick={() => setOpen(true)}>Change your password</Button> : (
        <form className="flex max-w-sm flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <TextField label="Password now" type="password" autoComplete="current-password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
          <TextField label="New password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} error={error} hint="At least 12 characters. Your other devices are signed out." />
          <div className="flex gap-2"><Button type="submit" size="sm" look="main" busy={busy}>Change</Button><Button size="sm" look="quiet" onClick={close}>Cancel</Button></div>
        </form>
      )}
    </Item>
  );
}
