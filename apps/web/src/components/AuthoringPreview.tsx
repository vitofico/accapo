import { useEffect, useRef, useState } from "react";
import type { Compiler } from "@galley/compiler";

export function AuthoringPreview({
  image,
  source,
  createCompiler,
  close,
}: {
  image?: string;
  source?: string;
  createCompiler?: (() => Promise<Compiler>) | undefined;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState(image);
  const [message, setMessage] = useState("Rendering preview…");
  const [code, setCode] = useState(false);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (!source || !createCompiler) return;
    let active = true;
    let instance: Compiler | undefined;
    let blobUrl: string | undefined;
    void createCompiler()
      .then(async (compiler) => {
        if (!active) {
          compiler.dispose();
          return;
        }
        instance = compiler;
        const result = await compiler.render(
          "#set page(width: auto, height: auto, margin: 12pt)\n" + source,
        );
        if (!active) return;
        const svg = result.pages[0]?.svg;
        if (!result.ok || !svg) throw new Error();
        // Keep compiled SVG in an image context, never in the application DOM.
        blobUrl = URL.createObjectURL(
          new Blob([svg], { type: "image/svg+xml" }),
        );
        setUrl(blobUrl);
      })
      .catch(() => {
        if (active)
          setMessage(
            "Couldn’t render this draft. Review the Typst code or verify the compile.",
          );
      });
    return () => {
      active = false;
      instance?.dispose();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [source, createCompiler]);
  return (
    <dialog
      className="authoring-preview"
      ref={dialog}
      aria-label="Draft preview"
      onCancel={close}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header className="authoring-header">
        <h2 className="authoring-title">Draft preview</h2>
        {source && (
          <button
            className="authoring-secondary"
            onClick={() => setCode(!code)}
          >
            {code ? "Preview" : "Typst code"}
          </button>
        )}
        <button
          className="authoring-close"
          aria-label="Close preview"
          onClick={close}
        >
          ×
        </button>
      </header>
      {code ? (
        <pre>{source}</pre>
      ) : url ? (
        <img src={url} alt="Generated draft" />
      ) : (
        <p role="status">{message}</p>
      )}
    </dialog>
  );
}
