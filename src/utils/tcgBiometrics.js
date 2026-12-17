// Domain-separated 32-byte salt so TCG auth keys are cryptographically isolated from wallet seed keys
async function deriveTcgSalt(scope, subject) {
  const raw = new TextEncoder().encode(`seagull_tcg_${scope}_v1:${String(subject).trim()}`);
  const hash = await window.crypto.subtle.digest('SHA-256', raw);
  return new Uint8Array(hash);
}

export async function isBiometricsAvailable() {
  if (!window.PublicKeyCredential || !window.crypto?.subtle) return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

function getStoredCredId(scope, subject) {
  // Reuse the main SeagullWallet passkey if the user already has one on this device
  const vaultCred = localStorage.getItem('webauthn_credential_id');
  if (vaultCred) return vaultCred;
  return localStorage.getItem(`tcg_webauthn_${scope}_${subject}`) || null;
}

function saveGuestCredId(scope, subject, rawId) {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(rawId)));
  localStorage.setItem(`tcg_webauthn_${scope}_${subject}`, b64);
  return b64;
}

function extractPrfHex(cred) {
  const ext = cred.getClientExtensionResults?.();
  if (!ext?.prf?.results?.first) {
    throw new Error('This device/browser does not support biometric passkey PRF. Use a password/code instead.');
  }
  return Array.from(new Uint8Array(ext.prf.results.first))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Registers (if needed) or authenticates a passkey and returns a 64-char hex bioKey.
 * scope: 'seller' | 'buyer'
 * subject: XRPL address (for seller) or 6-digit memo (for buyer)
 */
export async function getTcgBiometricKey(scope, subject, { allowRegister = true } = {}) {
  const cleanSubject = String(subject || '').trim();
  if (!cleanSubject) throw new Error('Enter your XRPL address or Order Memo first.');

  const salt = await deriveTcgSalt(scope, cleanSubject);
  const existingCredB64 = getStoredCredId(scope, cleanSubject);

  // 1. Authenticate with existing passkey (logged-in vault passkey OR previously created guest passkey)
  if (existingCredB64) {
    const rawId = Uint8Array.from(atob(existingCredB64), c => c.charCodeAt(0));
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge: window.crypto.getRandomValues(new Uint8Array(32)),
        timeout: 60000,
        allowCredentials: [{ id: rawId, type: 'public-key', transports: ['internal'] }],
        userVerification: 'required',
        extensions: { prf: { eval: { first: salt } } }
      }
    });
    return extractPrfHex(assertion);
  }

  if (!allowRegister) {
    throw new Error('No passkey found on this device for this address/order. Use your password or code.');
  }

  // 2. Guest passkey creation (one-time per device)
  const credential = await navigator.credentials.create({
    publicKey: {
      challenge: window.crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'Seagull TCG Exchange', id: window.location.hostname },
      user: {
        id: new TextEncoder().encode(`tcg_${scope}_${cleanSubject}`.slice(0, 64)),
        name: `${scope}:${cleanSubject.slice(0, 12)}`,
        displayName: `Seagull TCG (${scope})`
      },
      pubKeyCredParams: [
        { alg: -7, type: 'public-key' },
        { alg: -257, type: 'public-key' }
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred'
      },
      extensions: { prf: { eval: { first: salt } } }
    }
  });

  const bioKey = extractPrfHex(credential);
  saveGuestCredId(scope, cleanSubject, credential.rawId);
  return bioKey;
}

export function hasLocalTcgPasskey(scope, subject) {
  return Boolean(getStoredCredId(scope, String(subject || '').trim()));
}
