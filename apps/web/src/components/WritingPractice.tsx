import { useEffect, useRef, useState } from "react";
import { initCompiler } from "../compiler-assets.js";
import { useFocusTrap } from "./use-focus-trap.js";
import { Preview } from "./Preview.js";
import { DiffReview } from "./DiffReview.js";
import "./writing-practice.css";

export const PRACTICE_SOURCE =
  "= My first page\n\nThis is a very short practice document.\n";
export function practiceRevision(source: string): string {
  return source.includes("very short")
    ? source.replace("very short", "short")
    : `${source}\nA clearer next step.\n`;
}

/** An isolated local exercise with no project or live-edit handle. */
export function WritingPractice({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useFocusTrap(ref, true);
  useEffect(() => {
    titleRef.current?.focus();
  }, []);
  const [step, setStep] = useState<"write" | "page" | "agent" | "review">(
    "write",
  );
  useEffect(() => {
    // The step action may disappear as it advances. Keep keyboard events
    // inside this dialog instead of letting focus fall to the page body.
    if (!ref.current?.contains(document.activeElement))
      ref.current?.querySelector<HTMLButtonElement>('nav button[aria-current="step"]')?.focus();
  }, [step]);
  const [source, setSource] = useState(PRACTICE_SOURCE);
  const [proposal, setProposal] = useState<string | null>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (step !== "page") return;
    let active = true;
    let compiler: Awaited<ReturnType<typeof initCompiler>> | undefined;
    setStatus("Compiling this practice page locally…");
    void initCompiler("local")
      .then(async (next) => {
        compiler = next;
        if (!active) {
          next.dispose();
          return;
        }
        const result = await next.render(source);
        if (active) {
          setSvg(
            result.ok ? result.pages.map((page) => page.svg).join("\n") : null,
          );
          setStatus(
            result.ok
              ? "Your practice page compiled on this device."
              : result.diagnostics.map((d) => d.message).join("; "),
          );
        }
      })
      .catch(() => {
        if (active)
          setStatus(
            "Local preview is unavailable. You can still practice reviewing a source change.",
          );
      });
    return () => {
      active = false;
      compiler?.dispose();
    };
  }, [step, source]);
  return (
    <div
      className="writing-practice-backdrop"
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby="writing-practice-title"
      onKeyDown={(event) => {
        if (!event.nativeEvent.isComposing && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="writing-practice">
        <header>
          <h2 id="writing-practice-title" tabIndex={-1} ref={titleRef}>
            Try your first writing loop
          </h2>
          <button type="button" onClick={onClose}>
            Close practice
          </button>
        </header>
        <p>
          Disposable practice document. Nothing is saved or sent to a provider,
          and your project stays untouched.
        </p>
        <nav aria-label="Practice steps">
          {(["write", "page", "agent", "review"] as const).map((value, i) => (
            <button
              type="button"
              key={value}
              aria-current={step === value ? "step" : undefined}
              disabled={value === "review" && proposal === null}
              onClick={() => setStep(value)}
            >
              {i + 1}. {value}
            </button>
          ))}
        </nav>
        {step === "write" && (
          <>
            <label>
              Write a heading and a sentence
              <textarea
                value={source}
                rows={6}
                onChange={(event) => {
                  setSource(event.target.value);
                  setProposal(null);
                  setSvg(null);
                  setStatus("");
                }}
              />
            </label>
            <p>
              A heading starts with <code>= </code>. Plain sentences need no
              markup.
            </p>
            <button type="button" onClick={() => setStep("page")}>
              See the page
            </button>
          </>
        )}
        {step === "page" && (
          <>
            <p role="status">{status}</p>
            <Preview temporary svg={svg} placeholder="Practice page preview" />
            <button type="button" onClick={() => setStep("agent")}>
              Try a revision
            </button>
          </>
        )}
        {step === "agent" && (
          <>
            <p>
              A real request goes to your configured agent. This offline example
              simulates a small revision.
            </p>
            <button
              type="button"
              onClick={() => {
                setProposal(practiceRevision(source));
                setStep("review");
              }}
            >
              {source.includes("very short") ? "Simulate “make it shorter”" : "Simulate adding a next step"}
            </button>
          </>
        )}
        {step === "review" && proposal !== null && (
          <>
            <p>
              Accept changes only this practice document. Reject keeps your
              original sentence.
            </p>
            <DiffReview
              base={source}
              next={proposal}
              outcome="offline practice"
              onAccept={() => {
                setSource(proposal);
                setProposal(null);
                setStatus("Accepted in practice only.");
                setStep("page");
              }}
              onReject={() => {
                setProposal(null);
                setStatus(
                  "Rejected. Your original practice text is unchanged. You completed the loop.",
                );
                setStep("write");
              }}
            />
          </>
        )}
        {step === "write" && status && <p role="status">{status}</p>}
      </div>
    </div>
  );
}
