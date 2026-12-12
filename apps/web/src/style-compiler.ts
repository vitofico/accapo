import type { Compiler } from "@galley/compiler";

/** One local compiler owned by a mounted style picker session. */
export class StyleCompiler {
  private pending?: Promise<Compiler> | undefined;
  private closed = false;
  constructor(private readonly create: () => Promise<Compiler>) {}

  async get() {
    if (this.closed) throw new Error("Style session closed");
    const attempt = (this.pending ??= this.create());
    try {
      const compiler = await attempt;
      if (this.closed) throw new Error("Style session closed");
      return compiler;
    } catch (error) {
      if (this.pending === attempt) this.pending = undefined;
      throw error;
    }
  }

  dispose() {
    this.closed = true;
    void this.pending?.then(
      (compiler) => compiler.dispose(),
      () => {},
    );
    this.pending = undefined;
  }
}
