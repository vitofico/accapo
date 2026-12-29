import { useCallback, useId, useRef, useState } from "react";
import { chatSummary } from "./agent-panel-state.js";
import { MAX_TITLE_LEN, type AgentSession } from "./agent-sessions.js";
import { useDismissable, type DismissReason } from "./use-dismissable.js";
import { ui } from "../ui-locale.js";
import type { ListModelsResult } from "@galley/agent";

export interface AgentModelPicker {
  current: string;
  previous?:string | undefined;
  displayName?: (id: string) => string;
  list(): Promise<ListModelsResult>;
  onSelect(id: string): void;
}

export function SessionBar(props: {
  sessions: AgentSession[];
  active: AgentSession;
  onSelect(id: string): void;
  onNew(): void;
  onRename(id: string, title: string): void;
  /** Returns false when the chat stays. */
  onDelete(id: string): boolean;
  modelPicker?: AgentModelPicker;
  onEditInstructions?: () => void;
  instructionsActive?: boolean;
}): JSX.Element {
  const {
    sessions,
    active,
    onSelect,
    onNew,
    onRename,
    onDelete,
    modelPicker,
    onEditInstructions,
    instructionsActive = false,
  } = props;

  // Switcher dropdown open state
  const [switcherOpen, setSwitcherOpen] = useState(false);
  // Overflow menu open state
  const [overflowOpen, setOverflowOpen] = useState(false);
  // Inline rename: which session id is being renamed + current buffer
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  // Model picker state (lazy-loaded list, mirrors AgentPanel verbatim)
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelList, setModelList] = useState<ListModelsResult | null>(null);
  const [modelLoading, setModelLoading] = useState(false);

  const renameInputRef = useRef<HTMLInputElement>(null);

  // ── Switcher ────────────────────────────────────────────────────────────────

  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const titleId = useId();
  const closeSwitcher = () => {
    setSwitcherOpen(false);
    setRenamingId(null);
    trigger.current?.focus();
  };

  // One popup is open at a time, except the model list inside the ⋯ menu. The
  // toggles sit in the bar and close each other, so the bar is the shared root.
  const bar = useRef<HTMLDivElement>(null);
  const overflowButton = useRef<HTMLButtonElement>(null);
  const modelButton = useRef<HTMLButtonElement>(null);
  const closePopups = () => {
    setSwitcherOpen(false);
    setRenamingId(null);
    setOverflowOpen(false);
    setModelMenuOpen(false);
  };
  const dismiss = useCallback((reason: DismissReason) => {
    if (reason === "escape" && modelMenuOpen) {
      setModelMenuOpen(false);
      modelButton.current?.focus();
      return;
    }
    if (reason === "escape") (switcherOpen ? trigger : overflowButton).current?.focus();
    // The field goes away before it can blur, so its name is saved here.
    else if (renamingId && renameValue.trim()) onRename(renamingId, renameValue.trim());
    closePopups();
  }, [modelMenuOpen, switcherOpen, renamingId, renameValue, onRename]);
  useDismissable(switcherOpen || overflowOpen, bar, dismiss);

  const toggleSwitcher = () => {
    setSwitcherOpen((open) => !open);
    // Close overflow when opening switcher
    if (!switcherOpen) {
      setOverflowOpen(false);
      setModelMenuOpen(false);
    }
  };

  const handleSelect = (id: string) => {
    onSelect(id);
    closeSwitcher();
  };

  const startRename = (s: AgentSession, e: React.MouseEvent) => {
    e.stopPropagation();
    setRenamingId(s.id);
    setRenameValue(s.title);
    // Focus the input on next paint
    requestAnimationFrame(() => renameInputRef.current?.focus());
  };

  const commitRename = (id: string) => {
    const trimmed = renameValue.trim();
    if (trimmed) onRename(id, trimmed);
    setRenamingId(null);
  };

  const handleRenameKey = (id: string, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      commitRename(id);
      requestAnimationFrame(() => trigger.current?.focus());
    } else if (e.key === "Escape") {
      e.stopPropagation();
      setRenamingId(null);
      requestAnimationFrame(() => trigger.current?.focus());
    }
  };

  const handleDelete = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!onDelete(id)) return;
    // The pressed button goes with its row: move on to the row that takes its place.
    if (sessions.length <= 1) return closeSwitcher();
    const next = Math.min(sessions.findIndex((s) => s.id === id), sessions.length - 2);
    requestAnimationFrame(() =>
      list.current?.querySelectorAll<HTMLElement>(".agent-session-item")[next]?.focus());
  };

  // ── Overflow / model picker ──────────────────────────────────────────────────

  const toggleOverflow = () => {
    setOverflowOpen((open) => {
      const next = !open;
      if (!next) setModelMenuOpen(false);
      return next;
    });
    // Close switcher when opening overflow
    if (!overflowOpen) setSwitcherOpen(false);
  };

  const toggleModelMenu = () => {
    setModelMenuOpen((open) => {
      const next = !open;
      if (next && modelPicker) {
        setModelLoading(true);
        modelPicker
          .list()
          .then((r) => setModelList(r))
          .catch(() => setModelList({ ok: false, reason: "network" }))
          .finally(() => setModelLoading(false));
      }
      return next;
    });
  };

  const chooseModel = (id: string) => {
    modelPicker?.onSelect(id);
    setModelMenuOpen(false);
    modelButton.current?.focus();
  };

  const hasOverflow = !!(modelPicker || onEditInstructions);

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div ref={bar} className="agent-session-bar" data-testid="agent-session-bar">
      {/* LEFT: session title / switcher trigger */}
      <button
        type="button"
        className="agent-session-title"
        data-testid="agent-session-title"
        ref={trigger}
        aria-expanded={switcherOpen}
        onClick={toggleSwitcher}
      >
        {active.title}
      </button>

      {switcherOpen && (
        <ul
          ref={list}
          className="agent-session-switcher"
          data-testid="agent-session-switcher"
          aria-label="Sessions"
        >
          {sessions.map((s) => (
            <li key={s.id}>
              {renamingId === s.id ? (
                <input
                  ref={renameInputRef}
                  aria-label={`Session name for ${s.title}`}
                  className="agent-session-rename-input"
                  data-testid="agent-session-rename-input"
                  maxLength={MAX_TITLE_LEN}
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onBlur={() => commitRename(s.id)}
                  onKeyDown={(e) => handleRenameKey(s.id, e)}
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <>
                  <button
                    type="button"
                    className="agent-session-item"
                    data-testid="agent-session-item"
                    data-active={s.id === active.id}
                    aria-current={s.id === active.id ? "true" : undefined}
                    aria-labelledby={`${titleId}-${s.id}`}
                    aria-describedby={`${titleId}-${s.id}-summary`}
                    onClick={() => handleSelect(s.id)}
                  >
                    <span id={`${titleId}-${s.id}`}>{s.title}</span>
                    <small id={`${titleId}-${s.id}-summary`}>{chatSummary(s, Date.now())}</small>
                  </button>
                  <button
                    type="button"
                    className="agent-session-rename"
                    data-testid="agent-session-rename"
                    title="Rename"
                    aria-label={`Rename ${s.title}`}
                    onClick={(e) => startRename(s, e)}
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    className="agent-session-delete"
                    data-testid="agent-session-delete"
                    title="Delete"
                    aria-label={`Delete ${s.title}`}
                    onClick={(e) => handleDelete(s.id, e)}
                  >
                    ×
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {/* RIGHT: new chat + optional overflow */}
      <div className="agent-session-bar-actions">
        <button
          type="button"
          className="agent-session-new"
          data-testid="agent-session-new"
          title="New chat"
          onClick={() => { closePopups(); onNew(); }}
        >
          +
        </button>

        {hasOverflow && (
          <>
            <button
              ref={overflowButton}
              type="button"
              className={`agent-overflow-button${instructionsActive ? " is-active" : ""}`}
              data-testid="agent-overflow-button"
              aria-haspopup="true"
              aria-expanded={overflowOpen}
              onClick={toggleOverflow}
              title={instructionsActive ? "More — project instructions active" : "More"}
            >
              ⋯
              {/* A persistent dot so "instructions active" is visible at a glance
                  without opening the menu (the indicator the old always-visible
                  header carried). The in-menu button keeps its own "· active"
                  label, but this badge owns the testid to stay unique. */}
              {instructionsActive && (
                <span
                  className="agent-overflow-active-dot"
                  data-testid="agent-instructions-active"
                  aria-label="project instructions active"
                />
              )}
            </button>

            {overflowOpen && (
              <div className="agent-overflow-menu" data-testid="agent-overflow-menu">
                {/* Instructions button — verbatim from AgentPanel */}
                {onEditInstructions && (
                  <button
                    type="button"
                    className={`agent-instructions-btn${instructionsActive ? " is-active" : ""}`}
                    data-testid="agent-edit-instructions"
                    data-active={instructionsActive ? "true" : "false"}
                    onClick={() => {
                      // The editor covers the page: leave the menu for it, and
                      // the keyboard on a button that is still there afterwards.
                      closePopups();
                      overflowButton.current?.focus();
                      onEditInstructions();
                    }}
                    title="Edit the project instructions that steer the agent"
                    data-tip="Steers the agent and writing goals"
                  >
                    Instructions
                    {instructionsActive && (
                      <span className="agent-instructions-dot" aria-label="active">
                        {" "}· active
                      </span>
                    )}
                  </button>
                )}

                {/* Model picker — verbatim from AgentPanel */}
                {modelPicker && (
                  <div className="agent-model-picker">
                    <button
                      ref={modelButton}
                      type="button"
                      className="agent-model-btn"
                      data-testid="agent-model-button"
                      aria-haspopup="listbox"
                      aria-expanded={modelMenuOpen}
                      onClick={toggleModelMenu}
                      title="Choose the model this agent run uses"
                    >
                      Model: <span className="agent-model-current">{modelPicker.displayName?.(modelPicker.current) ?? modelPicker.current}</span> ▾
                    </button>
                    {modelMenuOpen && (
                      <ul
                        className="agent-model-list"
                        data-testid="agent-model-list"
                        role="listbox"
                      >
                        {modelLoading && (
                          <li className="agent-model-status" role="presentation">
                            Loading models…
                          </li>
                        )}
                        {!modelLoading && modelList && !modelList.ok && (
                          <li
                            className="agent-model-status"
                            data-testid="agent-model-error"
                            role="presentation"
                          >
                            {modelList.reason === "unsupported"
                              ? "This connection doesn’t supply a model list. Set the model in Settings."
                              : modelList.reason === "unauthorized"
                                ? ui("The provider rejected the API key.")
                                : "Couldn't list models — check your provider connection."}
                          </li>
                        )}
                        {!modelLoading && modelList?.ok && "partial" in modelList && !!modelList.partial &&
                          <li role="presentation">Some routes are unavailable. Reopen to retry.</li>}
                        {!modelLoading && modelList?.ok && modelList.models.length === 0 && (
                          <li className="agent-model-status" role="presentation">
                            No models returned.
                          </li>
                        )}
                        {!modelLoading &&
                          modelList?.ok &&
                          modelList.models.map((m) => (
                            <li key={m} role="presentation">
                              <button
                                type="button"
                                role="option"
                                className="agent-model-option"
                                data-testid={`agent-model-option-${m}`}
                                aria-selected={m === modelPicker.current}
                                onClick={() => chooseModel(m)}
                              >
                                {modelPicker.displayName?.(m) ?? m}
                                {m === modelPicker.current ? " ✓" : ""}
                              </button>
                            </li>
                          ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
