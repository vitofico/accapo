import { isReservedProjectPath, type ProjectInput } from "@galley/shared";
import {
  organizationHeadingRows,
  organizationPaths,
  organizationReferenceRepairs,
  relativePath,
  resolvePath,
  type OrganizationSuggestion,
} from "./organization.js";

/** The half-open UTF-16 range [start, end) in "from" is preserved verbatim
 * beginning at UTF-16 offset "offset" in "to". */
export interface OrganizationSourceSpan {
  from: string;
  start: number;
  end: number;
  to: string;
  offset: number;
}

/** Read candidate text once, in order. Only consume generated tokens at their
 * exact offsets: the same spelling can also occur in prose or a comment. */
function reader(path: string, text: string, spans: OrganizationSourceSpan[]) {
  let offset = 0;
  function read(length: number) {
    const start = offset;
    offset += length;
    if (length < 0 || offset > text.length)
      throw Error(`Incomplete organization source in ${path}.`);
    return text.slice(start, offset);
  }
  function consume(token: string) {
    if (read(token.length) !== token)
      throw Error(`Unexpected organization reference in ${path}.`);
  }

  return {
    consume,
    /** Rewrites aren't injective: "./x" and "dir/../x" may both become "y".
     * Recover only those literal spellings from the original. Every other
     * character, including whitespace, must come from the candidate. */
    restore(
      original: string,
      from: string,
      base: number,
      moves: Map<string, string>,
    ) {
      let result = "";
      let cursor = 0;
      function retainUntil(end: number) {
        if (end > cursor)
          spans.push({
            from,
            start: base + cursor,
            end: base + end,
            to: path,
            offset,
          });
        return read(end - cursor);
      }
      for (const edit of organizationReferenceRepairs(
        original,
        from,
        path,
        moves,
      )) {
        const old = resolvePath(from, edit.value);
        if (!old || resolvePath(path, edit.path) !== (moves.get(old) ?? old))
          throw Error(`Invalid organization reference in ${path}.`);
        result += retainUntil(edit.start);
        consume(JSON.stringify(edit.path) + edit.alias);
        const literal = '"' + edit.value + '"';
        result += literal;
        cursor = edit.start + literal.length;
      }
      return result + retainUntil(original.length);
    },
    finish() {
      if (offset !== text.length)
        throw Error(`Extra organization source in ${path}.`);
    },
  };
}

/** Reverse moves, section extraction and reference repairs on the actual
 * candidate. Every file must be consumed exactly once, including inactive
 * sources and reserved files. Asset contents are checked by the caller.
 * Return nonempty retained spans in source file and offset order. Generated
 * includes, rewritten path literals and inserted aliases have no mapping. */
export function verifyOrganizationSource(
  before: ProjectInput,
  after: ProjectInput,
  suggestion: OrganizationSuggestion,
): OrganizationSourceSpan[] {
  const spans: OrganizationSourceSpan[] = [];
  if (before.main !== after.main)
    throw Error("Organization changed the main file.");
  const { moves, sections, typst } = organizationPaths(before, suggestion);
  const files = new Map(after.files.map(({ path, text }) => [path, text]));
  const binaries = new Set((after.binaryFiles ?? []).map(({ path }) => path));
  const all = [...files.keys(), ...binaries];
  const unique = new Set(all.map((path) => path.normalize().toLowerCase()));
  if (unique.size !== after.files.length + (after.binaryFiles?.length ?? 0))
    throw Error("Duplicate organization path.");

  function take(path: string) {
    const text = files.get(path);
    if (text === undefined) throw Error(`Missing organization file: ${path}.`);
    files.delete(path);
    return text;
  }

  for (const { path } of before.binaryFiles ?? []) {
    if (!binaries.delete(moves.get(path) ?? path))
      throw Error(`Missing organization asset: ${path}.`);
  }

  for (const { path, text } of before.files) {
    const dest = moves.get(path) ?? path;
    const candidate = take(dest);
    const selected = sections.get(path);
    if (
      !typst.has(path) ||
      isReservedProjectPath(path) ||
      (!moves.size && !selected)
    ) {
      if (candidate !== text) throw Error(`Organization changed ${path}.`);
      if (text.length)
        spans.push({
          from: path,
          start: 0,
          end: text.length,
          to: dest,
          offset: 0,
        });
      continue;
    }

    const parent = reader(dest, candidate, spans);
    const rows = selected ? organizationHeadingRows(text) : [];
    let cursor = 0;
    let restored = "";
    let extracted = 0;
    for (const [index, { heading, start }] of rows.entries()) {
      const target = selected?.get(heading);
      if (!target) continue;
      const end = rows[index + 1]?.start ?? text.length;
      const section = text.slice(start, end);
      restored += parent.restore(
        text.slice(cursor, start),
        path,
        cursor,
        moves,
      );
      const include = relativePath(dest, target);
      if (resolvePath(dest, include) !== target)
        throw Error(`Invalid section include in ${dest}.`);
      parent.consume("#include " + JSON.stringify(include));
      parent.consume(
        section.endsWith("\r\n") ? "\r\n" : section.endsWith("\n") ? "\n" : "",
      );

      // Taking a section twice (an ambiguous heading) fails closed.
      const child = reader(target, take(target), spans);
      restored += child.restore(section, path, start, moves);
      child.finish();
      extracted++;
      cursor = end;
    }
    if (selected && extracted !== selected.size)
      throw Error(`Missing organization section in ${path}.`);
    restored += parent.restore(text.slice(cursor), path, cursor, moves);
    parent.finish();
    if (restored !== text)
      throw Error(`Organization could not reconstruct ${path} exactly.`);
  }
  if (files.size || binaries.size)
    throw Error("Unexpected files after organization.");
  return spans;
}
