import { McpCheck, McpSnippet } from "./McpSetup.js";
import { useEffect, useRef, useState } from "react";
import type { ConnectorReviewMode } from "@galley/shared";
import {
  connectedElsewhere,
  createConnectorToken,
  listConnectedProjects,
  listConnectorActivity,
  listConnectorTokens,
  revokeConnectorToken,
  setConnectedProjectReviewMode,
  type ConnectedProject,
  type ConnectorChange,
  type ConnectorResult,
  type ConnectorToken,
} from "../hosted-connector.js";
import {
  connectKeepingCopy,
  disconnectKeepingCopy,
  isLocalOnly,
  serverCopyEnabled,
} from "../server-copy.js";
import { IdbProjectStore } from "../idb-project-store.js";
import { loadLocalProfile } from "../local-profile.js";
import { navigate, routeHref } from "../router.js";
import { exposedFirst, ui } from "../ui-locale.js";

/**
 * "Hosted connector" settings (ADR-0033 §1, §3) — where a person connects a
 * project, chooses how changes reach it, and disconnects it. Rendered only on
 * a deployment whose operator enabled the connector.
 *
 * This is the consent surface for the one thing local mode never does: keeping
 * a copy of a document on the server. The wording says so before the button
 * (invariant 7), and Disconnect says what happens to that copy.
 */
export function HostedConnectorSettings() {
  const [local, setLocal] = useState<{ id: string; name: string }[] | null>(null);
  const [connected, setConnected] = useState<ConnectedProject[] | null>(null);
  // Connected when the list first loaded: those rows come first, and a row does
  // not move when its own button is pressed.
  const [listedFirst, setListedFirst] = useState<ReadonlySet<string> | null>(null);
  const [tokens, setTokens] = useState<ConnectorToken[] | null>(null);
  // Whether this server applies an Auto project's changes itself.
  const [canCreate, setCanCreate] = useState(false);
  const [applies, setApplies] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The project (or room) a request is in flight for: its buttons are disabled.
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = async () => {
    const listed = await listConnectedProjects();
    if (listed.ok) {
      setConnected(listed.projects);
      setListedFirst((first) => first ?? new Set(listed.projects.map((p) => p.projectId)));
      setApplies(listed.appliesChanges);
      setCanCreate(listed.projectCreation === true);
    } else setError(listed.error);
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const rows = await new IdbProjectStore().listProjectsForUser(
          loadLocalProfile().userId,
        );
        if (!cancelled) setLocal(rows.map((p) => ({ id: p.id, name: p.name })));
      } catch {
        // No local list: connected projects still show, by id, so they can
        // always be disconnected.
        if (!cancelled) setLocal([]);
      }
    })();
    void refresh();
    return () => {
      cancelled = true;
    };
  }, []);

  const run = async (key: string, action: () => Promise<ConnectorResult>) => {
    setBusy(key);
    setError(null);
    const result = await action();
    if (!result.ok) setError(result.error);
    await refresh();
    setBusy(null);
  };

  const byProject = new Map((connected ?? []).map((c) => [c.projectId, c]));
  // A project connected from another browser, or deleted here since: it still
  // has a server copy, so it must stay visible and disconnectable.
  const rows = exposedFirst(
    [
      ...(local ?? []).map((p) => ({ ...p, elsewhere: false })),
      ...connectedElsewhere(connected ?? [], local ?? []).map((c) => ({
        id: c.projectId,
        name: `${c.name ?? c.projectId} (not on this device)`,
        elsewhere: true,
      })),
    ],
    (id) => listedFirst?.has(id) === true,
  );

  return (
    <>
      <p className="settings-card-lead">
        Reach a project from an AI chat client at an address on this server,
        with <strong>no Accapo tab open</strong>.{" "}
        {serverCopyEnabled() ? (
          <>
            The connector works on the copy this server already keeps of the
            project; connecting is what lets an AI client reach that copy.
          </>
        ) : (
          <>
            Connecting a project{" "}
            <strong>keeps a copy of it on this server</strong>, readable by
            whoever runs the server, until you disconnect it. The copy is
            brought up to date whenever the project is open in Accapo, so open
            it once after connecting.
          </>
        )}{" "}
        A connected project can also be opened, from that copy, in{" "}
        <strong>any browser signed in to your account</strong>. It is{" "}
        <strong>off for every project</strong> until you connect one here.
      </p>
      <p className="settings-note">
        An AI client can <strong>read</strong> a connected project and{" "}
        <strong>change</strong> it. It can export a PDF and read text from
        retained server checkpoints, including earlier copies from before you
        connected the project. File imports always wait for your review.
        For other changes, choose a mode per project.{" "}
        <strong>Ask</strong>: it waits for you to accept or reject it, the next
        time you open the project in Accapo. <strong>Auto</strong>: the server
        applies it with nobody watching.
      </p>
      <p className="settings-note" data-testid="hosted-connector-status-note">
        {applies ? (
          <>
            Before each Auto change the server saves a checkpoint of the whole
            project and records the change, so it can be{" "}
            <strong>undone, not prevented</strong>: the checkpoint appears in
            that project&apos;s History, and the record under the project
            below.
          </>
        ) : (
          <>
            <strong>This server is not set up to apply changes itself</strong>,
            so a project set to Auto is treated like one set to Ask: every
            change waits for you.
          </>
        )}
      </p>
      {error !== null && (
        <p
          className="settings-note"
          role="alert"
          data-testid="hosted-connector-error"
        >
          {error}
          {connected === null && (
            <>
              {" "}
              <button
                type="button"
                className="settings-secondary"
                data-testid="hosted-connector-retry"
                onClick={() => {
                  setError(null);
                  void refresh();
                }}
              >
                {ui("Try again")}
              </button>
            </>
          )}
        </p>
      )}
      <div data-testid="hosted-connector-projects">
        {connected === null && error === null && (
          <p className="settings-note" role="status">
            {ui("Loading projects…")}
          </p>
        )}
        {connected !== null && local !== null && rows.length === 0 && (
          <p className="settings-note">
            {ui("No projects yet. Create one, then connect it here.")}
          </p>
        )}
        {connected !== null &&
          rows.map((p) => {
            const grant = byProject.get(p.id);
            return (
              <div
                className="settings-identity-row"
                key={p.id}
                data-project-id={p.id}
              >
                <input
                  type="text"
                  readOnly
                  aria-label={`Project name: ${p.name}`}
                  value={p.name}
                />
                {grant === undefined ? (
                  <button
                    type="button"
                    className="settings-primary"
                    data-testid="hosted-connector-connect"
                    data-project-id={p.id}
                    aria-label={`Connect ${p.name}`}
                    disabled={busy !== null}
                    onClick={() =>
                      void run(p.id, () => connectKeepingCopy(p.id, p.name))
                    }
                  >
                    Connect
                  </button>
                ) : (
                  <>
                    <select
                      aria-label={`How changes reach ${p.name}`}
                      data-testid="hosted-connector-mode"
                      data-project-id={p.id}
                      value={grant.reviewMode}
                      disabled={busy !== null}
                      onChange={(e) =>
                        void run(p.id, () =>
                          setConnectedProjectReviewMode(
                            grant.roomId,
                            e.currentTarget.value as ConnectorReviewMode,
                          ),
                        )
                      }
                    >
                      <option value="ask">Ask</option>
                      <option value="auto">Auto</option>
                    </select>
                    {p.elsewhere && (
                      <button
                        type="button"
                        className="settings-back"
                        data-testid="hosted-connector-open"
                        aria-label={`Open ${p.name}`}
                        data-project-id={p.id}
                        onClick={() =>
                          navigate(routeHref({ kind: "connected", id: p.id }))
                        }
                      >
                        Open
                      </button>
                    )}
                    <button
                      type="button"
                      className="settings-back"
                      data-testid="hosted-connector-disconnect"
                      aria-label={`Disconnect ${p.name}`}
                      data-project-id={p.id}
                      disabled={busy !== null}
                      onClick={() => {
                        const erasesCopy = !serverCopyEnabled() || isLocalOnly(p.id);
                        if (erasesCopy && !window.confirm(
                          ui("Disconnect “{name}”? Its copy on this server, with any checkpoints and the record of changes, will be erased. The project on this device stays.")
                            .replace("{name}", p.name),
                        )) return;
                        void run(p.id, () =>
                          disconnectKeepingCopy(grant.roomId, p.id),
                        );
                      }}
                    >
                      Disconnect
                    </button>
                  </>
                )}
                {grant !== undefined && applies && (
                  <ConnectorActivity roomId={grant.roomId} name={p.name} tokens={tokens} />
                )}
              </div>
            );
          })}
      </div>
      <p className="settings-note">
        {serverCopyEnabled() ? (
          <>
            Disconnecting ends the connector&apos;s access to that project. Its
            server copy stays, with any checkpoints, as it does for every
            project; to erase it, choose &ldquo;Keep only in this
            browser&rdquo; on the project in the library. A project already
            kept only in this browser has its server copy erased within a
            minute.
          </>
        ) : (
          <>
            Disconnecting ends the connector&apos;s access to that project and
            erases its server copy, with any checkpoints and the record of
            changes, within a minute.
          </>
        )}{" "}
        The project on this device is not touched.
      </p>
      <ConnectorTokens canCreate={canCreate} tokens={tokens} setTokens={setTokens} />
    </>
  );
}

const CHANGE_STATES: Record<ConnectorChange["state"], string> = {
  applied: "applied",
  unconfirmed: "applied, but not confirmed",
  started: "interrupted",
  conflict: "not applied: the text had changed",
  failed: "failed",
};

/** What the connector applied to one project on its own, loaded when opened. */
function ConnectorActivity({
  roomId,
  name,
  tokens,
}: {
  roomId: string;
  name: string;
  tokens: ConnectorToken[] | null;
}) {
  const [changes, setChanges] = useState<ConnectorChange[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    const activity = await listConnectorActivity(roomId);
    if (activity.ok) setChanges(activity.changes);
    else setError(activity.error);
  };
  const askedBy = (tokenId: string) =>
    tokens === null
      ? ui("one of your tokens")
      : (tokens.find((t) => t.tokenId === tokenId)?.name ??
        "a token that no longer exists");

  return (
    <details
      className="settings-row-detail"
      data-testid="hosted-connector-activity"
      onToggle={(e) => {
        if (e.currentTarget.open) void load();
      }}
    >
      <summary>Changes the connector applied to {name}</summary>
      {error !== null && <p role="alert">{error}</p>}
      {changes === null && error === null && (
        <p role="status">{ui("Loading changes…")}</p>
      )}
      {changes !== null && changes.length === 0 && (
        <p>Nothing yet. A change applied in Auto mode is listed here.</p>
      )}
      {changes !== null && changes.length > 0 && (
        <ul>
          {changes.map((c) => (
            <li key={c.changeId} data-state={c.state}>
              {new Date(c.atMs).toLocaleString()}: “{c.request}” (
              {c.files.length === 1 ? c.files[0] : `${c.files.length} files`},{" "}
              {CHANGE_STATES[c.state]}), asked by{" "}
              {askedBy(c.tokenId)}.{" "}
              {c.state === "conflict"
                ? ""
                : c.restorable
                  ? "To undo it, open the project and restore its checkpoint from History."
                  : "Its checkpoint is no longer kept."}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

/** The lifetimes the server accepts, default first. */
const LIFETIMES = [
  { days: 90, label: "90 days" },
  { days: 30, label: "30 days" },
  { days: 365, label: "1 year" },
];

/**
 * Access tokens (ADR-0033 §3): one per client. A token reaches every project
 * connected above, so the wording treats it as what it is, a password. It is
 * shown once, here, and never again: the server keeps only its fingerprint.
 */
function ConnectorTokens({
  canCreate,
  tokens,
  setTokens,
}: {
  canCreate: boolean;
  tokens: ConnectorToken[] | null;
  setTokens: (tokens: ConnectorToken[]) => void;
}) {
  const [createProjects, setCreateProjects] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [days, setDays] = useState(LIFETIMES[0]!.days);
  // The secret of the token just created. Lives only in this component, until
  // it is hidden or the token is revoked.
  const [shown, setShown] = useState<{ tokenId: string; secret: string } | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  // The connector answers on this site, at /mcp.
  const endpoint = `${window.location.origin}/mcp`;

  const refresh = async () => {
    const listed = await listConnectorTokens();
    if (listed.ok) setTokens(listed.tokens);
    else setError(listed.error);
  };
  useEffect(() => {
    void refresh();
  }, []);

  const run = async (action: () => Promise<ConnectorResult>) => {
    setBusy(true);
    setError(null);
    const result = await action();
    if (!result.ok) setError(result.error);
    await refresh();
    setBusy(false);
  };

  const create = async () => {
    setShown(null);
    setBusy(true);
    setError(null);
    const result = await createConnectorToken(name.trim(), days, undefined, canCreate && createProjects);
    if (result.ok) {
      setShown({ tokenId: result.token.tokenId, secret: result.secret });
      setCreateProjects(false);
      setName("");
    } else setError(result.error);
    await refresh();
    setBusy(false);
  };

  const revoke = async (tokenId: string) => {
    const result = await revokeConnectorToken(tokenId);
    if (result.ok)
      setShown((current) => (current?.tokenId === tokenId ? null : current));
    return result;
  };

  return (
    <>
      <p className="settings-note">
        <strong>Access tokens.</strong> A token lets one AI client act as you on{" "}
        <strong>every project connected above</strong>.
        Create one per client, so each can be revoked on its own. Treat it like
        a password: anyone holding it can read those projects, and change them
        where a project is set to Auto.
      </p>
      <p className="settings-note" data-testid="connector-endpoint">
        Connect a project above and let it sync. Create a token below, then
        choose a setup method. Hosted MCP needs no local bridge or pairing.
      </p>
      <p className="settings-note">
        <strong>Remote MCP client</strong> · Paste this HTTP address and set
        <code> Authorization: Bearer </code> followed by your token. For
        URL-only clients, copy the private address shown after creation.
      </p>
      <McpSnippet label="Hosted MCP address" value={endpoint} />
      <p className="settings-note">
        <strong>Codex</strong> · Set <code>ACCAPO_MCP_TOKEN</code> privately
        in the environment that launches Codex. Run this in your terminal.
      </p>
      <McpSnippet
        label="Hosted Codex command"
        value={`codex mcp add accapo-hosted --url ${endpoint} --bearer-token-env-var ACCAPO_MCP_TOKEN`}
      />
      <McpCheck />
      {error !== null && (
        <p
          className="settings-note"
          role="alert"
          data-testid="connector-token-error"
        >
          {error}
          {tokens === null && (
            <>
              {" "}
              <button
                type="button"
                className="settings-secondary"
                data-testid="connector-token-retry"
                onClick={() => {
                  setError(null);
                  void refresh();
                }}
              >
                {ui("Try again")}
              </button>
            </>
          )}
        </p>
      )}
      {canCreate && (
        <label className="settings-note">
          <input type="checkbox" checked={createProjects} disabled={busy}
            onChange={(e) => setCreateProjects(e.currentTarget.checked)} />
          Allow this new token to create projects with the browser closed.
          Accapo stores them on the server in Auto mode. All your hosted tokens
          can read and edit them without approval. Existing projects keep their settings.
        </label>
      )}
      <div data-testid="connector-tokens">
        {tokens === null && error === null && (
          <p className="settings-note" role="status">
            {ui("Loading tokens…")}
          </p>
        )}
        {tokens?.length === 0 && (
          <p className="settings-note">{ui("No access tokens yet.")}</p>
        )}
        {(tokens ?? []).map((t) => (
          <div
            className="settings-identity-row"
            key={t.tokenId}
            data-token-id={t.tokenId}
          >
            <input
              type="text"
              readOnly
              aria-label={`Token name: ${t.name}`}
              aria-describedby={`connector-token-${t.tokenId}`}
              value={t.name}
            />
            <button
              type="button"
              className="settings-back"
              data-testid="connector-token-revoke"
              aria-label={`Revoke ${t.name}`}
              disabled={busy}
              onClick={() => {
                if (window.confirm(
                  ui("Revoke the token “{name}”? The client that uses it loses access at once. This cannot be undone.")
                    .replace("{name}", t.name),
                )) void run(() => revoke(t.tokenId));
              }}
            >
              Revoke
            </button>
            <p className="settings-row-detail" id={`connector-token-${t.tokenId}`}>
              {t.createProjects && `${ui("Can create Auto projects")} · `}
              {ui("Expires {date}").replace("{date}", new Date(t.expiresAtMs).toLocaleDateString())}
            </p>
          </div>
        ))}
      </div>
      <form
        className="settings-identity-row"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <input
          ref={nameField}
          type="text"
          aria-label="New token name"
          data-testid="connector-token-name"
          placeholder="Which client is it for? (e.g. Claude chat)"
          maxLength={64}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <select
          aria-label="Token lifetime"
          data-testid="connector-token-lifetime"
          value={days}
          onChange={(e) => setDays(Number(e.currentTarget.value))}
        >
          {LIFETIMES.map((l) => (
            <option key={l.days} value={l.days}>
              {l.label}
            </option>
          ))}
        </select>
        <button
          type="submit"
          className="settings-primary"
          data-testid="connector-token-create"
          disabled={busy || name.trim().length === 0}
        >
          Create token
        </button>
      </form>
      {shown !== null && (
        <>
          <div
            className="settings-saved-note"
            role="status"
            data-testid="connector-token-created"
          >
            Copy this token now. It is shown only this once: Accapo keeps a
            fingerprint of it, not the token, and cannot show it again.
          </div>
          <McpSnippet
            label="New access token"
            value={shown.secret}
            testId="connector-token-secret"
          />
          <p className="settings-note">
            For a chat app that only takes an address, paste this one instead.
            It contains the token, so treat the whole address as the password.
          </p>
          <McpSnippet
            label="Connector address with the token"
            value={`${endpoint}/${shown.secret}`}
            testId="connector-token-address"
          />
          <p>
            <button
              type="button"
              className="settings-secondary"
              data-testid="connector-token-hide"
              onClick={() => {
                setShown(null);
                nameField.current?.focus();
              }}
            >
              {ui("Done, hide token")}
            </button>
          </p>
        </>
      )}
    </>
  );
}
