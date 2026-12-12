import { useEffect, useRef, useState } from "react";
import {
  examples,
  instructions,
  lessonSource,
  lessonTypes,
  type Lesson,
  type LessonType,
} from "../authoring-lesson.js";
import { initCompiler } from "../compiler-assets.js";
import { Preview } from "./Preview.js";
import { useFocusTrap } from "./use-focus-trap.js";

export function AuthoringLesson({
  initial,
  onClose,
  onInsert,
}: {
  initial: Lesson;
  onClose: () => void;
  onInsert: (snippet: string) => boolean;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useFocusTrap(dialog, true);
  useEffect(() => {
    title.current?.focus();
  }, []);
  const [lesson, setLesson] = useState(initial);
  const [compiler, setCompiler] =
    useState<Awaited<ReturnType<typeof initCompiler>>>();
  const [error, setError] = useState("");
  const [failedInsert, setFailedInsert] = useState(false);
  const [proof, setProof] = useState<{ source: string; svg: string }>();
  const source = lessonSource(lesson);
  const [help, firstLabel, secondLabel] = instructions[lesson.kind];
  const current = proof?.source === source ? proof : null;

  useEffect(() => {
    let closed = false;
    const instance = initCompiler("local");
    void instance.then(
      (next) => {
        if (!closed) setCompiler(next);
      },
      () => {
        if (!closed)
          setError(
            "Local compiler unavailable. Reopen this lesson after downloading the offline compiler.",
          );
      },
    );
    return () => {
      closed = true;
      void instance.then(
        (next) => next.dispose(),
        () => {},
      );
    };
  }, []);
  useEffect(() => {
    if (!compiler || !source) return;
    let active = true;
    setError("");
    const timer = setTimeout(async () => {
      try {
        const result = await compiler.render(source);
        if (!active) return;
        if (
          !result.ok ||
          result.diagnostics.some((d) => d.severity === "error")
        ) {
          setError(
            result.diagnostics.map((d) => d.message).join(" ") ||
              "Check your example.",
          );
          return;
        }
        setProof({ source, svg: result.pages.map((p) => p.svg).join("\n") });
      } catch {
        if (active) setError("Could not compile this example on your device.");
      }
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [source, compiler]);

  return (
    <div
      className="writing-practice-backdrop"
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-labelledby="authoring-lesson-title"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="writing-practice authoring-lesson">
        <header>
          <h2 id="authoring-lesson-title" ref={title} tabIndex={-1}>
            Learn Typst offline
          </h2>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </header>
        <label>
          Example
          <select
            value={lesson.kind}
            onChange={(event) => {
              const kind = event.target.value as LessonType;
              setLesson(kind === initial.kind ? initial : examples[kind]);
            }}
          >
            {lessonTypes.map((kind) => (
              <option key={kind}>{kind}</option>
            ))}
          </select>
        </label>
        <p>
          {lesson.page
            ? "Based on the construct on page " + lesson.page + ". "
            : "Practice example. "}
          {help}
        </p>
        <label>
          {firstLabel}
          <input
            value={lesson.first}
            maxLength={80}
            onChange={(e) => setLesson({ ...lesson, first: e.target.value })}
          />
        </label>
        {secondLabel && (
          <label>
            {secondLabel}
            <input
              value={lesson.second}
              maxLength={80}
              onChange={(e) => setLesson({ ...lesson, second: e.target.value })}
            />
          </label>
        )}
        <pre dir="ltr">
          <code>{source ?? "Complete the fields above."}</code>
        </pre>
        <p role="status">
          {!source
            ? lesson.kind === "Equation"
              ? "Enter one to four digits per number."
              : lesson.kind === "Reference"
                ? "Fill both fields. Start the label with a letter and use only English letters, digits and hyphens."
                : "Fill each field."
            : error ||
              (current
                ? "Compiled locally. Only Insert changes your document."
                : "Compiling locally…")}
        </p>
        <button
          type="button"
          disabled={!current || !!error || failedInsert}
          onClick={() => {
            if (!current) return;
            if (onInsert(current.source)) onClose();
            else setFailedInsert(true);
          }}
        >
          Insert after cursor line
        </button>
        {failedInsert && (
          <p role="alert">
            The destination changed. Close this lesson and choose the insertion
            point again.
          </p>
        )}
        <Preview
          temporary
          svg={current?.svg ?? null}
          placeholder="Example proof"
          testId="lesson-proof"
        />
      </div>
    </div>
  );
}
