import Auth from '/imports/ui/services/auth';

const encoder = new TextEncoder();

export const signBbbWebPath = async (path: string, extra?: string): Promise<string> => {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(String(Auth.sessionToken || '')),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const message = extra === undefined ? path : `${path}\n${extra}`;
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  const sig = Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return `u=${encodeURIComponent(String(Auth.userID || ''))}&sig=${sig}`;
};

export default signBbbWebPath;
