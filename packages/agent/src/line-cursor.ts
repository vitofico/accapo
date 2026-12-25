/**
 * Locate nondecreasing UTF-16 offsets without building a table for the whole file.
 * A newline belongs to the line it ends. The returned cursor is reused in place.
 */
export function lineCursor(text: string) {
  const line = { number: 1, start: 0, end: -1 };
  return (offset: number) => {
    while (line.end < offset && line.end < text.length) {
      if (line.end >= 0) line.number++;
      line.start = line.end + 1;
      const newline = text.indexOf("\n", line.start);
      line.end = newline < 0 ? text.length : newline;
    }
    return line;
  };
}
