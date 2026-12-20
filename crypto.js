/* Zero-server AES-GCM-256 local vault using Web Crypto API (PBKDF2-SHA256 key derivation).
   No plaintext vehicle, location, route, fuel, or expense data is ever stored or transmitted. */
const LocalVault = (() => {
  const STORAGE_KEY = 'drive_vault_v1';
  const ITERATIONS = 310000;
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function bufToB64(buf) {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function b64ToBuf(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function deriveKey(password, salt, iterations = ITERATIONS) {
    const baseKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(password),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  function hasVault() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return Boolean(parsed && parsed.v === 1 && parsed.salt && parsed.iv && parsed.data);
    } catch {
      return false;
    }
  }

  function getRawEnvelope() {
    return localStorage.getItem(STORAGE_KEY);
  }

  async function save(key, salt, payload, iterations = ITERATIONS) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = enc.encode(JSON.stringify(payload));
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
    const envelope = {
      v: 1,
      iter: iterations,
      salt: bufToB64(salt),
      iv: bufToB64(iv),
      data: bufToB64(cipher),
      updatedAt: new Date().toISOString()
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(envelope));
    return envelope;
  }

  async function create(password, initialPayload) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey(password, salt, ITERATIONS);
    await save(key, salt, initialPayload, ITERATIONS);
    return { key, salt, iterations: ITERATIONS };
  }

  async function unlock(password, rawEnvelopeStr) {
    const raw = rawEnvelopeStr || localStorage.getItem(STORAGE_KEY);
    if (!raw) throw new Error('Nema spremljenog trezora na ovom uređaju.');
    const env = JSON.parse(raw);
    if (!env || env.v !== 1 || !env.salt || !env.iv || !env.data) {
      throw new Error('Oštećen format enkriptiranih podataka.');
    }
    const salt = b64ToBuf(env.salt);
    const iv = b64ToBuf(env.iv);
    const data = b64ToBuf(env.data);
    const iterations = Number(env.iter) || ITERATIONS;
    const key = await deriveKey(password, salt, iterations);
    try {
      const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
      return { key, salt, iterations, payload: JSON.parse(dec.decode(plainBuf)) };
    } catch {
      throw new Error('Pogrešna šifra.');
    }
  }

  async function changePassword(newPassword, currentPayload) {
    return create(newPassword, currentPayload);
  }

  function wipe() {
    localStorage.removeItem(STORAGE_KEY);
  }

  function isSecureContextOk() {
    return Boolean(window.crypto && window.crypto.subtle);
  }

  return {
    STORAGE_KEY,
    hasVault,
    getRawEnvelope,
    create,
    unlock,
    save,
    changePassword,
    wipe,
    isSecureContextOk
  };
})();
