import { useEffect, useRef, useState } from "react";
import type { ProjectInput } from "@galley/shared";
import { initCompiler } from "../compiler-assets.js";
import { createProjectWithBinaries } from "../import-create.js";
import { shelf, shelfPath, templateCopy } from "../template-shelf.js";
import { Preview } from "./Preview.js";

export function SaveTemplate({ source }: { source: ProjectInput }) {
  const [name, setName] = useState("");
  const [open, setOpen] = useState(false);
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
            rendered.diagnostics.map((d) => d.message).join(" ") || "No proof.",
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
        setMessage(
          error instanceof Error ? error.message : "Local proof unavailable.",
        );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (!e.currentTarget.open) invalidate();
      }}
    >
      <summary>Save a private template</summary>
      {open && (
        <>
          <p>
            Only checked files are copied on this device. Replace identifying
            details with prompts below. Source comments inside selected files
            remain. History, chats, review threads and hidden records are
            excluded.
          </p>
          <label>
            Template name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={100}
            />
          </label>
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
              {path}
            </label>
          ))}
          <label>
            Main source for new copies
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
            Omitted files ·{" "}
            {paths.filter((p) => !picked.has(p)).join(", ") || "none"}
          </p>
          <button type="button" disabled={busy} onClick={() => void compile()}>
            Check included files locally
          </button>
          {shown && (
            <>
              <Preview
                temporary
                svg={shown.svg}
                placeholder="Private proof"
                testId="shelf-preview"
              />
              <button
                type="button"
                disabled={busy || !name.trim()}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await shelf("readwrite", (s) =>
                      s.add(shown.input, name.trim()),
                    );
                    setMessage("Saved to Private templates in Library.");
                  } catch {
                    setMessage("Use a unique name and check browser storage.");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Save reviewed template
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
  const [names, list] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    void shelf("readonly", (s) => s.getAllKeys())
      .then((keys) => list(keys.map(String)))
      .catch(() => {});
  }, []);
  if (!names.length) return null;
  return (
    <details>
      <summary>Private templates ({names.length})</summary>
      <ul>
        {names.map((name) => (
          <li key={name}>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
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
                  await createProjectWithBinaries(
                    {
                      kind: "blank",
                      name,
                      files: clean.files,
                      mainPath: clean.main,
                      demoHistory: false,
                    },
                    clean.binaryFiles ?? [],
                  );
                } catch {
                  setMessage(
                    "Could not open this template. Check storage and retry.",
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              New from {name}
            </button>
            <button
              type="button"
              disabled={busy}
              aria-label={"Remove template " + name}
              onClick={async () => {
                if (
                  !window.confirm(
                    "Remove template “" + name + "” from this device?",
                  )
                )
                  return;
                try {
                  await shelf("readwrite", (s) => s.delete(name));
                  list((old) => old.filter((n) => n !== name));
                } catch {
                  setMessage("The template could not be removed.");
                }
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      <p role="status">{message}</p>
    </details>
  );
}
