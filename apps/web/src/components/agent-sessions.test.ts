/**
 * Pure-core tests for the multi-session store (agent-sessions.ts).
 *
 * Runs in the `node` env (no jsdom) — the module is side-effect-free.
 * Mirrors agent-thread.test.ts conventions.
 */

import { describe, it, expect } from "vitest";
import { saveThread, threadKey } from "./agent-thread.js";
import {
  loadSessions,
  saveSessions,
  saveSessionsWithinQuota,
  withStoredSessions,
  appendMessage,
  createSession,
  emptySession,
  sessionToReplace,
  restoreSession,
  purgeConversationText,
  deleteSession,
  renameSession,
  selectSession,
  setSessionModel,
  deriveTitle,
  makeSession,
  makeMessage,
  sessionsKey,
  MAX_MESSAGES,
  MAX_SESSIONS,
  MAX_TITLE_LEN,
  MAX_TEXT_LEN,
  SESSIONS_KEY_PREFIX,
  DEFAULT_SESSIONS_ID,
  type SessionsState,
  type AgentSession,
  type SessionStorage,
} from "./agent-sessions.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mem = (seed: Record<string, string> = {}): SessionStorage => {
  const m = new Map(Object.entries(seed));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
};

// ---------------------------------------------------------------------------
// sessionsKey
// ---------------------------------------------------------------------------

describe("sessionsKey — per-project namespacing", () => {
  it("namespaces under the galley.* convention by id", () => {
    expect(sessionsKey("proj-1")).toBe(`${SESSIONS_KEY_PREFIX}proj-1`);
    expect(sessionsKey("a")).not.toBe(sessionsKey("b"));
  });

  it("falls back to DEFAULT_SESSIONS_ID when none is given", () => {
    expect(sessionsKey()).toBe(`${SESSIONS_KEY_PREFIX}${DEFAULT_SESSIONS_ID}`);
    expect(sessionsKey(null)).toBe(sessionsKey(undefined));
  });
});

// ---------------------------------------------------------------------------
// deriveTitle — from the brief verbatim
// ---------------------------------------------------------------------------

it("deriveTitle takes the first line, caps, falls back", () => {
  expect(deriveTitle("Fix the intro\nand more")).toBe("Fix the intro");
  expect(deriveTitle("   ")).toBe("New chat");
  // cap at MAX_TITLE_LEN
  const long = "a".repeat(MAX_TITLE_LEN + 10);
  expect(deriveTitle(long).length).toBe(MAX_TITLE_LEN);
  // empty string
  expect(deriveTitle("")).toBe("New chat");
  // only newlines
  expect(deriveTitle("\n\n")).toBe("New chat");
});

// ---------------------------------------------------------------------------
// makeMessage / makeSession
// ---------------------------------------------------------------------------

describe("makeMessage — shape + caps", () => {
  it("sets required fields", () => {
    const m = makeMessage({ role: "user", text: "hello", at: 100 });
    expect(m.id).toMatch(/^m-/);
    expect(m.role).toBe("user");
    expect(m.text).toBe("hello");
    expect(m.at).toBe(100);
    expect(m.status).toBeUndefined();
  });

  it("carries optional fields through", () => {
    const m = makeMessage({ role: "assistant", text: "done", status: "finished", outcome: "applied", stepCount: 3, at: 200 });
    expect(m.status).toBe("finished");
    expect(m.outcome).toBe("applied");
    expect(m.stepCount).toBe(3);
  });
});

describe("makeSession — initial shape", () => {
  it("creates a session with 'New chat' title and empty messages", () => {
    const s = makeSession(1000);
    expect(s.id).toMatch(/^s-/);
    expect(s.title).toBe("New chat");
    expect(s.messages).toEqual([]);
    expect(s.createdAt).toBe(1000);
    expect(s.updatedAt).toBe(1000);
  });

  it("generates unique ids", () => {
    const a = makeSession(1);
    const b = makeSession(2);
    expect(a.id).not.toBe(b.id);
  });
});

// ---------------------------------------------------------------------------
// appendMessage — from the brief verbatim + extras
// ---------------------------------------------------------------------------

it("appendMessage derives the title from the first user message", () => {
  let s = createSession({ sessions: [], activeId: "" }, 1);
  const id = s.activeId;
  s = appendMessage(s, id, makeMessage({ role: "user", text: "Tighten the abstract", at: 2 }));
  expect(s.sessions[0]!.title).toBe("Tighten the abstract");
});

it("appendMessage does NOT override a user-set title", () => {
  let s = createSession({ sessions: [], activeId: "" }, 1);
  const id = s.activeId;
  s = renameSession(s, id, "My custom title");
  s = appendMessage(s, id, makeMessage({ role: "user", text: "Tighten the abstract", at: 2 }));
  // title was renamed before first user msg; rename changes it away from default so should stay
  expect(s.sessions[0]!.title).toBe("My custom title");
});

it("appendMessage caps message count", () => {
  let s = createSession({ sessions: [], activeId: "" }, 1);
  const id = s.activeId;
  for (let i = 0; i < MAX_MESSAGES + 5; i++) {
    s = appendMessage(s, id, makeMessage({ role: "user", text: `m${i}`, at: i }));
  }
  expect(s.sessions[0]!.messages.length).toBe(MAX_MESSAGES);
});

it("appendMessage bumps updatedAt", () => {
  let s = createSession({ sessions: [], activeId: "" }, 1);
  const id = s.activeId;
  const before = s.sessions[0]!.updatedAt;
  s = appendMessage(s, id, makeMessage({ role: "user", text: "hi", at: 999 }));
  expect(s.sessions[0]!.updatedAt).toBe(999);
  expect(s.sessions[0]!.updatedAt).toBeGreaterThanOrEqual(before);
});

it("appendMessage re-sorts sessions most-recent-first", () => {
  // Create two sessions; append to the second one → it should move to front
  let s = createSession({ sessions: [], activeId: "" }, 1);
  const id1 = s.activeId;
  s = createSession(s, 2);
  // first session's updatedAt is 1, second is 2; second already at front
  // Now append to id1 with a later timestamp → id1 should move to front
  s = appendMessage(s, id1, makeMessage({ role: "user", text: "ping", at: 100 }));
  expect(s.sessions[0]!.id).toBe(id1);
});

// ---------------------------------------------------------------------------
// createSession
// ---------------------------------------------------------------------------

describe("createSession", () => {
  it("prepends a fresh session and makes it active", () => {
    let s = createSession({ sessions: [], activeId: "" }, 1);
    const id1 = s.activeId;
    s = createSession(s, 2);
    expect(s.sessions[0]!.id).toBe(s.activeId);
    expect(s.sessions[0]!.id).not.toBe(id1);
  });

  it("caps to MAX_SESSIONS", () => {
    let s: SessionsState = { sessions: [], activeId: "" };
    for (let i = 0; i < MAX_SESSIONS + 5; i++) {
      s = createSession(s, i);
    }
    expect(s.sessions.length).toBe(MAX_SESSIONS);
  });
});

// ---------------------------------------------------------------------------
// deleteSession — from the brief verbatim
// ---------------------------------------------------------------------------

it("deleteSession seeds a fresh one when the last is removed", () => {
  let s = createSession({ sessions: [], activeId: "" }, 1);
  s = deleteSession(s, s.activeId, 2);
  expect(s.sessions.length).toBe(1);
  expect(s.activeId).toBe(s.sessions[0]!.id);
});

it("deleteSession removes the session and keeps a valid activeId", () => {
  let s = createSession({ sessions: [], activeId: "" }, 1);
  s = createSession(s, 2);
  const id2 = s.activeId; // active is newest
  s = deleteSession(s, id2, 3);
  expect(s.sessions.find((x) => x.id === id2)).toBeUndefined();
  expect(s.sessions.map((x) => x.id)).toContain(s.activeId);
});

it("deleteSession on a non-active session leaves activeId unchanged if still valid", () => {
  let s = createSession({ sessions: [], activeId: "" }, 1);
  const id1 = s.activeId;
  s = createSession(s, 2);
  const id2 = s.activeId; // active is newest (id2)
  s = deleteSession(s, id1, 3);
  expect(s.activeId).toBe(id2);
});

// ---------------------------------------------------------------------------
// renameSession
// ---------------------------------------------------------------------------

it("renameSession updates only the target session title", () => {
  let s = createSession({ sessions: [], activeId: "" }, 1);
  const id = s.activeId;
  s = createSession(s, 2);
  s = renameSession(s, id, "A custom name");
  const target = s.sessions.find((x) => x.id === id)!;
  expect(target.title).toBe("A custom name");
  // other session unaffected
  const other = s.sessions.find((x) => x.id !== id)!;
  expect(other.title).toBe("New chat");
});

// ---------------------------------------------------------------------------
// selectSession
// ---------------------------------------------------------------------------

it("selectSession makes the given id the activeId", () => {
  let s = createSession({ sessions: [], activeId: "" }, 1);
  const id1 = s.activeId;
  s = createSession(s, 2);
  s = selectSession(s, id1);
  expect(s.activeId).toBe(id1);
});

// ---------------------------------------------------------------------------
// setSessionModel
// ---------------------------------------------------------------------------

it("setSessionModel stores the model on the session", () => {
  let s = createSession({ sessions: [], activeId: "" }, 1);
  const id = s.activeId;
  s = setSessionModel(s, id, "claude-opus-4-5");
  expect(s.sessions.find((x) => x.id === id)!.modelId).toBe("claude-opus-4-5");
});

// ---------------------------------------------------------------------------
// saveSessions / loadSessions round-trip — from the brief verbatim
// ---------------------------------------------------------------------------

it("round-trips through storage", () => {
  const store = mem();
  let s = createSession({ sessions: [], activeId: "" }, 1);
  s = appendMessage(s, s.activeId, makeMessage({ role: "user", text: "hi", at: 2 }));
  saveSessions(store, "proj1", s);
  const back = loadSessions(store, "proj1");
  expect(back.sessions[0]!.messages[0]!.text).toBe("hi");
});

// ---------------------------------------------------------------------------
// Fail-safe paths — from the brief verbatim
// ---------------------------------------------------------------------------

it("fails safe to one empty session on corrupt storage", () => {
  const s = loadSessions(mem({ [sessionsKey("p")]: "{not json" }), "p");
  expect(s.sessions.length).toBe(1);
  expect(s.sessions[0]!.messages).toEqual([]);
});

it("fails safe to one empty session on throwing storage", () => {
  const throwing: SessionStorage = {
    getItem: () => { throw new Error("blocked"); },
    setItem: () => {},
    removeItem: () => {},
  };
  const s = loadSessions(throwing, "p");
  expect(s.sessions.length).toBe(1);
  expect(s.activeId).toBe(s.sessions[0]!.id);
});

it("fails safe on null storage (globalThis.localStorage absent)", () => {
  const s = loadSessions(null, "p");
  expect(s.sessions.length).toBe(1);
  expect(s.activeId).toBe(s.sessions[0]!.id);
});

it("loadSessions always returns activeId that exists in sessions", () => {
  // Tamper with storage to have an activeId that doesn't match
  const store = mem();
  const s = createSession({ sessions: [], activeId: "" }, 1);
  saveSessions(store, "p", s);
  // Manually corrupt: write a state with a bad activeId
  const raw = JSON.parse(store.getItem(sessionsKey("p"))!) as Record<string, unknown>;
  raw["activeId"] = "nonexistent";
  store.setItem(sessionsKey("p"), JSON.stringify(raw));
  const back = loadSessions(store, "p");
  expect(back.sessions.map((x) => x.id)).toContain(back.activeId);
});

// ---------------------------------------------------------------------------
// Migration — from the brief verbatim
// ---------------------------------------------------------------------------

it("migrates a legacy thread into one session", () => {
  const store = mem();
  saveThread(store, "p", [
    { id: "t1", request: "Add intro", status: "finished", outcome: "applied", summary: "Proposed 1 edit(s)", at: 1 },
  ]);
  const s = loadSessions(store, "p");
  expect(s.sessions[0]!.messages[0]).toMatchObject({ role: "user", text: "Add intro" });
  expect(s.sessions[0]!.messages[1]).toMatchObject({ role: "assistant", status: "finished" });
});

it("migration: multiple legacy thread entries become interleaved messages", () => {
  const store = mem();
  saveThread(store, "p", [
    { id: "t1", request: "First ask", status: "finished", summary: "Done 1", at: 10 },
    { id: "t2", request: "Second ask", status: "stopped", summary: "Stopped", at: 20 },
  ]);
  const s = loadSessions(store, "p");
  const msgs = s.sessions[0]!.messages;
  expect(msgs).toHaveLength(4);
  expect(msgs[0]).toMatchObject({ role: "user", text: "First ask" });
  expect(msgs[1]).toMatchObject({ role: "assistant", status: "finished" });
  expect(msgs[2]).toMatchObject({ role: "user", text: "Second ask" });
  expect(msgs[3]).toMatchObject({ role: "assistant", status: "stopped" });
});

it("migration: empty legacy thread does not block normal empty-fallback", () => {
  const store = mem();
  // no thread, no sessions
  const s = loadSessions(store, "p");
  expect(s.sessions.length).toBe(1);
  expect(s.sessions[0]!.messages).toEqual([]);
});

it("migration: the legacy text goes once its sessions are stored, not before", () => {
  const store = mem();
  saveThread(store, "p", [
    { id: "t1", request: "Old secret", status: "finished", summary: "Done", at: 10 },
  ]);
  const migrated = loadSessions(store, "p");
  const full: SessionStorage = { ...store, setItem: () => { throw new Error("quota"); } };
  expect(saveSessions(full, "p", migrated)).toBe(false);
  expect(store.getItem(threadKey("p"))).toContain("Old secret");

  // Nothing is stored for a private chat, so a kept thread would be imported again.
  const hidden = { ...migrated, sessions: migrated.sessions.map((s) => ({ ...s, ephemeral: true })) };
  expect(saveSessions(store, "p", hidden)).toBe(true);
  expect(store.getItem(threadKey("p"))).toBeNull();
  expect(loadSessions(store, "p").sessions[0]!.messages).toEqual([]);
});

// ---------------------------------------------------------------------------
// Shortened text, full lists and cleared text
// ---------------------------------------------------------------------------

it("marks a shortened message within the limit and never splits an emoji", () => {
  const stored = makeMessage({ role: "assistant", text: "x".repeat(5000), at: 1 }).text;
  expect(stored).toHaveLength(MAX_TEXT_LEN);
  expect(stored).toMatch(/x… \(shortened to save space\)$/);
  // Storing it again must not shorten it twice.
  expect(makeMessage({ role: "assistant", text: stored, at: 1 }).text).toBe(stored);
  for (let lead = 0; lead < 2; lead += 1) {
    const text = "x".repeat(lead) + "😀".repeat(3000);
    expect(makeMessage({ role: "user", text, at: 1 }).text).not.toMatch(/\p{Surrogate}/u);
    expect(deriveTitle(text)).not.toMatch(/\p{Surrogate}/u);
  }
});

const chat = (title: string, at: number, prompts = [title]): AgentSession => ({
  ...makeSession(at),
  title,
  messages: prompts.map((text, i) => makeMessage({ role: "user", text, at: at + i })),
});
const empty = (at: number) => ({ ...makeSession(at) });
const stateOf = (...sessions: AgentSession[]): SessionsState => ({ sessions, activeId: sessions[0]!.id });
const titles = (state: SessionsState) => state.sessions.map((s) => s.title);

describe("a new chat", () => {
  it("uses the active empty chat, else another untouched one", () => {
    const [used, spare] = [chat("Used", 2), empty(1)];
    expect(emptySession(stateOf(spare, used))).toBe(spare);
    expect(emptySession(stateOf(used, spare))).toBe(spare);
    expect(emptySession(stateOf(used, spare), new Set([spare.id]))).toBeUndefined();
    expect(emptySession(stateOf(used, { ...spare, ephemeral: true }))).toBeUndefined();
    expect(emptySession(stateOf(used, { ...spare, title: "Chapter 2" }))).toBeUndefined();
  });

  it("takes the place of an empty chat before the oldest conversation", () => {
    const used = Array.from({ length: MAX_SESSIONS - 1 }, (_, i) => chat(`Chat ${i}`, 100 - i));
    const spare = empty(200);
    expect(sessionToReplace(used)).toBeUndefined();
    const next = createSession(stateOf(used[0]!, spare, ...used.slice(1)), 300);
    expect(next.sessions).toHaveLength(MAX_SESSIONS);
    expect(next.sessions).not.toContain(spare);
    expect(sessionToReplace(next.sessions, new Set([next.activeId]))).toBe(used.at(-1));
  });
});

it("restores a deleted chat in its place, active only when it was", () => {
  const [newest, middle, oldest] = [chat("New", 30), chat("Middle", 20), chat("Old", 10)];
  const left = deleteSession(stateOf(newest, middle, oldest), middle.id, 40);
  expect(titles(restoreSession(left, middle, false))).toEqual(["New", "Middle", "Old"]);
  expect(restoreSession(left, middle, false).activeId).toBe(newest.id);
  expect(restoreSession(left, middle, true).activeId).toBe(middle.id);
});

describe("purgeConversationText", () => {
  it("drops the chats it empties, except the active one and those in use", () => {
    const [active, drafting, old] = [chat("Active", 3), chat("Drafting", 2), chat("Old", 1)];
    const next = purgeConversationText(stateOf(active, drafting, old), Infinity, new Set([drafting.id]));
    expect(next.sessions.map((s) => [s.id, s.title, s.messages.length])).toEqual([
      [active.id, "New chat", 0],
      [drafting.id, "New chat", 0],
    ]);
  });

  it("takes an expired prompt out of the title, but keeps a chosen name", () => {
    const derived = chat("Old secret", 1, ["Old secret", "New prompt"]);
    const named = { ...chat("Old secret", 1, ["Old secret", "New prompt"]), title: "Chapter 2" };
    const next = purgeConversationText(stateOf(derived, named), 2);
    expect(titles(next)).toEqual(["New prompt", "Chapter 2"]);
    expect(JSON.stringify(next)).not.toContain("Old secret");
  });
});

describe("two tabs of one project", () => {
  const say = (state: SessionsState, id: string, text: string, at: number) =>
    appendMessage(state, id, makeMessage({ role: "user", text, at }));
  const base = () => {
    const store = mem();
    const first = makeSession(1);
    const state = say({ sessions: [first], activeId: first.id }, first.id, "shared", 2);
    saveSessions(store, "p", state);
    return { store, state, id: first.id };
  };

  it("keeps the chats and messages that each tab adds", () => {
    const { store, state, id } = base();
    const one = createSession(withStoredSessions(store, "p", state), 10);
    saveSessions(store, "p", one);
    const two = say(createSession(withStoredSessions(store, "p", state), 11), id, "from two", 12);
    saveSessions(store, "p", two);
    const saved = loadSessions(store, "p");
    expect(saved.sessions.map((s) => s.id).sort()).toEqual([id, one.activeId, two.activeId].sort());
    expect(saved.sessions.find((s) => s.id === id)!.messages.map((m) => m.text)).toEqual(["shared", "from two"]);
    // The first tab stays on its own chat.
    expect(withStoredSessions(store, "p", one).activeId).toBe(one.activeId);
  });

  it("does not bring back text that the other tab deleted", () => {
    const { store, state, id } = base();
    const mine = createSession(state, 10);
    saveSessions(store, "p", deleteSession(mine, id, 11));
    expect(withStoredSessions(store, "p", mine).sessions.map((s) => s.id)).toEqual([mine.activeId]);
    // A chat in use here stays, emptied.
    for (const [tab, inUse] of [[state, new Set<string>()], [mine, new Set([id])]] as const) {
      const chat = withStoredSessions(store, "p", tab, inUse).sessions.find((s) => s.id === id)!;
      expect(chat).toMatchObject({ messages: [], title: "New chat" });
    }
  });

  it("keeps private chats in the tab that holds them", () => {
    const { store, state, id } = base();
    const mine = { ...state, sessions: state.sessions.map((s) => ({ ...s, ephemeral: true })) };
    const merged = withStoredSessions(store, "p", mine);
    expect(merged.sessions).toHaveLength(1);
    expect(merged.sessions[0]).toMatchObject({ id, ephemeral: true, messages: [{ text: "shared" }] });
  });

  it("goes by its own copy when the store cannot be read", () => {
    const { state } = base();
    expect(withStoredSessions(mem({ [sessionsKey("p")]: "{bad" }), "p", state)).toBe(state);
    expect(withStoredSessions(null, "p", state)).toBe(state);
  });
});

describe("a full browser store", () => {
  const limited = (limit: number): SessionStorage => {
    const store = mem();
    return { ...store, setItem: (k, v) => {
      if (v.length > limit) throw new Error("QuotaExceededError");
      store.setItem(k, v);
    } };
  };
  const chats = (n: number): SessionsState => {
    let state: SessionsState = { sessions: [], activeId: "" };
    for (let i = 1; i <= n; i++) {
      state = createSession(state, i * 10);
      state = appendMessage(state, state.activeId, makeMessage({ role: "user", text: `${i} ${"x".repeat(1000)}`, at: i * 10 }));
    }
    return state;
  };

  it("removes the oldest chats until the newest message is saved", () => {
    const store = limited(3000);
    const state = chats(5);
    const oldest = state.sessions.at(-1)!.id;
    const result = saveSessionsWithinQuota(store, "p", state, new Set([oldest]));
    expect(result.saved).toBe(true);
    // Room for two: the active chat and the one in use.
    expect(result.state.sessions.map((s) => s.id)).toEqual([state.activeId, oldest]);
    expect(loadSessions(store, "p").sessions).toEqual(result.state.sessions);
  });

  it("removes nothing when that would not help", () => {
    const state = chats(3);
    expect(saveSessionsWithinQuota(limited(500), "p", state)).toEqual({ state, saved: false });
  });
});
