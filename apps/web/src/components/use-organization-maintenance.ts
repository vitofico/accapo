import { useEffect, useMemo, useState } from "react";
import { maintenanceSuggestions } from "@galley/agent";
import type { ProjectSnapshot } from "@galley/collab";
import type { ProjectInput } from "@galley/shared";
import { libraryCacheKey, libraryOwnerScope } from "../library-activity.js";
import {
  conventionKey,
  readConventions,
  saveConventions,
  type OrganizationConventions,
} from "../organization-conventions.js";
import { duplicateGroups } from "../organization-duplicates.js";

/** Only run the local scan after editing pauses. The indicator is a hint.
 * Opening the dialog always starts from a fresh snapshot. */
export function useOrganizationMaintenance(
  projectId: string | undefined,
  snapshot: ProjectSnapshot,
  input: ProjectInput | null,
) {
  const key = useMemo(() => {
    const owner = projectId && libraryOwnerScope();
    return projectId && owner ? libraryCacheKey(projectId, owner) : null;
  }, [projectId]);
  const [stored, setStored] = useState<{
    key: string | null;
    value: OrganizationConventions | null;
  }>({ key: null, value: null });
  const rules = stored.key === key ? stored.value : null;
  const [summary, setSummary] = useState("");

  useEffect(() => {
    const refresh = () => {
      setStored({ key, value: key ? readConventions(key) : null });
      setSummary("");
    };
    refresh();
    if (!key) return;
    const sync = (event: StorageEvent) => {
      if (event.key === null || event.key === conventionKey(key)) refresh();
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);

  useEffect(() => {
    if (!rules) return;
    const timer = window.setTimeout(() => {
      const hints: string[] = [];
      const duplicates = duplicateGroups(snapshot).length;
      if (input) {
        const { moves, sections } = maintenanceSuggestions(input, rules);
        const count = moves.length + sections.length;
        if (count)
          hints.push(`${count} ${count === 1 ? "suggestion" : "suggestions"}`);
      }
      if (duplicates)
        hints.push(
          `${duplicates} duplicate ${duplicates === 1 ? "group" : "groups"}`,
        );
      setSummary(hints.join(" · "));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [snapshot, input, rules]);

  function save(value: OrganizationConventions | null) {
    if (!key || !saveConventions(key, value)) return false;
    setStored({ key, value });
    setSummary("");
    return true;
  }
  return {
    rules,
    save,
    available: key !== null,
    summary: rules ? summary : "",
  };
}

export type OrganizationMaintenance = ReturnType<
  typeof useOrganizationMaintenance
>;
