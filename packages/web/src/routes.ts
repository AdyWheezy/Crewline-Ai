/** Every address in the app, in one place. Build links with these, never by hand. */
export const JOB_TABS = ['review', 'plan', 'work', 'changes', 'talk'] as const;
export type JobTab = (typeof JOB_TABS)[number];

const query = (q: Record<string, string | null | undefined>): string => {
  const set = Object.entries(q).filter((e): e is [string, string] => !!e[1]);
  return set.length ? `?${new URLSearchParams(set)}` : '';
};
const seg = (s?: string | null): string => (s ? `/${encodeURIComponent(s)}` : '');

export interface JobsQuery { project?: string | null; state?: string | null; q?: string | null; who?: string | null }
export const to = {
  now: () => '/',
  /** A project's chat. With no project, the one that was open last. */
  chat: (projectId?: string | null) => (projectId ? `/p/${projectId}` : '/'),
  needs: () => '/needs',
  map: () => '/map',
  jobs: (q: JobsQuery = {}) => `/jobs${query({ ...q })}`,
  /** `task`, `file` and `run` say what is open inside the tab. */
  job: (id: string, tab?: JobTab | null, q: { task?: string | null; file?: string | null; run?: string | null } = {}) => `/job/${id}${seg(tab)}${query(q)}`,
  crew: (id?: string | null) => `/crew${seg(id)}`,
  history: (tab?: string | null, q: { project?: string | null } = {}) => `/history${seg(tab)}${query(q)}`,
  settings: (section?: string | null) => `/settings${seg(section)}`,
  project: (id: string, section?: string | null) => `/project/${id}${seg(section)}`,
  start: (step?: string | null) => `/start${seg(step)}`,
};

/** The same addresses as patterns for the router. The names are the props each page is given. */
export const PATTERN = {
  chat: '/p/:id',
  needs: '/needs',
  map: '/map',
  jobs: '/jobs',
  job: '/job/:id/:tab?',
  crew: '/crew/:id?',
  history: '/history/:tab?',
  settings: '/settings/:section?',
  project: '/project/:id/:section?',
  start: '/start/:step?',
  preview: '/preview',
} as const;

export interface JobPageProps { id: string; tab?: string }
export interface CrewPageProps { id?: string }
export interface HistoryPageProps { tab?: string }
export interface SettingsPageProps { section?: string }
export interface ProjectPageProps { id: string; section?: string }
export interface StartPageProps { step?: string }

export const asJobTab = (tab: string | undefined): JobTab | null => (JOB_TABS as readonly string[]).includes(tab ?? '') ? (tab as JobTab) : null;
/** The place in the sidebar that an address belongs to. */
export function placeOf(path: string): 'now' | 'needs' | 'map' | 'jobs' | 'crew' | 'history' | null {
  if (path === '/' || path.startsWith('/job/') || path.startsWith('/p/')) return 'now';
  for (const p of ['needs', 'map', 'jobs', 'crew', 'history'] as const) if (path === `/${p}` || path.startsWith(`/${p}/`)) return p;
  return null;
}
