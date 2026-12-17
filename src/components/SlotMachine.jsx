import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { Link } from 'react-router-dom';
import { ethers } from 'ethers';
import * as xrpl from 'xrpl';
import { Buffer } from 'buffer';
import CryptoJS from 'crypto-js';

const SYMBOLS = ['🪽', '🌀', '🪙', '🎰', '🚀', '𝕏'];

// Explorer utility for clickable transaction verification
const getExplorerLink = (chain, hash) => {
  if (chain === 'XRPL') return `https://livenet.xrpl.org/transactions/${hash}`;
  if (chain === 'XDC') return `https://xdcscan.com/tx/${hash}`;
  if (chain === 'FLARE') return `https://flare-explorer.flare.network/tx/${hash}`;
  return null;
};

const SlotMachine = ({ userAddress, onOpenLogin }) => {
  const [selectedChain, setSelectedChain] = useState('XRPL');
  const [betAmount, setBetAmount] = useState('');
  const [multiplier, setMultiplier] = useState(1);
  const [reels, setReels] = useState(['🪽', '🪽', '🪽']);
  const [isSpinning, setIsSpinning] = useState(false);
  const [gameResult, setGameResult] = useState(null);
  const [jackpotPool, setJackpotPool] = useState('5,000,000');
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [vaultPassword, setVaultPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [slotError, setSlotError] = useState("");
  const [hasBiometrics, setHasBiometrics] = useState(false);

  const [showInstructions, setShowInstructions] = useState(() => {
    return localStorage.getItem('hideSlotInstructions') !== 'true';
  });

  const toggleInstructions = () => {
    setShowInstructions(false);
    localStorage.setItem('hideSlotInstructions', 'true');
  };

  useEffect(() => {
    if (window.PublicKeyCredential) {
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
        .then(setHasBiometrics)
        .catch(() => setHasBiometrics(false));
    }
  }, []);

  const getPrfSalt = () => {
    const salt = new Uint8Array(32);
    salt.set(new TextEncoder().encode("seagull_vault_static_salt_000000"));
    return salt;
  };

  const authenticateBiometricVault = async () => {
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
  };
  
  const isGuest = !userAddress || userAddress === "GUEST_MODE";
  const parsedBet = parseFloat(betAmount);
  const totalWager = (parsedBet || 0) * multiplier;

  const isInvalidWager = isNaN(parsedBet) || totalWager < 1 || totalWager > 10000;
  const buttonDisabled = isSpinning || isInvalidWager;

  // 🛡️ ZERO-TRUST SESSION CHECK & BIOMETRIC INTERCEPTOR
  const handleSpinClick = async () => {
    setSlotError("");
    
    // 🔥 If guest or not logged in, trigger login flow immediately
    if (!userAddress || userAddress === "GUEST_MODE") {
      if (onOpenLogin) {
        onOpenLogin();
      } else {
        setSlotError("🪽 Connect your wallet to initialize session.");
      }
      return;
    }

    if (buttonDisabled) return;
    if (totalWager < 1) {
      setSlotError("🪽 Minimum composite wager is 1 SGC.");
      return;
    }
    if (totalWager > 10000) {
      setSlotError(`🛑 Treasury Protection: Max composite wager is 10,000 SGC. Your current total is ${totalWager}.`);
      return;
    }

    // 1. Try biometrics first if available
    try {
      if (hasBiometrics && localStorage.getItem('webauthn_credential_id')) {
        const derivedPrfKey = await authenticateBiometricVault();
        const encryptedSeedBio = localStorage.getItem('encrypted_secret_bio');

        if (encryptedSeedBio && derivedPrfKey) {
          const bytes = CryptoJS.AES.decrypt(encryptedSeedBio, derivedPrfKey);
          const decryptedMnemonic = bytes.toString(CryptoJS.enc.Utf8);

          if (decryptedMnemonic && decryptedMnemonic.split(/\s+/).length >= 12) {
            sessionStorage.setItem('encrypted_secret', CryptoJS.AES.encrypt(decryptedMnemonic, derivedPrfKey).toString());
            return executeSpin(decryptedMnemonic);
          }
        }
      }
    } catch (bioErr) {
      console.log("🪽 Biometric hardware prompt canceled or unavailable:", bioErr.message);
    }

    // 2. Fallback to password modal
    setPasswordError("");
    setShowPasswordModal(true);
  };

// ⚡ SCALABLE RPC POOL WITH AUTOMATIC FAILOVER
const getWorkingXrplClient = async () => {
  const endpoints = [
    'wss://xrplcluster.com',
    'wss://s2.ripple.com',
    'wss://s1.ripple.com'
  ];
  for (const url of endpoints) {
    try {
      const client = new xrpl.Client(url, { connectionTimeout: 5000 });
      await client.connect();
      return client;
    } catch (e) {
      continue;
    }
  }
  throw new Error("All XRPL cluster endpoints are currently congested.");
};

const getWorkingEvmProvider = async (chain) => {
  const RPC_ENDPOINTS = {
    'XDC': ['https://erpc.xinfin.network', 'https://rpc.xinfin.network', 'https://rpc1.xinfin.network'],
    'FLARE': ['https://flare-api.flare.network/ext/C/rpc', 'https://rpc.ankr.com/flare']
  };
  for (const url of RPC_ENDPOINTS[chain] || []) {
    try {
      const provider = new ethers.JsonRpcProvider(url, undefined, { staticNetwork: chain === 'XDC' ? 50 : 14 });
      await provider.getNetwork();
      return provider;
    } catch (e) {
      continue;
    }
  }
  throw new Error(`All ${chain} endpoints are currently rate-limited or offline.`);
};


  // 🔐 ZERO-TRUST PASSWORD DECRYPTION & TWO-TIER PERSISTENT FALLBACK
  const handlePasswordSubmit = () => {
    const rawSecret = sessionStorage.getItem('encrypted_secret') || localStorage.getItem('encrypted_secret_pwd');

    if (!rawSecret) {
      setPasswordError("⚠️ No vault session found. Please re-import or unlock.");
      return;
    }

    try {
      const bytes = CryptoJS.AES.decrypt(rawSecret, vaultPassword);
      const unlockedMnemonic = bytes.toString(CryptoJS.enc.Utf8);

      if (!unlockedMnemonic || unlockedMnemonic.split(' ').length < 12) {
        throw new Error("Invalid Vault Password.");
      }

      const sessionEncrypted = CryptoJS.AES.encrypt(unlockedMnemonic, vaultPassword).toString();
      sessionStorage.setItem('encrypted_secret', sessionEncrypted);
      localStorage.setItem('encrypted_secret_pwd', sessionEncrypted);

      setShowPasswordModal(false);
      setVaultPassword("");
      setPasswordError("");
      executeSpin(unlockedMnemonic);

    } catch (e) {
      setPasswordError("⚠️ Invalid Vault Password. Try again.");
      setVaultPassword("");
    }
  };

    const executeSpin = async (activeMnemonic) => {
    // 🛡️ Strict execution guard to prevent overlapping concurrent requests
    if (isSpinning) return;
    
    setIsSpinning(true);
    setGameResult(null);
    setSlotError("");

    // Smooth local reel animation interval
    const interval = setInterval(() => {
      setReels([
        SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)],
        SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)],
        SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)]
      ]);
    }, 70);

    try {
      const TREASURY_TARGETS = {
        XRPL: 'rVKvTekTiqygS9qB27MPmsoDLyuD8PksF',
        XDC: 'xdc3B51F488f729e5Cfa566990Fd7f069F364b6984D',
        FLARE: '0x6FeD6C7501Ac980548DAE096F022Ae3758E6DecC'
      };
      const targetTreasury = TREASURY_TARGETS[selectedChain];
      const gameMemo = `SLOT_WAGER_${Date.now()}`;
      let liveTxHash = "";
      let activeSignerAddress = "";

      if (selectedChain === 'XRPL') {
        const xrplWallet = xrpl.Wallet.fromMnemonic(activeMnemonic);
        activeSignerAddress = xrplWallet.address;
        
        // Use a resilient cluster connection
        const client = new xrpl.Client("wss://xrplcluster.com", { connectionTimeout: 10000 });
        await client.connect();

        try {
          const tx = {
            TransactionType: "Payment",
            Account: xrplWallet.address,
            Destination: targetTreasury,
            Amount: {
              currency: "53656167756C6C436F696E000000000000000000",
              issuer: "rnqiA8vuNriU9pqD1ZDGFH8ajQBL25Wkno",
              value: totalWager.toString()
            },
            Memos: [{
              Memo: {
                MemoData: Buffer.from(gameMemo, 'utf8').toString('hex').toUpperCase(),
                MemoFormat: Buffer.from('text/plain', 'utf8').toString('hex').toUpperCase(),
                MemoType: Buffer.from('transaction-wager', 'utf8').toString('hex').toUpperCase()
              }
            }]
          };

          const prepared = await client.autofill(tx);
          const signed = xrplWallet.sign(prepared);
          const submitResult = await client.submitAndWait(signed.tx_blob);

          const txResultCode = submitResult.result?.meta?.TransactionResult || submitResult.result?.metaData?.TransactionResult;
          if (txResultCode !== "tesSUCCESS") {
            throw new Error(`XRPL wager failed on-chain: ${txResultCode}`);
          }
          liveTxHash = submitResult.result.hash;
        } finally {
          await client.disconnect();
        }

      } else if (['FLARE', 'FLR', 'XDC'].includes(selectedChain)) {
        const RPC_ENDPOINTS = {
          'XDC': ['https://erpc.xinfin.network', 'https://rpc.xinfin.network'],
          'FLARE': ['https://flare-api.flare.network/ext/C/rpc']
        };
        
        let provider = null;
        for (const url of RPC_ENDPOINTS[selectedChain] || []) {
          try {
            provider = new ethers.JsonRpcProvider(url);
            await provider.getNetwork();
            break;
          } catch (e) {
            continue;
          }
        }
        if (!provider) throw new Error("All network RPC endpoints are currently unreachable.");

        const evmWallet = ethers.Wallet.fromPhrase(activeMnemonic).connect(provider);
        activeSignerAddress = evmWallet.address;
        
        const CONTRACTS = { 
          'XDC': '0xd38109F587bd0326CAd60a18CF3C1ECD546809a6', 
          'FLARE': '0x495daFA49eD19f3bFC3ddeb7e048f20ff149778f' 
        };
        const contractAddress = CONTRACTS[selectedChain];
        const tokenContract = new ethers.Contract(contractAddress, ["function transfer(address to, uint256 amount) returns (bool)"], evmWallet);
        const amountWei = ethers.parseUnits(totalWager.toString(), 18);
        
        let cleanRecipient = targetTreasury;
        if (cleanRecipient.startsWith('xdc')) cleanRecipient = '0x' + cleanRecipient.slice(3);
        
        const baseData = tokenContract.interface.encodeFunctionData("transfer", [cleanRecipient, amountWei]);
        const hexMemo = ethers.hexlify(ethers.toUtf8Bytes(gameMemo)).slice(2);
        const finalData = baseData + hexMemo;
        
        const feeData = await provider.getFeeData();
        const txResponse = await evmWallet.sendTransaction({ 
          to: contractAddress, 
          data: finalData, 
          gasLimit: 150000n, 
          gasPrice: feeData.gasPrice 
        });
        
        await txResponse.wait(1);
        liveTxHash = txResponse.hash;
      }

      // Dispatch results to backend API
      const gameResponse = await axios.post('https://seagull-xlm.xyz/api/games/slot-spin', {
        userId: activeSignerAddress,
        userWallet: activeSignerAddress,
        chain: selectedChain,
        amount: totalWager,
        txHash: liveTxHash
      });

      clearInterval(interval);
      if (gameResponse.data.success) {
        setReels(gameResponse.data.reels);
        setIsSpinning(false);
        setGameResult({
          type: gameResponse.data.outcome,
          msg: gameResponse.data.message,
          hash: liveTxHash
        });
      }
    } catch (err) {
      clearInterval(interval);
      console.error("FLOW FAILURE:", err);
      
      let cleanMessage = err.message;
      if (err.code === 'INSUFFICIENT_FUNDS' || (err.message && err.message.includes('insufficient funds'))) {
        cleanMessage = "Insufficient native gas token or SGC balance to cover network transaction costs.";
      } else if (err.message && err.message.length > 120) {
        cleanMessage = "Transaction broadcast failed. Check wallet balance and network connection.";
      }

      setSlotError(`Transaction aborted: ${cleanMessage}`);
      setIsSpinning(false);
    }
  };


  return (
    <div style={styles.container}>
      <div style={styles.header}>
        <h2 style={styles.title}>🦅 SEAGULLCOIN SLOTS</h2>
        <p style={styles.subtitle}>NON-CUSTODIAL CROSS-CHAIN SLOTS</p>
      </div>

      <div style={styles.jackpotContainer}>
        <label style={styles.label}>JACKPOT BALANCE</label>
        <div style={styles.jackpotVal}>🎰 {jackpotPool} SeagullCoin</div>
      </div>

      {slotError && (
        <div style={styles.errorBanner}>
          {slotError}
        </div>
      )}

      {showInstructions && (
        <div style={styles.instructions}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <label style={styles.label}>Slots Instruction</label>
            <button onClick={toggleInstructions} style={styles.closeBtn}>[ X ]</button>
          </div>
          <ol style={{ paddingLeft: '15px', marginTop: '5px', marginBottom: 0, fontSize: '9px', color: '#666' }}>
            <li>Select Chain and Wager (XRPL: ensure SGC Trustline is set).</li>
            <li>Spin; Winnings are dispatched immediately upon detection.</li>
            <li>0.00001% chance of striking the 5,000,000 SeagullCoin Jackpot.</li>
          </ol>
        </div>
      )}

      <div style={styles.slotRow}>
        {reels.map((symbol, idx) => (
          <div key={idx} style={{ ...styles.reelBox, borderColor: gameResult?.type === 'WIN' ? '#00ffcc' : '#111' }}>
            <span style={styles.symbolText}>{symbol}</span>
          </div>
        ))}
      </div>

      {gameResult && (
        <div style={{ ...styles.resultBanner, color: gameResult.type === 'LOSS' ? '#ff4444' : '#00ffcc', borderColor: gameResult.type === 'LOSS' ? '#ff4444' : '#00ffcc' }}>
          <div>{gameResult.msg}</div>
          {gameResult.hash && (
            <a href={getExplorerLink(selectedChain, gameResult.hash)} target="_blank" rel="noreferrer" style={styles.link}>
              VERIFY TX: {gameResult.hash.substring(0, 10)}...{gameResult.hash.substring(gameResult.hash.length - 8)} ↗
            </a>
          )}
        </div>
      )}

      <div style={styles.controlBox}>
        <label style={styles.label}>SELECT SEAGULLCOIN CHAIN</label>
        <div style={styles.chainGroup}>
            {['XRPL', 'XDC', 'FLARE'].map((chain) => (
                <button
                    key={chain}
                    onClick={() => setSelectedChain(chain)}
                    style={{
                        ...styles.chainBtn,
                        background: selectedChain === chain ? '#00d4ff' : '#000',
                        color: selectedChain === chain ? '#000' : '#fff',
                        borderColor: selectedChain === chain ? '#00d4ff' : '#222'
                    }}
                    disabled={isSpinning}
                >
                    {chain}
                </button>
            ))}
        </div>
        <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
          <div style={{ flex: 2 }}>
            <label style={styles.label}>BASE WAGER AMOUNT</label>
            <input type="number" placeholder="1.00" value={betAmount} min="1" max={10000 / multiplier} step="1" onChange={(e) => { setBetAmount(e.target.value); setSlotError(""); }} style={styles.input} disabled={isSpinning} />
          </div>
          <div style={{ flex: 1 }}>
            <label style={styles.label}>MULTIPLIER</label>
            <div style={styles.multGroup}>
              {[1, 1.5, 3].map((m) => (
                <button key={m} onClick={() => setMultiplier(m)} style={{ ...styles.multBtn, background: multiplier === m ? '#00d4ff' : '#000', color: multiplier === m ? '#000' : '#666' }} disabled={isSpinning}>{m}x</button>
              ))}
            </div>
          </div>
        </div>
        <div style={styles.riskBreakdown}>
          <span>TOTAL COMPOSITE RISK:</span>
          <span style={{ color: '#ffcc00' }}>{totalWager.toFixed(2)} SGC</span>
        </div>
                <button 
          onClick={handleSpinClick} 
          style={{ 
            ...styles.spinButton, 
            opacity: (!isGuest && buttonDisabled) ? 0.5 : 1, 
            cursor: (!isGuest && buttonDisabled) ? 'not-allowed' : 'pointer', 
            background: isGuest ? '#1a1a1a' : (buttonDisabled ? '#333' : 'linear-gradient(45deg, #00d4ff, #00ffcc)'), 
            color: isGuest ? '#00d4ff' : (buttonDisabled ? '#ff4444' : '#000'),
            border: isGuest ? '1px solid #00d4ff' : 'none'
          }} 
        >
          {isGuest ? '🔒 LOGIN TO SPIN' : (isSpinning ? 'SPINNING REELS...' : (isInvalidWager ? '⚠️ INVALID WAGER AMOUNT' : '⚡ TRIGGER SYSTEM SPIN'))}
        </button>
      </div>

      <div style={{ ...styles.controlBox, marginTop: '15px', background: '#000', border: '1px dashed #222' }}>
        <label style={styles.label}>Paytable Probabilities</label>
        <div style={{ fontSize: '9px', color: '#ffffff', lineHeight: '1.6' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Jackpot:</span> <span>~0.00001%</span></div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Triple (3x):</span> <span>4.99999%</span></div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Double (1.5x):</span> <span>30.0%</span></div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}><span>Loss:</span> <span>65.0%</span></div>
        </div>
      </div>

      {/* 🔐 SESSION PASSWORD MODAL */}
      {showPasswordModal && (
        <div style={styles.modalOverlay}>
          <div style={styles.modalContent}>
            <h3 style={{ margin: '0 0 10px 0', color: '#00d4ff', fontStyle: 'italic', fontWeight: '900', letterSpacing: '1px' }}>
              🔐 VAULT LOCKED
            </h3>
            <p style={{ fontSize: '11px', color: '#888', marginBottom: '20px', lineHeight: '1.4' }}>
              Enter your Vault Password to decrypt your keys and authorize this on-chain wager.
            </p>

            <input
              type="password"
              placeholder="Vault Password..."
              value={vaultPassword}
              onChange={(e) => { setVaultPassword(e.target.value); setPasswordError(""); }}
              style={{
                ...styles.modalInput,
                borderColor: passwordError ? '#ff4444' : '#222'
              }}
            />

            {passwordError && (
              <div style={{ color: '#ff4444', fontSize: '10px', marginTop: '8px', fontWeight: 'bold', letterSpacing: '0.5px' }}>
                {passwordError}
              </div>
            )}

            <div style={{ display: 'flex', gap: '10px', marginTop: '25px' }}>
              <button
                onClick={() => { setShowPasswordModal(false); setVaultPassword(""); setPasswordError(""); }}
                style={styles.cancelBtn}
              >
                CANCEL
              </button>
              <button
                onClick={handlePasswordSubmit}
                style={styles.confirmBtn}
              >
                AUTHORIZE SPIN
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};

const styles = {
  container: { background: '#080808', border: '1px solid #1a1a1a', padding: '25px', borderRadius: '25px', color: '#fff', maxWidth: '420px', margin: 'auto' },
  header: { borderBottom: '1px solid #222', paddingBottom: '15px', marginBottom: '20px', textAlign: 'center' },
  title: { margin: 0, fontSize: '18px', fontWeight: '900', color: '#00d4ff', letterSpacing: '1px' },
  subtitle: { margin: '4px 0 0 0', fontSize: '8px', color: '#444', fontWeight: 'bold', letterSpacing: '2px' },
  instructions: { background: '#020202', border: '1px dashed #222', borderRadius: '15px', padding: '12px', marginBottom: '20px' },
  closeBtn: { background: 'transparent', border: 'none', color: '#00d4ff', fontSize: '9px', cursor: 'pointer', fontWeight: 'bold', padding: '2px 5px' },
  jackpotContainer: { background: '#000', border: '1px dashed #ffcc00', borderRadius: '15px', padding: '12px', textAlign: 'center', marginBottom: '20px' },
  jackpotVal: { fontSize: '20px', fontWeight: '900', color: '#ffcc00', marginTop: '5px' },
  errorBanner: { background: 'rgba(255, 68, 68, 0.1)', color: '#ff4444', border: '1px solid #ff4444', padding: '12px', borderRadius: '15px', fontSize: '11px', fontWeight: 'bold', marginBottom: '20px', textAlign: 'center', wordBreak: 'break-all' },
  slotRow: { display: 'flex', gap: '12px', justifyContent: 'center', marginBottom: '25px' },
  reelBox: { width: '90px', height: '110px', background: '#000', border: '1px solid #111', borderRadius: '15px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
  symbolText: { fontSize: '42px' },
  controlBox: { display: 'flex', flexDirection: 'column', gap: '10px', background: '#020202', padding: '15px', borderRadius: '18px', border: '1px solid #111' },
  label: { fontSize: '8px', color: '#444', textTransform: 'uppercase', letterSpacing: '1px', fontWeight: 'bold' },
  input: { padding: '12px', background: '#000', color: '#fff', border: '1px solid #111', borderRadius: '10px', fontSize: '13px', width: '100%', boxSizing: 'border-box' },
  chainGroup: { display: 'flex', gap: '8px', marginBottom: '10px' },
  chainBtn: { flex: 1, padding: '11px', border: '1px solid', borderRadius: '8px', fontSize: '10px', fontWeight: '900', cursor: 'pointer' },
  multGroup: { display: 'flex', gap: '4px' },
  multBtn: { flex: 1, padding: '11px 5px', border: '1px solid #111', borderRadius: '8px', fontSize: '10px', fontWeight: '900' },
  riskBreakdown: { display: 'flex', justifyContent: 'space-between', padding: '12px', background: 'rgba(255,255,255,0.01)', border: '1px dashed #222', borderRadius: '8px' },
  spinButton: { width: '100%', padding: '15px', border: 'none', borderRadius: '12px', fontWeight: 'bold', transition: 'all 0.3s ease' },
  resultBanner: { border: '1px solid', padding: '12px', borderRadius: '12px', background: 'rgba(0,0,0,0.5)', textAlign: 'center', fontSize: '11px', fontWeight: 'bold', marginBottom: '15px' },
  link: { color: '#00d4ff', fontSize: '10px', textDecoration: 'none', display: 'block', marginTop: '5px', wordBreak: 'break-all' },
  modalOverlay: { position: 'fixed', top: 0, left: 0, width: '100%', height: '100%', background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(8px)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 99999 },
  modalContent: { background: '#0a0a0a', border: '1px solid #00d4ff', padding: '30px', borderRadius: '25px', width: '85%', maxWidth: '360px', textAlign: 'center', boxShadow: '0 15px 50px rgba(0, 212, 255, 0.15)' },
  modalInput: { width: '100%', padding: '15px', background: '#000', border: '1px solid #222', color: '#00d4ff', borderRadius: '12px', fontSize: '14px', boxSizing: 'border-box', letterSpacing: '2px', textAlign: 'center', outline: 'none' },
  cancelBtn: { flex: 1, padding: '14px', background: 'transparent', border: '1px solid #333', color: '#666', borderRadius: '12px', cursor: 'pointer', fontWeight: 'bold', fontSize: '11px', letterSpacing: '1px' },
  confirmBtn: { flex: 1, padding: '14px', background: 'linear-gradient(45deg, #00d4ff, #00ffcc)', border: 'none', color: '#000', borderRadius: '12px', cursor: 'pointer', fontWeight: '900', fontSize: '11px', letterSpacing: '1px' }
};

export default SlotMachine;
