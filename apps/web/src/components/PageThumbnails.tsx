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
}: {
  svg: string;
  currentPage: number;
  onPage: (page: number) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const pages = useMemo(() => splitSvgPages(svg), [svg]);
  return (
    <div
      ref={root}
      className="preview-thumbnails"
      role="navigation"
      aria-label="Page thumbnails"
    >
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
