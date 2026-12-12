import { useState, useMemo } from "react";
import { parseBibtex, type CitationEntry } from "@galley/agent";
import type { CollabProject } from "@galley/collab";
import {
  isReservedProjectPath,
  isSafeProjectPath,
  type Author,
} from "@galley/shared";
import { applyMinimalDiff } from "@galley/agent-apply";
import { bibEntryText } from "./citation-library.js";
import { CitationPanel, type ResolvedCitation } from "./CitationPanel.js";
import {
  bibliographyTarget,
  matchWork,
  mergeReviewed,
} from "../writing-citations.js";
import type { SourceFile } from "../writing-paths.js";
import type { EditorSessions } from "../editor-session.js";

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
  const library = target?.text ?? "";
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
  const fail = (m: string) => {
    setMessage(m);
    return false;
  };
  const commit = (row: ResolvedCitation, insert: boolean) => {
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
    const entries: CitationEntry[] = parseBibtex(dest?.text ?? "");
    const same = matchWork(entries, row.entry).same;
    const key = same?.key ?? row.key;
    if (
      !same &&
      entries.some(
        (e) =>
          e.key === key &&
          (e.title !== row.entry.title ||
            e.year !== row.entry.year ||
            e.doi !== row.entry.doi),
      )
    )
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
      if (!entries.some((e) => e.key === key)) {
        const entry = bibEntryText(row).trimEnd() + "\n";
        if (dest) {
          const t = project.fileText(dest.fileId)!;
          sessions.get(t).undo.stopCapturing();
          t.insert(t.length, (t.length ? "\n\n" : "") + entry);
        } else project.create(path, entry, author);
      }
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
    setMessage(same ? "Already present · @" + key : "Saved in " + path);
    return true;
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
        docked
        open={open}
        onClose={close}
        currentSource={active?.text ?? ""}
        onInsert={() => false}
        bibliographySource={library}
        existingKeys={keys}
        review={{
          library: target,
          files,
          preview: (s) => proposed(s) ?? active?.text ?? "",
          commit,
          merge: (base, proposal) =>
            canEdit() && mergeReviewed(project, sessions, base, proposal),
          jump,
        }}
      />
    </>
  );
}
