import { useEffect, useRef, useMemo, useState } from "react";
import { literalImages, withAlt } from "../writing-insert.js";
export function ImageDescription({
  source,
  suggestion,
  apply,
}: {
  source: string;
  suggestion: string;
  apply: (source: string, generated: boolean) => boolean;
}) {
  const [value, setValue] = useState(suggestion);
  const ref = useRef<HTMLDetailsElement>(null);
  const images = useMemo(() => literalImages(source), [source]);
  const [choice, choose] = useState("");
  const current = images.find((i) => String(i.offset) + i.name === choice);
  const draft =
    current && value.trim() ? withAlt(source, current.offset, value) : null;
  useEffect(() => {
    if (suggestion && ref.current) {
      ref.current.open = true;
      ref.current.scrollIntoView({ block: "nearest" });
    }
  }, [suggestion]);
  return (
    <details ref={ref} className="writing-detail">
      <summary>Image descriptions</summary>
      {images.length === 0 ? (
        <p>
          Choose an image with a literal path and no alt argument in the current
          file, or copy your description to the source.
        </p>
      ) : (
        <label>
          Image{" "}
          <select value={choice} onChange={(e) => choose(e.target.value)}>
            <option value="">Select an image</option>
            {images.map((i) => (
              <option key={i.offset} value={String(i.offset) + i.name}>
                {i.name} · line {source.slice(0, i.offset).split("\n").length}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Description
        <textarea value={value} onChange={(e) => setValue(e.target.value)} />
      </label>
      {draft && current && (
        <>
          <pre>
            {draft.slice(
              Math.max(0, current.offset - current.name.length - 10),
              current.offset + value.length + 24,
            )}
          </pre>
          <button
            type="button"
            onClick={() => {
              if (apply(draft, !!suggestion)) {
                setValue("");
                choose("");
              }
            }}
          >
            Apply image description
          </button>
        </>
      )}
    </details>
  );
}
