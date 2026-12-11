import { useEffect, useRef, useState } from "react";
import { withBase } from "../base.js";
import { settingsHref } from "../settings-sections.js";
import type { ProjectTemplate } from "../templates/index.js";
import { PROJECT_TEMPLATES } from "../templates/index.js";
import { useFocusTrap } from "./use-focus-trap.js";
import { TemplateProof } from "./TemplateProof.js";
import { UniverseTemplateSetup } from "./UniverseTemplateSetup.js";
import { personalizeTemplate, templateCategory, templatePaper } from "./template-preview.js";
import "./template-picker.css";

/** Short, scannable badge label for package-backed templates. */
export const REQUIRES_PACKAGES_BADGE = "Universe packages";

/**
 * Why a package-backed template needs a server compiler, and how to enable it
 * (badge tooltip + aria-label). Actionable, not a dead "can't be built yet."
 */
export const REQUIRES_PACKAGES_HINT =
  "Uses Typst Universe @preview packages. Choose Auto or Server in Settings → Compile. The server must support the exact package versions.";

/**
 * TemplatePicker (roadmap #2) — browse the bundled multi-file project templates
 * and pick one to instantiate into a fresh project. UNMOUNTED for now: Lane F
 * mounts it and wires `onPick` to the template→project transaction.
 *
 * PRESENTATIONAL + CONTROLLED, modeled on ImportPanel / the authoring overlays:
 * a backdrop + centered card with Escape/close, a selectable grid of template
 * cards, and an explicit "Use template" confirm. It owns only the local
 * highlight; the chosen template is handed back through `onPick` (the host
 * decides what instantiation means). Defaults `templates` to the bundled catalog
 * so a bare `<TemplatePicker open onClose={…} onPick={…} />` shows the showcase.
 */

export interface TemplatePickerProps {
  open: boolean;
  onClose: () => void;
  /** Catalog to browse; defaults to the bundled `PROJECT_TEMPLATES`. */
  templates?: ProjectTemplate[];
  /** The user picked a template (their explicit confirm). */
  onPick: (template: ProjectTemplate) => void;
}

/**
 * Human-readable file count, e.g. "1 file" / "5 files". The empty/no-op "start
 * from scratch" template (B8) reads "Empty project" rather than a bare "0 files".
 */
export function fileCountLabel(template: ProjectTemplate): string {
  const n = template.files.length;
  if (n === 0) return "Empty project";
  return `${n} file${n === 1 ? "" : "s"}`;
}

/**
 * Whether a template depends on `@preview` packages and therefore cannot be
 * instantiated by the offline/fail-closed browser worker (reserved for a later
 * server-backed slice). The bundled catalog leaves this unset, so every bundled
 * template reads `false`. The picker renders a "needs packages" badge when true.
 */
export function requiresPackages(template: ProjectTemplate): boolean {
  return template.requiresPackages ?? false;
}

export function TemplatePicker({ open, onClose, templates, onPick }: TemplatePickerProps) {
  const catalog = templates ?? PROJECT_TEMPLATES;
  // Local highlight only; the editor/host is the source of truth for what gets
  // created. Default to the first template when the dialog opens.
  const [selectedId, setSelectedId] = useState<string | null>(catalog[0]?.id ?? null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const cardRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [documentTitle, setDocumentTitle] = useState("");
  const [author, setAuthor] = useState("");
  const visible = catalog.filter(template => (!category || templateCategory(template) === category) &&
    `${template.name} ${template.description}`.toLowerCase().includes(query.toLowerCase()));
  const selected = catalog.find((t) => t.id === selectedId) ?? null;
  const personalized = selected ? personalizeTemplate(selected, documentTitle, author) : null;
  useEffect(() => { setDocumentTitle(""); setAuthor(""); }, [selectedId]);
  useEffect(() => {
    if (visible.length && !visible.some(template => template.id === selectedId)) setSelectedId(visible[0]!.id);
  }, [query, category, catalog, selectedId]);

  // A11y (#23.5): trap Tab within the dialog + restore focus to the trigger on
  // close. Additive — Escape is handled separately below.
  useFocusTrap(dialogRef, open);

  // Re-seed the highlight whenever the panel (re)opens or the catalog changes, so
  // a stale id from a previous open never lingers.
  useEffect(() => {
    if (open) setSelectedId(catalog[0]?.id ?? null);
  }, [open, catalog]);

  // Keep the start of the picker in view when the template list scrolls.
  useEffect(() => {
    if (open) titleRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="template-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Start from a template"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="template-panel"
        data-testid="template-picker"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="template-header">
          <h2 ref={titleRef} tabIndex={-1} className="template-title">
            Start from a template
          </h2>
          <button type="button" className="template-close" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </header>

        <div className="template-intro">
          <a
            className="template-universe-link"
            href="https://typst.app/universe/search/?kind=templates"
            target="_blank"
            rel="noopener noreferrer"
          >
            Browse Typst Universe templates <span aria-hidden="true">↗</span>
          </a>
          <p>
            Templates below work offline. To use a Universe package, copy its versioned{" "}
            <code>#import</code> into your source and choose Auto or Server in{" "}
            <a href={withBase(settingsHref("compile", "/library"))}>Compile settings</a>.
            The server must support that exact package version.
          </p>
        </div>

        <div className="template-filters">
          <label>Find a template<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
          <label>Category<select value={category} onChange={event => setCategory(event.target.value)}>
            <option value="">All categories</option>{[...new Set(catalog.map(templateCategory))].map(value => <option key={value}>{value}</option>)}
          </select></label>
        </div>

        <div
          className="template-grid"
          role="radiogroup"
          aria-label="Project templates"
          data-testid="template-grid"
        >
          {visible.map((t, index) => {
            const active = t.id === selectedId;
            const needsPackages = requiresPackages(t);
            return (
              <button
                type="button"
                key={t.id}
                className="template-card"
                data-testid="template-card"
                data-template-id={t.id}
                data-selected={active ? "true" : "false"}
                data-requires-packages={needsPackages ? "true" : "false"}
                role="radio"
                aria-checked={active}
                ref={element => { cardRefs.current[index] = element; }}
                tabIndex={active ? 0 : -1}
                onKeyDown={(event) => {
                  const key = event.key;
                  const target = key === "Home" ? 0 : key === "End" ? visible.length - 1
                    : key === "ArrowRight" || key === "ArrowDown" ? (index + 1) % visible.length
                    : key === "ArrowLeft" || key === "ArrowUp" ? (index - 1 + visible.length) % visible.length : null;
                  if (target === null || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  setSelectedId(visible[target]!.id);
                  cardRefs.current[target]?.focus();
                }}
                onClick={() => setSelectedId(t.id)}
                onDoubleClick={() => onPick(t.id === selectedId && personalized ? personalized : t)}
              >
                <span className="template-card-name-row">
                  <span className="template-card-name">{t.name}</span>
                  {needsPackages && (
                    <span
                      className="template-card-badge"
                      data-testid="template-requires-packages"
                      title={REQUIRES_PACKAGES_HINT}
                      aria-label={REQUIRES_PACKAGES_HINT}
                    >
                      {REQUIRES_PACKAGES_BADGE}
                    </span>
                  )}
                </span>
                <span className="template-card-desc">{t.description}</span>
                <span className="template-card-meta">{fileCountLabel(t)} · {templatePaper(t)}</span>
              </button>
            );
          })}
        </div>
        {visible.length === 0 && <p role="status">No matching templates. Clear your search or choose another category.</p>}
        {personalized && <div className="template-personalize">
          {personalized.files.length > 0 && <><label>Document title<input value={documentTitle} placeholder={selected?.name}
            onChange={event => setDocumentTitle(event.target.value)} /></label>
          <label>Author<input value={author} onChange={event => setAuthor(event.target.value)} /></label>
          <p>These fields update supported title blocks and PDF metadata. Inspect the proof to see the result.</p></>}
          <TemplateProof template={personalized} />
        </div>}
        <UniverseTemplateSetup onPick={onPick} />

        <footer className="template-footer">
          <button
            type="button"
            className="template-secondary"
            data-testid="template-cancel"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="template-primary"
            data-testid="template-pick"
            disabled={selected === null}
            onClick={() => {
              if (personalized) onPick(personalized);
            }}
          >
            Use template
          </button>
        </footer>
      </div>
    </div>
  );
}
