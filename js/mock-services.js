const AUTH_KEY = "farewise.mock-auth.v1";
const SEARCH_PREFIX = "farewise.saved-searches.v1.";

function browserStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export class MockAuthService {
  constructor(storage = browserStorage()) {
    this.storage = storage;
    this.currentUser = this.readUser();
  }

  readUser() {
    try {
      const raw = this.storage?.getItem(AUTH_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  async signInWithDemoAccount() {
    const user = { uid: "demo-user", displayName: "示範使用者", provider: "mock-google" };
    try {
      this.storage?.setItem(AUTH_KEY, JSON.stringify(user));
    } catch {
      // Keep the simulated session in memory when browser storage is unavailable.
    }
    this.currentUser = user;
    return user;
  }

  async signOut() {
    try {
      this.storage?.removeItem(AUTH_KEY);
    } catch {
      // The in-memory state still signs out.
    }
    this.currentUser = null;
  }
}

export class LocalSearchRepository {
  constructor(storage = browserStorage()) {
    this.storage = storage;
    this.memory = new Map();
  }

  key(uid) {
    return SEARCH_PREFIX + uid;
  }

  read(uid) {
    try {
      const raw = this.storage?.getItem(this.key(uid));
      if (raw) return JSON.parse(raw);
    } catch {
      // Fall back to the in-memory list if localStorage is blocked or malformed.
    }
    return this.memory.get(uid) ?? [];
  }

  write(uid, items) {
    this.memory.set(uid, items);
    try {
      this.storage?.setItem(this.key(uid), JSON.stringify(items));
    } catch {
      // In-memory persistence remains available for the current page session.
    }
  }

  async listSavedSearches(uid) {
    return this.read(uid).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async saveSearch(uid, payload) {
    const current = this.read(uid);
    const item = {
      id: globalThis.crypto?.randomUUID?.() ?? "search-" + Date.now() + "-" + Math.random().toString(16).slice(2),
      ...structuredClone(payload),
      createdAt: new Date().toISOString(),
    };
    this.write(uid, [item, ...current]);
    return item;
  }

  async deleteSavedSearch(uid, id) {
    const current = this.read(uid);
    this.write(uid, current.filter((item) => item.id !== id));
  }
}
