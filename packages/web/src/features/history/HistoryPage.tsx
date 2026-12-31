import { useEffect } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { cx } from '../../lib/cx.ts';
import { to, type HistoryPageProps } from '../../routes.ts';
import { useApp, usePrefs } from '../../state/hooks.ts';
import { setPrefs } from '../../state/prefs.ts';
import { Page } from '../../ui/Page.tsx';
import { TAB, TAB_OFF, TAB_ON } from '../../ui/Tabs.tsx';
import { Log } from './Log.tsx';
import { Merged } from './Merged.tsx';
import { Usage } from './Usage.tsx';

const PARTS = { merged: { label: 'Merged', show: Merged }, log: { label: 'Log', show: Log }, usage: { label: 'Usage', show: Usage } } as const;
type Part = keyof typeof PARTS;

/** What came of the work. It follows the project chosen in the top bar. */
export default function HistoryPage({ tab }: HistoryPageProps) {
  const at = tab && tab in PARTS ? (tab as Part) : 'merged', Show = PARTS[at].show, asked = new URLSearchParams(useSearch()).get('project'), [, go] = useLocation();
  const chosen = usePrefs((p) => p.projectId), exists = useApp((s) => !!asked && !!s.data.project[asked]), projectId = asked && exists ? asked : chosen;
  // A link can ask for one project. The top bar then has to say so too.
  useEffect(() => { if (asked) { if (exists) setPrefs({ projectId: asked }); go(to.history(tab), { replace: true }); } }, [asked, exists, tab, go]);
  return (
    <Page title="History">
      <nav aria-label="History" className="flex gap-5 border-b max-sm:-mx-4 max-sm:px-4">
        {(Object.keys(PARTS) as Part[]).map((p) => <Link key={p} href={to.history(p === 'merged' ? null : p)} aria-current={p === at ? 'page' : undefined} className={cx(TAB, p === at ? TAB_ON : TAB_OFF, 'focus-visible:-outline-offset-2')}>{PARTS[p].label}</Link>)}
      </nav>
      <Show projectId={projectId} />
    </Page>
  );
}
