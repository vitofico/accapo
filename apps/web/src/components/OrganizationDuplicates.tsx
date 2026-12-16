import { useState } from "react";
import type { DuplicateGroup } from "../organization-duplicates.js";

// Bound both the number of groups and the length of an individual group.
function usePage<T>(items: T[], size: number, label: string) {
  const [offset, setOffset] = useState(0);
  const count = Math.ceil(items.length / size);
  const page = Math.max(0, Math.min(offset, count - 1));
  const start = page * size;
  return {
    items: items.slice(start, start + size),
    controls: count > 1 && (
      <div role="group" aria-label={label} className="organization-pagination">
        <button
          type="button"
          className="authoring-secondary"
          disabled={!page}
          onClick={() => setOffset(page - 1)}
        >
          Previous
        </button>
        <span aria-live="polite">
          {" "}
          Page {page + 1} of {count}{" "}
        </span>
        <button
          type="button"
          className="authoring-secondary"
          disabled={page + 1 === count}
          onClick={() => setOffset(page + 1)}
        >
          Next
        </button>
      </div>
    ),
  };
}

function Matches({ group }: { group: DuplicateGroup }) {
  const { paths, kind } = group;
  const page = usePage(paths, 8, `Files matching ${paths[0]}`);
  return (
    <section>
      <h3>
        {kind === "text" ? "Identical text" : "Matching assets"} ({paths.length}
        )
      </h3>
      <ul>
        {page.items.map((path) => (
          <li key={path}>
            <code>
              <bdi>{path}</bdi>
            </code>
          </li>
        ))}
      </ul>
      {page.controls}
    </section>
  );
}

export function OrganizationDuplicates({
  groups,
}: {
  groups: DuplicateGroup[];
}) {
  const page = usePage(groups, 4, "Duplicate groups");
  if (!groups.length)
    return <p className="organization-note">No exact duplicates found.</p>;
  return (
    <details className="organization-duplicates">
      <summary>
        Duplicate files ({groups.length}{" "}
        {groups.length === 1 ? "group" : "groups"})
      </summary>
      <p className="organization-note">
        Accapo compares text and stored asset hashes and sizes on this device.
        No files are deleted or merged.
      </p>
      {page.items.map((group) => (
        <Matches key={group.paths[0]} group={group} />
      ))}
      {page.controls}
    </details>
  );
}
