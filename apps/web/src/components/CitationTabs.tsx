import { useRef } from "react";
import { tablistKeyTarget } from "./tablist-nav.js";

/** The one panel both tab rows of the citation tool control. */
const PANEL_ID = "citation-tabpanel";

/** Props for the element that shows the content of tab `id`. */
export const citationTabPanel = (id: string) => ({
  id: PANEL_ID,
  role: "tabpanel",
  "aria-labelledby": `citation-tab-${id}`,
});

export interface CitationTab<T extends string> {
  id: T;
  label: string;
  testId: string;
  selected: boolean;
}

/** A row of tabs: the arrow keys move focus, Enter or Space opens a tab. */
export function CitationTabs<T extends string>({
  label,
  testId,
  tabs,
  onSelect,
}: {
  label: string;
  testId?: string;
  tabs: readonly CitationTab<T>[];
  onSelect: (id: T) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div
      className="citation-tabs"
      role="tablist"
      aria-label={label}
      {...(testId ? { "data-testid": testId } : {})}
    >
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          ref={(element) => {
            refs.current[index] = element;
          }}
          type="button"
          id={`citation-tab-${tab.id}`}
          role="tab"
          className="citation-tab"
          data-testid={tab.testId}
          aria-selected={tab.selected}
          aria-controls={PANEL_ID}
          tabIndex={tab.selected ? 0 : -1}
          onClick={() => onSelect(tab.id)}
          onKeyDown={(event) => {
            const target = tablistKeyTarget(event.key, index, tabs.length);
            if (target === null) return;
            event.preventDefault();
            refs.current[target]?.focus();
          }}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
