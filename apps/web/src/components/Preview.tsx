/**
 * Live preview pane. Renders the SVG produced by the compiler. The SVG is
 * compiler output (our own typst render), injected as markup.
 *
 * Zoom controls occupy a separate row below the scroll container.
 * Zoom sizes the page (a real width, see preview-zoom.css) and is persisted to
 * localStorage. At the default 100% the page carries no zoom rule, so the
 * rendered DOM/visual is byte-for-byte identical to the un-zoomed pane — the
 * e2e suite depends on this and on the data-testid / class hooks below.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { PreviewSourceMap, PreviewRect, SourceLineCol } from "@galley/shared";
import { lookupPreviewRegion } from "@galley/compiler";
// Inverse sync (#11.3): preview pixel point -> source line/col (click-to-jump).
import { lookupSourceAtPoint } from "@galley/compiler";
import {
  ZOOM_DEFAULT,
  ZOOM_MIN,
  ZOOM_MAX,
  zoomIn,
  zoomOut,
  isActualSize,
  readStoredZoom,
  writeStoredZoom,
  readZoomMode, writeZoomMode, shouldRefit, fittedZoom, refitForResize,
} from "./preview-zoom.js";
import { previewPageSizes } from "./preview-pages.js";
import "./preview-zoom.css";
import "./preview-source-map.css";
import { ZoomPill } from "./ZoomPill.js";
import { sanitizeCompiledSvg } from "./sanitize-svg.js";
import { createPageSanitizer, profileEnabled, profileProof } from "./proof-fragments.js";
import { PT_TO_CSS_PX, scaleSvgToPhysicalPx } from "./preview-svg-size.js";
import { insertPageSeparators } from "./preview-page-separators.js";
import { pageGeometry, type PageAnchor } from "./preview-orientation.js";
import { previewScrollBehavior, previewScrollTarget } from "./preview-scroll.js";
import { VirtualPreviewPages } from "./VirtualPreviewPages.js";
import { RenderedTextReader } from "./RenderedTextReader.js";
import type { OutlineFile } from "./document-navigation.js";
import { pageInBounds } from "./proof-tools.js";
import { PageThumbnails } from "./PageThumbnails.js";
import { ui } from "../ui-locale.js";

export function Preview({
  svg,
  placeholder,
  staleNotice,
  sourceMap,
  sourceLinks = sourceMap !== undefined,
  activeSourcePos,
  proofHighlight,
  navigationTarget,
  activeFilePath,
  onSourceClick,
  onOpenSource,
  documentFiles,
  readingPosition,
  onReadingPosition,
  windowPages = false,
  temporary = false,
  testId = "preview",
}: {
  /** Optional root selector for a separate, frozen proposal preview. */
  testId?: string;
  temporary?: boolean;
  svg: string | null;
  placeholder: ReactNode;
  /**
   * OPTIONAL L4 edge-banner text. When a rendered page is shown but the latest
   * compile failed, the preview keeps the last GOOD render — this surfaces that
   * staleness on the preview itself. `null`/absent → no banner is rendered, so
   * the default DOM (the byte-for-byte contract above) is unchanged.
   */
  staleNotice?: string | null;
  /**
   * OPTIONAL forward source→preview index (#11.3). When supplied together with
   * `activeSourcePos`, the preview scrolls to + highlights the mapped region.
   * Supplied by both shells on the local-worker route; absent (remote/package
   * routes) → the preview behaves exactly as before.
   */
  sourceMap?: PreviewSourceMap;
  /** Pages of this document link to their source, also while the map of the
   * current text is still being made: keep the controls that use it in place. */
  sourceLinks?: boolean;
  /** OPTIONAL editor cursor position (1-based line, 0-based column). */
  activeSourcePos?: SourceLineCol;
  /** Exact visual change location in a frozen proposal proof. */
  proofHighlight?: PreviewRect;
  navigationTarget?: { rect: PreviewRect; token: number };
  /**
   * OPTIONAL path of the file the cursor (`activeSourcePos`) belongs to (B14).
   * For a multi-file source map (whose entries carry `filePath`), FORWARD sync
   * must only match the cursor against entries from THIS file — otherwise a
   * same-line range in a sibling file could win the lookup. When provided, the
   * forward-sync region lookup is scoped to entries tagged with this path (plus
   * any untagged entries, for backward compat). Absent, or a single-file map (no
   * `filePath` on entries) → no filtering, exactly the prior behavior.
   */
  activeFilePath?: string;
  /**
   * OPTIONAL inverse sync (#11.3): a click in the preview reports the source
   * position under the cursor. Wired ONLY when BOTH this and `sourceMap` are
   * present; absent → no listener is attached and the rendered DOM is
   * byte-for-byte unchanged.
   *
   * B14: `pos` may carry an optional `filePath` (present only for multi-file
   * source maps) identifying the file the clicked content originated from, so the
   * handler can switch to that file before jumping. Absent → the active file is
   * implied (the prior single-file behavior).
   */
  onSourceClick?: (pos: SourceLineCol & { filePath?: string }) => void;
  onOpenSource?: (pos: SourceLineCol & { filePath?: string }) => void;
  documentFiles?: OutlineFile[];
  readingPosition?: PageAnchor;
  onReadingPosition?: (position: PageAnchor) => void;
  windowPages?: boolean;
}) {
  const previewRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const readingAnchor = useRef<PageAnchor | null>(null);
  const [reader, setReader] = useState(false);
  const [thumbnails, setThumbnails] = useState(false);
  const [followSource, setFollowSource] = useState(true);
  const pages = useMemo(() => sourceMap?.pages.length ? sourceMap.pages : previewPageSizes(svg), [sourceMap, svg]);
  const geometry = useMemo(() => pageGeometry(pages.map(page => page.heightPt)), [pages]);
  const [currentPage, setCurrentPage] = useState(1);
  // Scroll events update only currentPage. A pending render from a smooth
  // scroll must never replace a number the reader is selecting or typing.
  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const invalidPage = pageDraft !== null && !pageInBounds(pageDraft, pages.length);
  const thumbTrigger = useRef<HTMLButtonElement>(null);
  function closeThumbnails() {
    setThumbnails(false);
    thumbTrigger.current?.focus({ preventScroll: true });
  }
  const jumpToPage = (page: number) => {
    const container = previewRef.current;
    const rendered = pageRef.current?.querySelector("svg");
    if (!container || !Number.isFinite(page) || !pages.length) return;
    const index = Math.max(0, Math.min(Math.trunc(page) - 1, pages.length - 1));
    setPageDraft(null);
    if (reader) {
      setFollowSource(false);
      const el=container.querySelector(`[data-reader-page="${index + 1}"]`);
      if(!el)return;
      const findHeight = container.querySelector<HTMLElement>(".proof-find")?.offsetHeight ?? 0;
      container.scrollTop += el.getBoundingClientRect().top - container.getBoundingClientRect().top - findHeight;
      readingAnchor.current={page:index,fraction:0};
      setCurrentPage(index + 1); return;
    }
    if (!rendered) return;
    readingAnchor.current = { page: index, fraction: 0 };
    setFollowSource(false);
    setCurrentPage(index + 1);
    // Disabling source following can replace the highlighted SVG host. Apply the
    // explicit destination after that commit, cancelling any earlier smooth
    // source-follow scroll against the final geometry.
    requestAnimationFrame(() => {
      const current = pageRef.current?.querySelector("svg");
      if (!current || previewRef.current !== container) return;
      const total = geometry.total;
      const rect = current.getBoundingClientRect();
      container.scrollTo({ top: container.scrollTop + rect.top - container.getBoundingClientRect().top + geometry.pageTop(index) * rect.height / total, behavior: "instant" });
      setCurrentPage(index + 1);
    });
  };
  // Preserve the reader's page ordinal and within-page position after reflow.
  // Source-map geometry is optional; absent geometry leaves native scroll alone.
  const recordReadingAnchor = () => {
    const container = previewRef.current;
    if(reader&&container){
      const findHeight = container.querySelector<HTMLElement>(".proof-find")?.offsetHeight ?? 0;
      const offset = container.getBoundingClientRect().top + findHeight + 8;
      let page=1;
      for(const row of container.querySelectorAll<HTMLElement>("[data-reader-page]")){
        if(row.getBoundingClientRect().top>offset)break;
        page=Number(row.dataset.readerPage);
      }
      setCurrentPage(page);
      readingAnchor.current={page:page-1,fraction:0};
      onReadingPosition?.(readingAnchor.current);
      return;
    }
    const rendered = pageRef.current?.querySelector("svg");
    if (!container || !rendered || !pages.length) return;
    const rect = rendered.getBoundingClientRect();
    const total = geometry.total;
    if (rect.height <= 0) return;
    const y =
      ((container.getBoundingClientRect().top - rect.top) * total) /
      rect.height;
    readingAnchor.current = geometry.pageAnchor(y);
    if (readingAnchor.current) {
      onReadingPosition?.(readingAnchor.current);
      const page = readingAnchor.current.page + 1;
      setCurrentPage(page);
    }
  };
  const restoreReadingAnchor = () => {
    const container = previewRef.current;
    const rendered = pageRef.current?.querySelector("svg");
    const anchor = readingAnchor.current;
    if (!container || !rendered || !pages.length || !anchor) return;
    const y = geometry.anchorY(anchor);
    const rect = rendered.getBoundingClientRect();
    const total = geometry.total;
    if (y === null || rect.height <= 0 || total <= 0) return;
    const delta =
      rect.top -
      container.getBoundingClientRect().top +
      (y * rect.height) / total;
    // Any assignment, even of the same value, stops a smooth scroll under way.
    if (Math.abs(delta) < 1) return;
    // The top of the document includes the margin above its first page.
    if (delta > 0 && anchor.page === 0 && anchor.fraction === 0) return;
    container.scrollTop += delta;
  };
  const restoreReadingAnchorRef = useRef(restoreReadingAnchor);
  restoreReadingAnchorRef.current = restoreReadingAnchor;
  useLayoutEffect(() => {
    const container = previewRef.current;
    if(reader&&container&&readingAnchor.current){
      if(readingAnchor.current.page>0)jumpToPage(readingAnchor.current.page+1);
      else container.scrollTop=0;
      return;
    }
    restoreReadingAnchor();
  }, [svg, pages, geometry, reader]);
  useLayoutEffect(() => {
    const container = previewRef.current;
    const rendered = pageRef.current?.querySelector("svg");
    if (!readingPosition || !container || !rendered) return;
    const y = geometry.anchorY(readingPosition);
    const total = geometry.total;
    const rect = rendered.getBoundingClientRect();
    if (y === null || total <= 0 || rect.height <= 0) return;
    const delta = rect.top - container.getBoundingClientRect().top + y * rect.height / total;
    if (Math.abs(delta) > 1) container.scrollTop += delta;
  }, [readingPosition, geometry]);
  // Wraps the rendered <svg> on the forward-sync path and shrink-wraps it tightly
  // (`width: fit-content; max-width: 100%`). The highlight overlay lives INSIDE
  // this frame and is sized as a FRACTION of it, so the overlay tracks the SVG's
  // actual on-screen size — including the `max-width` shrink that bites when the
  // preview pane is narrower than the page's intrinsic width (e.g. agent pane open).
  const frameRef = useRef<HTMLDivElement>(null);
  // Sanitize the compiled SVG before it is injected as markup (SEC·medium:
  // Preview SVG XSS). Memoized so it only re-runs when the SVG actually changes,
  // not on every zoom/scroll re-render. Structure is preserved, so the live-DOM
  // bbox measurements below read the same geometry. `svg` itself still gates
  // presence (an all-stripped SVG should still show the pane, not the empty
  // placeholder); the sanitized bytes are what we inject.
  // Sanitize, then normalize the root to physical CSS px so "actual size" (the
  // 100% zoom) renders at true size rather than 75% (typst.ts emits unitless
  // point dimensions the browser treats as px — see preview-svg-size.ts).
  // Sanitize (untrusted typst markup) → inject trusted multi-page seams →
  // physical-size the root. Seams are added AFTER sanitize so our own trusted
  // rects/`var()` fills aren't stripped, and in the SAME viewBox point space the
  // root keeps (physical-sizing rewrites only width/height), so they align under
  // any zoom. Single-page SVGs pass through `insertPageSeparators` untouched.
  const virtual = windowPages || pages.length > 30;
  const sanitizePages = useMemo(() => createPageSanitizer(sanitizeCompiledSvg), []);
  const proof = useMemo(() => {
    const start = profileEnabled ? performance.now() : 0;
    if (!svg) return {start, value: null};
    const clean = profileProof("sanitize", () => virtual ? sanitizePages(svg) : sanitizeCompiledSvg(svg));
    return {start, value: scaleSvgToPhysicalPx(virtual ? clean : insertPageSeparators(clean))};
  }, [svg, virtual, sanitizePages]);
  const safeSvg = proof.value;
  useLayoutEffect(() => {
    if (!profileEnabled || !proof.value) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        performance.clearMeasures("proof-next-paint");
        performance.measure("proof-next-paint", {start: proof.start});
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [proof]);
  // Document point-space size, read from the injected SVG's viewBox (Typst points
  // — see preview-page-separators.ts: one combined SVG, one viewBox covering the
  // whole stacked document). The forward-sync overlay and scroll target express
  // their point-space rects as a FRACTION of this, so they scale with the rendered
  // SVG under any pane width / zoom. The viewBox is fixed per compile (independent
  // of pane width), so this only recomputes when the SVG changes — no staleness.
  const docSize = useMemo(() => {
    if (!safeSvg) return null;
    const open = safeSvg.indexOf("<svg");
    if (open < 0) return null;
    const end = safeSvg.indexOf(">", open);
    if (end < 0) return null;
    const m = /viewBox="([\d.\s-]+)"/.exec(safeSvg.slice(open, end));
    if (!m) return null;
    const parts = m[1]!
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length < 4 || !parts.every(Number.isFinite)) return null;
    const w = parts[2]!;
    const h = parts[3]!;
    return w > 0 && h > 0 ? { w, h } : null;
  }, [safeSvg]);

  // Initialize from storage on mount (lazy initializer = restored once).
  const [zoom, setZoom] = useState<number>(() => temporary ? ZOOM_DEFAULT : readStoredZoom());
  const [zoomMode, setZoomMode] = useState(() => temporary ? "manual" as const : readZoomMode());
  useEffect(() => { if (!temporary) writeZoomMode(zoomMode); }, [temporary, zoomMode]);
  const zoomModeRef = useRef(zoomMode);
  zoomModeRef.current = zoomMode;
  // Live mirror of the zoom for the resize observer (B16): it must read the
  // CURRENT level without re-subscribing the observer on every zoom change.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  // Persist whenever the level changes.
  useEffect(() => {
    if (!temporary) writeStoredZoom(zoom);
  }, [temporary, zoom]);

  // Fit-width: scale so the rendered page fills the available container width.
  // Memoized so the resize-driven auto-fit effect (B16) can depend on a stable
  // reference; `zoom` is read live so the layout-width back-out uses the current
  // zoom scale.
  const fitWidth = useCallback(() => {
    const container = previewRef.current;
    const page = pageRef.current;
    if (!container || !page) return;
    // Available content width (minus horizontal padding) of the scroll area.
    const cs = getComputedStyle(container);
    const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const avail = container.clientWidth - padX;
    // We need the document's INTRINSIC width — the width it WANTS to render at,
    // independent of the pane. The rendered <svg> carries `max-width: 100%`, so
    // its on-screen (and layout) width is clamped to the pane whenever the page
    // is wider than it; measuring that would always yield ~avail, making Fit a
    // permanent no-op at 100% and unable to scale DOWN a too-wide page. Read the
    // intrinsic width from the SVG's viewBox instead (Typst user-space units are
    // points; convert pt→CSS px at 96/72). Fall back to the un-zoomed layout
    // width — and finally the page box — only when no viewBox is available.
    const svgEl = page.querySelector("svg");
    const vbW = svgEl?.viewBox?.baseVal?.width ?? 0;
    const intrinsicFromViewBox = vbW > 0 ? vbW * (96 / 72) : 0;
    const currentScale = isActualSize(zoom) ? 1 : zoom / 100;
    const svgLayoutW = svgEl
      ? svgEl.getBoundingClientRect().width / currentScale
      : 0;
    const natural =
      intrinsicFromViewBox > 0
        ? intrinsicFromViewBox
        : svgLayoutW > 0
          ? svgLayoutW
          : page.offsetWidth || avail;
    if (natural <= 0 || avail <= 0) return;
    // Zoom is relative to what 100% shows, and 100% already shrinks a page that
    // is wider than the pane to the pane. So such a page fits AT 100%; scaling
    // by avail/natural on top of that shrink left it smaller than the pane.
    const pageHeight = (pages[Math.max(0, currentPage - 1)]?.heightPt ?? docSize?.h ?? 0) * PT_TO_CSS_PX;
    const availHeight = container.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    setZoom(fittedZoom(zoomModeRef.current, natural, pageHeight, avail, availHeight));
  }, [zoom, pages, currentPage, docSize]);

  const atActual = isActualSize(zoom);
  const scale = zoom / 100;

  // #11.3 forward sync: resolve the active cursor to a rendered region. Pure +
  // memoized; yields `undefined` (no highlight, no scroll) unless BOTH the index
  // and a cursor position are supplied, so the default path does no extra work.
  //
  // B14: for a multi-file source map (entries carry `filePath`), scope the lookup
  // to the ACTIVE file's entries so the cursor can't match a same-line range in a
  // sibling file. Untagged entries are always kept (single-file maps + backward
  // compat). When nothing is tagged, or no active path is known, the map is used
  // as-is — byte-for-byte the prior behavior.
  // Cursor movement only changes the lookup, not the file's entry list.
  const trackCursor = followSource && !!activeSourcePos && !navigationTarget && !proofHighlight;
  const scopedMap = useMemo(() => {
    if (!sourceMap || !activeFilePath || !trackCursor) return sourceMap;
    if (!sourceMap.entries.some(e => e.filePath !== undefined)) return sourceMap;
    return {
      ...sourceMap,
      entries: sourceMap.entries.filter(
        e => e.filePath === undefined || e.filePath === activeFilePath,
      ),
    };
  }, [sourceMap, activeFilePath, trackCursor]);
  const region = useMemo(() => {
    if (navigationTarget) return { rect: navigationTarget.rect };
    if (proofHighlight) return { rect: proofHighlight };
    if (!followSource || !scopedMap || !activeSourcePos) return undefined;
    return lookupPreviewRegion(scopedMap, activeSourcePos);
  }, [scopedMap, activeSourcePos, proofHighlight, navigationTarget, followSource]);

  // Scroll the highlighted region into view when it changes. The region rect is in
  // Typst POINTS; rather than reconstruct its on-screen position from points (which
  // must track the SVG's `max-width` shrink AND the zoom), read the live
  // rendered geometry of the SVG frame and map the rect into it as a fraction of
  // the viewBox. `getBoundingClientRect` already folds in the shrink, the zoom,
  // and the page offset, so the target stays consistent with the overlay
  // at any pane width. Best-effort: bails if refs/region/docSize are absent, never
  // disturbs scrolling when forward-sync is off.
  useEffect(() => {
    if (!region || !docSize) return;
    const container = previewRef.current;
    const frame = frameRef.current;
    if (!container || !frame) return;
    const cRect = container.getBoundingClientRect();
    const fRect = frame.getBoundingClientRect();
    // A hidden pane has no width to scroll in.
    if (fRect.height <= 0) return;
    // On-screen y of the region's top, expressed in the container's scroll space.
    const regionTop =
      fRect.top -
      cRect.top +
      container.scrollTop +
      (region.rect.y / docSize.h) * fRect.height;
    const regionLen = (region.rect.height / docSize.h) * fRect.height;
    // H2: vertical scroll is GATED on viewport bounds — recenter only when the
    // region's top sits OUTSIDE the current view, so a cursor move within an
    // already-visible region no longer yanks the page (mirrors the horizontal guard).
    const top = previewScrollTarget({
      regionStart: regionTop,
      regionLength: regionLen,
      viewStart: container.scrollTop,
      viewLength: container.clientHeight,
    });
    // Horizontal nudge only if the region sits outside the current view.
    const regionLeft =
      fRect.left -
      cRect.left +
      container.scrollLeft +
      (region.rect.x / docSize.w) * fRect.width;
    const viewLeft = container.scrollLeft;
    const viewRight = viewLeft + container.clientWidth;
    const moveLeft = regionLeft < viewLeft || regionLeft > viewRight;
    if (top === null && !moveLeft) return;
    // This destination replaces the reading position a resize would restore.
    readingAnchor.current = null;
    // A second scrollTo on the other axis would cancel a smooth scroll.
    container.scrollTo({
      ...(top !== null ? { top } : {}),
      ...(moveLeft ? { left: Math.max(0, regionLeft - 24) } : {}),
      behavior: previewScrollBehavior(
        top,
        container.scrollTop,
        container.clientHeight,
        !!proofHighlight || !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
      ),
    });
  }, [region, docSize, proofHighlight]);

  // B16 — auto re-fit on pane resize. The "Fit" button computes a zoom from the
  // container width; when the splitter resizes the preview pane (SplitPanes only
  // mutates CSS custom properties — no React re-render and no resize event on the
  // pane itself), that fitted zoom goes stale. A ResizeObserver watches the scroll
  // container and recomputes the fit when its width changes.
  //
  // Only an explicit fit mode follows pane size. Numeric/manual zoom, including
  // 100%, remains unchanged. Re-arm on SVG changes to observe the live page.
  const fitWidthRef = useRef(fitWidth);
  fitWidthRef.current = fitWidth;
  useEffect(() => {
    const container = previewRef.current;
    if (!svg || !container || typeof ResizeObserver === "undefined") return;
    let lastWidth = container.clientWidth;
    let lastHeight = container.clientHeight;
    // ResizeObserver fires once on observe() with the current size. SKIP that
    // first delivery unconditionally so mounting NEVER overrides the persisted /
    // user-set zoom — only a genuine LATER width change triggers an auto re-fit.
    let primed = false;
    const ro = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      // Only react to genuine WIDTH changes (height-only changes don't affect the
      // fit). The 1px guard avoids sub-pixel thrash during a drag.
      const widthChanged = Math.abs(w - lastWidth) >= 1;
      const heightChanged = Math.abs(h - lastHeight) >= 1;
      lastWidth = w;
      lastHeight = h;
      // The width scales the page, and a pane hidden by another view loses its
      // scroll position altogether.
      if (widthChanged) restoreReadingAnchorRef.current();
      if (!primed) {
        primed = true;
        return;
      }
      // Respect a deliberate actual-size reading; re-fit any other level.
      if (!refitForResize(zoomModeRef.current, widthChanged, heightChanged)) return;
      fitWidthRef.current();
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, [svg]);
  useEffect(() => {
    if (svg && shouldRefit(zoomMode)) fitWidthRef.current();
  }, [svg, zoomMode, currentPage]);

  // #11.3 inverse sync: a click in the preview reports the source position under
  // the cursor. Active ONLY when BOTH the index and the callback are supplied.
  //
  // We map the DOM click to the page's document (SVG user-space) coordinates by
  // measuring the rendered <svg>'s live bounding rect and reading its viewBox.
  // `getBoundingClientRect()` already reflects the applied zoom (the page's
  // zoomed width) and the page's layout offset, so the
  // fraction-of-rect → fraction-of-viewBox mapping inverts BOTH the zoom and the
  // offset without any manual matrix math — keeping it consistent with how the
  // page (and the forward-sync highlight inside it) is rendered.
  const inverseEnabled = Boolean(sourceMap && onSourceClick);
  const pressedAt = useRef<{ x: number; y: number } | null>(null);
  const handlePreviewClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!sourceMap || !onSourceClick) return;
      const host = e.currentTarget;
      // Dragging across text to select it ends in a click too.
      const from = pressedAt.current;
      if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 4) return;
      const svgEl = host.querySelector("svg");
      if (!svgEl) return;
      const rect = svgEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      // Document-space size of the page: the SVG viewBox (Typst points). Fall back
      // to the on-screen rect (treat 1px = 1pt) if the viewBox is unavailable.
      const vb = svgEl.viewBox?.baseVal;
      const docW = vb && vb.width > 0 ? vb.width : rect.width;
      const docH = vb && vb.height > 0 ? vb.height : rect.height;
      const vbX = vb ? vb.x : 0;
      const vbY = vb ? vb.y : 0;
      const fx = (e.clientX - rect.left) / rect.width;
      const fy = (e.clientY - rect.top) / rect.height;
      const point = { x: vbX + fx * docW, y: vbY + fy * docH };
      const pos = lookupSourceAtPoint(sourceMap, point);
      if (pos) onSourceClick(pos);
    },
    [sourceMap, onSourceClick],
  );

  // Spread onto `.preview-page` ONLY when inverse sync is enabled. When disabled
  // the object is empty, so no `onClick`/data attribute is attached and the
  // rendered DOM is byte-for-byte identical to the default preview.
  const sourceClickProps = inverseEnabled
    ? {
        onMouseDown: (e: React.MouseEvent) => {
          pressedAt.current = { x: e.clientX, y: e.clientY };
        },
        onClick: handlePreviewClick,
        "data-source-clickable": "true" as const,
      }
    : {};

  // Drive the CSS custom properties used by the [data-zoomed] rule: the level,
  // and the page's actual width (viewBox points -> CSS px) it multiplies. Using a
  // layout effect keeps the page width in sync before paint when either changes.
  useLayoutEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    page.style.setProperty("--preview-zoom", String(scale));
    if (docSize) {
      page.style.setProperty("--preview-page-w", `${docSize.w * PT_TO_CSS_PX}px`);
    } else {
      page.style.removeProperty("--preview-page-w");
    }
    restoreReadingAnchorRef.current();
  }, [scale, svg, docSize]);

  return (
    <div className="preview-host">
      {svg && pages.length > 0 && <form className="preview-page-nav" aria-label="Page navigation" onSubmit={event => {
        event.preventDefault(); if (!invalidPage) jumpToPage(Number(pageDraft ?? currentPage));
      }}>
        {pages.length > 1 && <>
          <button type="button" aria-label="Previous page" disabled={currentPage <= 1} onClick={() => jumpToPage(currentPage - 1)}>←</button>
          <label>Page <input
            type="number"
            min="1"
            max={pages.length}
            aria-label="Jump to page"
            required
            aria-invalid={invalidPage}
            inputMode="numeric"
            onClick={event => event.currentTarget.select()}
            value={pageDraft ?? String(currentPage)}
            onFocus={event => setPageDraft(event.currentTarget.value)}
            onBlur={event => {
              if (!(event.relatedTarget as HTMLElement | null)?.closest("[data-page-go]")) {
                setPageDraft(null);
              }
            }}
            onKeyDown={event => {
              if (event.key === "Escape") {
                event.preventDefault();
                setPageDraft(null);
              }
            }}
            onChange={event => setPageDraft(event.target.value)}
          /></label>
          <span>of {pages.length}</span>
          {invalidPage && <span role="status">Enter a whole page from 1 to {pages.length}.</span>}
          <button type="submit" data-page-go="" onMouseDown={event => event.preventDefault()} onBlur={() => setPageDraft(null)}>Go</button>
          <button type="button" aria-label="Next page" disabled={currentPage >= pages.length} onClick={() => jumpToPage(currentPage + 1)}>→</button>
        </>}
        <button className="reader-toggle" type="button" aria-pressed={reader} onClick={() => {
          setReader(value => !value);
          readingAnchor.current = { page: currentPage - 1, fraction: 0 };
        }}>{reader ? "Visual proof" : "Text reader"}</button>
        {pages.length > 1 && <button ref={thumbTrigger} type="button" aria-expanded={thumbnails} onClick={() => setThumbnails(value => !value)}>Thumbnails</button>}
        {sourceLinks && onSourceClick && <button type="button" aria-pressed={followSource}
          title={followSource ? "Preview follows your text cursor. Jump to a page to pause." : "Following paused. Resume tracking the text cursor."} onClick={() => setFollowSource(value => !value)}>Follow editor</button>}
      </form>}
      {thumbnails && safeSvg && <PageThumbnails svg={safeSvg} currentPage={currentPage} onClose={closeThumbnails} onPage={page => { closeThumbnails(); requestAnimationFrame(() => jumpToPage(page)); }} />}
      {svg && staleNotice && (
        <div className="preview-stale-anchor">
          <div
            className="preview-stale-notice"
            data-testid="preview-stale-notice"
            role="status"
          >
            {staleNotice}
          </div>
        </div>
      )}
      <div
        className="preview"
        data-testid={testId}
        // A focusable scroller: the proof itself has nothing to focus.
        tabIndex={0}
        role="region"
        aria-label={ui("Document proof")}
        ref={previewRef}
        onScroll={recordReadingAnchor}
      >
        {svg && reader ? <RenderedTextReader svg={svg} pageCount={pages.length} onLeave={() => {
          setReader(false);
          requestAnimationFrame(() => previewRef.current?.parentElement?.querySelector<HTMLButtonElement>(".reader-toggle")?.focus());
        }} {...(sourceMap ? { sourceMap } : {})}
          {...(documentFiles ? { files: documentFiles } : {})}
          {...(onOpenSource || onSourceClick ? { onSourceClick: onOpenSource ?? onSourceClick } : {})} /> : svg ? (
          // One layout whether or not a region is highlighted: swapping it would
          // discard the rendered pages and parse the whole SVG again on every edit.
          // The SVG sits in an inner host because dangerouslySetInnerHTML forbids
          // JSX siblings, and the highlight overlay is one.
          <div
            className="preview-page"
            ref={pageRef}
            data-zoomed={atActual ? undefined : "true"}
            {...sourceClickProps}
          >
            {/* Frame shrink-wraps the SVG (width: fit-content; max-width: 100%)
                so the overlay below — positioned as a FRACTION of this box — sits
                on the content at any pane width. */}
            <div className="preview-page-frame" ref={frameRef}>
              {(windowPages || pages.length > 30) && safeSvg ? <div className="preview-svg-host"><VirtualPreviewPages svg={safeSvg} scrollContainerRef={previewRef} /></div>
                : <div className="preview-svg-host" dangerouslySetInnerHTML={{ __html: safeSvg ?? "" }} />}
              {region && docSize && (
                <div
                  className="preview-source-highlight"
                  data-testid="preview-source-highlight"
                  aria-hidden="true"
                  // The rect is in Typst points (viewBox space). Express it as a
                  // percentage of the document so the overlay scales EXACTLY with
                  // the rendered SVG — both the `max-width` shrink (pane narrower
                  // than the page) and the `.preview-page` zoom apply to
                  // the frame, and the overlay follows as a fraction of it.
                  style={{
                    left: `${(region.rect.x / docSize.w) * 100}%`,
                    top: `${(region.rect.y / docSize.h) * 100}%`,
                    width: `${(region.rect.width / docSize.w) * 100}%`,
                    height: `${(region.rect.height / docSize.h) * 100}%`,
                  }}
                />
              )}
            </div>
          </div>
        ) : (
          <div className="preview-empty">{placeholder}</div>
        )}
      </div>
      {svg && !reader && (
        <ZoomPill
          zoom={zoom}
          atActual={atActual && zoomMode === "manual"}
          canZoomOut={zoom > ZOOM_MIN}
          canZoomIn={zoom < ZOOM_MAX}
          mode={zoomMode}
          onManual={value => { setZoomMode("manual"); setZoom(value); }}
          onZoomOut={() => { setZoomMode("manual"); setZoom((z) => zoomOut(z)); }}
          onZoomIn={() => { setZoomMode("manual"); setZoom((z) => zoomIn(z)); }}
          onFit={() => { setZoomMode("fit-width"); zoomModeRef.current = "fit-width"; fitWidth(); }}
          onFitPage={() => { setZoomMode("fit-page"); zoomModeRef.current = "fit-page"; fitWidth(); }}
          onActualSize={() => { setZoomMode("manual"); setZoom(ZOOM_DEFAULT); }}
        />
      )}
    </div>
  );
}
