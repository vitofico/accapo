import { useEffect, useRef, useState } from "react";
import type { Compiler } from "@galley/compiler";
import {
  createServerCompiler,
  serverCompileReachable,
} from "../compiler-assets.js";
import type { ProjectTemplate } from "../templates/index.js";
import { universeTemplate } from "./template-preview.js";
import { Preview } from "./Preview.js";

export function UniverseTemplateSetup({
  onPick,
}: {
  onPick: (template: ProjectTemplate) => void;
}) {
  const [reference, setReference] = useState("");
  const [entry, setEntry] = useState("template");
  const [body, setBody] = useState(
    "#show: template.with()\n\n= My document\n\nStart writing here.",
  );
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [proof, setProof] = useState<{
    key: string;
    template: ProjectTemplate;
    svg: string;
  } | null>(null);
  const compiler = useRef<Compiler | null>(null);
  const generation = useRef(0);
  const key = JSON.stringify([reference, entry, body]);
  useEffect(
    () => () => {
      generation.current++;
      compiler.current?.dispose();
    },
    [],
  );
  useEffect(() => {
    generation.current++;
    compiler.current?.dispose();
    compiler.current = null;
    setProof(null);
    setMessage("");
    setBusy(false);
  }, [key]);
  const test = async () => {
    if (!consent || busy) return;
    setProof(null);
    let template: ProjectTemplate;
    try {
      template = universeTemplate(reference, entry, body);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      return;
    }
    const next = createServerCompiler();
    if (!next) {
      setMessage(
        "No compile server is configured. Configure one in Compile settings, or choose an offline template.",
      );
      return;
    }
    compiler.current?.dispose();
    compiler.current = next;
    const run = ++generation.current;
    setBusy(true);
    setMessage(
      "Testing this exact package version on your configured compile server…",
    );
    try {
      const result = await next.render({
        kind: "project",
        files: template.files,
        main: template.main,
      });
      if (run !== generation.current) return;
      if (
        !result.ok ||
        result.diagnostics.some((d) => d.severity === "error")
      ) {
        setMessage(
          `Template test failed. The exact version or required options may be unavailable: ${result.diagnostics.map((d) => d.message).join("; ")}`,
        );
        return;
      }
      setProof({
        key,
        template,
        svg: result.pages.map((page) => page.svg).join("\n"),
      });
      setMessage(
        "This exact source compiled successfully. Inspect the proof before creating the project.",
      );
    } catch (error) {
      if (run === generation.current)
        setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      if (run === generation.current) setBusy(false);
    }
  };
  return (
    <details className="universe-template-setup">
      <summary>Test a versioned Universe template</summary>
      <p>
        Copy the package reference and function from its documentation. The test
        sends only this new template source to your configured compile server.
        Package availability is checked by compiling; this does not change your
        current project.
      </p>
      <label>
        Exact package reference
        <input
          value={reference}
          placeholder="@preview/package-name:1.2.3"
          onChange={(event) => setReference(event.target.value)}
        />
      </label>
      <label>
        Exported template function
        <input
          value={entry}
          onChange={(event) => {
            const next = event.target.value;
            const prefix = `#show: ${entry}.with()`;
            setBody(current => current.startsWith(prefix) ? `#show: ${next}.with()${current.slice(prefix.length)}` : current);
            setEntry(next);
          }}
        />
      </label>
      <label>
        Template options and document source
        <textarea
          rows={5}
          value={body}
          onChange={(event) => setBody(event.target.value)}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={consent}
          onChange={(event) => setConsent(event.target.checked)}
        />{" "}
        Send this new source to my configured compile server for a test
      </label>
      {!serverCompileReachable() && (
        <p>
          Configure a compile server in Settings → Compile to test packages.
          Offline templates above work without it.
        </p>
      )}
      <button
        type="button"
        disabled={!consent || busy}
        onClick={() => void test()}
      >
        {busy ? "Testing…" : "Test exact template version"}
      </button>
      {message && <p role="status">{message}</p>}
      {proof?.key === key && (
        <>
          <Preview temporary svg={proof.svg} placeholder="Tested template proof" />
          <button
            type="button"
            disabled={!consent}
            onClick={() => onPick(proof.template)}
          >
            Create project from tested source
          </button>
        </>
      )}
    </details>
  );
}
