import { TemplateShelf } from "./TemplateShelf.js";
import { ui, uiLocale, projectSearchKey, templateDescription } from "../ui-locale.js";
import { useEffect, useRef, useState } from "react";
import { withBase } from "../base.js";
import { settingsHref } from "../settings-sections.js";
import type { ProjectTemplate } from "../templates/index.js";
import { PROJECT_TEMPLATES, EINSTEIN_TEMPLATE_ID } from "../templates/index.js";
import { useFocusTrap } from "./use-focus-trap.js";
import { TemplateProof } from "./TemplateProof.js";
import { UniverseTemplateSetup } from "./UniverseTemplateSetup.js";
import { personalizeTemplate, printsDocumentTitle, templateCategory, templatePaper } from "./template-preview.js";
import "./template-picker.css";

// First pages rendered from the bundled defaults. The selected proof below
// compiles live, including any title, author or outline edits.
const covers = import.meta.glob<string>("../templates/covers/*.webp", {
  eager: true, import: "default",
});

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
  onPick: (template: ProjectTemplate) => void | Promise<void>;
}

/**
 * Human-readable file count, e.g. "1 file" / "5 files". The empty/no-op "start
 * from scratch" template (B8) reads "Empty project" rather than a bare "0 files".
 */
export function fileCountLabel(template: ProjectTemplate): string {
  const n = template.files.length;
  if (n === 0) return ui("Empty project");
  if (uiLocale === "it") return `${n} file`;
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
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [documentTitle, setDocumentTitle] = useState("");
  const [clean, setClean] = useState(false);
  const [author, setAuthor] = useState("");
  const proofRef = useRef<HTMLDivElement>(null);
  const packagesRef = useRef<HTMLAnchorElement>(null);
  const pending = useRef(false);
  const [creating, setCreating] = useState(false);
  const [failed, setFailed] = useState(false);
  const close = () => { if (!pending.current) onClose(); };
  const submit = async (choice: ProjectTemplate) => {
    if (pending.current) return;
    pending.current = true;
    setCreating(true);
    setFailed(false);
    try {
      await onPick(choice);
      onClose();
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setCreating(false);
    }
  };
  const term = projectSearchKey(query.trim());
  const matches = term ? catalog.filter(template => projectSearchKey([
    template.name, ui(template.name), template.description, templateDescription(template),
    templatePaper(template), ...template.files.map(file => file.path),
  ].join(" ")).includes(term)) : catalog;
  const visible = matches.filter(template => !category || templateCategory(template) === category);
  const selected = visible.find((t) => t.id === selectedId) ?? visible[0] ?? null;
  const editable = !!selected?.files.length && selected.id !== EINSTEIN_TEMPLATE_ID;
  const personalized = selected && editable ? personalizeTemplate(selected, documentTitle, author, clean) : selected;
  useEffect(() => {
    if (!open) {
      setClean(false);
      setDocumentTitle("");
      setAuthor("");
      setQuery("");
      setCategory("");
      setFailed(false);
    }
  }, [open]);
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
      if (!pending.current && !e.isComposing && e.key === "Escape") {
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
      aria-label={ui("Start from a template")}
      onClick={close}
    >
      <div
        ref={dialogRef}
        className="template-panel"
        data-testid="template-picker"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="template-header">
          <h2 ref={titleRef} tabIndex={-1} className="template-title">
            {ui("Start from a template")}
          </h2>
          <button type="button" className="template-package-jump" onClick={() => {
            packagesRef.current?.focus();
            packagesRef.current?.scrollIntoView({ block: "start" });
          }}>Typst Universe ↓</button>
          <button type="button" className="template-close" aria-label={ui("Close")} onClick={close}>
            ✕
          </button>
        </header>

        <TemplateShelf />
        <div className="template-filters">
          <label>{ui("Find a template")}<input
            ref={searchRef}
            type="search"
            placeholder={uiLocale === "it" ? "Nome, formato o file" : "Name, paper or file"}
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || !visible.length || event.key !== "ArrowDown") return;
              event.preventDefault();
              setSelectedId(visible[0]!.id);
              cardRefs.current[0]?.focus();
            }}
          /></label>
          <label>{ui("Category")}<select value={category} onChange={event => setCategory(event.target.value)}>
            <option value="">{ui("All categories")} ({matches.length})</option>
            {[...new Set(catalog.map(templateCategory))].map(value => (
              <option key={value} value={value}>
                {ui(value)} ({matches.filter(t => templateCategory(t) === value).length})
              </option>
            ))}
          </select></label>
          {(query || category) && <button type="button" onClick={() => {
            setQuery("");
            setCategory("");
            searchRef.current?.focus();
          }}>{ui("Clear filters")}</button>}
          {selected && <small role="status">{ui("Templates")} · {visible.indexOf(selected) + 1} / {visible.length}</small>}
        </div>

        <div
          className="template-grid"
          role="radiogroup"
          aria-label={ui("Project templates")}
          data-testid="template-grid"
        >
          {visible.map((t, index) => {
            const active = t.id === selected?.id;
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
                onDoubleClick={() => { if (active && personalized) void submit(personalized); }}
              >
                {PROJECT_TEMPLATES.includes(t) && (
                  <span className="template-cover" aria-hidden="true">
                    {t.files.length > 0 && <img alt="" src={covers[`../templates/covers/${t.id}.webp`]} />}
                  </span>
                )}
                <span className="template-card-name-row">
                  <span className="template-card-name">{ui(t.name)}</span>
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
                <span className="sr-only">{templateDescription(t)}</span>
                <span className="template-card-meta">{fileCountLabel(t)} · {ui(templatePaper(t))}</span>
              </button>
            );
          })}
        </div>
        {visible.length === 0 && <p role="status">{ui("No matching templates. Clear your search or choose another category.")}</p>}
        {personalized && <div className="template-personalize" tabIndex={-1} ref={proofRef}>
          <button type="button" className="template-secondary" onClick={() => {
            const index = visible.findIndex(t => t.id === selected?.id);
            cardRefs.current[index]?.focus();
          }}>{ui("Back to templates")}</button>
          {selected && ["article", "report"].includes(selected.id) && <label>
            <input type="checkbox" checked={clean} onChange={event => setClean(event.target.checked)} />
            {ui("Start with an outline only (no example text)")}
          </label>}
          {editable && <><label>{ui(selected && !printsDocumentTitle(selected) ? "Project name" : "Document title")}<input value={documentTitle} placeholder={selected?.name}
            onChange={event => setDocumentTitle(event.target.value)} /></label>
          <label>{ui("Author")}<input value={author} onChange={event => setAuthor(event.target.value)} /></label>
          {documentTitle && !documentTitle.trim() && <small role="status">
            {uiLocale === "it" ? "Gli spazi non sostituiscono il titolo." : "Spaces alone won’t override the template title."}
          </small>}
          {(documentTitle || author || (clean && ["article", "report"].includes(selected.id))) &&
            <button type="button" onClick={() => { setDocumentTitle(""); setAuthor(""); setClean(false); }}>
              {uiLocale === "it" ? "Ripristina modello" : "Reset customization"}
            </button>}
          <p>{ui("These fields update supported title blocks and PDF metadata. Inspect the proof to see the result.")}</p></>}
          <p className="template-card-desc">{templateDescription(personalized)}</p>
          <TemplateProof template={personalized} />
        </div>}
        <div className="template-intro">
          <a
            ref={packagesRef} className="template-universe-link"
            href="https://typst.app/universe/search/?kind=templates"
            target="_blank"
            rel="noopener noreferrer"
          >
            {ui("Browse Typst Universe templates")} <span aria-hidden="true">↗</span>
          </a>
          <p>
            The bundled templates above work offline. To use a Universe package, copy its versioned{" "}
            <code>#import</code> into your source and choose Auto or Server in{" "}
            <a href={withBase(settingsHref("compile", "/library"))}>{ui("Compile settings")}</a>.
            The server must support that exact package version.
          </p>
        </div>
        <UniverseTemplateSetup onPick={submit} />

        <footer className="template-footer" aria-busy={creating}>
          {failed && <p role="alert">{ui("Could not create this project. Check available browser storage and try again.")}</p>}
          {selected && <button type="button" className="template-secondary template-jump" disabled={creating}
            aria-label={ui("Preview and customize") + " · " + ui(selected.name)}
            onClick={() => { proofRef.current?.focus(); proofRef.current?.scrollIntoView({block:"start"}); }}>
            {uiLocale === "it" ? "Anteprima" : "Preview"}
          </button>}
          <button
            type="button"
            className="template-secondary"
            data-testid="template-cancel" disabled={creating}
            onClick={close}
          >
            {ui("Cancel")}
          </button>
          <button
            type="button"
            className="template-primary"
            data-testid="template-pick"
            disabled={creating || selected === null}
            onClick={() => {
              if (personalized) void submit(personalized);
            }}
          >
            {ui(creating ? "Creating project…" : "Use template")}
          </button>
        </footer>
      </div>
    </div>
  );
}
