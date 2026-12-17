import React, { createContext, useContext, useState, useEffect } from 'react';
import CryptoJS from 'crypto-js';

const VaultContext = createContext();
export const useVault = () => useContext(VaultContext);

export const VaultProvider = ({ children }) => {
  const [hasBiometrics, setHasBiometrics] = useState(false);

  const getPrfSalt = () => {
    const salt = new Uint8Array(32);
    salt.set(new TextEncoder().encode("seagull_vault_static_salt_000000"));
    return salt;
  };

  useEffect(() => {
    const checkPrfSupport = async () => {
      if (!window.PublicKeyCredential) return false;
      try {
        const available = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
        setHasBiometrics(available);
      } catch (e) {
        setHasBiometrics(false);
      }
    };
    checkPrfSupport();
  }, []);

  // 🦅 Universal Decryption Engine
  const unlockWithBiometrics = async () => {
    const credentialIdB64 = localStorage.getItem('webauthn_credential_id');
    const encryptedSeedBio = localStorage.getItem('encrypted_secret_bio');

    if (!credentialIdB64 || !encryptedSeedBio) {
      throw new Error("No hardware credential bound to this device.");
    }

    const rawId = Uint8Array.from(atob(credentialIdB64), c => c.charCodeAt(0));
    const challenge = window.crypto.getRandomValues(new Uint8Array(32));

    const options = {
      publicKey: {
        challenge,
        timeout: 60000,
        allowCredentials: [{ id: rawId, type: 'public-key', transports: ['internal'] }],
        userVerification: 'required',
        extensions: { prf: { eval: { first: getPrfSalt() } } }
      }
    };

    const assertion = await navigator.credentials.get(options);
    const extensionResults = assertion.getClientExtensionResults();

    if (!extensionResults.prf || !extensionResults.prf.results?.first) {
      throw new Error("Hardware PRF evaluation failed.");
    }

    const prfBytes = new Uint8Array(extensionResults.prf.results.first);
    const derivedPrfKey = Array.from(prfBytes).map(b => b.toString(16).padStart(2, '0')).join('');

    // Decrypt and return the plaintext phrase to the requesting component
    const bytes = CryptoJS.AES.decrypt(encryptedSeedBio, derivedPrfKey);
    const decryptedMnemonic = bytes.toString(CryptoJS.enc.Utf8);

    if (!decryptedMnemonic || decryptedMnemonic.split(/\s+/).length < 12) {
      throw new Error("Biometric decryption produced an invalid phrase.");
    }

    return decryptedMnemonic;
  };

  return (
    <VaultContext.Provider value={{ hasBiometrics, unlockWithBiometrics }}>
      {children}
    </VaultContext.Provider>
  );
};
