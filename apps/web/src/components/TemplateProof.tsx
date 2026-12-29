import { ui, statusCount } from "../ui-locale.js";
import { useEffect, useRef, useState } from "react";
import { initCompiler } from "../compiler-assets.js";
import type { ProjectTemplate } from "../templates/index.js";
import { JOURNAL_DEMO_ID,loadJournalDemoFonts } from "../demo/journal-layouts.js";
import { Preview } from "./Preview.js";

const proofs = new Map<string, { svg: string; pages: number }>();
export function TemplateProof({ template }: { template: ProjectTemplate }) {
  const key = JSON.stringify([template.main, template.files]);
  const [proof, setProof] = useState<{
    key: string;
    svg: string;
    pages: number;
  } | null>(null);
  const [message, setMessage] = useState(ui("Preparing a local proof…"));
  // One compiler for as long as the picker is open: each start loads the Typst
  // module and its fonts again. A newer render supersedes an unfinished one.
  const compiler = useRef<ReturnType<typeof initCompiler> | null>(null);
  useEffect(() => () => {
    void compiler.current?.then((ready) => ready.dispose(), () => {});
    compiler.current = null;
  }, []);
  useEffect(() => {
    if (!template.files.length || template.requiresPackages) return;
    let cancelled = false;
    setProof(null);
    setMessage(ui("Preparing a local proof…"));
    const cached = proofs.get(key);
    if (cached) {
      setProof({ key, ...cached });
      return;
    }
    const timer = setTimeout(() => {
      const starting = (compiler.current ??= initCompiler("local"));
      void starting
        .then(async (next) => {
          if (cancelled) return;
          const faces = template.id===JOURNAL_DEMO_ID ? await loadJournalDemoFonts().catch(()=>[]) : [];
          if(cancelled)return;
          const result = await next.render({
            ...(faces.length ? {binaryFiles:faces}:{}),
            kind: "project",
            files: template.files,
            main: template.main,
          });
          if (cancelled) return;
          if (
            !result.ok ||
            result.diagnostics.some((d) => d.severity === "error")
          ) {
            setMessage(
              result.diagnostics.map((d) => d.message).join("; ") ||
                "The local proof is unavailable.",
            );
            return;
          }
          const nextProof = {
            svg: result.pages.map((page) => page.svg).join("\n"),
            pages: result.pageCount ?? result.pages.length,
          };
          proofs.set(key, nextProof);
          if (proofs.size > 12) proofs.delete(proofs.keys().next().value!);
          setProof({ key, ...nextProof });
        })
        .catch(() => {
          // Superseded renders also land here; only a real failure starts afresh.
          if (cancelled) return;
          if (compiler.current === starting) {
            compiler.current = null;
            void starting.then((failed) => failed.dispose(), () => {});
          }
          setMessage(
            "Local preview is unavailable. The bundled source remains available.",
          );
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key]);
  if (!template.files.length) return <p>{ui("Blank project — no pages yet.")}</p>;
  if (template.requiresPackages)
    return <p>Use the explicit package test below to generate a proof.</p>;
  const current = proof?.key === key ? proof : null;
  return (
    <section className="template-proof" aria-label={ui("Selected template proof")}>
      <p role="status">
        {current
          ? `${ui("Compiled locally from the selected source")} · ${statusCount(current.pages, "page")}`
          : message}
      </p>
      <Preview temporary
        svg={current?.svg ?? null}
        placeholder="Template proof"
        testId="template-proof"
      />
    </section>
  );
}
