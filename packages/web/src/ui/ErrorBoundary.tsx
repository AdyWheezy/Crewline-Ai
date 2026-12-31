import { Component, type ReactNode } from 'react';
import { Button } from './Button.tsx';

/** Keeps a mistake in one part of the page from taking the rest with it. Give it a `key` so moving on clears it. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  override componentDidCatch(err: unknown): void { console.error(err); }
  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="flex flex-col items-start gap-3 p-8">
        <p className="text-read">This part of the page didn't open. Everything else still works.</p>
        <Button onClick={() => location.reload()}>Load the page again</Button>
      </div>
    );
  }
}
