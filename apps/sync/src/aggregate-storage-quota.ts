import { readdir, lstat } from "node:fs/promises";
import { join } from "node:path";
import { compactUpdates } from "@galley/collab";
import {
  FsCrdtStore,
  FsProjectStore,
  FsSessionStore,
  FsCapabilityRoomRegistry,
} from "@galley/persistence";
import type { StorageQuota } from "./sync-server.js";
class RoomOwnerUnavailable extends Error {}
export interface AccountStoragePolicy {
  maxBytes: number;
  expiresAt: number;
}
/** Single-relay aggregate budget across persisted and live rooms. Policy values are injected. */
export class AggregateStorageQuota implements StorageQuota {
  private readonly owners = new Map<string, string>();
  private readonly usage = new Map<string, number>();
  private readonly extraUsage = new Map<string, number>();
  private readonly gitUsage = new Map<string, number>();
  private readonly totals = new Map<string, number>();
  private readonly roomsByOwner = new Map<string, Set<string>>();
  private ownerRefresh: Promise<void> | undefined;
  private ownershipUncertain = false;
  private readonly measuring = new Map<string, Promise<void>>();
  private readonly uncertain = new Set<string>();

  private charge(subject: string, delta: number) {
    const next = (this.totals.get(subject) ?? 0) + delta;
    if (next === 0) this.totals.delete(subject);
    else this.totals.set(subject, next);
  }
  private bytes(id: string) {
    return (this.usage.get(id) ?? 0) + (this.extraUsage.get(id) ?? 0) + (this.gitUsage.get(id) ?? 0);
  }
  private assign(id: string, subject?: string) {
    const previous = this.owners.get(id);
    if (previous === subject) return;
    if (previous) {
      this.charge(previous, -this.bytes(id));
      const rooms = this.roomsByOwner.get(previous);
      rooms?.delete(id);
      if (!rooms?.size) this.roomsByOwner.delete(previous);
    }
    if (!subject) { this.owners.delete(id); return; }
    this.owners.set(id,subject);
    const rooms = this.roomsByOwner.get(subject) ?? new Set<string>();
    rooms.add(id);
    this.roomsByOwner.set(subject,rooms);
    this.charge(subject,this.bytes(id));
  }
  private update(map: Map<string,number>, id: string, bytes: number) {
    const owner = this.owners.get(id);
    if (owner) this.charge(owner, bytes - (map.get(id) ?? 0));
    map.set(id, bytes);
  }
  private readonly policies = new Map<string, AccountStoragePolicy>();
  private reconcileLive: (() => void) | undefined;
  attachLiveReconciler(reconcile: () => void): void {
    this.reconcileLive = reconcile;
  }
  readonly maxLogBytes?: number;
  readonly compactionFloorBytes?: number;
  private initial: Promise<void> | undefined;
  constructor(
    private readonly options: {
      dataDir: string;
      persistDir: string;
      policy(subject: string): Promise<AccountStoragePolicy>;
      now?: () => number;
      maxContentBytes?: number;
      maxLogBytes?: number;
      compactionFloorBytes?: number;
    },
  ) {
    if (options.maxLogBytes !== undefined)
      this.maxLogBytes = options.maxLogBytes;
    if (options.compactionFloorBytes !== undefined)
      this.compactionFloorBytes = options.compactionFloorBytes;
  }
  private async owner(room: string, writing = true): Promise<string> {
    const project = await new FsProjectStore(this.options.dataDir).getProject(
      room,
    );
    // A group is a separate owner and must have its own policy, never billed to a departing creator.
    if (project) {
      if (project.ownerGroupId) return `group:${project.ownerGroupId}`;
      if (
        writing &&
        (await new FsSessionStore(this.options.dataDir).isUserClosed(
          project.ownerId,
        ))
      )
        throw new Error("Room owner is closed");
      return project.ownerId;
    }
    const cap = await new FsCapabilityRoomRegistry(this.options.dataDir).get(
      room,
    );
    if (!cap || (writing && cap.revokedAtMs !== undefined))
      throw new RoomOwnerUnavailable("Room owner unavailable");
    if (
      writing &&
      (await new FsSessionStore(this.options.dataDir).isUserClosed(
        cap.createdBy,
      ))
    )
      throw new Error("Room owner is closed");
    return cap.createdBy;
  }
  private async initialize(): Promise<void> {
    const roomSet = new Set<string>();
    for (const [root, kind] of [
      [this.options.persistDir, "crdt"],
      [this.options.persistDir, "assets"],
      [this.options.persistDir, "history"],
      [this.options.dataDir, "git"],
    ] as const) {
      try {
        for (const room of await readdir(join(root, kind))) roomSet.add(room);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
    const rooms = [...roomSet];
    const store = new FsCrdtStore(this.options.persistDir);
    for (const room of rooms.sort()) {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(room)) continue;
      let subject: string;
      try {
        subject = await this.owner(room, false);
      } catch (error) {
        if (error instanceof RoomOwnerUnavailable) continue;
        throw error;
      } // unregistered rooms cannot admit writes
      this.assign(room, subject);
      this.update(this.extraUsage,
        room,
        (await this.diskBytes(join(this.options.persistDir, "assets", room))) +
          (await this.diskBytes(
            join(this.options.persistDir, "history", room),
          )),
      );
      this.update(this.gitUsage,
        room,
        await this.diskBytes(join(this.options.dataDir, "git", room)),
      );
      let retired = false;
      try {
        await lstat(
          join(this.options.persistDir, "retired-rooms", `${room}.json`),
        );
        retired = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const updates = retired ? [] : await store.loadUpdates(room);
      // A live update/restore may have already supplied a newer upper bound.
      if (!this.usage.has(room))
        this.update(this.usage,
          room,
          updates.length ? compactUpdates(updates).byteLength : 0,
        );
    }
  }
  private async diskBytes(path: string): Promise<number> {
    let info;
    try {
      info = await lstat(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw e;
    }
    if (info.isSymbolicLink())
      throw new Error("Storage accounting refuses symbolic links");
    if (info.isFile()) return info.size;
    if (!info.isDirectory()) throw new Error("Unsupported storage entry");
    let total = 0;
    for (const name of await readdir(path))
      total += await this.diskBytes(join(path, name));
    return total;
  }
  async reserve(room: string, bytes: number): Promise<() => void> {
    if (!Number.isSafeInteger(bytes) || bytes < 0)
      throw new Error("Invalid storage reservation");
    await this.getCaps(room);
    if (!this.allowGrowth(room, bytes)) this.reconcileLive?.();
    if (!this.allowGrowth(room, bytes))
      throw new Error("Owner storage limit reached");
    this.update(this.extraUsage,room, (this.extraUsage.get(room) ?? 0) + bytes);
    let held = true;
    return () => {
      if (held) {
        held = false;
        this.release(room, bytes);
      }
    };
  }
  release(room: string, bytes: number): void {
    this.update(this.extraUsage,
      room,
      Math.max(0, (this.extraUsage.get(room) ?? 0) - bytes),
    );
  }
  private async refreshOwners() {
    // The web process can transfer a project independently. Never infer
    // ownership from a Git directory timestamp or silently trust stale labels.
    for (const id of this.owners.keys()) {
      try {
        const owner = await this.owner(id, false);
        if (this.owners.has(id)) this.assign(id,owner);
      } catch (error) {
        if (!(error instanceof RoomOwnerUnavailable))
          throw error; /* retain prior charge until retirement */
      }
    }
  }
  private async refreshGit(subject:string) {
    // Git revisions may be written outside the relay. Reconcile this owner's
    // entire allowance before admission, never an unrelated account's files.
    for (const id of this.roomsByOwner.get(subject) ?? []) {
      const bytes = await this.diskBytes(join(this.options.dataDir,"git",id));
      if (this.owners.get(id) === subject) this.update(this.gitUsage,id,bytes);
    }
  }
  async getCaps(room: string): Promise<{ maxContentBytes: number }> {
    if (!this.initial)
      this.initial = this.initialize().catch((error) => {
        this.initial = undefined;
        throw error;
      });
    await this.initial;
    await (this.ownerRefresh ??= this.refreshOwners()
      .then(() => { this.ownershipUncertain = false; })
      .catch(error => { this.ownershipUncertain = true; throw error; })
      .finally(() => { this.ownerRefresh = undefined; }));
    const subject = await this.owner(room);
    this.assign(room,subject);
    let active = this.measuring.get(subject);
    if (!active) {
      active = this.refreshGit(subject)
        .then(() => { this.uncertain.delete(subject); })
        .catch(error => {this.uncertain.add(subject); throw error;})
        .finally(()=>{this.measuring.delete(subject);});
      this.measuring.set(subject,active);
    }
    await active;
    const policy = await this.options.policy(subject);
    if (this.owners.get(room)!==subject) throw new Error("Storage ownership changed");
    const now = (this.options.now ?? Date.now)();
    if (
      !Number.isSafeInteger(policy.maxBytes) ||
      policy.maxBytes < 0 ||
      !Number.isSafeInteger(policy.expiresAt) ||
      policy.expiresAt <= now ||
      policy.expiresAt > now + 300000
    )
      throw new Error("Invalid storage policy");
    this.policies.set(subject, policy);
    return {
      maxContentBytes: Math.min(
        policy.maxBytes,
        this.options.maxContentBytes ?? policy.maxBytes,
      ),
    };
  }
  allowGrowth(room: string, bytes: number): boolean {
    if (this.isUncertain(room)) return false;
    const subject = this.owners.get(room)!;
    const total = this.totals.get(subject) ?? 0;
    return total + bytes <= this.policies.get(subject)!.maxBytes;
  }
  /** The owner, the policy or the usage behind this room is not known right now. */
  isUncertain(room: string): boolean {
    const subject = this.owners.get(room);
    const policy = subject && this.policies.get(subject);
    return (
      !subject ||
      !policy ||
      policy.expiresAt <= (this.options.now ?? Date.now)() ||
      this.ownershipUncertain ||
      this.uncertain.has(subject)
    );
  }
  recordContent(room: string, bytes: number): void {
    this.update(this.usage,room,bytes);
  }
  retire(room: string): void {
    this.assign(room);
    this.usage.delete(room);
    this.extraUsage.delete(room);
    this.gitUsage.delete(room);
  }
}
