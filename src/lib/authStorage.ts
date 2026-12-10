/**
 * Contractor sign-in for the installed app.
 * Remember me keeps the Supabase session in localStorage and IndexedDB.
 * iOS home-screen apps sometimes drop localStorage; the IndexedDB copy is what
 * brings the session back so they do not need a new email code.
 */

const FLAG = 'rivet.remember';
const EMAIL = 'rivet.remember.email';
const DB_NAME = 'rivet-auth';
const STORE = 'kv';

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function tabStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

function readFlag(): string | null {
  try {
    return browserStorage()?.getItem(FLAG) ?? null;
  } catch {
    return null;
  }
}

export function rememberMeEnabled(): boolean {
  return readFlag() !== '0';
}

export function rememberedEmail(): string {
  if (!rememberMeEnabled()) return '';
  try {
    return browserStorage()?.getItem(EMAIL) || '';
  } catch {
    return '';
  }
}

export function setRememberedEmail(email: string | null) {
  const store = browserStorage();
  if (!store) return;
  try {
    if (!email) store.removeItem(EMAIL);
    else store.setItem(EMAIL, email.trim().toLowerCase());
  } catch {
    /* private mode */
  }
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
}

function idbGet(key: string): Promise<string | null> {
  return openDb().then((database) => {
    if (!database) return null;
    return new Promise<string | null>((resolve) => {
      const tx = database.transaction(STORE, 'readonly');
      const request = tx.objectStore(STORE).get(key);
      request.onsuccess = () => resolve(typeof request.result === 'string' ? request.result : null);
      request.onerror = () => resolve(null);
    });
  });
}

function idbSet(key: string, value: string): Promise<void> {
  return openDb().then((database) => {
    if (!database) return;
    return new Promise<void>((resolve) => {
      const tx = database.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  });
}

function idbDelete(key: string): Promise<void> {
  return openDb().then((database) => {
    if (!database) return;
    return new Promise<void>((resolve) => {
      const tx = database.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  });
}

async function idbKeys(): Promise<string[]> {
  const database = await openDb();
  if (!database) return [];
  return new Promise((resolve) => {
    const tx = database.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).getAllKeys();
    request.onsuccess = () => resolve((request.result || []).map((key) => String(key)));
    request.onerror = () => resolve([]);
  });
}

async function remembered(): Promise<boolean> {
  const local = readFlag();
  if (local === '0' || local === '1') return local === '1';
  const saved = await idbGet(FLAG);
  if (saved === '0') return false;
  if (saved === '1') {
    try { browserStorage()?.setItem(FLAG, '1'); } catch { /* ignore */ }
    return true;
  }
  return true;
}

export function setRememberMe(on: boolean) {
  const value = on ? '1' : '0';
  try { browserStorage()?.setItem(FLAG, value); } catch { /* ignore */ }
  void idbSet(FLAG, value);
  if (!on) {
    setRememberedEmail(null);
    void forgetDurableSession();
  }
}

async function forgetDurableSession() {
  const keys = await idbKeys();
  for (const key of keys) {
    if (key === FLAG) continue;
    await idbDelete(key);
    try { browserStorage()?.removeItem(key); } catch { /* ignore */ }
  }
}

function writeChosen(key: string, value: string, persist: boolean) {
  const keep = persist ? browserStorage() : tabStorage();
  const drop = persist ? tabStorage() : browserStorage();
  try { keep?.setItem(key, value); } catch { /* ignore */ }
  try { drop?.removeItem(key); } catch { /* ignore */ }
}

export const authStorage = {
  async getItem(key: string): Promise<string | null> {
    if (key === FLAG) return readFlag();
    const persist = await remembered();
    const store = persist ? browserStorage() : tabStorage();
    try {
      const local = store?.getItem(key);
      if (local != null) return local;
    } catch { /* ignore */ }
    if (!persist) return null;
    const saved = await idbGet(key);
    if (saved != null) {
      try { browserStorage()?.setItem(key, saved); } catch { /* ignore */ }
    }
    return saved;
  },

  async setItem(key: string, value: string): Promise<void> {
    if (key === FLAG) {
      setRememberMe(value !== '0');
      return;
    }
    const persist = await remembered();
    writeChosen(key, value, persist);
    if (persist) await idbSet(key, value);
    else await idbDelete(key);
  },

  async removeItem(key: string): Promise<void> {
    try { browserStorage()?.removeItem(key); } catch { /* ignore */ }
    try { tabStorage()?.removeItem(key); } catch { /* ignore */ }
    await idbDelete(key);
  },
};
