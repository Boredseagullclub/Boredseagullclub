import React, { useState } from 'react';
import { BrowserRouter as Router, Routes, Route, Link } from 'react-router-dom';
import { useBridge } from './hooks/useBridge';
import Dashboard from './views/Dashboard.jsx';
import SeagullExplorer from './components/SeagullExplorer';
import SlotMachine from './components/SlotMachine';
import AgentGateway from './components/AgentGateway';
import BridgeWidget from './components/BridgeWidget';
import Swap from './components/Swap';
import ChartsAndSwap from './components/ChartsAndSwap';
import { X, ExternalLink, AlertTriangle, ShieldCheck } from 'lucide-react';
import * as xrpl from 'xrpl';
import * as StellarSdk from '@stellar/stellar-sdk';
import * as bip39 from 'bip39';
import { derivePath } from 'ed25519-hd-key';
import NFTUtility from './components/NFTUtility';
import CryptoJS from 'crypto-js';
import { ethers } from 'ethers';
import NFTMarketplace from './components/NFTMarketplace';
import MintPage from './MintPage.jsx';
import MintPage2 from './MintPage2.jsx';
import TcgMarketplace from './components/TcgMarketplace';
import TcgCardPage from './components/TcgCardPage';
import TcgAdminDashboard from './components/TcgAdminDashboard';



const XRPL_NODES = [
  'wss://xrplcluster.com',
  'wss://s1.ripple.com',
  'wss://s2.ripple.com'
];

async function connectWithNodeFallback() {
  for (const nodeUrl of XRPL_NODES) {
    try {
      const client = new xrpl.Client(nodeUrl);
      await client.connect();
      return client;
    } catch (err) {
      console.warn(`⚠️ Node connection failed for ${nodeUrl}, trying next fallback...`);
    }
  }
  throw new Error("All production XRPL nodes failed to connect.");
}

function App() {
  const [id, setId] = useState(() => localStorage.getItem('sovereign_local') || null);

  const [isLockedOut, setIsLockedOut] = useState(() => {
    const localId = localStorage.getItem('sovereign_local');
    const hasVault = localStorage.getItem('encrypted_secret_pwd') || localStorage.getItem('encrypted_secret_bio');
    const activeSession = sessionStorage.getItem('encrypted_secret');

   if (localId && hasVault && !activeSession) {
      return true;
    }
    return false;
  });

  const [showImport, setShowImport] = useState(false);
  const [showReveal, setShowReveal] = useState(false);
  const [revealSeed, setRevealSeed] = useState(false);
  const [secretInput, setSecretInput] = useState("");
  const [vaultPassword, setVaultPassword] = useState("");
  const [oldPasswordInput, setOldPasswordInput] = useState("");
  const [newPasswordInput, setNewPasswordInput] = useState("");
  const [showPasswordReset, setShowPasswordReset] = useState(false);
  const [generatedMnemonic, setGeneratedMnemonic] = useState("");
  const [hasBiometrics, setHasBiometrics] = useState(false);
  const [isAuthenticatingBio, setIsAuthenticatingBio] = useState(false);

  const [sessionTimeout, setSessionTimeout] = useState(localStorage.getItem('vault_timeout_pref') || '15');


  // 🦅 STATE-DRIVEN INLINE BANNER NOTIFICATION SYSTEM (Replaces Native Browser Alerts)
  const [banner, setBanner] = useState({ message: '', type: '' });

  const triggerBanner = (message, type = 'error') => {
    setBanner({ message, type });
    setTimeout(() => {
      setBanner({ message: '', type: '' });
    }, 5000);
  };

  // 🎰 GLOBAL NAVIGATION STATE CONTROLLERS
  const [isGameOpen, setIsGameOpen] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const { user, loading } = useBridge(id);

  const getPrfSalt = () => {
    const salt = new Uint8Array(32);
    salt.set(new TextEncoder().encode("seagull_vault_static_salt_000000"));
    return salt;
  };



  const handleCreateWallet = async () => {
    try {
      const mnemonic = bip39.generateMnemonic(256);
      if (mnemonic) {
        setGeneratedMnemonic(mnemonic);
        setShowReveal(true);
      }
    } catch (err) {
      console.error("Client-side generation error:", err);
      triggerBanner("🦅 Generation failed. Secure hardware entropy error.");
    }
  };

  async function checkPrfSupport() {
    if (!window.PublicKeyCredential) return false;
    try {
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    } catch (e) {
      return false;
    }
  }

  async function registerBiometricVault(username = "SovereignUser") {
    const challenge = window.crypto.getRandomValues(new Uint8Array(32));
    const userId = new TextEncoder().encode(username);

    const options = {
      publicKey: {
        challenge,
        rp: { name: "SeagullWallet Vault", id: window.location.hostname },
        user: {
          id: userId,
          name: username,
          displayName: "Sovereign User"
        },
        pubKeyCredParams: [
          { alg: -7, type: "public-key" },
          { alg: -257, type: "public-key" }
        ],
        authenticatorSelection: {
          authenticatorAttachment: "platform",
          userVerification: "required",
          residentKey: "required"
        },
        extensions: {
          prf: {
            eval: {
              first: getPrfSalt()
            }
          }
        }
      }
    };

    const credential = await navigator.credentials.create(options);
    const extensionResults = credential.getClientExtensionResults();

    if (!extensionResults.prf || !extensionResults.prf.enabled || !extensionResults.prf.results?.first) {
      throw new Error("Hardware authenticator does not support PRF extension.");
    }

    localStorage.setItem('webauthn_credential_id', btoa(String.fromCharCode(...new Uint8Array(credential.rawId))));

    const prfBytes = new Uint8Array(extensionResults.prf.results.first);
    return Array.from(prfBytes).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function authenticateBiometricVault() {
    const credentialIdB64 = localStorage.getItem('webauthn_credential_id');
    if (!credentialIdB64) {
      throw new Error("No hardware credential bound to this device.");
    }

    const rawId = Uint8Array.from(atob(credentialIdB64), c => c.charCodeAt(0));
    const challenge = window.crypto.getRandomValues(new Uint8Array(32));

    const options = {
      publicKey: {
        challenge,
        timeout: 60000,
        allowCredentials: [{
          id: rawId,
          type: 'public-key',
          transports: ['internal']
        }],
        userVerification: 'required',
        extensions: {
          prf: {
            eval: {
              first: getPrfSalt()
            }
          }
        }
      }
    };

    const assertion = await navigator.credentials.get(options);
    const extensionResults = assertion.getClientExtensionResults();

    if (!extensionResults.prf || !extensionResults.prf.results?.first) {
      throw new Error("Hardware authenticator failed to evaluate PRF extension.");
    }

    const prfBytes = new Uint8Array(extensionResults.prf.results.first);
    return Array.from(prfBytes).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  React.useEffect(() => {
    const handleBeforeUnload = () => {
      sessionStorage.removeItem('encrypted_secret');
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  React.useEffect(() => {
    checkPrfSupport().then(setHasBiometrics);
  }, []);

  const handleImport = async () => {
    if (!secretInput) {
      triggerBanner("🦅 Enter a recovery seed phrase.");
      return;
    }
    if (!vaultPassword) {
      triggerBanner("🦅 Create or enter a Vault Password.");
      return;
    }

    const cleanSecret = secretInput.trim();
    const wordCount = cleanSecret.split(/\s+/).length;
    if (wordCount !== 12 && wordCount !== 24 && cleanSecret.length < 30) {
      triggerBanner("🦅 Invalid Format. Please enter a valid 12 or 24-word sequence.");
      return;
    }

    try {
      const encryptedSeed = CryptoJS.AES.encrypt(cleanSecret, vaultPassword).toString();
      sessionStorage.setItem('encrypted_secret', encryptedSeed);
      localStorage.setItem('encrypted_secret_pwd', encryptedSeed);
      localStorage.removeItem('secret');

      if (hasBiometrics) {
        try {
          const derivedBioKey = await registerBiometricVault();
          const bioEncryptedSeed = CryptoJS.AES.encrypt(cleanSecret, derivedBioKey).toString();
          localStorage.setItem('encrypted_secret_bio', bioEncryptedSeed);
        } catch (bioErr) {
          console.warn("User declined or hardware skipped biometric setup:", bioErr);
        }
      }

      const xrplWallet = xrpl.Wallet.fromMnemonic(cleanSecret);
      localStorage.setItem('cached_xrpl_address', xrplWallet.address);
      const seed = await bip39.mnemonicToSeed(cleanSecret);
      const derived = derivePath("m/44'/148'/0'", seed.toString('hex'));
      const keypair = StellarSdk.Keypair.fromRawEd25519Seed(derived.key);
      localStorage.setItem('cached_stellar_address', keypair.publicKey());

      const response = await fetch('/api/auth/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: cleanSecret })
      });
      const data = await response.json();
      const rawAddress = data.publicAddress || data.address || data.account || 'Unknown Vault';

      localStorage.setItem('sovereign_local', rawAddress);
      localStorage.setItem('seagull_user_id', rawAddress);
      setId(rawAddress);
      setIsLockedOut(false);
      setSecretInput("");
      setShowImport(false);
      triggerBanner("🦅 Vault successfully unlocked and initialized.", "success");
    } catch (err) {
      triggerBanner("🦅 Login Failed. Check network connection or recovery seed.");
      localStorage.removeItem('sovereign_local');
      setId(null);
    }
  };




  const handlePasswordReset = () => {
    if (!oldPasswordInput || !newPasswordInput) {
      triggerBanner("🦅 Enter both your old and new vault passwords.");
      return;
    }

    try {
      const encryptedPwd = localStorage.getItem('encrypted_secret_pwd');
      if (!encryptedPwd) {
        throw new Error("No local vault found.");
      }

      const bytes = CryptoJS.AES.decrypt(encryptedPwd, oldPasswordInput);
      const decryptedMnemonic = bytes.toString(CryptoJS.enc.Utf8);

      if (!decryptedMnemonic || decryptedMnemonic.split(/\s+/).length < 12) {
        throw new Error("Incorrect old password.");
      }

      const newEncryptedSeed = CryptoJS.AES.encrypt(decryptedMnemonic, newPasswordInput).toString();

      localStorage.setItem('encrypted_secret_pwd', newEncryptedSeed);
      sessionStorage.setItem('encrypted_secret', newEncryptedSeed);

      setOldPasswordInput("");
      setNewPasswordInput("");
      setShowPasswordReset(false);
      setIsLockedOut(false);
      triggerBanner("🦅 Vault password successfully updated.", "success");
    } catch (err) {
      triggerBanner("🦅 Password update failed. Check your old password.");
    }
  };

  const handleBiometricUnlock = async () => {
    setIsAuthenticatingBio(true);
    try {
      const derivedPrfKey = await authenticateBiometricVault();
      const encryptedSeedBio = localStorage.getItem('encrypted_secret_bio');

      if (!encryptedSeedBio) {
        throw new Error("No biometric-bound vault found on device.");
      }

      const bytes = CryptoJS.AES.decrypt(encryptedSeedBio, derivedPrfKey);
      const decryptedMnemonic = bytes.toString(CryptoJS.enc.Utf8);

      if (!decryptedMnemonic || decryptedMnemonic.split(/\s+/).length < 12) {
        throw new Error("Biometric decryption produced an invalid recovery phrase.");
      }

      const sessionEncrypted = CryptoJS.AES.encrypt(decryptedMnemonic, derivedPrfKey).toString();
      sessionStorage.setItem('encrypted_secret', sessionEncrypted);

      const xrplWallet = xrpl.Wallet.fromMnemonic(decryptedMnemonic);
      localStorage.setItem('cached_xrpl_address', xrplWallet.address);

      const seed = await bip39.mnemonicToSeed(decryptedMnemonic);
      const derived = derivePath("m/44'/148'/0'", seed.toString('hex'));
      const keypair = StellarSdk.Keypair.fromRawEd25519Seed(derived.key);
      localStorage.setItem('cached_stellar_address', keypair.publicKey());

      const evmWallet = ethers.Wallet.fromPhrase(decryptedMnemonic);

      localStorage.setItem('cached_evm_address', evmWallet.address);
      localStorage.setItem('sovereign_local', evmWallet.address);
      localStorage.setItem('seagull_user_id', evmWallet.address);
      setId(evmWallet.address);
      setIsLockedOut(false);
      setShowImport(false);
      triggerBanner("🦅 Hardware passkey authenticated successfully.", "success");
    } catch (err) {
      console.error("Biometric unlock failed:", err);
      triggerBanner("🦅 Fingerprint verification failed or cancelled.");
    } finally {
      setIsAuthenticatingBio(false);
    }
  };

    React.useEffect(() => {
    if (!id || sessionTimeout === 'tab') return;

    let timeoutMinutes = parseInt(sessionTimeout, 10);
    let timeoutMs = timeoutMinutes * 60 * 1000;
    let timer;
    let lastChecked = Date.now();
    let isInitialized = false;

    // Give the app a 3-second grace period on initial load/refresh so it doesn't false-lock
    const initTimer = setTimeout(() => {
      isInitialized = true;
      resetTimer();
    }, 3000);

    const resetTimer = () => {
      if (!isInitialized) return;
      const now = Date.now();
      if (now - lastChecked < 1000) return;
      lastChecked = now;

      clearTimeout(timer);
      timer = setTimeout(() => {
        sessionStorage.removeItem('encrypted_secret');
        setIsLockedOut(true);
        triggerBanner("🦅 Vault locked due to inactivity.");
      }, timeoutMs);
    };

    const events = ['mousedown', 'keydown', 'scroll', 'touchstart'];
    events.forEach(event => window.addEventListener(event, resetTimer, { passive: true }));

    return () => {
      clearTimeout(initTimer);
      clearTimeout(timer);
      events.forEach(event => window.removeEventListener(event, resetTimer));
    };
  }, [id, sessionTimeout]);



  const handleLogout = () => {
    const xrplAddr = localStorage.getItem('cached_xrpl_address');
    let currentStakes = null;

    if (xrplAddr) {
      currentStakes = localStorage.getItem(`btc_staked_tokens_${xrplAddr}`);
    }

    localStorage.removeItem('secret');
    localStorage.removeItem('cached_xrpl_address');
    localStorage.removeItem('sovereign_local');
    localStorage.removeItem('seagull_user_id');
    localStorage.removeItem('encrypted_secret_pwd');

    if (xrplAddr && currentStakes) {
      localStorage.setItem(`btc_staked_tokens_${xrplAddr}`, currentStakes);
    }

    setId(null);
    setIsLockedOut(false);
  };

  const handleInitiateStake = async ({ nftId, destination, activeWallet }) => {
    if (!activeWallet) throw new Error("Vault is locked. Authorization required.");

    const client = await connectWithNodeFallback();

    try {
      const tx = {
        TransactionType: "NFTokenCreateOffer",
        Account: activeWallet.address,
        NFTokenID: nftId,
        Destination: destination,
        Amount: "0",
        Flags: 1
      };

      const prepared = await client.autofill(tx);
      const signed = activeWallet.sign(prepared);
      const result = await client.submitAndWait(signed.tx_blob);

      return result;
    } finally {
      await client.disconnect();
    }
  };

const handleUnstake = async ({ nftId, earnedRewards, currencyHex }) => {
    const userAddress = localStorage.getItem('cached_xrpl_address') || id;

    const response = await fetch('/api/vault/unstake', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userAddress, nftId, earnedRewards, currencyHex })
    });

    if (!response.ok) {
      const errData = await response.json();
      throw new Error(errData.message || "Unstake transaction failed");
    }
    return await response.json();
  };

  const handleClaim = async ({ nftId, earnedRewards, currencyHex }) => {
    const userAddress = localStorage.getItem('cached_xrpl_address') || id;

    const response = await fetch('/api/vault/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userAddress, nftId, earnedRewards, currencyHex })
    });

    if (!response.ok) {
      const errData = await response.json();
      throw new Error(errData.message || "Claim failed");
    }
    return await response.json();
  };

    const LoginView = () => {
    // 🦅 Controls the active view on the public landing page
    const [landingTab, setLandingTab] = useState('VAULT');

    if (landingTab === 'BRIDGE') {
      return (
        <div style={{ padding: '40px 20px', background: '#000', minHeight: '100vh' }}>
          <BridgeWidget userAddress="GUEST_MODE" balances={[]} />
          <button onClick={() => setLandingTab('VAULT')} style={{ background: 'none', border: 'none', color: '#666', fontSize: '10px', display: 'block', margin: '30px auto', cursor: 'pointer', fontWeight: 'bold', letterSpacing: '1px' }}>
            ← SECURE VAULT ACCESS
          </button>
        </div>
      );
    }

    if (landingTab === 'EXPLORER') {
      return (
        <div style={{ padding: '20px', background: '#000', minHeight: '100vh' }}>
          <SeagullExplorer standalone={true} userAddress="GUEST_MODE" />
          <button onClick={() => setLandingTab('VAULT')} style={{ background: 'none', border: 'none', color: '#666', fontSize: '10px', display: 'block', margin: '30px auto', cursor: 'pointer', fontWeight: 'bold', letterSpacing: '1px' }}>
            ← SECURE VAULT ACCESS
          </button>
        </div>
      );
    }

    return (
      <div style={loginBgStyle}>
        <div style={glowTopStyle}></div>
        <div style={glowBottomStyle}></div>

        {banner.message && (
          <div style={{
            position: 'fixed',
            top: '25px',
            zIndex: 10000,
            background: banner.type === 'success' ? 'rgba(0, 255, 204, 0.1)' : 'rgba(255, 68, 68, 0.1)',
            border: `1px solid ${banner.type === 'success' ? '#00ffcc' : '#ff4444'}`,
            padding: '14px 24px',
            borderRadius: '16px',
            color: banner.type === 'success' ? '#00ffcc' : '#ff4444',
            fontFamily: 'monospace',
            fontSize: '12px',
            boxShadow: `0 0 25px ${banner.type === 'success' ? 'rgba(0, 255, 204, 0.2)' : 'rgba(255, 68, 68, 0.2)'}`,
            display: 'flex',
            alignItems: 'center',
            gap: '10px'
          }}>
            {banner.type === 'success' ? <ShieldCheck size={16} /> : <AlertTriangle size={16} />}
            <span>{banner.message}</span>
          </div>
        )}

        <div style={loginCardStyle}>
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '30px' }}>
            <div style={logoRingStyle}>
              <span style={{ fontSize: '40px' }}>🪽</span>
            </div>
          </div>

          <h1 style={titleStyle}>
            SEAGULL<span style={{ color: '#00d4ff' }}>WALLET</span>
          </h1>
          <p style={subtitleStyle}>Sovereign Asset Interface</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
            <button onClick={handleCreateWallet} style={primaryBtnStyle}>
              INITIALIZE IDENTITY
            </button>
            <button onClick={() => setShowImport(true)} style={secondaryBtnStyle}>
              IMPORT RECOVERY PHRASE
            </button>
          </div>

          {/* 🦅 PUBLIC TOOLS TAB NAVIGATION */}
          <div style={{ display: 'flex', gap: '10px', marginTop: '25px' }}>
            <button onClick={() => setLandingTab('BRIDGE')} style={{ ...publicBridgeBtnStyle, flex: 1, padding: '16px 10px' }}>
              <span style={{ color: '#ffcc00', fontWeight: '900', fontSize: '10px', letterSpacing: '0.5px' }}>
                PUBLIC BRIDGE 🌉
              </span>
            </button>
            <button onClick={() => setLandingTab('EXPLORER')} style={{ ...publicBridgeBtnStyle, flex: 1, padding: '16px 10px' }}>
              <span style={{ color: '#00d4ff', fontWeight: '900', fontSize: '10px', letterSpacing: '0.5px' }}>
                LIVE EXPLORER 🌐
              </span>
            </button>
          </div>
 
                  <Link
            to="/tcg"
            style={{
              ...publicBridgeBtnStyle,
              display: 'block',
              marginTop: '10px',
              padding: '15px 10px',
              textDecoration: 'none',
              borderColor: 'rgba(0, 255, 204, 0.35)',
              background: 'rgba(0, 255, 204, 0.04)'
            }}
          >
            <span style={{ color: '#00ffcc', fontWeight: '900', fontSize: '11px', letterSpacing: '1px' }}>
              🃏 SEAGULL TCG EXCHANGE (NO WALLET)
            </span>
          </Link>


          <div style={restrictedGatewayStyle}>
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              background: 'rgba(0, 255, 204, 0.05)',
              padding: '6px 15px',
              borderRadius: '12px',
              border: '1px solid rgba(0, 255, 204, 0.2)',
              boxShadow: '0 0 15px rgba(0, 255, 204, 0.05)'
            }}>
              <span style={{ fontSize: '14px' }}>🤖</span>
              <span style={{ color: '#00ffcc', fontWeight: '900', textShadow: '0 0 10px rgba(0, 255, 204, 0.5)' }}>AI_GATEWAY:</span>
              <span style={{ color: '#fff', letterSpacing: '0.5px' }}>/agent-gateway (RESTRICTED)</span>
            </div>
          </div>
          <div style={footerStyle}>
            <p style={{ margin: '0 0 10px 0' }}>NON-CUSTODIAL MULTI-CHAIN SYSTEM // V2.0</p>
            <div style={{ display: 'flex', justifyContent: 'center', gap: '12px', flexWrap: 'wrap', fontSize: '10px', letterSpacing: '0.5px' }}>
              <a href="/terms.html" target="_blank" rel="noreferrer" style={{ color: '#6b7280', textDecoration: 'underline' }}>Terms of Service</a>
              <span style={{ color: '#2a2a2a' }}>•</span>
              <a href="/privacy.html" target="_blank" rel="noreferrer" style={{ color: '#6b7280', textDecoration: 'underline' }}>Privacy Policy</a>
              <span style={{ color: '#2a2a2a' }}>•</span>
              <a href="mailto:admin@seagull-xlm.xyz" style={{ color: '#6b7280', textDecoration: 'underline' }}>Support</a>
            </div>
            <Link to="/agent-gateway" style={{ opacity: 0, fontSize: '1px', position: 'absolute' }}>.</Link>
          </div>
        </div>

        {/* ... (Keep your existing showReveal and showImport modal blocks down here) ... */}
        
        {showReveal && (
          <div style={overlayStyle}>
            <div style={{...importModalStyle, maxWidth: '500px', textAlign: 'center', border: '1px solid #00d4ff'}}>
              <h2 style={{ fontSize: '20px', fontStyle: 'italic', fontWeight: '900', color: '#00d4ff', marginBottom: '10px' }}>SOVEREIGN BACKUP</h2>
              <p style={{ fontSize: '11px', color: '#666', marginBottom: '30px' }}>Write down these 24 words. If you lose them, your assets are gone forever.</p>

              <div onClick={() => setRevealSeed(!revealSeed)} style={seedBoxStyle}>
                {!revealSeed && (
                  <div style={blurOverlayStyle}>
                    <span style={{ fontSize: '10px', fontWeight: '900', letterSpacing: '3px', color: '#00d4ff' }}>CLICK TO REVEAL SEED</span>
                  </div>
                )}
                <p style={{ ...seedTextStyle, filter: revealSeed ? 'none' : 'blur(4px)' }}>
                  {generatedMnemonic}
                </p>
              </div>
              <button
                onClick={() => {
                  setShowReveal(false);
                  setRevealSeed(false);
                  setSecretInput(generatedMnemonic);
                  setShowImport(true);
                }}
                style={{ ...primaryBtnStyle, marginTop: '35px', width: '100%' }}
              >
                I HAVE SECURED MY PHRASE
              </button>
            </div>
          </div>
        )}

        {showImport && (
          <div style={overlayStyle}>
            <div style={{...importModalStyle, maxWidth: '450px'}}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '30px' }}>
                <h2 style={{ margin: 0, fontSize: '24px', fontStyle: 'italic', fontWeight: '900' }}>VAULT ACCESS</h2>
                <button onClick={() => setShowImport(false)} style={{ background: 'none', border: 'none', color: '#444', cursor: 'pointer' }}><X /></button>
              </div>

              {hasBiometrics && localStorage.getItem('webauthn_credential_id') ? (
                <div style={{ marginBottom: '25px' }}>
                  <button
                    onClick={handleBiometricUnlock}
                    disabled={isAuthenticatingBio}
                    style={{
                      ...primaryBtnStyle,
                      width: '100%',
                      background: '#00d4ff',
                      color: '#000',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '8px'
                    }}
                  >
                    <span>🪪</span> {isAuthenticatingBio ? "SCANNING HARDWARE..." : "UNLOCK WITH FINGERPRINT"}
                  </button>
                  <div style={{ textAlign: 'center', margin: '20px 0', fontSize: '10px', color: '#444', letterSpacing: '2px' }}>- OR IMPORT NEW / FALLBACK -</div>
                </div>
              ) : null}

              <textarea
                placeholder="Enter words separated by spaces..."
                style={{ ...modalInputStyle, height: '120px', resize: 'none', padding: '20px', fontSize: '14px', lineHeight: '1.5' }}
                value={secretInput}
                onChange={(e) => setSecretInput(e.target.value)}
              />

              <input
                type="password"
                placeholder={localStorage.getItem('encrypted_secret') ? "Enter Vault Password..." : "Create a Vault Password..."}
                style={{ ...modalInputStyle, height: '50px', marginTop: '15px', letterSpacing: '2px' }}
                value={vaultPassword}
                onChange={(e) => setVaultPassword(e.target.value)}
              />

              <div style={{ marginTop: '15px', display: 'flex', flexDirection: 'column', gap: '6px', textAlign: 'left' }}>
                <label style={{ fontSize: '9px', color: '#888', letterSpacing: '1px' }}>SESSION AUTO-LOCK TIMEOUT</label>
                <select
                  value={sessionTimeout}
                  onChange={(e) => {
                    setSessionTimeout(e.target.value);
                    localStorage.setItem('vault_timeout_pref', e.target.value);
                  }}
                  style={{ background: '#000', color: '#00d4ff', border: '1px solid #222', padding: '12px', borderRadius: '15px', outline: 'none', width: '100%', boxSizing: 'border-box', cursor: 'pointer', fontFamily: 'monospace', fontSize: '11px' }}
                >
                  <option value="tab">Wipe session keys on Tab Close (Maximum Convenience)</option>
                  <option value="15">Wipe session keys in 15 mins of inactivity (Recommended)</option>
                  <option value="60">Wipe session keys after 1 hour of inactivity</option>
                </select>
              </div>

              <button onClick={handleImport} style={{ ...primaryBtnStyle, marginTop: '30px', width: '100%' }}>
                SECURE & UNLOCK DASHBOARD
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

return (
    <Router>
      {id && (
        <div style={globalCasinoHeaderStyle}>
          <div
            onClick={() => setIsMenuOpen(!isMenuOpen)}
            style={{ ...hamburgerLeftGroupStyle, cursor: 'pointer' }}
          >
            <span style={hamburgerLineStyle}></span>
            <span style={hamburgerLineStyle}></span>
            <span style={hamburgerLineStyle}></span>
          </div>

          {isMenuOpen && (
            <div style={dropdownMenuOverlayStyle}>
              <div style={dropdownHeaderStyle}>
                <span style={{ color: '#00d4ff', fontSize: '10px', fontWeight: '900', letterSpacing: '1px' }}>CORE NAV TERMINAL</span>
                <button onClick={() => setIsMenuOpen(false)} style={menuCloseXStyle}>✕</button>
              </div>
              <div style={menuLinkContainerStyle}>
                <Link to="/" onClick={() => setIsMenuOpen(false)} style={menuLinkItemStyle}>🏛️ SEAGULL WALLET</Link>
                <Link to="/marketplace" onClick={() => setIsMenuOpen(false)} style={menuLinkItemStyle}>🛒 BORED SEAGULL MARKETPLACE</Link>
                <Link to="/tcg" onClick={() => setIsMenuOpen(false)} style={menuLinkItemStyle}>🃏 SEAGULL TCG EXCHANGE</Link>
               <Link to="/mint" onClick={() => setIsMenuOpen(false)} style={menuLinkItemStyle}>🏢 MINT APARTMENTS</Link>
               <Link to="/mint2" onClick={() => setIsMenuOpen(false)} style={menuLinkItemStyle}>🏢 MINT MANSIONS</Link>
                <Link to="/ChartsAndSwap" onClick={() => setIsMenuOpen(false)} style={menuLinkItemStyle}>🔄 LIVE EXCHANGE</Link>
                <Link to="/rich-list" onClick={() => setIsMenuOpen(false)} style={menuLinkItemStyle}>🛰️ RICH LIST/ SEAGULL EXPLORER</Link>
                <Link to="/agent-gateway" onClick={() => setIsMenuOpen(false)} style={menuLinkItemStyle}>🤖 AI AGENT GATEWAY</Link>
                <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: '8px', fontSize: '10px' }}>
                  <a href="/terms.html" target="_blank" rel="noreferrer" style={{ color: '#888', textDecoration: 'underline' }}>Terms of Service</a>
                  <a href="/privacy.html" target="_blank" rel="noreferrer" style={{ color: '#888', textDecoration: 'underline' }}>Privacy Policy</a>
                </div>
              </div>
            </div>
          )}
          <button
            onClick={() => setIsGameOpen(!isGameOpen)}
            style={{
              ...casinoTriggerBtnStyle,
              borderColor: isGameOpen ? '#ff4444' : '#00d4ff',
              color: isGameOpen ? '#ff4444' : '#00d4ff',
            }}
          >
            {isGameOpen ? '✕ CLOSE' : '🎰 PLAY SLOTS'}
          </button>
        </div>
      )}

      {/* 🔒 TIMEOUT LOCKOUT OVERLAY MODAL */}
      {isLockedOut && (
        <div style={overlayStyle}>
          <div style={{...importModalStyle, maxWidth: '400px', textAlign: 'center'}}>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '20px' }}>
              <div style={{ ...logoRingStyle, borderColor: '#ff4444', boxShadow: '0 0 30px rgba(255, 68, 68, 0.15)' }}>
                <span style={{ fontSize: '36px' }}>🔒</span>
              </div>
            </div>
            <h2 style={{ fontSize: '22px', fontStyle: 'italic', fontWeight: '900', color: '#ff4444', marginBottom: '10px' }}>VAULT TIMEOUT LOCK</h2>
            <p style={{ fontSize: '11px', color: '#888', marginBottom: '20px', lineHeight: '1.6' }}>Session expired due to inactivity. Enter your Vault Password to resume.</p>

            {hasBiometrics && localStorage.getItem('webauthn_credential_id') ? (
              <button
                onClick={handleBiometricUnlock}
                disabled={isAuthenticatingBio}
                style={{
                  ...primaryBtnStyle,
                  width: '100%',
                  background: '#00d4ff',
                  color: '#000',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  marginBottom: '15px'
                }}
              >
                <span>🪪</span> {isAuthenticatingBio ? "VERIFYING PASSKEY..." : "UNLOCK WITH FINGERPRINT"}
              </button>
            ) : null}

            {!showPasswordReset ? (
              <>
                <input
                  type="password"
                  placeholder="Enter Vault Password..."
                  style={{ ...modalInputStyle, height: '48px', marginBottom: '15px', letterSpacing: '2px' }}
                  value={vaultPassword}
                  onChange={(e) => setVaultPassword(e.target.value)}
                />

                <button
                  onClick={() => {
                    try {
                      const encryptedPwd = localStorage.getItem('encrypted_secret_pwd');
                      if (!encryptedPwd) throw new Error("No password vault found.");

                      const bytes = CryptoJS.AES.decrypt(encryptedPwd, vaultPassword);
                      const decryptedMnemonic = bytes.toString(CryptoJS.enc.Utf8);

                      if (!decryptedMnemonic || decryptedMnemonic.split(/\s+/).length < 12) {
                        throw new Error("Invalid password.");
                      }

                      sessionStorage.setItem('encrypted_secret', encryptedPwd);
                      setIsLockedOut(false);
                      setVaultPassword("");
                      triggerBanner("🦅 Vault unlocked successfully.", "success");
                    } catch (err) {
                      triggerBanner("🦅 Incorrect password.");
                    }
                  }}
                  style={{ ...primaryBtnStyle, width: '100%', marginBottom: '12px' }}
                >
                  UNLOCK VAULT
                </button>

                <button
                  onClick={() => setShowPasswordReset(true)}
                  style={{ background: 'none', border: 'none', color: '#00d4ff', fontSize: '10px', cursor: 'pointer', fontFamily: 'monospace', letterSpacing: '1px' }}
                >
                  Change / Reset Password on this Device →
                </button>
              </>
            ) : (
              <>
                <div style={{ textAlign: 'left', marginBottom: '10px', fontSize: '10px', color: '#00d4ff', fontFamily: 'monospace' }}>LOCAL VAULT RE-KEY</div>
                <input
                  type="password"
                  placeholder="Old Password..."
                  style={{ ...modalInputStyle, height: '45px', marginBottom: '10px', letterSpacing: '2px' }}
                  value={oldPasswordInput}
                  onChange={(e) => setOldPasswordInput(e.target.value)}
                />
                <input
                  type="password"
                  placeholder="New Password..."
                  style={{ ...modalInputStyle, height: '45px', marginBottom: '15px', letterSpacing: '2px' }}
                  value={newPasswordInput}
                  onChange={(e) => setNewPasswordInput(e.target.value)}
                />
                <button
                  onClick={handlePasswordReset}
                  style={{ ...primaryBtnStyle, width: '100%', marginBottom: '12px', background: '#ffcc00' }}
                >
                  UPDATE VAULT KEY
                </button>
                <button
                  onClick={() => setShowPasswordReset(false)}
                  style={{ background: 'none', border: 'none', color: '#666', fontSize: '10px', cursor: 'pointer', fontFamily: 'monospace' }}
                >
                  ← Back to Unlock
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {isGameOpen && id && (
        <div style={modalBackdropStyle}>
          <div style={modalContainerPaneStyle}>
            <div style={modalInnerCloseHeaderStyle}>
              <button onClick={() => setIsGameOpen(false)} style={modalInnerXStyle}>✕</button>
            </div>
            <div style={{ overflowY: 'auto', maxHeight: '85vh', padding: '10px 10px 25px 10px' }}>
              <SlotMachine userAddress={id} balances={user?.balances || []} />
            </div>
          </div>
        </div>
      )}
      <Routes>
        <Route path="/" element={!id || isLockedOut ? <LoginView /> : <Dashboard userAddress={id} userMnemonic={localStorage.getItem('secret')} onLogout={handleLogout} />} />

        <Route path="/rich-list" element={
  <div style={{ padding: '20px', background: '#000', minHeight: '100vh' }}>
    <SeagullExplorer standalone={true} userAddress={id} />
  </div>
} />

             <Route path="/marketplace" element={
          <div style={{ padding: '40px 20px', background: '#000', minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <NFTMarketplace
              userAddress={localStorage.getItem('cached_xrpl_address') || id || "GUEST_MODE"}
              onOpenLogin={() => {
                // If they are on the guest marketplace, redirect them to home/login or trigger the import modal
                if (!id) {
                  window.location.href = '/'; // Sends them back to LoginView
                } else {
                  setShowImport(true); // Pops open import modal if already authenticated elsewhere
                }
              }}
            />
            <Link to="/" style={{ color: '#444', fontSize: '10px', display: 'block', textAlign: 'center', marginTop: '20px', textDecoration: 'none' }}>← RETURN TO INTERFACE</Link>
          </div>
        } />

<Route path="/tcg" element={
  <div style={{ padding: '20px', background: '#000', minHeight: '100vh' }}>
    <TcgMarketplace
      loggedInXrplAddress={id && !isLockedOut ? (localStorage.getItem('cached_xrpl_address') || '') : ''}
      hasVaultBiometrics={Boolean(id && !isLockedOut && hasBiometrics && localStorage.getItem('webauthn_credential_id'))}
    />
    <Link to="/" style={{ color: '#444', fontSize: '10px', display: 'block', textAlign: 'center', marginTop: '20px', textDecoration: 'none' }}>← RETURN TO INTERFACE</Link>
  </div>
} />
<Route path="/tcg/card/:cardId" element={
  <div style={{ padding: '20px', background: '#000', minHeight: '100vh' }}>
    <TcgMarketplace
      loggedInXrplAddress={id && !isLockedOut ? (localStorage.getItem('cached_xrpl_address') || '') : ''}
      hasVaultBiometrics={Boolean(id && !isLockedOut && hasBiometrics && localStorage.getItem('webauthn_credential_id'))}
    />
    <Link to="/" style={{ color: '#444', fontSize: '10px', display: 'block', textAlign: 'center', marginTop: '20px', textDecoration: 'none' }}>← RETURN TO INTERFACE</Link>
  </div>
} />


<Route path="/tcg-admin" element={
  <div style={{ padding: '20px', background: '#000', minHeight: '100vh' }}>
    <TcgAdminDashboard />
  </div>
} />

    

         <Route path="/mint" element={
  <div style={{ padding: '40px 20px', background: '#000', minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
    <MintPage
      userAddress={localStorage.getItem('cached_xrpl_address') || id || "GUEST_MODE"}
      showNotification={(type, msg) => alert(`${type}: ${msg}`)}
    />
    <Link to="/" style={{ color: '#444', fontSize: '10px', display: 'block', textAlign: 'center', marginTop: '20px', textDecoration: 'none' }}>← RETURN TO INTERFACE</Link>
  </div>
} />


    <Route path="/mint2" element={
  <div style={{ padding: '40px 20px', background: '#000', minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
    <MintPage2
      userAddress={localStorage.getItem('cached_xrpl_address') || id || "GUEST_MODE"}
      showNotification={(type, msg) => alert(`${type}: ${msg}`)}
    />
    <Link to="/" style={{ color: '#444', fontSize: '10px', display: 'block', textAlign: 'center', marginTop: '20px', textDecoration: 'none' }}>← RETURN TO INTERFACE</Link>
  </div>
} />

        <Route path="/bridge" element={
          <div style={{ padding: '40px 20px', background: '#000', minHeight: '100vh' }}>
            <BridgeWidget
              userAddress={id || "GUEST_MODE"}
              balances={user?.balances || []}
              userWallets={user?.wallets}
              userMnemonic={localStorage.getItem('secret')}
            />
            <Link to="/" style={{ color: '#444', fontSize: '10px', display: 'block', textAlign: 'center', marginTop: '20px', textDecoration: 'none' }}>← BACK TO TERMINAL</Link>
          </div>
        } />

        <Route path="/ChartsAndSwap" element={
          <div style={{ padding: '40px 20px', background: '#000', minHeight: '100vh', display: 'flex', flexDirection: 'column', gap: '30px', alignItems: 'center', justifyContent: 'center' }}>
            <ChartsAndSwap />
            <Swap
              userAddress={id || "GUEST_MODE"}
              userMnemonic={localStorage.getItem('secret') || localStorage.getItem('seagull_mnemonic')}
              onOpenLogin={() => {
                if (!id) {
                  window.location.href = '/';
                } else {
                  setShowImport(true);
                }
              }}
            />
          </div>
        } />


        <Route path="/explorer" element={<SeagullExplorer />} />
        <Route path="/agent-gateway" element={<AgentGateway userAddress={id} />} />

        <Route path="/gallery" element={
          <div style={{ padding: '40px 20px', background: '#000', minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <NFTUtility
              userAddress={localStorage.getItem('cached_xrpl_address') || id || "GUEST_MODE"}
              onInitiateStake={handleInitiateStake}
              onUnstake={handleUnstake}
              onClaim={handleClaim}
            />
            <Link to="/" style={{ color: '#444', fontSize: '10px', display: 'block', textAlign: 'center', marginTop: '20px', textDecoration: 'none' }}>← RETURN TO INTERFACE</Link>
          </div>
        } />
                <Route path="/slots" element={
          <div style={{ padding: '40px 20px', background: '#000', minHeight: '100vh', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center' }}>
            <SlotMachine
              userAddress={id || "GUEST_MODE"}
              balances={user?.balances || []}
              onOpenLogin={() => {
                if (!id) {
                  window.location.href = '/';
                } else {
                  setShowImport(true);
                }
              }}
            />
            <Link to="/" style={{ color: '#444', fontSize: '10px', display: 'block', textAlign: 'center', marginTop: '20px', textDecoration: 'none' }}>← RETURN TO INTERFACE</Link>
          </div>
        } />
      </Routes>
    </Router>
  );
}



const loginBgStyle = { minHeight: '100vh', background: '#050505', display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative', overflow: 'hidden', fontFamily: 'sans-serif', color: '#fff' };
const glowTopStyle = { position: 'absolute', top: '-10%', left: '-10%', width: '50%', height: '50%', background: 'rgba(0, 212, 255, 0.08)', filter: 'blur(120px)', borderRadius: '50%' };
const glowBottomStyle = { position: 'absolute', bottom: '-10%', right: '-10%', width: '40%', height: '40%', background: 'rgba(0, 80, 255, 0.08)', filter: 'blur(120px)', borderRadius: '50%' };
const loginCardStyle = { width: '90%', maxWidth: '400px', background: '#0a0a0a', border: '1px solid #1a1a1a', padding: '50px 30px', borderRadius: '50px', textAlign: 'center', zIndex: 10, boxShadow: '0 40px 100px rgba(0,0,0,0.8)', boxSizing: 'border-box' };
const logoRingStyle = { width: '100px', height: '100px', borderRadius: '50%', border: '2px solid #00d4ff', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 0 30px rgba(0, 212, 255, 0.15)', background: '#080808' };
const titleStyle = { margin: 0, fontSize: '42px', fontWeight: '900', fontStyle: 'italic', letterSpacing: '-2px', lineHeight: '1', whiteSpace: 'nowrap' };
const subtitleStyle = { fontSize: '10px', color: '#444', letterSpacing: '4px', textTransform: 'uppercase', marginBottom: '50px', fontWeight: 'bold' };
const primaryBtnStyle = { padding: '20px', background: '#00d4ff', color: '#000', fontWeight: '900', border: 'none', borderRadius: '30px', cursor: 'pointer', fontSize: '15px', letterSpacing: '0.5px' };
const secondaryBtnStyle = { padding: '20px', background: 'transparent', color: '#666', fontWeight: 'bold', border: '1px solid #222', borderRadius: '30px', cursor: 'pointer', fontSize: '11px', letterSpacing: '1px' };
const publicBridgeBtnStyle = { padding: '18px', background: 'rgba(255, 204, 0, 0.03)', border: '1px solid rgba(255, 204, 0, 0.3)', borderRadius: '30px', cursor: 'pointer', transition: '0.3s' };
const restrictedGatewayStyle = { marginTop: '25px', fontSize: '9px', fontFamily: 'monospace', letterSpacing: '1px', borderTop: '1px solid #111', paddingTop: '20px', display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: 0.8 };
const footerStyle = { marginTop: '30px', paddingTop: '20px', color: '#222', fontSize: '9px', letterSpacing: '2px', fontWeight: 'bold' };
const overlayStyle = { position: 'fixed', top: 0, left: 0, width: '100%', height: '100%', background: 'rgba(0,0,0,0.98)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000, backdropFilter: 'blur(10px)' };
const importModalStyle = { background: '#0c0c0c', padding: '45px', borderRadius: '50px', border: '1px solid #1a1a1a', width: '90%', maxWidth: '400px', color: '#fff' };
const modalInputStyle = { width: '100%', background: '#000', border: '1px solid #222', padding: '22px', borderRadius: '25px', color: '#00d4ff', fontFamily: 'monospace', fontSize: '15px', boxSizing: 'border-box', outline: 'none' };
const seedBoxStyle = { background: '#000', padding: '25px', borderRadius: '30px', border: '1px solid #1a1a1a', cursor: 'pointer', position: 'relative', overflow: 'hidden', minHeight: '120px', display: 'flex', alignItems: 'center', justifyContent: 'center' };
const blurOverlayStyle = { position: 'absolute', inset: 0, backdropFilter: 'blur(15px)', zIndex: 5, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.4)' };
const seedTextStyle = { fontFamily: 'monospace', fontSize: '14px', color: '#00d4ff', margin: 0, lineHeight: '1.8' };
const globalCasinoHeaderStyle = { width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 16px', background: '#0a0a0a', borderBottom: '1px solid #1a1a1a', boxSizing: 'border-box', height: '48px' };
const hamburgerLeftGroupStyle = { display: 'flex', flexDirection: 'column', justifyContent: 'space-between', width: '22px', height: '14px', cursor: 'pointer' };
const hamburgerLineStyle = { width: '100%', height: '2px', backgroundColor: '#fff', borderRadius: '2px', display: 'block' };
const casinoTriggerBtnStyle = { background: 'transparent', border: 'none', fontSize: '14px', fontWeight: '300', cursor: 'pointer', outline: 'none', padding: '0 5px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'sans-serif' };
const modalBackdropStyle = { position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh', background: 'rgba(0, 0, 0, 0.85)', backdropFilter: 'blur(12px)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 99998, padding: '20px', boxSizing: 'border-box' };
const modalContainerPaneStyle = { background: '#080808', borderRadius: '30px', border: '1px solid #1c1c1c', boxShadow: '0 25px 70px rgba(0,0,0,0.9), 0 0 40px rgba(0, 212, 255, 0.05)', maxWidth: '650px', width: '95%', position: 'relative', boxSizing: 'border-box' };
const modalInnerCloseHeaderStyle = { display: 'flex', justifyContent: 'flex-end', padding: '15px 20px 0 0', position: 'absolute', right: '10px', top: '10px', zIndex: 99999 };
const modalInnerXStyle = { background: 'none', border: 'none', color: '#444', fontSize: '16px', cursor: 'pointer', outline: 'none', fontWeight: 'bold', transition: 'color 0.2s' };
const dropdownMenuOverlayStyle = { position: 'absolute', top: '50px', left: '16px', background: '#0c0c0c', border: '1px solid #1a1a1a', borderRadius: '16px', width: '240px', padding: '15px', boxShadow: '0 20px 50px rgba(0,0,0,0.9), 0 0 20px rgba(0,212,255,0.02)', zIndex: 100000, display: 'flex', flexDirection: 'column', gap: '15px' };
const dropdownHeaderStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #111', paddingBottom: '8px' };
const menuCloseXStyle = { background: 'none', border: 'none', color: '#444', fontSize: '14px', cursor: 'pointer', outline: 'none' };
const menuLinkContainerStyle = { display: 'flex', flexDirection: 'column', gap: '12px' };
const menuLinkItemStyle = { color: '#fff', textDecoration: 'none', fontSize: '12px', fontWeight: 'bold', fontFamily: 'sans-serif', letterSpacing: '0.5px', padding: '6px 0', display: 'block', borderBottom: '1px solid #0f0f0f' };

export default App;
