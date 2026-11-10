// Extension storage areas. Safari exposes promise-based APIs on `browser`;
// Chrome MV3 does on `chrome`. The fallbacks let the page run when opened
// outside an extension (e.g. during development).

const extensionApi = globalThis.browser ?? globalThis.chrome;

function localStorageArea() {
    return {
        async get(key) {
            const raw = localStorage.getItem(key);
            return raw === null ? {} : { [key]: JSON.parse(raw) };
        },
        async set(items) {
            for (const [k, v] of Object.entries(items)) localStorage.setItem(k, JSON.stringify(v));
        },
        async remove(key) { localStorage.removeItem(key); },
    };
}

// Used where storage.session is unavailable (Safari before 16.4): values last
// only as long as the page.
function memoryArea() {
    const values = new Map();
    return {
        async get(key) { return values.has(key) ? { [key]: values.get(key) } : {}; },
        async set(items) { for (const [k, v] of Object.entries(items)) values.set(k, v); },
        async remove(key) { values.delete(key); },
    };
}

export const local = extensionApi?.storage?.local ?? localStorageArea();
// In-memory only: cleared when the browser quits and never written to disk.
export const session = extensionApi?.storage?.session ?? memoryArea();
// False where the fallback is used, so session values only last as long as the page.
export const sessionOutlivesPage = Boolean(extensionApi?.storage?.session);
