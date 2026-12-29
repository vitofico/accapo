import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  InvalidOrganizationPlanError,
  organizationContext,
  suggestOrganization,
  type LanguageModelClient,
  type OrganizationPreset,
  type OrganizationSuggestion,
} from "@galley/agent";
import {
  isReservedProjectPath,
  type ProjectInput,
  type ProviderConfig,
} from "@galley/shared";
import {
  prepareOrganization,
  type OrganizationBase,
  type OrganizationDraft,
} from "../organization.js";
import type { ProjectSnapshot } from "@galley/collab";
import {
  defaultConventions,
  inferConventions,
  type OrganizationConventions,
} from "../organization-conventions.js";
import { duplicateGroups } from "../organization-duplicates.js";
import {
  OrganizationMaintenancePanel,
  ConventionSummary,
} from "./OrganizationMaintenancePanel.js";
import type { OrganizationMaintenance } from "./use-organization-maintenance.js";
import { verifyOrganization } from "../organization-render.js";
import type { CompileMode } from "./compiler-mode.js";
import { buildFileTree, type TreeNode } from "./file-tree-helper.js";
import { DiffBody } from "./DiffBody.js";
import { ProviderDestination } from "./ProviderDestination.js";
import { ui } from "../ui-locale.js";
import "./authoring-panels.css";
import "./organize-workspace.css";

const presets = {
  minimal: "Minimal · Rename and group files only",
  structured: "Structured · Group files and extract sections",
  book: "Book · Organize chapters and front matter",
  academic: "Academic · Group sections, figures and references",
  custom: "Custom · Describe your preferred structure",
};

type Row = { from: string; to: string; heading?: string; enabled: boolean };
type Verified = { draft: OrganizationDraft; pages: number };

function selected(rows: Row[]): OrganizationSuggestion {
  const suggestion: OrganizationSuggestion = { moves: [], sections: [] };
  for (const { from, to, heading, enabled } of rows) {
    if (!enabled) continue;
    if (heading === undefined) suggestion.moves.push({ from, to });
    else suggestion.sections.push({ from, to, heading });
  }
  return suggestion;
}

function treeText(project: ProjectInput) {
  const tree = buildFileTree(
    [...project.files, ...(project.binaryFiles ?? [])]
      .filter((file) => !isReservedProjectPath(file.path))
      .map(({ path }) => ({ fileId: path, path })),
  );
  const lines: string[] = [];
  function visit(nodes: TreeNode[], indent: string) {
    for (const node of nodes) {
      lines.push(indent + node.name + (node.type === "folder" ? "/" : ""));
      if (node.type === "folder") visit(node.children, indent + "  ");
    }
  }
  visit(tree, "");
  return lines.join("\n");
}

function SourceChange({
  path,
  base,
  next,
}: {
  path: string;
  base: string;
  next: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{path}</summary>
      {open &&
        (base.length + next.length < 60_000 ? (
          <DiffBody base={base} next={next} context={2} />
        ) : (
          <>
            {base && (
              <>
                <strong>Before</strong>
                <pre>{base}</pre>
              </>
            )}
            <strong>After</strong>
            <pre>{next}</pre>
          </>
        ))}
    </details>
  );
}

export function OrganizeWorkspace({
  capture,
  maintenance,
  projectSnapshot,
  revision,
  model,
  provider,
  mode,
  onRehearse,
  onBackup,
  onAccept,
  close,
  settings,
}: {
  capture: () => OrganizationBase;
  maintenance: OrganizationMaintenance;
  projectSnapshot: ProjectSnapshot;
  revision: string;
  model: LanguageModelClient;
  provider: ProviderConfig | null;
  mode: CompileMode;
  onRehearse: (draft: OrganizationDraft, signal: AbortSignal) => Promise<void>;
  onBackup: (
    draft: OrganizationDraft,
    signal: AbortSignal,
    includeCollaboration: boolean,
  ) => Promise<void>;
  onAccept: (
    draft: OrganizationDraft,
    signal: AbortSignal,
    remember: OrganizationConventions | null,
  ) => Promise<void>;
  close: () => void;
  settings: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const run = useRef<AbortController | null>(null);
  const [local, setLocal] = useState(() => !provider || !!maintenance.summary);
  const [remember, setRemember] = useState(false);
  const [includeCollaboration, setIncludeCollaboration] = useState(false);
  const [invalidPlan, setInvalidPlan] = useState(false);
  const [includeRules, setIncludeRules] = useState(false);
  const [duplicates] = useState(() => duplicateGroups(projectSnapshot));
  const [snapshot] = useState(() => {
    try {
      const base = capture();
      return { base };
    } catch (error) {
      return {
        error:
          error instanceof Error
            ? error.message
            : "Could not read the project.",
      };
    }
  });
  const inventory = useMemo(() => {
    if (!snapshot.base || local || !provider) return null;
    try {
      return {
        context: organizationContext(
          snapshot.base.input,
          includeRules && maintenance.rules ? maintenance.rules : undefined,
        ),
      };
    } catch (issue) {
      return {
        error:
          issue instanceof Error
            ? issue.message
            : "Could not prepare the model context.",
      };
    }
  }, [snapshot, local, provider, includeRules, maintenance.rules]);
  const [preset, setPreset] = useState<OrganizationPreset>(
    maintenance.rules?.preset ?? "structured",
  );
  const [instructions, setInstructions] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [verified, setVerified] = useState<Verified | null>(null);
  const [progress, setProgress] = useState("");
  const [route, setRoute] = useState("");
  const [error, setError] = useState("");
  const stale = snapshot.base && snapshot.base.revision !== revision;
  const busy = Boolean(progress);
  const inferred =
    verified && rows && maintenance.available && !local
      ? inferConventions(selected(rows), {
          ...(maintenance.rules ?? defaultConventions()),
          preset,
        })
      : null;
  const changes = verified?.draft.ops.filter((op) => op.kind !== "rename");

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    // A disabled or replaced action can leave focus on the document body.
    // Consume Escape before the workspace dismisses the underlying Files panel.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      event.preventDefault();
      cancel();
    };
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("keydown", escape, true);
      run.current?.abort();
      node.close();
    };
  }, []);

  function dismiss() {
    run.current?.abort();
    close();
  }

  /** Stop a run and keep the plan on screen, or close the dialog when idle. */
  function cancel() {
    if (!run.current) return dismiss();
    run.current.abort();
    run.current = null;
    setProgress("");
    setRoute("");
  }

  async function execute(task: (signal: AbortSignal) => Promise<void>) {
    if (run.current || stale) return;
    const controller = new AbortController();
    run.current = controller;
    setInvalidPlan(false);
    setError("");
    try {
      await task(controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) {
        setInvalidPlan(failure instanceof InvalidOrganizationPlanError);
        setError(
          failure instanceof Error
            ? failure.message
            : "Could not complete the organization. Try again.",
        );
      }
    } finally {
      if (run.current === controller) {
        setProgress("");
        run.current = null;
      }
    }
  }

  async function check(items: Row[], signal: AbortSignal) {
    if (!snapshot.base) return;
    setProgress("Checking source and assets and testing Undo…");
    setRoute("");
    const draft = prepareOrganization(snapshot.base, selected(items));
    await onRehearse(draft, signal);
    if (signal.aborted) return;
    setProgress("Compiling both versions and comparing pages…");
    const pages = await verifyOrganization(
      snapshot.base.input,
      draft.input,
      mode,
      signal,
      (message) => {
        if (!signal.aborted) setRoute(message);
      },
    );
    if (!signal.aborted) setVerified({ draft, pages });
  }

  async function review(proposal: OrganizationSuggestion, signal: AbortSignal) {
    if (signal.aborted) return;
    const items = [...proposal.moves, ...proposal.sections].map((item) => ({
      ...item,
      enabled: true,
    }));
    setRows(items);
    if (items.length) await check(items, signal);
  }

  function suggest() {
    void execute(async (signal) => {
      if (!snapshot.base || !provider || !inventory?.context) return;
      setProgress("Asking the model for a file plan…");
      const proposal = await suggestOrganization(
        model,
        inventory.context,
        preset,
        instructions,
        signal,
        invalidPlan,
      );
      await review(proposal, signal);
    });
  }

  function update(items: Row[] | null) {
    setRows(items);
    setRemember(false);
    setIncludeCollaboration(false);
    setError("");
    setRoute("");
    setVerified(null);
  }

  return (
    <dialog
      ref={dialog}
      className="organize-workspace"
      aria-labelledby="organize-title"
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <header className="authoring-header">
        <h2 className="authoring-title" id="organize-title">
          Organize workspace
        </h2>
        <button
          type="button"
          className="authoring-close"
          aria-label="Close"
          onClick={dismiss}
        >
          ✕
        </button>
      </header>
      <div className="authoring-body">
        {!rows && (
          <div
            role="group"
            aria-label="Organization tools"
            className="organization-tools"
          >
            <button
              type="button"
              aria-pressed={!local}
              disabled={busy}
              onClick={() => {
                setInvalidPlan(false);
                setLocal(false);
                setError("");
                setPreset(maintenance.rules?.preset ?? "structured");
              }}
            >
              AI plan
            </button>
            <button
              type="button"
              aria-pressed={local}
              disabled={busy}
              onClick={() => {
                setInvalidPlan(false);
                setLocal(true);
                setError("");
              }}
            >
              Maintenance
            </button>
          </div>
        )}
        {snapshot.error && <p role="alert">{snapshot.error}</p>}
        {mode !== "local" && (
          <p className="organization-note">
            Reviewing changes may send both complete projects, including assets,
            to the configured compile server.
          </p>
        )}
        {local && !rows ? (
          <OrganizationMaintenancePanel
            key={JSON.stringify(maintenance.rules)}
            maintenance={maintenance}
            input={snapshot.base?.input}
            groups={duplicates}
            disabled={busy || !!stale}
            onReview={(proposal) =>
              void execute((signal) => review(proposal, signal))
            }
          />
        ) : !local && !provider ? (
          <p>
            Choose an AI model to suggest folders, clearer filenames and section
            files for this project.
          </p>
        ) : !rows && provider ? (
          <>
            <p>
              Review a proposed file structure for this project. Accapo keeps
              your main file in place and checks the rendered pages before you
              can apply changes.
            </p>
            <label>
              Organization style
              <select
                className="authoring-input"
                value={preset}
                disabled={busy}
                onChange={(event) =>
                  setPreset(event.target.value as OrganizationPreset)
                }
              >
                {Object.entries(presets).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {preset === "custom" && (
              <label>
                Instructions
                <textarea
                  className="authoring-input"
                  rows={3}
                  maxLength={2000}
                  value={instructions}
                  disabled={busy}
                  placeholder="Keep short chapters together and put figures in /images."
                  onChange={(event) => setInstructions(event.target.value)}
                />
              </label>
            )}
            {maintenance.rules && (
              <label className="organization-opt-in">
                <input
                  type="checkbox"
                  checked={includeRules}
                  disabled={busy}
                  onChange={(event) => setIncludeRules(event.target.checked)}
                />
                Include saved conventions in this request
              </label>
            )}
            {inventory?.error && <p role="alert">{inventory.error}</p>}
            {inventory?.context && (
              <details>
                <summary>
                  Review the project context for {provider.model}
                </summary>
                <pre>{inventory.context}</pre>
              </details>
            )}
            <div className="organization-note">
              <p>
                Send file paths, text lengths, top-level headings and up to 200
                leading characters per Typst file
                {includeRules &&
                  maintenance.rules &&
                  ", plus saved conventions"}
                {preset === "custom" && " and your instructions"}. Asset bytes
                stay out of the model request.
              </p>
              <ProviderDestination config={provider} />
            </div>
          </>
        ) : !rows?.length ? (
          <p>
            The model suggested no changes. You can try another style or keep
            the current structure.
          </p>
        ) : (
          <>
            <p>
              Choose which changes to keep. Edit a destination to change its
              folder or filename.
            </p>
            <div className="organization-rows">
              {rows.map((row, i) => {
                const change = (patch: Partial<Row>) =>
                  update(
                    rows.map((other, index) =>
                      i === index ? { ...row, ...patch } : other,
                    ),
                  );
                const name = row.heading
                  ? `${row.heading} in ${row.from}`
                  : row.from;
                return (
                  <div key={i} className="organization-row">
                    <label>
                      <input
                        type="checkbox"
                        checked={row.enabled}
                        disabled={busy}
                        onChange={(event) =>
                          change({ enabled: event.target.checked })
                        }
                      />
                      <span>
                        {row.heading ? "Extract" : "Move"} <bdi>{name}</bdi>
                      </span>
                    </label>
                    <input
                      aria-label={`Destination for ${name}`}
                      className="authoring-input"
                      value={row.to}
                      disabled={busy || !row.enabled}
                      spellCheck={false}
                      maxLength={300}
                      onChange={(event) => change({ to: event.target.value })}
                    />
                  </div>
                );
              })}
            </div>
            {verified && !stale && (
              <>
                <div className="organization-checked" role="status">
                  <strong>Integrity checks passed</strong>
                  <ul>
                    <li>
                      Reconstructed{" "}
                      {verified.draft.base.input.files.length === 1
                        ? "1 original text file"
                        : `all ${verified.draft.base.input.files.length} original text files`}{" "}
                      exactly.
                    </li>
                    <li>
                      {verified.draft.input.binaryFiles?.length
                        ? `Verified ${verified.draft.input.binaryFiles.length} ${verified.draft.input.binaryFiles.length === 1 ? "asset" : "assets"} by size and SHA-256.`
                        : "No binary assets to check."}
                    </li>
                    <li>Tested Apply and Undo on a private copy.</li>
                    <li>
                      Both versions compiled.{" "}
                      {verified.pages === 1
                        ? "The page matches."
                        : `All ${verified.pages} pages match.`}
                    </li>
                  </ul>
                  <p>
                    Apply saves a checkpoint in local History before changing
                    any files.
                  </p>
                  <label className="organization-opt-in">
                    <input
                      type="checkbox"
                      checked={includeCollaboration}
                      disabled={busy}
                      onChange={(event) =>
                        setIncludeCollaboration(event.target.checked)
                      }
                    />
                    Include comments, authorship and local version history in
                    the download
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void execute(async (signal) => {
                        setProgress(
                          "Preparing and checking the recovery copy…",
                        );
                        await onBackup(
                          verified.draft,
                          signal,
                          includeCollaboration,
                        );
                      })
                    }
                  >
                    Download original workspace (.tar)
                  </button>
                  <p className="organization-note">
                    {includeCollaboration
                      ? "This copy can contain private discussions, contributor names and IDs, earlier drafts and historical assets. Import creates a new project without room access or a keystroke log."
                      : "This copy includes current source, project settings and assets only. Import creates a new project."}
                  </p>
                </div>
                {snapshot.base && (
                  <details>
                    <summary>Compare file trees</summary>
                    <div className="organization-trees">
                      <div>
                        <strong>Current</strong>
                        <pre>{treeText(snapshot.base.input)}</pre>
                      </div>
                      <div>
                        <strong>Proposed</strong>
                        <pre>{treeText(verified.draft.input)}</pre>
                      </div>
                    </div>
                  </details>
                )}
                {changes && changes.length > 0 && (
                  <section>
                    <h3>Source changes</h3>
                    {changes.map((op) => (
                      <SourceChange
                        key={op.path}
                        path={
                          op.kind === "create" ? `New · ${op.path}` : op.path
                        }
                        base={op.baseText}
                        next={op.proposedText}
                      />
                    ))}
                  </section>
                )}
                {inferred && (
                  <div className="organization-local">
                    <label className="organization-opt-in">
                      <input
                        type="checkbox"
                        checked={remember}
                        disabled={busy}
                        onChange={(event) => setRemember(event.target.checked)}
                      />
                      Remember this layout and check for changes
                    </label>
                    {remember && (
                      <>
                        <ConventionSummary rules={inferred} />
                        <p className="organization-note">
                          Applying saves these preferences in this browser, even
                          if you later undo the file changes. Accapo leaves
                          custom instructions out of your saved preferences.
                        </p>
                      </>
                    )}
                  </div>
                )}
                <p className="organization-note">
                  Check references in unused files and any computed paths.
                  Comments and authors follow moved text. Generated includes and
                  changed references are credited to the agent. Existing History
                  stays in this project.
                </p>
              </>
            )}
          </>
        )}
        {route && <p className="organization-note">{route}</p>}
        {progress && <p role="status">{progress}</p>}
        {stale ? (
          <p role="alert">
            This project changed. Close and reopen Organize workspace to use the
            latest files.
          </p>
        ) : (
          error && (
            <>
              <p role="alert">{error}</p>
              {invalidPlan && (
                <div>
                  <p className="organization-note">
                    No files changed. Retry asks the model for a smaller plan.
                    Maintenance can suggest changes without a model.
                  </p>
                  <button
                    type="button"
                    className="authoring-secondary"
                    onClick={() => {
                      setInvalidPlan(false);
                      setError("");
                      setLocal(true);
                    }}
                  >
                    Use local suggestions
                  </button>
                </div>
              )}
            </>
          )
        )}
      </div>
      <footer className="authoring-actions">
        <button type="button" className="authoring-secondary" onClick={cancel}>
          {busy ? ui("Stop") : rows ? "Reject" : "Cancel"}
        </button>
        {!local && !provider ? (
          <button
            className="authoring-primary"
            onClick={() => {
              dismiss();
              settings();
            }}
          >
            Choose model
          </button>
        ) : (
          snapshot.base &&
          !stale && (
            <>
              {rows && (
                <button
                  className="authoring-secondary"
                  disabled={busy}
                  onClick={() => update(null)}
                >
                  Start over
                </button>
              )}
              {!rows ? (
                !local && (
                  <button
                    className="authoring-primary"
                    disabled={
                      busy ||
                      !inventory?.context ||
                      (preset === "custom" && !instructions.trim())
                    }
                    onClick={suggest}
                  >
                    {invalidPlan ? "Retry AI plan" : "Suggest organization"}
                  </button>
                )
              ) : verified ? (
                <button
                  className="authoring-primary"
                  disabled={busy}
                  onClick={() =>
                    void execute(async (signal) => {
                      setProgress("Saving a checkpoint and applying changes…");
                      await onAccept(
                        verified.draft,
                        signal,
                        remember ? inferred : null,
                      );
                      if (!signal.aborted) close();
                    })
                  }
                >
                  Apply organization
                </button>
              ) : (
                rows.length > 0 && (
                  <button
                    className="authoring-primary"
                    disabled={busy || !rows.some((row) => row.enabled)}
                    onClick={() =>
                      void execute((signal) => check(rows, signal))
                    }
                  >
                    Check changes
                  </button>
                )
              )}
            </>
          )
        )}
      </footer>
    </dialog>
  );
}
