import type { ReactNode } from 'react';

export const Head = ({ title, children }: { title: string; children?: ReactNode }) => <header className="mb-6"><h1 className="text-title font-strong">{title}</h1>{children && <p className="mt-2 max-w-[60ch] text-read text-ink-2">{children}</p>}</header>;
