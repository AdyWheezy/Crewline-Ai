import { RANK, type Member } from '@crewline/protocol';
import { Refused, type Caller, type Handlers, type Services } from '../ports.ts';
import { actor, type Outside } from './shared.ts';

/** You can only manage people below you. Otherwise an admin could sign in as the owner. */
function below(s: Services, id: string, by: Caller): Member {
  const them = s.store.must('member', id);
  if (them.id === by.member.id) throw new Refused(422, "You can't do that to yourself.");
  if (RANK[them.role] >= RANK[by.member.role]) throw new Refused(403, them.role === 'owner' ? 'Nobody can do that to the owner.' : 'Only the owner can do that to an admin.');
  return them;
}

export const people = ({ accounts, url }: Outside): Handlers => ({
  'me.update': ({ store }, { name }, by) => store.commit({ type: 'member.changed', text: `${by.member.name} is now ${name}`, actor: actor(by) }, (w) => w.set('member', store.must('member', by.member.id), { name })),

  'member.invite'(_, { role, label }, by) {
    if (RANK[role] > RANK[by.member.role]) throw new Refused(403, "You can't invite someone to do more than you can.");
    const { secret, expiresAt } = accounts.links.make({ kind: 'join', role, label, by: by.member.id });
    return { url: `${url()}/#join=${secret}`, expiresAt };
  },

  'member.invites': () => ({ invites: accounts.links.invites() }),
  'member.cancelInvite'(s, { id }, by) {
    const invite = accounts.links.invites().find((i) => i.id === id);
    if (!invite) throw new Refused(404, 'That invite was used or has ended already.');
    if (RANK[invite.role] > RANK[by.member.role]) throw new Refused(403, 'Only the owner can do that.');
    accounts.links.cancelInvite(id);
    return { ok: true as const };
  },

  'member.setRole'(s, { id, role }, by) {
    const them = below(s, id, by);
    if (RANK[role] < RANK[them.role]) accounts.links.dropBy(id);
    return s.store.commit({ type: 'member.changed', text: `${them.name} is now ${role === 'admin' ? 'an admin' : `a ${role}`}`, actor: actor(by) }, (w) => w.set('member', them, { role }));
  },

  'member.disable'(s, { id, disabled }, by) {
    const them = below(s, id, by);
    const now = s.store.commit({ type: 'member.changed', text: disabled ? `Removed ${them.name}` : `Let ${them.name} back in`, actor: actor(by) }, (w) => w.set('member', them, { disabledAt: disabled ? s.store.now().toISOString() : null }));
    if (disabled) { accounts.links.dropFor(id); accounts.links.dropBy(id); accounts.sessions.endAll(id); }
    return now;
  },

  'member.signInLink'(s, { id }, by) {
    const them = below(s, id, by);
    if (them.disabledAt) throw new Refused(422, `Let ${them.name} back in first.`);
    const { secret, expiresAt } = accounts.signInLink(id, by.member.id);
    return { url: `${url()}/#link=${secret}`, expiresAt };
  },
});
