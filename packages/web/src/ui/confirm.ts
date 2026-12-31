import type { ReactNode } from 'react';
import { createStore } from 'zustand/vanilla';

export interface Question { title: string; about?: ReactNode; /** The same verb as the button that led here. */ yes: string; danger?: boolean }
export const asking = createStore<{ now: (Question & { answer: (yes: boolean) => void }) | null }>(() => ({ now: null }));
/** Asks before something that is hard to undo: `if (await confirm({ … })) …` */
export const confirm = (q: Question): Promise<boolean> => new Promise((resolve) => {
  asking.getState().now?.answer(false);
  asking.setState({ now: { ...q, answer: (yes) => { asking.setState({ now: null }); resolve(yes); } } });
});
