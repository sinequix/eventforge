import { Component, type ReactNode } from "react";

/** Keeps a rendering error from leaving a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="console-shell grid min-h-screen place-items-center px-6">
        <div role="alert" className="panel max-w-md rounded-2xl p-6 text-center">
          <h1 className="font-semibold">The console stopped working</h1>
          <p className="secondary-text mt-2 text-sm leading-6">
            Something on this page failed to display. Reloading starts it again.
          </p>
          <button
            type="button"
            className="action-button mt-4"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
        </div>
      </main>
    );
  }
}
