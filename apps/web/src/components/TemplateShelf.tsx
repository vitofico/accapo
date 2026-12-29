import { useEffect, useRef, useState } from "react";
import type { ProjectInput } from "@galley/shared";
import { compileErrorText, initCompiler } from "../compiler-assets.js";
import {
  createProjectWithBinaries,
  projectProfileGuard,
} from "../import-create.js";
import { shelf, shelfPath, templateCopy } from "../template-shelf.js";
import { projectSearchKey, ui, uiFill } from "../ui-locale.js";
import "./template-shelf.css";
import { Preview } from "./Preview.js";

export function SaveTemplate({
  source,
  initiallyOpen = false,
}: {
  source: ProjectInput;
  initiallyOpen?: boolean;
}) {
  const [assertProfile] = useState(() => projectProfileGuard());
  const [name, setName] = useState("");
  const [open, setOpen] = useState(initiallyOpen);
  const [picked, setPicked] = useState(() => new Set([source.main]));
  const [main, setMain] = useState<string>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [proof, setProof] = useState<{
    input: ProjectInput;
    svg: string;
    source: ProjectInput;
  }>();
  const run = useRef(0);
  const shown = proof?.source === source ? proof : undefined;
  const invalidate = () => {
    run.current++;
    setProof(undefined);
    setMessage("");
  };
  const paths = [...source.files, ...(source.binaryFiles ?? [])]
    .map((f) => f.path)
    .filter(shelfPath);
  const included = paths.filter((path) => picked.has(path));
  const original = source.files.find((f) => f.path === source.main)?.text ?? "";
  async function compile() {
    const id = ++run.current;
    setBusy(true);
    setMessage("");
    try {
      const input = templateCopy(source, picked, main ?? original);
      const compiler = await initCompiler("local");
      try {
        const rendered = await compiler.render(input);
        if (!rendered.ok || !rendered.pages.length)
          throw Error(
            rendered.diagnostics.map((d) => d.message).join(" ") || ui("No proof."),
          );
        if (run.current === id)
          setProof({
            source,
            input,
            svg: rendered.pages.map((p) => p.svg).join("\n"),
          });
      } finally {
        compiler.dispose();
      }
    } catch (error) {
      if (run.current === id)
        setMessage(compileErrorText(error) ?? ui("Local proof unavailable."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      open={open}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (!e.currentTarget.open) invalidate();
      }}
    >
      <summary>{ui("Save a private template")}</summary>
      {open && (
        <>
          <p>
            {ui(
              "Only checked files are copied on this device. Replace identifying details with prompts below. Source comments inside selected files remain. History, chats, review threads and hidden records are excluded.",
            )}
          </p>
          <label>
            {ui("Template name")}
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={100}
            />
          </label>
          {name && !name.trim() && (
            <small role="status">
              {ui("Enter a name with more than spaces.")}
            </small>
          )}
          <div className="template-shelf-controls">
            <small role="status">
              {uiFill("{n} of {total} files included", {
                n: included.length,
                total: paths.length,
              })}
            </small>
            {paths.length > 1 && (
              <>
                <button
                  type="button"
                  disabled={included.length === paths.length}
                  onClick={() => {
                    invalidate();
                    setPicked(new Set(paths));
                  }}
                >
                  {ui("Include all files")}
                </button>
                <button
                  type="button"
                  disabled={included.length === 1 && picked.has(source.main)}
                  onClick={() => {
                    invalidate();
                    setPicked(new Set([source.main]));
                  }}
                >
                  {ui("Main file only")}
                </button>
              </>
            )}
          </div>
          {paths.map((path) => (
            <label key={path}>
              <input
                type="checkbox"
                checked={picked.has(path)}
                disabled={path === source.main}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.target.checked) next.add(path);
                  else next.delete(path);
                  setPicked(next);
                  invalidate();
                }}
              />
              <bdi>{path}</bdi>
              {path === source.main && ` (${ui("required")})`}
            </label>
          ))}
          <label>
            {ui("Main source for new copies")}
            <textarea
              rows={8}
              value={main ?? original}
              onChange={(e) => {
                invalidate();
                setMain(e.target.value);
              }}
            />
          </label>
          <p>
            {ui("Omitted files")} ·{" "}
            {paths.filter((p) => !picked.has(p)).join(", ") || ui("none")}
          </p>
          <button type="button" disabled={busy} onClick={() => void compile()}>
            {ui("Check included files locally")}
          </button>
          {shown && (
            <>
              <p className="template-shelf-files">
                {uiFill(
                  "Checked locally with {files}. All included files are saved, even those unused in the proof.",
                  { files: included.join(", ") },
                )}
              </p>
              <Preview
                temporary
                svg={shown.svg}
                placeholder={ui("Private proof")}
                testId="shelf-preview"
              />
              <button
                type="button"
                disabled={busy || !name.trim()}
                onClick={async () => {
                  try {
                    assertProfile();
                  } catch {
                    setMessage(ui("The current profile changed. Reopen Projects."));
                    return;
                  }
                  setBusy(true);
                  try {
                    await shelf("readwrite", (s) =>
                      s.add(shown.input, name.trim()),
                    );
                    setMessage(ui("Saved to Private templates in Library."));
                  } catch {
                    setMessage(ui("Use a unique name and check browser storage."));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {ui("Save reviewed template")}
              </button>
            </>
          )}
          <p role="status">{message}</p>
        </>
      )}
    </details>
  );
}
export function TemplateShelf() {
  const [assertProfile] = useState(() => projectProfileGuard());
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [names, list] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [unreadable, setUnreadable] = useState(false);
  const load = () => {
    void shelf("readonly", (s) => s.getAllKeys()).then(
      (keys) => {
        list(keys.map(String));
        setUnreadable(false);
      },
      () => setUnreadable(true),
    );
  };
  useEffect(load, []);
  if (unreadable)
    return (
      <p role="status">
        {ui(
          "Private templates could not be read. Close other Accapo tabs and retry.",
        )}{" "}
        <button type="button" onClick={load}>
          {ui("Retry")}
        </button>
      </p>
    );
  if (!names.length) return null;
  const matches = names.filter((name) =>
    projectSearchKey(name).includes(projectSearchKey(query.trim())),
  );
  return (
    <details>
      <summary>
        {ui("Private templates")} ({names.length})
      </summary>
      {(names.length > 1 || query) && (
        <div className="template-shelf-controls">
          <input
            ref={searchRef}
            type="search"
            aria-label={ui("Find a private template")}
            placeholder={ui("Find a private template")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
            >
              {ui("Show all templates")}
            </button>
          )}
          {!matches.length && (
            <small role="status">{ui("No private templates match.")}</small>
          )}
        </div>
      )}
      <ul>
        {matches.map((name) => (
          <li key={name}>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  assertProfile();
                  const seed: ProjectInput = await shelf("readonly", (s) =>
                    s.get(name),
                  );
                  const clean = templateCopy(
                    seed,
                    new Set(
                      [...seed.files, ...(seed.binaryFiles ?? [])].map(
                        (f) => f.path,
                      ),
                    ),
                    seed.files.find((f) => f.path === seed.main)!.text,
                  );
                  assertProfile();
                  await createProjectWithBinaries(
                    {
                      kind: "blank",
                      name,
                      files: clean.files,
                      mainPath: clean.main,
                      demoHistory: false,
                    },
                    clean.binaryFiles ?? [],
                    undefined,
                    assertProfile,
                  );
                } catch {
                  setMessage(
                    ui("Could not open this template. Check storage and retry."),
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              {uiFill("New from {name}", { name })}
            </button>
            <button
              type="button"
              disabled={busy}
              aria-label={uiFill("Remove template {name}", { name })}
              onClick={async () => {
                if (
                  !window.confirm(
                    uiFill("Remove template “{name}” from this device?", { name }),
                  )
                )
                  return;
                try {
                  assertProfile();
                  await shelf("readwrite", (s) => s.delete(name));
                  list((old) => old.filter((n) => n !== name));
                } catch {
                  setMessage(ui("The template could not be removed."));
                }
              }}
            >
              {ui("Remove")}
            </button>
          </li>
        ))}
      </ul>
      <p role="status">{message}</p>
    </details>
  );
}
