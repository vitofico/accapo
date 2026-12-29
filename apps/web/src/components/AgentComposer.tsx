import { useId, useRef, useState, useEffect, type MouseEvent, type RefObject } from "react";
import "./composer-tools.css";
import { completionKey } from "./completion-key.js";
import type { ProviderConfig } from "@galley/shared";
import {
  formatUsage,
  checkBudget,
  type UsageEstimate,
} from "../cost-estimate.js";
import {
  activeMentionQuery,
  mentionToken,
  suggestMentions,
  type MentionableFile,
} from "./agent-mentions.js";
import {
  activeSlashQuery,
  suggestSlash,
  expandSlash,
  SLASH_ACTIONS,
} from "./agent-slash.js";
import { ProviderDestination } from "./ProviderDestination.js";
import { ui } from "../ui-locale.js";

/** Touch keyboards have no usable Shift+Enter, so Enter cannot mean Send there. */
const touchFirst = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;

export function AgentComposer(props: {
  /** The request box, for a parent that sends the author back to it. */
  textareaRef: RefObject<HTMLTextAreaElement>;
  request: string;
  provider?: ProviderConfig | null;
  onRequestChange(v: string): void;
  /** The box holds the untouched example: select it, so typing replaces it. */
  selectOnFocus?: boolean;
  onSend(): void;
  onStop(): void;
  running: boolean;
  /** Set when the active run belongs to a chat other than the one on screen. */
  runningElsewhere?: { title: string; onOpen(): void };
  mentionFiles?: () => MentionableFile[];
  /** The files the next run may read. */
  contextPaths: readonly string[];
  /** A file was picked from the suggestions. */
  onMention(path: string): void;
  usage: UsageEstimate;
  showCost: boolean;
  tokenBudget?: number;
}): JSX.Element {
  const {
    textareaRef,
    request,
    provider,
    onRequestChange,
    selectOnFocus = false,
    onSend,
    onStop,
    running,
    runningElsewhere,
    mentionFiles,
    contextPaths,
    onMention,
    usage,
    showCost,
    tokenBudget,
  } = props;
  const [expanded, setExpanded] = useState(false);
  const destinationId = useId();
  const suggestionsId = useId();
  const selectOnClick = useRef(false);
  const touch = touchFirst();
  // These buttons disable or disappear once used, which would drop the keyboard
  // position to the top of the page. A tap has none, and focusing the box there
  // would open the on-screen keyboard over the answer.
  const keepPlace = (event: MouseEvent) => {
    if (!touch || event.detail === 0) textareaRef.current?.focus();
  };
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const [dismissedRequest, setDismissedRequest] = useState<string | null>(null);
  const [caretAtEnd, setCaretAtEnd] = useState(true);
  useEffect(() => { setActiveSuggestion(0); }, [request]);
  const destinationDescription = provider === undefined ? undefined : destinationId;

  // Only compute mention state when a mentionFiles seam is wired AND the textarea
  // tail is an open `@…` token.
  const mentionQuery = mentionFiles ? activeMentionQuery(request) : null;
  const mentionOptions =
    mentionQuery !== null && mentionFiles
      && dismissedRequest !== request && caretAtEnd ? suggestMentions(mentionQuery, mentionFiles())
      : [];

  // Slash quick-actions: a static catalog, so no host seam. Never competes with
  // the mention list — a slash query needs the buffer to START with `/` and hold
  // no space, and an `@` token needs a start-or-space before it, so the two can
  // never both be open.
  const slashQuery = activeSlashQuery(request);
  const slashOptions =
    slashQuery !== null && dismissedRequest !== request && caretAtEnd ? suggestSlash(slashQuery, SLASH_ACTIONS) : [];
  const suggestionCount = mentionOptions.length || slashOptions.length;
  const selectedSuggestion = Math.min(activeSuggestion, Math.max(0, suggestionCount - 1));
  useEffect(() => {
    if (suggestionCount) document.getElementById(`${suggestionsId}-${selectedSuggestion}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [selectedSuggestion, suggestionCount, suggestionsId]);

  const budget = checkBudget(usage, tokenBudget);

  // The mention-insert handler: replace the trailing `@<query>` with the file's mention and a space
  // (same slice logic as the monolith's `insertMention`). Presentational — calls
  // the parent's `onRequestChange` with the updated string.
  const insertMention = (path: string) => {
    const q = activeMentionQuery(request);
    if (q === null) return;
    const next = `${request.slice(0, request.length - (q.length + 1))}${mentionToken(path)} `;
    onRequestChange(next);
    onMention(path);
  };

  // Choosing a quick-action EXPANDS its prompt into the composer and stops there:
  // the author reviews/edits and sends it themselves. Never auto-sends — the
  // expansion is an ordinary prompt, so the run path stays untouched.
  const chooseSlash = (action: (typeof SLASH_ACTIONS)[number]) => {
    onRequestChange(expandSlash(request, action));
  };

  return (
    <>
      {/* Slim cost line — sits ABOVE the textarea so it never reflows the
          textarea/Send when it first appears (mirrors B13(3) in AgentPanel).
          Kept as a thin `.agent-cost-line` rather than the boxed meter. */}
      {showCost && usage.totalTokens > 0 && (
        <div
          className={`agent-cost-line${budget.overSoftLimit ? " agent-cost-line-over" : ""}`}
          data-testid="cost-meter"
          data-over-budget={budget.overSoftLimit ? "true" : "false"}
        >
          <span>{formatUsage(usage)}</span>
          {budget.overSoftLimit && (
            <span data-testid="cost-meter-warning">
              over budget ({tokenBudget} tok)
            </span>
          )}
        </div>
      )}

      <div className="agent-input">
        <textarea
          ref={textareaRef}
          aria-label="Request to the agent"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={suggestionCount > 0}
          aria-controls={suggestionCount > 0 ? suggestionsId : undefined}
          aria-activedescendant={suggestionCount > 0 ? `${suggestionsId}-${selectedSuggestion}` : undefined}
          value={request}
          onChange={(e) => { setCaretAtEnd(e.target.selectionStart === e.target.value.length); onRequestChange(e.target.value); }}
          onSelect={(e) => setCaretAtEnd(e.currentTarget.selectionStart === request.length)}
          onFocus={(e) => {
            if (!selectOnFocus) return;
            e.currentTarget.select();
            selectOnClick.current = true;
          }}
          onClick={(e) => {
            // The click that focused the box also placed a caret: select again.
            const box = e.currentTarget;
            if (selectOnClick.current && selectOnFocus && box.selectionStart === box.selectionEnd) box.select();
            selectOnClick.current = false;
          }}
          enterKeyHint={touch ? "enter" : "send"}
          // Enter sends; Shift+Enter inserts a newline. On touch keyboards Enter
          // inserts it and Ctrl/Cmd+Enter or the button sends. Skip while an IME
          // composition is active so confirming a candidate never fires a send.
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (suggestionCount && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey &&
              (e.key === "PageUp" || e.key === "PageDown")) {
              e.preventDefault();
              e.stopPropagation();
              setActiveSuggestion(e.key === "PageUp" ? 0 : suggestionCount - 1);
              return;
            }
            const completion = completionKey(e.key, suggestionCount, selectedSuggestion, false, e.shiftKey);
            if (completion) {
              e.preventDefault(); e.stopPropagation();
              if (completion.action === "move") setActiveSuggestion(completion.index);
              if (completion.action === "dismiss") setDismissedRequest(request);
              if (completion.action === "choose") {
                const file = mentionOptions[completion.index];
                const action = slashOptions[completion.index];
                if (file) insertMention(file.path);
                else if (action) chooseSlash(action);
              }
              return;
            }
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              (!touch || e.ctrlKey || e.metaKey) &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              if (!running && request.trim()) onSend();
            }
          }}
          placeholder="Ask the agent to edit the document…"
          aria-describedby={destinationDescription}
          data-testid="agent-request"
          rows={expanded ? 7 : 2}
        />
        <span className="sr-only" role="status">{suggestionCount ? `${suggestionCount} suggestions. Use arrows to choose, Enter to insert, Escape to dismiss.` : ""}</span>
        {mentionOptions.length > 0 && (
          <ul
            id={suggestionsId}
            role="listbox"
            aria-label="Project file suggestions"
            className="agent-mention-list"
            data-testid="agent-mention-suggestions"
          >
            {mentionOptions.map((f, index) => (
              <li key={f.path} role="presentation">
                <button
                  type="button"
                  id={`${suggestionsId}-${index}`}
                  role="option"
                  aria-selected={selectedSuggestion === index}
                  tabIndex={-1}
                  className="agent-mention-option"
                  data-testid={`agent-mention-option-${f.path}`}
                  onMouseDown={(e) => {
                    // mousedown (not click) so the textarea doesn't blur first.
                    e.preventDefault();
                  }}
                  onClick={() => { insertMention(f.path); textareaRef.current?.focus(); }}
                >
                  {f.path}
                  {!contextPaths.includes(f.path) && <small> · {ui("not in context")}</small>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {slashOptions.length > 0 && (
          <ul
            id={suggestionsId}
            role="listbox"
            aria-label="Agent action suggestions"
            className="agent-slash-list"
            data-testid="agent-slash-suggestions"
          >
            {slashOptions.map((a, index) => (
              <li key={a.id} role="presentation">
                <button
                  type="button"
                  id={`${suggestionsId}-${index}`}
                  role="option"
                  aria-selected={selectedSuggestion === index}
                  tabIndex={-1}
                  className="agent-slash-option"
                  data-testid={`agent-slash-option-${a.id}`}
                  onMouseDown={(e) => {
                    // mousedown (not click) so the textarea doesn't blur first.
                    e.preventDefault();
                  }}
                  onClick={() => { chooseSlash(a); textareaRef.current?.focus(); }}
                >
                  <span className="agent-slash-token">/{a.id}</span>
                  <span className="agent-slash-label">{a.label}</span>
                  <span className="agent-slash-hint">{a.hint}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {(request || expanded) && (
          <div className="composer-tools">
            <span>{request.length.toLocaleString()} {request.length === 1 ? "char" : "chars"}</span>
            <button type="button" aria-pressed={expanded} onClick={() => {
              setExpanded(!expanded);
              textareaRef.current?.focus();
            }}>{expanded ? "Compact" : "Expand"}</button>
            <button type="button" disabled={!request} onClick={() => {
              textareaRef.current?.focus();
              textareaRef.current?.select();
            }}>Select request</button>
            {suggestionCount > 0 && <button type="button" onClick={() => {
              setDismissedRequest(request);
              textareaRef.current?.focus();
            }}>Hide suggestions</button>}
            {request && !request.trim() ? <span role="status">Type more than spaces to send.</span>
              : suggestionCount ? <span>{selectedSuggestion + 1}/{suggestionCount} · PgUp/PgDn first/last · Esc dismiss</span>
              : <span className="composer-key-hint">{ui(touch ? "Enter for a new line" : "Shift+Enter for a new line")}</span>}
          </div>
        )}
        {provider !== undefined && (
          <div id={destinationId}>
            <ProviderDestination config={provider} />
          </div>
        )}
        {runningElsewhere && (
          <button
            type="button"
            className="agent-running-elsewhere"
            data-testid="agent-running-elsewhere"
            title={ui("Open the chat this run belongs to")}
            onClick={(e) => { keepPlace(e); runningElsewhere.onOpen(); }}
          >
            {ui("Running in “{title}”").replace("{title}", () => runningElsewhere.title)}
          </button>
        )}
        <button
          onClick={(e) => { onSend(); keepPlace(e); }}
          disabled={running || !request.trim()}
          aria-describedby={destinationDescription}
          data-testid="agent-send"
          // B13(2): name WHY the disabled button is inert (empty request /
          // in-flight run) so it isn't a dead, unexplained control.
          title={
            running
              ? "A run is in progress"
              : !request.trim()
                ? "Enter a request first"
                : "Send this request to the agent"
          }
        >
          {running ? "Running…" : "Send"}
        </button>
        {running && (
          <button
            type="button"
            className="galley-stop"
            onClick={(e) => { keepPlace(e); onStop(); }}
            data-testid="agent-stop"
          >
            {ui(runningElsewhere ? "Stop that run" : "Stop")}
          </button>
        )}
      </div>
    </>
  );
}
