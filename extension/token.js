// The optional GitHub token. By default it lives in session storage, which is
// memory-only and cleared when the browser quits. If the user asks to remember
// it, it is stored encrypted (AES-GCM) under a non-extractable key generated on
// this device and kept in IndexedDB. The key lives in the same browser profile,
// so this keeps the token out of plain view rather than protecting it from
// software that can read the profile.

import { deleteKey, readKey, writeKey } from './db.js';
import { local, session } from './storage.js';

const KEY_NAME = 'token';

export async function loadToken() {
    const { tokenCipher } = await local.get('tokenCipher');
    if (tokenCipher) {
        try {
            return { token: await decrypt(tokenCipher), remembered: true };
        } catch (e) {
            // The key is gone or doesn't match (e.g. site data was cleared): the token
            // can't be recovered. Other errors may be temporary, so keep it.
            if (e.name === 'NotFoundError' || e.name === 'OperationError') await forgetToken();
            return { token: '', remembered: false };
        }
    }
    const { token = '' } = await session.get('token');
    return { token, remembered: false };
}

export async function saveToken(token, remember) {
    await forgetToken();
    if (remember) await local.set({ tokenCipher: await encrypt(token) });
    else await session.set({ token });
}

export async function forgetToken() {
    await Promise.all([local.remove('tokenCipher'), session.remove('token'), deleteKey(KEY_NAME)]);
}

async function encrypt(text) {
    let key = await readKey(KEY_NAME);
    if (!key) {
        key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        await writeKey(KEY_NAME, key);
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text));
    return { iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}

async function decrypt({ iv, data }) {
    const key = await readKey(KEY_NAME);
    if (!key) throw new DOMException('The token key is missing.', 'NotFoundError');
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(iv) }, key, fromBase64(data));
    return new TextDecoder().decode(plain);
}

const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
