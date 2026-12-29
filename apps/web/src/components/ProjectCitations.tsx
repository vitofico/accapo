import { useState, useMemo } from "react";
import { parseBibtex } from "@galley/agent";
import type { CollabProject } from "@galley/collab";
import {
  isReservedProjectPath,
  isSafeProjectPath,
  type Author,
} from "@galley/shared";
import { applyMinimalDiff } from "@galley/agent-apply";
import { CitationPanel, type ResolvedCitation } from "./CitationPanel.js";
import {
  appendEntries,
  bibliographyTarget,
  mergeReviewed,
  placeWork,
  planImport,
} from "../writing-citations.js";
import type { SourceFile } from "../writing-paths.js";
import type { EditorSessions } from "../editor-session.js";
import { uiFill } from "../ui-locale.js";

export function ProjectCitations({
  open,
  project,
  author,
  files,
  active,
  main,
  sessions,
  canEdit,
  preview,
  close,
  jump,
}: {
  open: boolean;
  project: CollabProject;
  author: Author;
  files: SourceFile[];
  active: SourceFile | undefined;
  main: string | null;
  sessions: EditorSessions;
  canEdit: () => boolean;
  preview: (s: string) => string | null;
  close: () => void;
  jump: (fileId: string, offset: number) => void;
}) {
  const [choice, choose] = useState("");
  const [link, setLink] = useState(true);
  const [message, setMessage] = useState("");
  const selection = useMemo(
    () => bibliographyTarget(files, main, choice),
    [files, main, choice],
  );
  const { target, libraries, declare, path, paths, dynamic } = selection;
  const keys = useMemo(
    () => libraries.flatMap((f) => parseBibtex(f.text).map((e) => e.key)),
    [libraries],
  );
  const paper = files.find((f) => f.fileId === main);
  const declaration = link && paper ? declare : "";
  const proposed = (cite: string) => {
    const text = preview(cite);
    return text === null
      ? null
      : declaration && active?.fileId === main
        ? text + "\n\n" + declaration + "\n"
        : text;
  };
  const fail = (m: string): false => {
    setMessage(m);
    return false;
  };
  /** The chosen library as the document holds it now. */
  const openLibrary = () => {
    if (
      !canEdit() ||
      !path ||
      !isSafeProjectPath(path) ||
      isReservedProjectPath(path)
    )
      return fail("Choose an editable bibliography file.");
    const snap = project.snapshot();
    const live = snap.files.filter((f) => !f.deleted);
    const bib = live.filter((f) => f.path === path);
    const dest = bib[0];
    if (
      bib.length > 1 ||
      snap.binaryFiles?.some((f) => !f.deleted && f.path === path) ||
      (target && target.fileId !== dest?.fileId)
    )
      return fail("Library moved or ambiguous. Select the destination again.");
    return { path, snap, live, dest, entries: parseBibtex(dest?.text ?? "") };
  };
  const commit = (row: ResolvedCitation, insert: boolean) => {
    const opened = openLibrary();
    if (!opened) return false;
    const { path, snap, live, dest, entries } = opened;
    const { key, state } = placeWork(entries, row);
    if (state === "taken")
      return fail(
        "This key now refers to a different work. Refresh the results.",
      );
    const text = insert ? proposed("@" + key) : null;
    if (
      insert &&
      (!active ||
        !active.path.toLowerCase().endsWith(".typ") ||
        text === null ||
        live.find((f) => f.fileId === active.fileId)?.text !== active.text ||
        snap.mainFileId !== main ||
        live.find((f) => f.fileId === main)?.text !== paper?.text ||
        dest?.text !== target?.text)
    )
      return fail(
        "Choose a Typst file and review the current insertion point and library.",
      );
    if (insert && !/^[\p{L}\d_:.~-]+$/u.test(key))
      return fail("Choose a Typst-compatible key before citing this work.");
    project.doc.transact(() => {
      if (state === "new")
        appendEntries(project, sessions, dest, path, [row], author);
      if (insert && text !== null && active) {
        const t = project.fileText(active.fileId)!;
        sessions.get(t).undo.stopCapturing();
        applyMinimalDiff(t, text);
        if (declaration && main && main !== active.fileId) {
          const m = project.fileText(main)!;
          sessions.get(m).undo.stopCapturing();
          m.insert(m.length, "\n\n" + declaration + "\n");
        }
      }
    });
    setMessage(
      state === "present" ? "Already present · @" + key : "Saved in " + path,
    );
    return true;
  };
  const commitAll = (rows: ResolvedCitation[]) => {
    const opened = openLibrary();
    if (!opened) return [];
    const { path, dest, entries } = opened;
    const plan = planImport(entries, rows);
    if (plan.new.length)
      appendEntries(project, sessions, dest, path, plan.new, author);
    setMessage(
      [
        uiFill("Added to {path}: {n}.", { path, n: plan.new.length }),
        ...(plan.present.length
          ? [uiFill("Already present: {n}.", { n: plan.present.length })]
          : []),
        ...(plan.taken.length
          ? [
              uiFill(
                "Not added, because the key now refers to a different work: {keys}. Refresh the results.",
                { keys: plan.taken.map((row) => "@" + row.key).join(", ") },
              ),
            ]
          : []),
      ].join(" "),
    );
    return [...plan.new, ...plan.present].map((row) => row.key);
  };
  return (
    <>
      <div className="writing-target">
        {libraries.length > 0 && (
          <label>
            Library{" "}
            <select
              value={target?.fileId ?? ""}
              onChange={(e) => {
                choose(e.target.value);
                setMessage("");
              }}
            >
              <option value="">
                {path && !target ? "Create " + path : "Choose a .bib file"}
              </option>
              {libraries.map((f) => (
                <option key={f.fileId} value={f.fileId}>
                  {f.path}
                </option>
              ))}
            </select>
          </label>
        )}
        {!libraries.length && path && <small>New library · {path}</small>}
        {!libraries.length && !path && (
          <small>
            Resolve your bibliography declaration or create a .bib file before
            adding a citation.
          </small>
        )}
        {declare && paper && (
          <label>
            <input
              type="checkbox"
              checked={link}
              onChange={(e) => setLink(e.target.checked)}
            />{" "}
            When citing, append <code>{declare}</code> to {paper.path}
          </label>
        )}
        {dynamic && (
          <small>Check computed bibliography or include paths manually.</small>
        )}
        {path && paths.length > 0 && !paths.includes(path) && (
          <small>
            This file is outside the detected bibliography. Link it manually.
          </small>
        )}
        {message && <small role="status">{message}</small>}
      </div>
      <CitationPanel
        open={open}
        onClose={close}
        currentSource={active?.text ?? ""}
        existingKeys={keys}
        review={{
          library: target,
          files,
          preview: (s) => proposed(s) ?? active?.text ?? "",
          commit,
          commitAll,
          merge: (base, proposal) =>
            canEdit() && mergeReviewed(project, sessions, base, proposal),
          jump,
        }}
      />
    </>
  );
}
