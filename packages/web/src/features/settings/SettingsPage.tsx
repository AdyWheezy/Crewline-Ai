import { lazy, Suspense, type ComponentType } from 'react';
import { to, type SettingsPageProps } from '../../routes.ts';
import { useApp } from '../../state/hooks.ts';
import { Page } from '../../ui/Page.tsx';
import { Skeleton } from '../../ui/Quiet.tsx';
import { About } from './About.tsx';
import { Keys } from './Keys.tsx';
import { Sections } from './parts.tsx';
import { Work } from './Work.tsx';
import { You } from './You.tsx';

const People = lazy(() => import('./people/People.tsx'));
const PARTS: Record<string, { label: string; show: ComponentType }> = { you: { label: 'You', show: You }, work: { label: 'How the crew works', show: Work }, keys: { label: 'Keys', show: Keys }, people: { label: 'People', show: People }, about: { label: 'About', show: About } };

export default function SettingsPage({ section }: SettingsPageProps) {
  const team = useApp((s) => s.edition === 'team'), names = Object.keys(PARTS).filter((n) => n !== 'people' || team), at = section && names.includes(section) ? section : 'you', Show = PARTS[at]!.show;
  return (
    <Page title="Settings">
      <Sections label="Settings" value={at} items={names.map((value) => ({ value, label: PARTS[value]!.label, href: to.settings(value === 'you' ? null : value) }))}><Suspense fallback={<Skeleton />}><Show /></Suspense></Sections>
    </Page>
  );
}
