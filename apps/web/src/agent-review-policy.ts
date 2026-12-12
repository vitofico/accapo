/** Conservative literal check. The author still reviews generated/computed values. */
export function changedProtectedText(base: string, next: string): string[] {
  const tests: [string, RegExp][] = [
    ["equations", /(?<!\\)\$(?:\\.|[^$\\])*\$/gu],
    ["references", /@[\p{L}\d_.:-]+|#cite\([^)]*\)/gu],
    [
      "quantities",
      /[+−-]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?(?:[ \t]?[%°\p{L}]+)?/gu,
    ],
  ];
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
