import crypto from 'node:crypto';

const prefix = 'ml-dsa-87:';
export const keyId = (key: string) => crypto.createHash('sha256').update(key, 'utf8').digest('hex');

export function validHistory(ids: unknown): ids is string[] {
  return Array.isArray(ids) && ids.length <= 128 && ids.every(id => typeof id === 'string' && /^[a-f0-9]{64}$/i.test(id));
}

export function isMlDsaKey(key: string) {
  if (!key.startsWith(prefix) || key.length !== prefix.length + 3456) return false;
  const encoded = key.slice(prefix.length);
  const raw = Buffer.from(encoded, 'base64');
  return raw.length === 2592 && raw.toString('base64') === encoded;
}

export function validPublicKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length > 4096) return false;
  if (key.startsWith(prefix)) return isMlDsaKey(key);
  if (!/^-----BEGIN PUBLIC KEY-----[\sa-zA-Z0-9+/=]+-----END PUBLIC KEY-----\s*$/.test(key)) return false;
  try {
    return crypto.createPublicKey(key).asymmetricKeyType === 'ec';
  } catch {
    return false;
  }
}

export async function verifyAuthSignature(key: string, message: Buffer, signature: unknown) {
  if (typeof signature !== 'string' || signature.length > 9254 || signature.length % 2 || !/^[a-f0-9]+$/i.test(signature)) return false;
  if (!validPublicKey(key)) return false;
  const bytes = Buffer.from(signature, 'hex');
  if (isMlDsaKey(key)) {
    const { ml_dsa87 } = await import('@noble/post-quantum/ml-dsa.js');
    return bytes.length === ml_dsa87.lengths.signature && ml_dsa87.verify(bytes, message, Buffer.from(key.slice(prefix.length), 'base64'));
  }
  return crypto.verify('SHA256', message, { key, format: 'pem', type: 'spki', dsaEncoding: 'ieee-p1363' }, bytes);
}
