// IndexedDB storage for data too large or too sensitive for storage.local:
// cached releases (storage.local is capped at 10 MB in Chrome and 5 MB in
// Safari) and the device key used to encrypt a remembered token.

const DB_NAME = 'release-finder';
const DB_VERSION = 1;
const MAX_CACHED_REPOS = 5;

let dbPromise = null;

function openDb() {
    dbPromise ??= new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            db.createObjectStore('cacheMeta', { keyPath: 'key' }); // small: { key, fetchedAt, authed, truncated }
            db.createObjectStore('cacheData');                     // large: releases, keyed like cacheMeta
            db.createObjectStore('keys');                          // CryptoKey objects
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    return dbPromise;
}

function done(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function transaction(stores, mode, work) {
    const db = await openDb();
    const tx = db.transaction(stores, mode);
    const complete = new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
    complete.catch(() => {}); // surfaced below; avoids an unhandled rejection if work() throws first
    const result = await work(...stores.map((name) => tx.objectStore(name)));
    await complete;
    return result;
}

// ---------- release cache ----------

export async function readCache(key) {
    return transaction(['cacheMeta', 'cacheData'], 'readonly', async (meta, data) => {
        const [entry, releases] = await Promise.all([done(meta.get(key)), done(data.get(key))]);
        return entry && releases ? { ...entry, releases } : null;
    });
}

// Stores one repo and evicts all but the most recently fetched repos.
export async function writeCache(entry, releases) {
    await transaction(['cacheMeta', 'cacheData'], 'readwrite', async (meta, data) => {
        meta.put(entry);
        data.put(releases, entry.key);
        const all = await done(meta.getAll());
        all.sort((a, b) => b.fetchedAt - a.fetchedAt);
        for (const old of all.slice(MAX_CACHED_REPOS)) {
            meta.delete(old.key);
            data.delete(old.key);
        }
    });
}

// Deletes cached repos matching the predicate (all of them by default).
export async function clearCache(predicate = () => true) {
    await transaction(['cacheMeta', 'cacheData'], 'readwrite', async (meta, data) => {
        for (const entry of await done(meta.getAll())) {
            if (!predicate(entry)) continue;
            meta.delete(entry.key);
            data.delete(entry.key);
        }
    });
}

// ---------- keys ----------

export async function readKey(name) {
    return transaction(['keys'], 'readonly', (keys) => done(keys.get(name)));
}

export async function writeKey(name, key) {
    await transaction(['keys'], 'readwrite', (keys) => done(keys.put(key, name)));
}

export async function deleteKey(name) {
    await transaction(['keys'], 'readwrite', (keys) => done(keys.delete(name)));
}
