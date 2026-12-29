import { useEffect, useRef, type ReactNode } from "react";
import { getActiveAuthUser } from "../auth-gate.js";
import { withBase } from "../base.js";
import { navigate, routeHref } from "../router.js";
import { settingsHref, type SettingsSectionId } from "../settings-sections.js";
import { ui } from "../ui-locale.js";
import { useDocumentTitle } from "../use-document-title.js";
import { AccountChip } from "./AccountChip.js";

type Update = {
  id: string;
  title: string;
  description: string;
  highlights?: readonly string[];
  action?: { label: string; section: SettingsSectionId };
};

const [latestUpdate, ...earlierUpdates]: [Update, ...Update[]] = [
  {
    id: "self-hosted-models",
    title: "Choose models for writing and images",
    description:
      "Connect a provider in AI settings to see which models support writing or image generation. Self-hosters can also offer a shared catalog through Svincolo.",
    highlights: [
      "Choose a text model and a separate image model when your provider offers both.",
      "Preview a generated image, add a description and decide whether to insert it.",
      "On servers with local embeddings, use Search by meaning in Projects. Review the selected projects before sending saved passages to the server.",
    ],
  },
  {
    id: "search-and-review-tools",
    title: "Find and review changes across a project",
    description:
      "Search across files, leave a whole file out of a replacement, or narrow a comparison to the files that changed.",
    highlights: [
      "Filter saved versions by name or message and compare two revisions in chronological order.",
      "Find a phrase in the text reader and jump between matches with Enter and Shift+Enter.",
      "Preview CSV cells before inserting a table and filter citations without another online search.",
      "Choose an exact zoom level and check the page range and filename before exporting PNGs.",
    ],
  },
  {
    id: "manuscript-review-and-recovery",
    title: "From first draft to submission",
    description:
      "Start a report or article with a clean outline, or choose a journal example and add your title and byline. You can also save a private template for your next project.",
    highlights: [
      "Turn on cursor memory in Reading trail and reminders to pick up where you left off on this device.",
      "Open Context, budget and privacy before an AI edit to limit what the model can read and flag changes to selected numbers, citations or formulas for review.",
      "Use Before you send to check your manuscript against your own submission rules.",
      "Test a downloaded backup in a temporary project before clearing browser data.",
    ],
  },
  {
    id: "aegean-palette",
    title: "Aegean comes to Appearance",
    description:
      "Choose Aegean for blue controls and terracotta labels on warm paper or deep navy. Your document keeps its own colours.",
    action: { label: "Open Appearance", section: "appearance" },
  },
  {
    id: "press-palette-and-appearance-selection",
    title: "Plum Press in Appearance",
    description:
      "Plum Press pairs lavender paper with plum controls in light mode and deep plum with lilac controls in dark mode. A check mark now shows your active background, palette and mode in Appearance, even when keyboard focus moves to another choice.",
    action: { label: "Open Appearance", section: "appearance" },
  },
  {
    id: "independent-workspace-backgrounds",
    title: "Choose your workspace background",
    description:
      "Paper Layers is the default background. Choose Plain for solid surfaces. Both work with every palette and mode.",
    action: { label: "Open Appearance", section: "appearance" },
  },
  {
    id: "golden-ochre-artwork",
    title: "A Golden Ochre workspace",
    description:
      "Golden Ochre brings warm gold to the controls, with chalk in light mode and charcoal in dark mode.",
  },
  {
    id: "server-copy-by-default",
    title: "Check what is saved before clearing browser data",
    description:
      "Sign-in alone does not back up a project. Local-only projects stay on this device. When server copies are enabled the operator can read the stored text. Images and fonts need hosted asset storage and a completed transfer. Check each project’s server confirmation and any missing assets before clearing data. For local projects or named history, make and test a backup first. Agent access is a separate choice.",
  },
  {
    id: "before-you-send",
    title: "Check your document before sending",
    description:
      "Open Before you send in the writing pane to check page limits, paper size, and unfinished source markers.",
  },
  {
    id: "studio-press-and-backgrounds",
    title: "Plain and illustrated backgrounds",
    description:
      "Pair your workspace palette with a plain or illustrated background under Appearance.",
  },
];

const seenUpdateKey = "galley.whatsNew.seenUpdate";
let seenInSession = false;
export const whatsNewLinkId = "settings-whats-new-link";

function hasUnreadUpdate(): boolean {
  if (seenInSession) return false;
  try {
    return localStorage.getItem(seenUpdateKey) !== latestUpdate.id;
  } catch {
    return true;
  }
}

function markUpdateSeen(): void {
  try {
    localStorage.setItem(seenUpdateKey, latestUpdate.id);
  } catch {
    // The indicator still clears for this session when storage is unavailable.
    seenInSession = true;
  }
}

function SettingsLink({
  href,
  id,
  label,
  className,
  children,
}: {
  href: string;
  id?: string;
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      href={withBase(href)}
      id={id}
      aria-label={label}
      className={className}
      onClick={(event) => {
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        navigate(href);
      }}
    >
      {children}
    </a>
  );
}

export function WhatsNewLink() {
  const unread = hasUnreadUpdate();
  return (
    <SettingsLink
      href={`${routeHref({ kind: "whats-new" })}${window.location.search}`}
      id={whatsNewLinkId}
      label={unread ? "What’s new, unread updates" : "What’s new"}
    >
      What’s new
      {unread && <span className="whats-new-unread" aria-hidden="true" />}
    </SettingsLink>
  );
}

export function WhatsNewApp() {
  const from =
    new URLSearchParams(window.location.search).get("from") ?? undefined;
  const authUser = getActiveAuthUser();
  const title = useRef<HTMLHeadingElement>(null);
  useDocumentTitle(ui("What’s new"));
  useEffect(() => {
    markUpdateSeen();
    window.scrollTo(0, 0);
    title.current?.focus({ preventScroll: true });
  }, []);

  return (
    <main className="settings-page" aria-labelledby="whats-new-title">
      <div className="settings-page-inner whats-new-content">
        <div className="settings-topbar">
          <button
            type="button"
            className="settings-back"
            onClick={() => navigate(settingsHref(undefined, from))}
          >
            <span aria-hidden="true">← </span>Settings
          </button>
          {authUser && <AccountChip user={authUser} />}
        </div>
        <header className="settings-header">
          <h1
            id="whats-new-title"
            className="settings-title"
            tabIndex={-1}
            ref={title}
          >
            What’s new
          </h1>
        </header>
        {[
          { id: "whats-new-latest", title: "Latest", updates: [latestUpdate] },
          {
            id: "whats-new-earlier",
            title: "Earlier",
            updates: earlierUpdates,
          },
        ].map(
          ({ id, title, updates }) =>
            updates.length > 0 && (
              <section
                key={id}
                className="whats-new-group"
                aria-labelledby={id}
              >
                <h2 id={id} className="settings-subhead">
                  {title}
                </h2>
                {updates.map(({ id, title, description, highlights, action }) => (
                  <article key={id} className="whats-new-update">
                    <h3 className="settings-card-title">{title}</h3>
                    <p className="settings-card-lead">{description}</p>
                    {highlights && (
                      <ul className="settings-card-lead">
                        {highlights.map((text) => (
                          <li key={text}>{text}</li>
                        ))}
                      </ul>
                    )}
                    {action && (
                      <SettingsLink
                        href={settingsHref(action.section, from)}
                        className="whats-new-action"
                      >
                        {action.label} <span aria-hidden="true">→</span>
                      </SettingsLink>
                    )}
                  </article>
                ))}
              </section>
            ),
        )}
      </div>
    </main>
  );
}
