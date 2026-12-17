/** Query-directed latent semantic analysis over one bounded passage window.
 * No global vocabulary, stored document vectors or calls to an embedding service.
 */
const words = new Intl.Segmenter("und", { granularity: "word" });

/** Use the tokenizer's own boundaries so a query term remains searchable
 * when a passage or window would cut through it. Inspect one bounded slice.
 * A token longer than the entire passage still needs the hard cut. */
export function passageEnd(source: string, start: number, cut: number): number {
  if (cut >= source.length) return cut;
  const segment = words.segment(source.slice(start, cut + 2)).containing(cut - start);
  if (segment?.isWordLike && segment.index > 0) return start + segment.index;
  return cut;
}

function frequencies(text: string) {
  const counts = new Map<string, number>();
  for (const { segment, isWordLike } of words.segment(text.normalize("NFKC").toLowerCase())) {
    if (isWordLike) counts.set(segment, (counts.get(segment) ?? 0) + 1);
  }
  return counts;
}

function dot(a: number[], b: number[]) {
  return a.reduce((sum, value, i) => sum + value * b[i]!, 0);
}

/** For normalized TF-IDF columns A, the passage Gram matrix AᵀA has
 * eigenvectors V (right singular vectors). Approximate the leading directions
 * by power iteration, seeded with Aᵀq so disconnected topics stay at zero.
 * Project onto these directions to estimate VₖVₖᵀ Aᵀq, the truncated-SVD
 * approximation of the query's similarity to each passage.
 */
function latentProjection(gram: number[][], direct: number[]) {
  const basis: number[][] = [];
  const projection = direct.map(() => 0);
  for (let rank = 0; rank < 8; rank++) {
    let v = direct;
    for (let step = 0; step < 12; step++) {
      let next = gram.map((row) => dot(row, v));
      for (const axis of basis) {
        const overlap = dot(next, axis);
        next = next.map((value, i) => value - overlap * axis[i]!);
      }
      const norm = Math.sqrt(dot(next, next));
      if (norm < 1e-8) return projection;
      v = next.map((value) => value / norm);
    }
    // A unit-length isolated passage has eigenvalue 1. Retain only
    // stronger shared directions, leaving isolated hits to direct scoring.
    if (dot(v, gram.map((row) => dot(row, v))) <= 1.01) break;
    basis.push(v);
    const weight = dot(v, direct);
    v.forEach((value, i) => { projection[i] = projection[i]! + weight * value; });
  }
  return projection;
}

export function semanticScores(query: string, passages: string[]) {
  const columns = passages.map(frequencies);
  const documents = new Map<string, number>();
  for (const column of columns) {
    for (const term of column.keys()) documents.set(term, (documents.get(term) ?? 0) + 1);
  }
  const prompt = frequencies(query);
  for (const column of [...columns, prompt]) {
    let squared = 0;
    for (const [term, count] of column) {
      const df = documents.get(term) ?? 0;
      const weight = df ? (1 + Math.log(count)) * Math.log((columns.length + 1) / df) : 0;
      column.set(term, weight);
      squared += weight * weight;
    }
    if (squared) {
      const length = Math.sqrt(squared);
      for (const [term, weight] of column) column.set(term, weight / length);
    }
  }

  function similarity(a: Map<string, number>, b: Map<string, number>) {
    let sum = 0;
    for (const [term, weight] of a) sum += weight * (b.get(term) ?? 0);
    return sum;
  }
  const direct = columns.map((column) => similarity(prompt, column));
  if (!direct.some(Boolean)) return direct;
  const gram = columns.map((a) => columns.map((b) => similarity(a, b)));
  const latent = latentProjection(gram, direct);
  // Keep exact vocabulary hits useful even for a single-passage project.
  return direct.map((score, i) => 0.5 * (score + Math.max(0, latent[i]!)));
}
