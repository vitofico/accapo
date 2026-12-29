import { ui } from "../ui-locale.js";
import { useDocumentTitle } from "../use-document-title.js";
import { modelDisplayName } from "../model-display-name.js";
/**
 * `SettingsApp` — the unified `/settings` surface (#19.7, Rail & Islands).
 *
 * One calm page for everything that is a *preference* (device/user scope);
 * mid-session mode switches (focus, ⌘J, dock toggles, zoom) stay in the shell
 * chrome, and per-project surfaces (git remote, Share) stay in their panels.
 *
 * Sections (single source of truth: `settings-sections.ts`, which also feeds
 * the ⌘K deep-link entries and the status-chip popover link):
 *   - Appearance — the existing theme mechanism (`theme.ts`), applied + persisted.
 *   - Editor     — the existing editor-prefs module; the rail-foot "Aa" dock is
 *                  retired, this is its new home. Editors read prefs at mount,
 *                  so the copy is honest about when a change lands.
 *   - Compile    — the Local/Server/Auto posture (`CompilerModeToggle`, which
 *                  persists via compiler-mode.ts) + the deploy-injected server
 *                  URL shown READ-ONLY via the existing resolution seams.
 *   - AI provider— `ProviderSettings`, previously stranded in the legacy
 *                  `?single=1` shell; persistence shared with every shell
 *                  through `provider-storage.ts`.
 *   - Identity   — `LocalProfile.displayName` (already feeds presence and
 *                  attribution; this is its first UI). Honest copy: applies on
 *                  the NEXT join/share.
 *
 * Deep links: `/settings#<section>` scrolls the named section into view on
 * mount; the in-page nav uses plain `#<id>` anchors (native scroll, no router
 * involvement).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ProviderConfig } from "@galley/shared";
import { navigate, subscribeToRoute } from "../router.js";
import { withBase } from "../base.js";
import {
  SETTINGS_SECTIONS,
  sectionFromHash,
  settingsReturnHref,
  type SettingsSectionId,
} from "../settings-sections.js";
import { readAppliedTheme, setTheme, type ThemeMode } from "../theme.js";
import { resolveInitialSkin, setSkin, type Skin } from "../skin.js";
import {
  resolveBackgroundStyle,
  setBackgroundStyle,
  type BackgroundStyle,
} from "../background-style.js";
import { useEditorPrefs } from "../use-editor-prefs.js";
import { EditorPrefs } from "./EditorPrefs.js";
import { CompilerModeToggle } from "./CompilerModeToggle.js";
import { readServerUrlInputs } from "../compiler-assets.js";
import { resolveServerCompileUrl } from "./compiler-mode.js";
import { forgetConnections, isTemporaryConnection } from "../connection-storage.js";
import { PROVIDER_KEY } from "../provider-storage.js";
import { GITHUB_CONNECT_KEY } from "../github-connect.js";
import { GIT_REMOTE_KEY_PREFIX } from "../git-remote-config.js";
import { ProviderSettings } from "./ProviderSettings.js";
import { isManagedProvider } from "../managed-provider.js";
import { ManagedProviderSettings } from "./ManagedProviderSettings.js";
import { AgentAccessSettings } from "./AgentAccessSettings.js";
import { HostedConnectorSettings } from "./HostedConnectorSettings.js";
import { hostedConnectorEnabled } from "../hosted-connector.js";
import { AccountDataPanel } from "./AccountDataPanel.js";
import { ProfilePhoto } from "./ProfilePhoto.js";
import { AccountChip } from "./AccountChip.js";
import { WhatsNewLink } from "./WhatsNewApp.js";
import {
  loadStoredProvider,
  saveStoredProvider,
  clearStoredProvider,
} from "../provider-storage.js";
import {
  loadLocalProfile,
  MAX_DISPLAY_NAME_LENGTH,
  updateLocalProfile,
} from "../local-profile.js";
import { detectMac, formatKeys } from "../use-shortcuts.js";
import { getActiveAuthUser } from "../auth-gate.js";
import {
  clearGithubConnection,
  loadRedactedGithubConnection,
  saveGithubConnection,
  type RedactedGithubConnection,
} from "../github-connect.js";
import { validateToken } from "../github-api.js";
import "./settings-page.css";

const BACKGROUND_OPTIONS = [
  { style: "paper-layers", name: "Paper Layers", description: "Layered paper and printed ink" },
  { style: "plain", name: "Plain", description: "Quiet, solid surfaces" },
] as const;

const PALETTE_OPTIONS = [
  { skin: "studio", name: "Studio", description: "White, graphite and a touch of tangerine" },
  { skin: "golden-ochre", name: "Golden Ochre", description: "Chalk, charcoal and warm gold" },
  { skin: "press", name: "Plum Press", description: "Lavender paper, plum ink and lilac accents" },
  { skin: "aegean", name: "Aegean", description: "Warm paper, sea blue and terracotta" },
] as const;

/**
 * Connect GitHub — DEVICE-scoped credential only (paste-a-PAT → resolved login).
 * The PUSH TARGET (which repository) is per-project and lives in each project's
 * Git panel (`github-repo-target`), so this card carries no repo selection.
 *
 * Same write-only-token discipline as the git-remote panel: the input is a
 * password field, it is cleared after every attempt, and everything rendered
 * comes from the structurally token-free `RedactedGithubConnection`.
 */
function GithubConnectSettings() {
  const [view, setView] = useState<RedactedGithubConnection | null>(() =>
    loadRedactedGithubConnection(),
  );
  const [remember, setRemember] = useState(!isTemporaryConnection(GITHUB_CONNECT_KEY));
  const [tokenDraft, setTokenDraft] = useState("");
  const [busy, setBusy] = useState<null | "validate">(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const tokenRef = useRef<HTMLInputElement>(null);
  const disconnectRef = useRef<HTMLButtonElement>(null);
  // The pressed button is replaced: keep keyboard focus in the card.
  const connected = view !== null;
  const shown = useRef(connected);
  useEffect(() => {
    if (shown.current === connected) return;
    shown.current = connected;
    (connected ? disconnectRef : tokenRef).current?.focus();
  }, [connected]);

  const errorText = (err: unknown) =>
    err instanceof Error ? err.message : String(err);

  const validate = async () => {
    if (busy) return;
    const draft = tokenDraft.trim();
    setBusy("validate");
    setNote(null);
    try {
      const { login, warning } = await validateToken(draft);
      setTokenDraft(""); // write-only: the secret never lingers in component state
      if (!saveGithubConnection({ token: draft, login },undefined,remember)) {
        setNote({
          ok: false,
          text: "Could not save the connection in this browser.",
        });
        return;
      }
      setView(loadRedactedGithubConnection());
      setNote(warning ? { ok: false, text: warning } : { ok: true, text: `Connected as ${login}.` });
    } catch (err) {
      setTokenDraft(""); // clear on failure too — no secret left in the DOM
      setNote({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };

  const disconnect = () => {
    if(!clearGithubConnection().ok){
      setView(loadRedactedGithubConnection());
      setNote({ok:false,text:"Could not confirm removal. Check browser storage and retry."});
      return;
    }
    setView(null);
    setTokenDraft("");
    setNote({
      ok: true,
      text: "Disconnected — the token was removed from this browser.",
    });
  };

  return (
    <>
      <p className="settings-card-lead">
        Connect a GitHub account here, then choose the target repository in each
        project’s Git panel — every project keeps its own. The token is stored
        in this browser only and is sent to <code>api.github.com</code> directly
        — never to any Accapo server.
      </p>
      {view === null ? (
        <>
          <label><input type="checkbox" checked={remember} onChange={event=>setRemember(event.target.checked)}/> Remember GitHub on this device</label>
          <div className="settings-github-row">
            <input
              ref={tokenRef}
              type="password"
              autoComplete="off"
              data-testid="github-token-input"
              aria-label="GitHub personal access token"
              placeholder="GitHub personal access token"
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void validate();
              }}
            />
            <button
              type="button"
              className="settings-primary"
              data-testid="github-validate"
              disabled={busy !== null}
              onClick={() => void validate()}
            >
              {busy === "validate" ? "Validating…" : "Validate"}
            </button>
          </div>
          <p className="settings-note">
            Use a classic token with the <code>repo</code> scope, or a
            fine-grained token with <strong>Contents: read &amp; write</strong>{" "}
            on the target repository (creating a repository from a project’s Git
            panel needs the classic <code>repo</code> scope).
          </p>
        </>
      ) : (
        <>
          <p className="settings-github-connected">
            Connected as{" "}
            <strong data-testid="github-login">{view.login}</strong>.{" "}
            {isTemporaryConnection(GITHUB_CONNECT_KEY) &&
              `${ui("This connection ends when you reload the page.")} `}
            <button
              ref={disconnectRef}
              type="button"
              className="settings-secondary"
              data-testid="github-disconnect"
              onClick={disconnect}
            >
              Disconnect
            </button>
          </p>
          <p className="settings-note">
            {ui("Choose which repository each project uses in its Git panel. Pushing replaces the branch contents with that project’s current files. Fetch brings remote changes back for you to review before they are imported.")}
          </p>
        </>
      )}
      {note && (
        <p
          className="settings-saved-note"
          data-testid="github-status"
          data-ok={note.ok ? "true" : "false"}
          role="status"
        >
          {note.text}
        </p>
      )}
    </>
  );
}

export function SettingsApp() {
  // The document already carries the applied appearance, including choices
  // the current tab could make but the browser refused to save.
  const [backgroundStyle, setBackgroundState] = useState(() =>
    resolveBackgroundStyle(document.documentElement.dataset.backgroundStyle ?? null),
  );
  const chooseBackground = (style: BackgroundStyle) => {
    setBackgroundStyle(style);
    setBackgroundState(style);
  };
  const [themeMode, setThemeMode] = useState(readAppliedTheme);
  const chooseTheme = (mode: ThemeMode) => {
    setTheme(mode);
    setThemeMode(mode);
  };

  const [skin, setSkinState] = useState(() =>
    resolveInitialSkin({ stored: document.documentElement.dataset.skin ?? "golden-ochre" }),
  );
  const chooseSkin = (next: Skin) => {
    setSkin(next);
    setSkinState(next);
  };

  // --- Editor: the persisted prefs pair (same hook the shells use).
  const [prefs, setPrefs] = useEditorPrefs();

  // --- Compile: the RESOLVED trusted server URL, read-only (#5 Slice 5 — the
  // deploy injects it via VITE_GALLEY_COMPILE_URL; it is config, not a setting).
  const serverUrl = useMemo(
    () => resolveServerCompileUrl(readServerUrlInputs()),
    [],
  );

  // --- AI provider: shared persistence with every shell (provider-storage.ts).
  const [provider, setProvider] = useState<ProviderConfig | null>(() =>
    loadStoredProvider(),
  );
  const [connectionEpoch, resetConnections] = useState(0);
  const [providerNote, setProviderNote] = useState<string | null>(null);
  const managedProvider = window.__GALLEY_CONFIG__?.managedProvider;
  const providerActions = {
    config: provider,
    onSave(config: ProviderConfig, remember: boolean) {
      const result = saveStoredProvider(config, undefined, remember);
      if (!result.ok) {
        setProviderNote("Could not confirm saving this provider. Check storage or use a temporary connection.");
        return;
      }
      setProvider(config);
      const label =
        isManagedProvider(config) ? config.label : modelDisplayName(config.model);
      setProviderNote(result.scope === "memory"
        ? "Active only in this tab until reload. Any remembered provider remains on this device."
        : `Saved — the agent panel now uses ${label}.`);
    },
    onUseDemo() {
      if (provider && !window.confirm(
        ui("Switch to the demo model? The saved connection to {name}, with any API key, will be removed from this browser.")
          .replace("{name}", provider.label ?? ui("your provider")),
      )) return;
      if (!clearStoredProvider().ok) {
        setProvider(loadStoredProvider());
        setProviderNote("Could not confirm removal of the remembered provider. Check browser storage and retry.");
        return;
      }
      resetConnections(n => n + 1);
      setProvider(null);
      setProviderNote(
        "Using the built-in demo model — offline, canned answers, nothing leaves this browser.",
      );
    },
  };

  // --- Identity: LocalProfile.displayName (feeds presence + attribution).
  // When login is on, the boot AuthGate publishes the signed-in user before any
  // shell mounts (null in every auth-off run) — read it ONCE, same pattern as
  // ProjectApp. Prefill priority: a name the user already saved locally wins
  // (an explicit override, unless cleared), else the auth-provided display, else empty.
  const [authUser] = useState(() => getActiveAuthUser());
  const [displayName, setDisplayName] = useState<string>(
    () => loadLocalProfile().displayName?.trim() || authUser?.display || "",
  );
  const [nameSaved, setNameSaved] = useState<boolean | null>(null);
  useDocumentTitle(ui("Settings"));

  // Deep link (#19.7 R8): `/settings#compile` etc. scrolls the section into
  // view (a pushState navigation never auto-scrolls), also from this page.
  useEffect(() => {
    const showSection = () => {
      const section = sectionFromHash(window.location.hash);
      const target = section && document.getElementById(section);
      if (!target) return;
      target.tabIndex = -1;
      target.focus({preventScroll:true});
      target.scrollIntoView({ block: "start" });
    };
    showSection();
    return subscribeToRoute(showSection);
  }, []);

  const saveName = () => {
    const trimmed = displayName.trim();
    setNameSaved(updateLocalProfile({ displayName: trimmed }).saved);
    setDisplayName(trimmed);
  };

  const sectionTitle = (id: SettingsSectionId) =>
    SETTINGS_SECTIONS.find((s) => s.id === id)!.label;

  const returnTo = settingsReturnHref(window.location.search);
  return (
    <main
      className="settings-page"
      aria-labelledby="settings-title"
      data-testid="settings-page"
    >
      <div className="settings-page-inner">
        <div className="settings-topbar">
          <button
            type="button"
            className="settings-back"
            data-testid="settings-back"
            onClick={() => navigate(returnTo)}
          >
            ← {ui(returnTo === "/" || returnTo === "/library" ? "Back to Projects" : returnTo.startsWith("/p/") ? "Back to the editor" : "Back")}
          </button>
          {/* Same account chip + popover as the editor / Projects header. The
              "Settings" popover entry is omitted here on purpose — you are
              already on it — so the menu shows the identity and Sign out. The
              chip renders nothing on auth-off runs (no published user). */}
          {authUser && <AccountChip user={authUser} />}
        </div>

        <header className="settings-header">
          <h1 id="settings-title" className="settings-title">Settings</h1>
          <p className="settings-subtitle">
            Preferences for this browser — they apply everywhere you write, not
            to any one project. Project things (sharing, git remotes) live with
            each project.
          </p>
          <p
            className="settings-optional-lead"
            data-testid="settings-optional-lead"
          >
            Nothing here is required. Accapo writes and typesets fully offline
            in this browser — connect an AI provider or a GitHub account only
            when you want those features.
          </p>
        </header>

        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Settings sections">
            {SETTINGS_SECTIONS.map((s) => (
              <a
                key={s.id}
                href={`#${s.id}`}
                data-testid={`settings-nav-${s.id}`}
              >
                {s.label}
              </a>
            ))}
            <WhatsNewLink />
            <a href={withBase("/notices.html")}>Source and licenses</a>
          </nav>

          <div className="settings-sections">
            {/* ---------- Identity --------------------------------------------- */}
            <section
              id="identity"
              className="settings-card"
              data-testid="settings-section-identity"
              aria-label={sectionTitle("identity")}
            >
              <h2 className="settings-card-title">Identity</h2>
              <ProfilePhoto name={authUser?.display ?? displayName} />
              <p className="settings-card-lead">
                The name collaborators see — in presence, the share roster, and
                per-file attribution.
                {authUser && (
                  <>
                    {" "}
                    Started from your signed-in account — change it here to
                    override what collaborators see.
                  </>
                )}
              </p>
              <div className="settings-identity-row">
                <input
                  type="text"
                  data-testid="settings-display-name"
                  aria-label="Display name"
                  placeholder="Your name as collaborators see it"
                  maxLength={MAX_DISPLAY_NAME_LENGTH}
                  value={displayName}
                  onChange={(e) => {
                    setDisplayName(e.target.value);
                    setNameSaved(null);
                  }}
                  onKeyDown={(e) => {
                    if (!e.nativeEvent.isComposing && e.key === "Enter") saveName();
                  }}
                />
                <button
                  type="button"
                  className="settings-primary"
                  data-testid="settings-display-name-save"
                  onClick={saveName}
                >
                  Save
                </button>
              </div>
              {nameSaved && (
                <p
                  className="settings-saved-note"
                  data-testid="settings-display-name-saved"
                  role="status"
                >
                  Saved. It takes effect the next time you join or share a live
                  session — peers already in a room keep seeing your old name
                  until then.
                </p>
              )}
              {nameSaved === false && (
                <p
                  className="settings-note"
                  data-testid="settings-display-name-unsaved"
                  role="alert"
                >
                  {ui("Could not save your name in this browser. Check browser storage and try again.")}
                </p>
              )}
              <AccountDataPanel user={authUser} />
            </section>

            {/* ---------- AI provider ------------------------------------------ */}
            <section
              id="ai"
              className="settings-card"
              data-testid="settings-section-ai"
              aria-label={sectionTitle("ai")}
            >
              <h2 className="settings-card-title">AI provider</h2>
              <p className="settings-card-lead">
                Current text model{" "}
                <strong data-testid="settings-provider-current">
                  {provider
                    ? isManagedProvider(provider) ? provider.label : modelDisplayName(provider.model)
                    : "Demo (offline)"}
                </strong>

              </p>
              {managedProvider ? (
                <ManagedProviderSettings key={connectionEpoch} label={managedProvider.label} {...providerActions} />
              ) : (
                <ProviderSettings key={connectionEpoch} {...providerActions} />
              )}
              <details>
                <summary>Forget AI and Git connections</summary>
                <p>This removes the provider, GitHub login and all projects’ Git remote settings in this browser. Projects and history stay here. Reload any other open tabs.</p>
                <button type="button" onClick={()=>{
                  const ok=forgetConnections([PROVIDER_KEY,GITHUB_CONNECT_KEY],GIT_REMOTE_KEY_PREFIX+".");
                  resetConnections(n=>n+1);
                  setProvider(loadStoredProvider());
                  setProviderNote(ok?"AI and Git connections removed from this browser.":"Removal incomplete. Check browser storage and retry.");
                }}>Forget all AI and Git connections</button>
              </details>
              {providerNote && (
                <p
                  className="settings-saved-note"
                  data-testid="settings-provider-saved"
                  role="status"
                >
                  {providerNote}
                </p>
              )}
            </section>

            {/* ---------- Appearance ---------------------------------------- */}
            <section
              id="appearance"
              className="settings-card"
              data-testid="settings-section-appearance"
              aria-label={sectionTitle("appearance")}
            >
              <h2 className="settings-card-title">Appearance</h2>
              <p className="settings-card-lead">
                Choose the workspace background, palette and mode. Typst controls
                the appearance of the document.
              </p>
              <h3 className="settings-subhead">Background style</h3>
              <div
                className="settings-theme-choice"
                role="group"
                aria-label="Background style"
              >
                {BACKGROUND_OPTIONS.map(({ style, name, description }) => (
                  <button
                    key={style}
                    type="button"
                    className="settings-theme-option settings-background-option"
                    data-testid={`settings-background-${style}`}
                    aria-pressed={backgroundStyle === style}
                    onClick={() => chooseBackground(style)}
                  >
                    <span
                      className="background-preview"
                      data-style={style}
                      aria-hidden="true"
                    />
                    <span className="settings-theme-name">{name}</span>
                    <span className="settings-theme-desc">{description}</span>
                  </button>
                ))}
              </div>
              <h3 className="settings-subhead">Colour palette</h3>
              <div
                className="settings-theme-choice"
                role="group"
                aria-label="Colour palette"
              >
                {PALETTE_OPTIONS.map(({ skin: option, name, description }) => (
                  <button
                    key={option}
                    type="button"
                    className="settings-theme-option"
                    data-testid={`settings-skin-${option}`}
                    aria-pressed={skin === option}
                    onClick={() => chooseSkin(option)}
                  >
                    <span aria-hidden="true" className="palette-sample" data-palette={option} />
                    <span className="settings-theme-name">{name}</span>
                    <span className="settings-theme-desc">{description}</span>
                  </button>
                ))}
              </div>
              <h3 className="settings-subhead">Theme</h3>
              <div
                className="settings-theme-choice"
                role="group"
                aria-label="Theme"
              >
                <button
                  type="button"
                  className="settings-theme-option"
                  data-testid="settings-theme-light"
                  aria-pressed={themeMode === "light"}
                  onClick={() => chooseTheme("light")}
                >
                  <span className="settings-theme-name">Light</span>
                  <span className="settings-theme-desc">
                    Refined Typesetter — warm paper and ink
                  </span>
                </button>
                <button
                  type="button"
                  className="settings-theme-option"
                  data-testid="settings-theme-dark"
                  aria-pressed={themeMode === "dark"}
                  onClick={() => chooseTheme("dark")}
                >
                  <span className="settings-theme-name">Dark</span>
                  <span className="settings-theme-desc">
                    Ink &amp; Glass — a low lamp over the press
                  </span>
                </button>
              </div>
              <p className="settings-note">
                Also one keystroke away anywhere: <kbd>{formatKeys("Mod-j", detectMac())}</kbd> toggles the
                theme.
              </p>
            </section>

            {/* ---------- Editor --------------------------------------------- */}
            <section
              id="editor"
              className="settings-card"
              data-testid="settings-section-editor"
              aria-label={sectionTitle("editor")}
            >
              <h2 className="settings-card-title">Editor</h2>
              <p className="settings-card-lead">
                How the source editor renders, on every document on this device.
              </p>
              <EditorPrefs
                embedded
                prefs={prefs}
                onChange={setPrefs}
                open
                onClose={() => {}}
              />
              <p className="settings-note">
                Saved immediately; an editor that is already open picks the
                change up when you return to it.
              </p>
            </section>

            {/* ---------- Compile --------------------------------------------- */}
            <section
              id="compile"
              className="settings-card"
              data-testid="settings-section-compile"
              aria-label={sectionTitle("compile")}
            >
              <h2 className="settings-card-title">Compile</h2>
              <p className="settings-card-lead">
                Preview and agent checks use this compiler policy. <strong>Local</strong> typesets
                in your browser. <strong>Server</strong> sends the document and its assets
                to the configured compile service. <strong>Auto</strong> can use that
                service for package imports or when local compilation fails. Model
                requests use the separate provider settings above.
              </p>
              <CompilerModeToggle />
              <dl className="settings-kv">
                <dt>Compile server</dt>
                <dd data-testid="settings-compile-url">
                  {serverUrl ?? "Not configured for this deployment."}
                </dd>
              </dl>
              <p className="settings-note">
                The server address is injected by the deployment, not editable
                here. Without one, Server and Auto stay safely on the local
                compiler. Live compile status shows in the editor’s status chip.
              </p>
              {serverUrl == null && (
                <p
                  className="settings-note"
                  data-testid="settings-compile-hint"
                >
                  Self-hosting? Server compile is opt-in — the default{" "}
                  <code>docker compose up</code> ships no compile service. To
                  enable it, run{" "}
                  <code>
                    docker compose -f docker-compose.yml -f
                    docker-compose.compile.yml --profile compile up --build
                  </code>{" "}
                  (the overlay pre-sets <code>GALLEY_COMPILE_URL</code> to{" "}
                  <code>http://127.0.0.1:3001/compile</code>), then reload. See{" "}
                  <strong>
                    docs/self-host.md → Enabling server-side compile
                  </strong>
                  .
                </p>
              )}
            </section>

            {/* ---------- Connect GitHub --------------------------------------- */}
            <section
              id="github"
              className="settings-card"
              data-testid="settings-section-github"
              aria-label={sectionTitle("github")}
            >
              <h2 className="settings-card-title">Connect GitHub</h2>
              <GithubConnectSettings key={connectionEpoch} />
            </section>

            {/* ---------- Agent Access ----------------------------------------- */}
            <section
              id="agent-access"
              className="settings-card"
              data-testid="settings-section-agent-access"
              aria-label={sectionTitle("agent-access")}
            >
              <h2 className="settings-card-title">Agent Access</h2>
              {/* Two ways in (ADR-0033). The second appears only where the
                  operator enabled it; without it this card is unchanged. */}
              {hostedConnectorEnabled() ? (
                <>
                  <p className="settings-card-lead" data-testid="agent-access-routes">
                    Choose the local bridge for an agent on this computer. Choose
                    the hosted connector for a remote client or access while
                    Accapo is closed. Each connection has its own permissions.
                  </p>
                  <h3 className="settings-subhead">Local bridge</h3>
                  <AgentAccessSettings />
                  <h3 className="settings-subhead">Hosted connector</h3>
                  <HostedConnectorSettings />
                </>
              ) : (
                <AgentAccessSettings />
              )}
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}
