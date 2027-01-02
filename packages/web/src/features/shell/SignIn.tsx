import type { AuthSteps, Me } from '@crewline/protocol';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, signIn, whoAmI } from '../../lib/api.ts';
import { useApp } from '../../state/hooks.ts';
import { useTitle } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { CodeBlock } from '../../ui/CodeBlock.tsx';
import { Strand } from '../../ui/Strand.tsx';
import { TextField } from '../../ui/TextField.tsx';
import type { OneTimeLink } from './link.ts';

/** Every way in: a one-time link, an invite, the first owner, and email with a password. */
export default function SignIn({ link, onDone }: { link: OneTimeLink | null; onDone: () => void }) {
  const gate = useApp((s) => s.gate);
  useTitle('Sign in');
  useEffect(() => { document.title = 'Sign in - Crewline'; }, []);
  const next = gate?.next ?? 'link', team = gate?.edition === 'team' || next === 'password';
  return (
    <main className="flex min-h-dvh flex-col items-center bg-field px-5 pt-[16vh] pb-10 max-sm:pt-10">
      <div className="w-full max-w-sm">
        <div className="mb-10 flex items-center justify-between"><span className="text-read font-strong">Crewline</span><Strand width={96} strokes={[{ at: 4, end: 'main' }, { at: 2.4, end: 'none' }]} /></div>
        {link?.kind === 'join' ? <Join secret={link.secret} onDone={onDone} /> : link?.kind === 'link' ? <Link secret={link.secret} onDone={onDone} /> : next === 'setup' ? <Setup key={link?.secret} team={team} code={link?.secret} onDone={onDone} /> : <>
          {link && <p role="status" className="mb-6 border-l-2 border-line-strong pl-3 text-ink-2">That setup link was used already, so somebody owns this server.</p>}
          {next === 'password' ? <Password onDone={onDone} /> : <NeedLink />}
        </>}
      </div>
    </main>
  );
}

const Head = ({ title, children }: { title: string; children?: ReactNode }) => <><h1 className="text-title font-strong">{title}</h1>{children && <p className="mt-2 text-read text-ink-2">{children}</p>}</>;

function useStep<S extends keyof Omit<AuthSteps, 'sign-out'>>(step: S, onDone: (me: Me) => void) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<ApiError | null>(null);
  const send = async (input: AuthSteps[S]): Promise<void> => {
    setBusy(true); setError(null);
    try { onDone(await signIn(step, input)); } catch (e) { setError(e instanceof ApiError ? e : new ApiError('failed', 'Something went wrong. Try again.')); } finally { setBusy(false); }
  };
  /** The error for one field, or for the form when it belongs to none that is on screen. */
  const at = (field: string): string | null => (error?.field === field ? error.message : null);
  return { busy, error, send, at };
}
const Wrong = ({ error, fields = [] }: { error: ApiError | null; fields?: string[] }) => (error && !(error.field && fields.includes(error.field)) ? <p role="alert" className="text-ui text-fail">{error.message}</p> : null);
const values = (e: FormEvent<HTMLFormElement>): Record<string, string> => { e.preventDefault(); return Object.fromEntries([...new FormData(e.currentTarget)].map(([k, v]) => [k, String(v)])); };
const FORM = 'mt-6 flex flex-col gap-4';

function Link({ secret, onDone }: { secret: string; onDone: () => void }) {
  const [newPassword, setNewPassword] = useState(false);
  const { error, send } = useStep('link', (me) => (me.edition === 'team' ? setNewPassword(true) : onDone()));
  const sent = useRef(false);
  // A link works once, so it must not be spent twice.
  useEffect(() => { if (!sent.current) { sent.current = true; void send({ secret }); } });
  if (newPassword) return <NewPassword onDone={onDone} />;
  if (!error) return <p role="status" className="text-read text-ink-2">Signing you in</p>;
  return <><Head title="That link didn't work">{error.message}</Head><NewLink /><Button className="mt-6" onClick={onDone}>Go on without it</Button></>;
}
/** The command depends on how Crewline was started, and only the server knows. After a link that didn't work, nobody has asked it yet. */
const NewLink = () => {
  const known = useApp((s) => s.gate?.getLink), [asked, setAsked] = useState<string>();
  useEffect(() => { if (!known) whoAmI().catch((e: unknown) => { if (e instanceof ApiError) setAsked(e.refusal?.getLink); }); }, [known]);
  return <div className="mt-4"><p className="mb-2 text-ink-2">On the computer where Crewline runs, this prints a new one:</p><CodeBlock wrap text={known ?? asked ?? 'crewline link'} /></div>;
};
const NeedLink = () => <><Head title="You're signed out">Crewline signs you in with a link instead of a password.</Head><NewLink /></>;

function NewPassword({ onDone }: { onDone: () => void }) {
  const { busy, error, send, at } = useStep('new-password', onDone);
  return (
    <><Head title="Choose a new password">You're signed in. You can also do this later, in Settings.</Head>
      <form className={FORM} onSubmit={(e) => void send({ password: values(e).password! })}>
        <TextField label="New password" name="password" type="password" autoComplete="new-password" minLength={12} required autoFocus hint="At least 12 characters" error={at('password')} />
        <Wrong error={error} fields={['password']} />
        <div className="flex gap-2"><Button type="submit" look="main" busy={busy}>Save</Button><Button look="quiet" onClick={onDone}>Not now</Button></div>
      </form></>
  );
}
function Password({ onDone }: { onDone: () => void }) {
  const { busy, error, send } = useStep('password', onDone);
  return (
    <><Head title="Sign in" />
      <form className={FORM} onSubmit={(e) => { const v = values(e); void send({ email: v.email!, password: v.password! }); }}>
        <TextField label="Email" name="email" type="email" autoComplete="username" required autoFocus />
        <TextField label="Password" name="password" type="password" autoComplete="current-password" required />
        <Wrong error={error} />
        <Button type="submit" look="main" busy={busy}>Sign in</Button>
      </form>
      <p className="mt-6 text-small text-ink-3">Forgot it? Someone who runs this server can make you a sign-in link.</p></>
  );
}
function Setup({ team, code, onDone }: { team: boolean; /** From the link, so that nobody has to copy it. */ code?: string; onDone: () => void }) {
  const { busy, error, send, at } = useStep('setup', onDone);
  return (
    <><Head title="Make this server yours">{code ? 'Nobody has signed in here yet, so you become its owner.' : 'Nobody has signed in here yet. Crewline printed a code where it is running.'}</Head>
      <form className={FORM} onSubmit={(e) => { const v = values(e); void send({ code: v.code!.trim(), name: v.name!, ...(team ? { email: v.email!, password: v.password! } : {}) }); }}>
        <TextField label="Code" name="code" defaultValue={code} required autoFocus={!code} autoComplete="one-time-code" spellCheck={false} mono error={at('code')} />
        <TextField label="Your name" name="name" required autoFocus={!!code} autoComplete="name" maxLength={60} hint="Shown next to what you decide" error={at('name')} />
        {team && <>
          <TextField label="Email" name="email" type="email" required autoComplete="username" error={at('email')} />
          <TextField label="Password" name="password" type="password" required minLength={12} autoComplete="new-password" hint="At least 12 characters" error={at('password')} />
        </>}
        <Wrong error={error} fields={['code', 'name', 'email', 'password']} />
        <Button type="submit" look="main" busy={busy}>Start</Button>
      </form></>
  );
}
function Join({ secret, onDone }: { secret: string; onDone: () => void }) {
  const { busy, error, send, at } = useStep('join', onDone);
  return (
    <><Head title="Join the crew">You've been invited to work on this server. Choose how you sign in.</Head>
      <form className={FORM} onSubmit={(e) => { const v = values(e); void send({ secret, name: v.name!, email: v.email!, password: v.password! }); }}>
        <TextField label="Your name" name="name" required autoFocus autoComplete="name" maxLength={60} error={at('name')} />
        <TextField label="Email" name="email" type="email" required autoComplete="username" error={at('email')} />
        <TextField label="Password" name="password" type="password" required minLength={12} autoComplete="new-password" hint="At least 12 characters" error={at('password')} />
        <Wrong error={error} fields={['name', 'email', 'password']} />
        <Button type="submit" look="main" busy={busy}>Join</Button>
      </form></>
  );
}
