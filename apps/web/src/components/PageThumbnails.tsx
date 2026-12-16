import { useEffect, useMemo, useRef, useState } from "react";
import { splitSvgPages, type RasterPage } from "../export-raster.js";

function Thumbnail({
  page,
  index,
  current,
  onPick,
  root,
}: {
  page: RasterPage;
  index: number;
  current: boolean;
  onPick: () => void;
  root: React.RefObject<HTMLDivElement | null>;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        setVisible(entries.some((entry) => entry.isIntersecting));
      },
      { root: root.current, rootMargin: "100px" },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [root]);
  return (
    <button
      type="button"
      ref={ref}
      aria-label={`Go to page ${index + 1}`}
      aria-current={current ? "page" : undefined}
      onClick={onPick}
    >
      {visible ? (
        <img
          alt=""
          loading="lazy"
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(page.svg)}`}
        />
      ) : (
        <span className="thumbnail-placeholder" />
      )}
      <span>Page {index + 1}</span>
    </button>
  );
}

/** Only opened on request; thumbnail image sources are built when near view. */
export function PageThumbnails({
  svg,
  currentPage,
  onPage,
  onClose,
}: {
  svg: string;
  currentPage: number;
  onClose: () => void;
  onPage: (page: number) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const pages = useMemo(() => splitSvgPages(svg), [svg]);
  useEffect(() => {
    root.current?.querySelector<HTMLButtonElement>('[aria-current="page"]')?.focus();
  }, []);
  return (
    <div
      ref={root}
      className="preview-thumbnails"
      role="navigation"
      aria-label="Page thumbnails"
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
          return;
        }
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button[aria-label]"));
        const index = buttons.indexOf(event.target as HTMLButtonElement);
        if (index < 0) return;
        const columns = Math.max(1, getComputedStyle(event.currentTarget).gridTemplateColumns.split(" ").length);
        const targets: Record<string, number> = {
          ArrowRight: index + 1, ArrowLeft: index - 1,
          ArrowDown: index + columns, ArrowUp: index - columns,
          Home: 0, End: buttons.length - 1,
        };
        const target = targets[event.key];
        if (typeof target === "number") {
          event.preventDefault();
          buttons[target]?.focus();
        }
      }}
    >
      <div className="proof-jumps">
        <button type="button" onClick={() => onPage(1)}>First page</button>
        <button type="button" onClick={() => onPage(pages.length)}>Last page</button>
        <button type="button" onClick={onClose}>Close thumbnails</button>
      </div>
      {pages.map((page) => (
        <Thumbnail
          key={page.index}
          index={page.index}
          page={page}
          current={currentPage === page.index + 1}
          onPick={() => onPage(page.index + 1)}
          root={root}
        />
      ))}
    </div>
  );
}
