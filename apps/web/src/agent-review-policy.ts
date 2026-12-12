/** Conservative literal check. The author still reviews generated/computed values. */
const tests: [string, RegExp][] = [
  ["equations", /(?<!\\)\$(?:\\.|[^$\\])*\$/gu],
  ["references", /@[\p{L}\d_.:-]+|#cite\([^)]*\)/gu],
  [
    "quantities",
    /[+−-]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?(?:[ \t]?[%°\p{L}]+)?/gu,
  ],
];

// Empty selection protects every literal. The picker does not change model context.
export function literalOptions(source: string): string[] {
  return [...new Set(tests.flatMap(([, re]) => source.match(re) ?? []))];
}

export function changedProtectedText(
  base: string, next: string, selected: readonly string[] = [],
): string[] {
  if (selected.length && base !== next) {
    // A duplicated or disappearing token cannot be mapped confidently.
    const wanted = new Set(selected);
    // Keep the ordinal within each kind. An unchanged value at a different
    // position (for example a dose swapped with a placebo) still needs review.
    const matches = (text: string) => tests.flatMap(([kind, re]) =>
      (text.match(re) ?? []).flatMap((value, ordinal) =>
        wanted.has(value) ? [{ kind, ordinal, value }] : []));
    const before = matches(base);
    const after = matches(next);
    if (new Set(before.map(match => match.value)).size !== wanted.size || before.length !== wanted.size)
      return ["ambiguous protected values"];
    if (JSON.stringify(before) !== JSON.stringify(after))
      return ["selected values"];
    if ([base, next].some(s => (s.match(/(?<!\\)\$/g)?.length ?? 0) % 2))
      return ["unpaired math delimiter"];
    return [];
  }
  const changed = tests.flatMap(([label, pattern]) =>
    JSON.stringify(base.match(pattern)) === JSON.stringify(next.match(pattern))
      ? []
      : [label],
  );
  if (
    base !== next &&
    [base, next].some((s) => (s.match(/(?<!\\)\$/g)?.length ?? 0) % 2)
  )
    changed.push("unpaired math delimiter");
  return changed;
}

export function auditTitle(
  text: string,
  startedPrivate: boolean,
  privateNow?: boolean,
) {
  return startedPrivate || privateNow ? "Private AI edit" : text;
}
