import { to, type ProjectPageProps } from '../../routes.ts';
import { useApp } from '../../state/hooks.ts';
import { Page } from '../../ui/Page.tsx';
import { EmptyLine } from '../../ui/Quiet.tsx';
import { Sections } from '../settings/parts.tsx';
import { Asking } from './Asking.tsx';
import { Checks } from './Checks.tsx';
import { Frozen } from './Frozen.tsx';
import { General } from './General.tsx';
import { Knows } from './Knows.tsx';

const PARTS = { general: { label: 'General', show: General }, checks: { label: 'Checks', show: Checks }, asking: { label: 'Check with me on', show: Asking }, knows: { label: 'What agents know', show: Knows } } as const;
type Part = keyof typeof PARTS;

export default function ProjectPage({ id, section }: ProjectPageProps) {
  const project = useApp((s) => s.data.project[id]), at = section && section in PARTS ? (section as Part) : 'general', Show = PARTS[at].show;
  if (!project) return <Page title="Project"><EmptyLine>That project isn't here. It may have been removed.</EmptyLine></Page>;
  const waiting = project.checks.some((c) => !c.approvedBy) || (!!project.setup && !project.setup.approvedBy);
  return (
    <Page title={project.name} about={project.archivedAt ? 'Put away. It takes no new jobs.' : undefined}>
      {project.frozenReason && <Frozen project={project} />}
      <Sections label="Project settings" value={at} items={(Object.keys(PARTS) as Part[]).map((value) => ({ value, label: PARTS[value].label, href: to.project(id, value === 'general' ? null : value), you: value === 'checks' && waiting }))}><Show project={project} /></Sections>
    </Page>
  );
}
