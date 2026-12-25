import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { svgPageLayout } from "../export-raster.js";
import { separatorMarkup } from "./preview-page-separators.js";
import { firstPage } from "./preview-orientation.js";
import { profileProof } from "./proof-fragments.js";

export function windowSeams(geometry: {y:number}[], range: [number, number]) {
  return geometry.slice(Math.max(1,range[0]),range[1]+1).map(page => page.y);
}

export function createPageWindow(positions: Array<{ y: number; height: number }>) {
  // Atypical SVG transforms may place page ends out of order. Preserve the
  // original first-intersection search in that case.
  let previous = -Infinity;
  const ordered = positions.every(({y, height}) => {
    const end = y + height;
    if (!(end >= previous)) return false;
    previous = end;
    return true;
  });
  return (top: number, bottom: number, buffer = 1): [number, number] => {
    const intersects = (i: number) => positions[i]!.y + positions[i]!.height >= top;
    const index = ordered
      ? firstPage(positions.length, intersects)
      : positions.findIndex((_, i) => intersects(i));
    const first = index < 0 || index === positions.length
      ? Math.max(0, positions.length - 1)
      : index;
    let last = first;
    while (last + 1 < positions.length && positions[last + 1]!.y <= bottom)
      last++;
    return [
      Math.max(0, first - buffer),
      Math.min(positions.length - 1, last + buffer),
    ];
  };
}

/** Keeps the complete SVG coordinate surface while mounting visible page groups.
 * `svg` MUST already have passed the same sanitizer as the ordinary preview. */
export function VirtualPreviewPages({
  svg,
  scrollContainerRef,
}: {
  svg: string;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
}) {
  const root = useRef<SVGSVGElement>(null);
  const { groups, shared } = useMemo(() => profileProof("slice", () => svgPageLayout(svg)), [svg]);
  const geometry = useMemo(
    () => groups.map(({ y, heightPt }) => ({ y, height: heightPt })),
    [groups],
  );
  const rootBox = /viewBox="([^"]+)"/.exec(svg)?.[1]?.split(/\s+/).map(Number);
  const width = rootBox?.[2] ?? groups[0]?.widthPt ?? 1;
  const height =
    rootBox?.[3] ?? geometry.reduce((n, p) => Math.max(n, p.y + p.height), 1);
  const [window, setWindow] = useState<[number, number]>([0, 2]);
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const pageWindow = createPageWindow(geometry);
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const bounds = root.current?.getBoundingClientRect();
        if (!bounds || bounds.height <= 0) return;
        const viewport = container.getBoundingClientRect();
        const top = ((viewport.top - bounds.top) * height) / bounds.height;
        const next = pageWindow(
          top,
          top + (container.clientHeight * height) / bounds.height,
        );
        setWindow((old) =>
          old[0] === next[0] && old[1] === next[1] ? old : next,
        );
      });
    };
    measure();
    container.addEventListener("scroll", measure, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(container);
    if (root.current) observer?.observe(root.current);
    return () => {
      container.removeEventListener("scroll", measure);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [geometry, height, scrollContainerRef]);
  if (!groups.length) return <div dangerouslySetInnerHTML={{ __html: svg }} />;
  return (
    <svg
      ref={root}
      xmlns="http://www.w3.org/2000/svg"
      className="typst-doc"
      viewBox={`0 0 ${width} ${height}`}
      width={(width * 96) / 72}
      height={(height * 96) / 72}
      data-testid="virtual-preview-pages"
    >
      <g aria-hidden="true" dangerouslySetInnerHTML={{ __html: shared }} />
      {groups.slice(window[0], window[1] + 1).map(({ markup }, offset) => (
        <g
          key={window[0] + offset}
          data-page-number={window[0] + offset + 1}
          dangerouslySetInnerHTML={{ __html: markup }}
        />
      ))}
      <g aria-hidden="true" dangerouslySetInnerHTML={{ __html: separatorMarkup(width, windowSeams(geometry, window)) }} />
    </svg>
  );
}
