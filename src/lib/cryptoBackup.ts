const MAGIC = 'PAPERLEDGER_BACKUP_V1';
const PBKDF2_ITERATIONS = 310_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;

export interface PlainBackupEnvelope {
  format: typeof MAGIC;
  encrypted: false;
  exportedAt: string;
  data: unknown;
}

export interface EncryptedBackupEnvelope {
  format: typeof MAGIC;
  encrypted: true;
  exportedAt: string;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  cipher: 'AES-256-GCM';
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
}

export type BackupEnvelope = PlainBackupEnvelope | EncryptedBackupEnvelope;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function deriveKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  usage: KeyUsage[],
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt,
      iterations,
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usage,
  );
}

export async function createBackupEnvelope(
  data: unknown,
  passphrase?: string,
): Promise<BackupEnvelope> {
  const exportedAt = new Date().toISOString();
  if (!passphrase || passphrase.length === 0) {
    return {
      format: MAGIC,
      encrypted: false,
      exportedAt,
      data,
    };
  }

  const salt = new Uint8Array(new ArrayBuffer(SALT_BYTES));
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTES));
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);

  const key = await deriveKey(passphrase, salt, PBKDF2_ITERATIONS, ['encrypt']);
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  const ciphertext = new Uint8Array(
    await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext),
  );

  return {
    format: MAGIC,
    encrypted: true,
    exportedAt,
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    cipher: 'AES-256-GCM',
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(ciphertext),
  };
}

export async function openBackupEnvelope(
  rawJson: string,
  passphrase?: string,
): Promise<unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Backup file is not valid JSON.');
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    (parsed as { format?: unknown }).format !== MAGIC
  ) {
    throw new Error('File is not a PaperLedger backup.');
  }

  const env = parsed as BackupEnvelope;
  if (env.encrypted === false) {
    return env.data;
  }

  if (env.encrypted === true) {
    if (!passphrase || passphrase.length === 0) {
      throw new Error('PASSPHRASE_REQUIRED');
    }
    if (
      env.kdf !== 'PBKDF2-SHA256' ||
      env.cipher !== 'AES-256-GCM' ||
      typeof env.iterations !== 'number' ||
      env.iterations < 100_000 ||
      env.iterations > 2_000_000 ||
      typeof env.saltB64 !== 'string' ||
      typeof env.ivB64 !== 'string' ||
      typeof env.ciphertextB64 !== 'string'
    ) {
      throw new Error('Encrypted backup metadata is invalid.');
    }

    const salt = base64ToBytes(env.saltB64);
    const iv = base64ToBytes(env.ivB64);
    const ciphertext = base64ToBytes(env.ciphertextB64);
    const key = await deriveKey(passphrase, salt, env.iterations, ['decrypt']);

    try {
      const plaintext = await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv },
        key,
        ciphertext,
      );
      return JSON.parse(new TextDecoder().decode(plaintext));
    } catch {
      throw new Error('Incorrect passphrase or corrupted backup file.');
    }
  }

  throw new Error('Unrecognised backup format.');
}
