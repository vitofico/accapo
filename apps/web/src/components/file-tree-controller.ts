/** Exactly one inline tree action. Tokens reject delayed blur/change events. */
export type TreeEditKind = "text" | "binary" | "folder" | "subfolder";
export interface TreeEdit {
  kind: TreeEditKind;
  target: string;
  value: string;
  token: number;
}
export class FileTreeController {
  private edit: TreeEdit | null = null;
  private token = 0;
  private listeners = new Set<() => void>();
  constructor(public writable: () => boolean = () => true) {}
  snapshot = (): TreeEdit | null => this.edit;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private publish(edit: TreeEdit | null) {
    this.edit = edit;
    for (const listener of this.listeners) listener();
  }
  begin(kind: TreeEditKind, target: string, value: string): void {
    if (!this.writable()) return;
    this.publish({ kind, target, value, token: ++this.token });
  }
  change(value: string, token: number | undefined): void {
    if (!this.edit || this.edit.token !== token || !this.writable()) return;
    this.publish({ ...this.edit, value });
  }
  cancel(token?: number): void {
    if (token !== undefined && this.edit?.token !== token) return;
    this.publish(null);
  }
  /** Consume synchronously BEFORE mutation: Enter followed by blur commits once. */
  take(kind: TreeEditKind, token: number | undefined): TreeEdit | null {
    const edit = this.edit;
    if (!edit || edit.kind !== kind || edit.token !== token) return null;
    this.publish(null);
    return this.writable() ? edit : null;
  }
}
