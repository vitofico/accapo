import { Component, type ReactNode } from "react";
import { downloadBytes } from "../download.js";
import { outstandingDrafts } from "../project-live-sessions.js";
import { navigate } from "../router.js";

/** Keep recovery independent of the lazy chunks it is rescuing. */
export class RouteRecovery extends Component<{ children: ReactNode }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    const pending = outstandingDrafts();
    return (
      <main className="authoring-panel" role="alert">
        <h1>This page couldn’t open</h1>
        <p>
          Reconnect and retry. A newer release may need a reload. Back up any
          unsaved writing first.
        </p>
        {pending.length > 0 && (
          <button
            type="button"
            onClick={() => {
              const text = pending.map(
                (draft) => draft.project.snapshot().files,
              );
              downloadBytes(
                new TextEncoder().encode(JSON.stringify(text, null, 2)),
                "unsaved-source.json",
                "application/json",
              );
            }}
          >
            Download unsaved source text (JSON, no images or fonts)
          </button>
        )}
        <button type="button" onClick={() => this.setState({ failed: false })}>
          Retry
        </button>
        <button
          type="button"
          onClick={() => {
            navigate("/library");
            this.setState({ failed: false });
          }}
        >
          Projects
        </button>
        <button type="button" onClick={() => window.location.reload()}>
          Reload workspace
        </button>
      </main>
    );
  }
}
