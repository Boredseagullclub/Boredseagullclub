import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { DIRECT_NFT_OVERRIDES } from './nftRegistry';
import { io } from 'socket.io-client';
import * as xrpl from 'xrpl';
import CryptoJS from 'crypto-js';

const COLLECTION_REGISTRY = [
  { name: 'GENESIS', issuer: 'rftc7W745AzRikYjWDn669nCE4CNNttzcz', taxon: 23173, yieldAmount: 150, label: 'Genesis Tier' },
  { name: '2ND_EDITION', issuer: 'rnCVggVUH7F76JBKNEEASZB8QahfYzc6fT', taxon: 148407461, yieldAmount: 50, label: '2nd Edition' },
  { name: '3RD_EDITION', issuer: 'rKoREYA3cFXPbAUtfj1Y2duMMymuWpuNDE', taxon: 3, yieldAmount: 25, label: '3rd Edition' },
  { name: 'MANSIONS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 0, yieldAmount: 500, label: 'Seagullmansions' },
  { name: 'BUSINESS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 3, yieldAmount: 250, label: 'Commercial Business' },
  { name: 'APARTMENTS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 2, yieldAmount: 50, label: 'Seagull Apartments' },
  { name: 'HERON', issuer: 'rKoREYA3cFXPbAUtfj1Y2duMMymuWpuNDE', taxon: 1, yieldAmount: 1, label: 'Heron Asset' },
  { name: 'SEAGULLVERSE', issuer: 'rnCVggVUH7F76JBKNEEASZB8QahfYzc6fT', taxon: 2, yieldAmount: 10, label: 'Seagullverse Base' }
];

const GENESIS_HASHES = [
  "B8FE481471D05F0897DF7030EE89800CF8F8555BB0DDC9757D5BDAE82A482BDF",
  "0735823F027A3232EAFAB6A50148EF6F38DCF7FF05142F35A125098FF26282CA",
  "1688755107.169633925",
  "0x820fcf987b6a8bf8af1bb32a1346935b84621313ea26b9b2210faab6a9ed64fc",
  "0x5458940c3d8d8f345b19d8d5ab57737631c8d7d5ecfaef0eb595ff25a8a13c64",
  "9e590d60000950c1987d26f0bf14a9caa6315562ce30d351fc1c76183e1e5fce"
];


const metadataCache = new Map();

// Inject keyframes dynamically into the document head so you don't need a separate CSS file
if (typeof document !== 'undefined' && !document.getElementById('seagull-animations')) {
  const styleSheet = document.createElement('style');
  styleSheet.id = 'seagull-animations';
  styleSheet.type = 'text/css';
  styleSheet.innerText = `
    :root {
      color-scheme: dark;
    }
    @keyframes pulseBar {
      0% { left: -40%; }
      100% { left: 100%; }
    }
    @keyframes spin {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
    }
  `;
  document.head.appendChild(styleSheet);
}



// ==========================================
// CONFIGURATION & CONSTANTS (Hoisted to prevent re-allocations)
// ==========================================
const RECORDS_PER_PAGE = 10;

const ASSET_LOGOS = {
  'XRPL': 'https://files.catbox.moe/u8mkel.png',
  'XRP': 'https://files.catbox.moe/u8mkel.png',
  'XLM': 'https://files.catbox.moe/evgd8n.png',
  'STELLAR': 'https://files.catbox.moe/evgd8n.png',
  'HBAR': 'https://files.catbox.moe/ixe2t4.jpg',
  'FLARE': 'https://files.catbox.moe/q0eg3r.png',
  'FLR': 'https://files.catbox.moe/q0eg3r.png',
  'XDC': 'https://files.catbox.moe/6k7cu1.jpg',
  'SGC': 'https://files.catbox.moe/utrpfc.png',
  'SGCN': 'https://files.catbox.moe/utrpfc.png',
  'SeagullCoin': 'https://files.catbox.moe/utrpfc.png',
  'SGCSH': 'https://files.catbox.moe/w3cets.png',
  'SeagullCash': 'https://files.catbox.moe/w3cets.png'
};

const CHAIN_ICONS = {
  'XRPL': 'https://files.catbox.moe/kl2ii3.png',
  'XRP': 'https://files.catbox.moe/kl2ii3.png',
  'STELLAR': 'https://files.catbox.moe/evgd8n.png',
  'XLM': 'https://files.catbox.moe/evgd8n.png',
  'HBAR': 'https://files.catbox.moe/ixe2t4.jpg',
  'XDC': 'https://files.catbox.moe/6k7cu1.jpg',
  'FLARE': 'https://files.catbox.moe/q0eg3r.png',
  'FLR': 'https://files.catbox.moe/q0eg3r.png'
};

const chainBadgeStyle = (chain) => {
 const colors = { XRPL: '#00d4ff', STELLAR: '#fff', HEDERA: '#00ffcc', FLARE: '#ff3366', XDC: '#9933ff', 'SGC-X20': '#ffcc00' };

  return { fontWeight: 'bold', color: colors[chain?.toUpperCase()] || '#fff', fontSize: '8px', fontFamily: 'monospace', display: 'inline-flex', alignItems: 'center', gap: '3px' };
};

// ==========================================
// UTILITY FUNCTIONS
// ==========================================
const sanitizeAndMergeWhales = (whales) => {
  const map = {};
  (whales || []).forEach(w => {
    const rawWallet = w.wallet || '';
    if (!rawWallet.trim()) return;
    const lookupKey = rawWallet.trim().toLowerCase();
    const currentBalance = parseFloat(w.balance || 0);

    if (!map[lookupKey]) {
      map[lookupKey] = { ...w, wallet: rawWallet.trim(), balance: isNaN(currentBalance) ? 0 : currentBalance };
    } else {
      map[lookupKey].balance += isNaN(currentBalance) ? 0 : currentBalance;
    }
  });
  return Object.values(map).sort((a, b) => b.balance - a.balance);
};

const renderChainTag = (chainName) => {
  const upper = (chainName || 'XRPL').toUpperCase();
  const icon = CHAIN_ICONS[upper] || ASSET_LOGOS[upper];
  return (
    <span style={chainBadgeStyle(upper)}>
      {icon && <img src={icon} alt={upper} style={{ width: '10px', height: '10px', borderRadius: '50%', objectFit: 'cover' }} />}
      {upper}
    </span>
  );
};

const cleanTxType = (typeStr) => {
  const upper = String(typeStr || 'Payment').toUpperCase();
  if (upper.includes('PAYMENT') || upper.includes('TRANSFER')) return 'PAYMENT';
  if (upper.includes('TRANSFER_METHOD') || upper.includes('TRANSFERMETHOD')) return 'TRANSFER';
  if (upper.includes('INVOKE')) return 'INVOKE';
  return upper.replace(/_/g, ' ');
};

const decodeAmmCurrency = (hexOrStr) => {
  if (!hexOrStr) return 'LP';
  // Check if it's a standard XRPL 40-character hex string
  if (hexOrStr.length > 10 && /^[0-9A-Fa-f]+$/.test(hexOrStr)) {
    try {
      return new TextDecoder().decode(
        new Uint8Array(hexOrStr.match(/.{1,2}/g).map(byte => parseInt(byte, 16)))
      ).replace(/\0/g, '').trim();
    } catch(e) {
      return 'CUSTOM';
    }
  }
  return hexOrStr;
};


const formatTruncatedAmount = (amountVal, currencySymbol) => {
  const parsed = parseFloat(amountVal || 0);
  if (isNaN(parsed)) return `0.00 ${currencySymbol}`;
  const fullFormatted = parsed.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 });

  if (fullFormatted.length > 12) {
    const shortened = parsed >= 1e9 ? (parsed / 1e9).toFixed(2) + 'B' : parsed >= 1e6 ? (parsed / 1e6).toFixed(2) + 'M' : fullFormatted.slice(0, 10) + '...';
    return <span title={`${fullFormatted} ${currencySymbol}`} style={{ cursor: 'pointer' }}>{shortened} {currencySymbol}</span>;
  }
  return `${fullFormatted} ${currencySymbol}`;
};

const getTxSuccessState = (tx) => {
  if (!tx) return true;
  const raw = tx.rawPayload || {};
  if (raw.successful === false || raw.operation?.transaction_successful === false) return false;
  if (raw.meta?.TransactionResult && !raw.meta.TransactionResult.includes('SUCCESS')) return false;
  if (raw.tx_json?.meta?.TransactionResult && !raw.tx_json.meta.TransactionResult.includes('SUCCESS')) return false;
  if (typeof raw.result === 'string' && raw.result.includes('FAIL')) return false;

  const txType = String(tx.type || '').toLowerCase();
  if (
    txType.includes('payment') || txType.includes('path_payment') || txType.includes('transfer') ||
    txType.includes('crypto_transfer') || txType.includes('cryptotransfer') || txType.includes('account_merge') ||
    txType.includes('send') || txType.includes('invoke')
  ) return true;

  return true;
};

const getChainDetails = (tx) => {
  if (!tx) return { chainName: 'UNKNOWN', nativeCurrency: '', feeDisplay: 'N/A', ledgerLabel: 'LEDGER', ledgerValue: 'N/A', explorerUrl: '#' };

  const rawTx = tx.rawPayload || {};
  const rawHash = String(tx.hash || rawTx.transactionHash || rawTx.id || '');
  const cleanEvmHash = rawHash.split('-')[0];

  const isStellar = tx.chain === 'STELLAR' || tx.chain === 'XLM' || tx.sender?.startsWith('G') || Boolean(rawTx.transaction_hash) || (rawTx._links?.self?.href && rawTx._links.self.href.includes('horizon'));
  if (isStellar) return { chainName: 'STELLAR', nativeCurrency: 'XLM', feeDisplay: `${(parseInt(rawTx.transaction?.fee_charged || rawTx.fee_charged || 100, 10) / 10000000).toFixed(7)} XLM`, ledgerLabel: 'LEDGER SEQUENCE', ledgerValue: rawTx.transaction?.ledger || rawTx.ledger || tx.ledgerIndex || 'N/A', explorerUrl: `https://stellar.expert/explorer/public/tx/${rawHash}` };

  const isHedera = tx.chain === 'HBAR' || tx.sender?.startsWith('0.0.');
  if (isHedera) return { chainName: 'HBAR', nativeCurrency: 'HBAR', feeDisplay: `${(parseInt(rawTx.charged_tx_fee || 100000, 10) / 100000000).toFixed(4)} HBAR`, ledgerLabel: 'CONSENSUS TIMESTAMP', ledgerValue: rawTx.consensus_timestamp || 'N/A', explorerUrl: `https://hashscan.io/mainnet/transaction/${rawHash.split('-').slice(0, 3).join('-')}` };

  const isXdc = tx.chain === 'XDC' || tx.sender?.startsWith('xdc');
  if (isXdc) return { chainName: 'XDC', nativeCurrency: 'XDC', feeDisplay: '0.00005 XDC', ledgerLabel: 'BLOCK NUMBER', ledgerValue: tx.ledgerIndex || (rawTx.blockNumber ? parseInt(rawTx.blockNumber, 16) : 'N/A'), explorerUrl: `https://xdcscan.com/tx/${cleanEvmHash}` };

  const isFlare = tx.chain === 'FLARE' || tx.chain === 'FLR' || tx.sender?.startsWith('flr');
  if (isFlare) return { chainName: 'FLARE', nativeCurrency: 'FLR', feeDisplay: '0.001 FLR', ledgerLabel: 'BLOCK NUMBER', ledgerValue: tx.ledgerIndex || (rawTx.blockNumber ? parseInt(rawTx.blockNumber, 16) : 'N/A'), explorerUrl: `https://flare-explorer.flare.network/tx/${cleanEvmHash}` };

  return { chainName: 'XRPL', nativeCurrency: 'XRP', feeDisplay: `${(parseInt(rawTx.tx_json?.Fee || rawTx.Fee || 12, 10) / 1000000).toFixed(6)} XRP`, ledgerLabel: 'LEDGER INDEX', ledgerValue: rawTx.tx_json?.ledger_index || rawTx.ledger_index || tx.ledgerIndex || 'N/A', explorerUrl: `https://xrpscan.com/tx/${rawHash}` };
};

const getMainnetExplorerUrl = (chain, hash) => {
  if (!hash || !chain) return '#';
  let cleanHash = chain.toUpperCase() === 'HBAR' ? hash.split('-').slice(0, 3).join('-') : hash;
  const EXPLORERS = { 'HBAR': `https://hashscan.io/mainnet/transaction/${cleanHash}`, 'XRPL': `https://xrpscan.com/tx/${cleanHash}`, 'XRP': `https://xrpscan.com/tx/${cleanHash}`, 'XLM': `https://stellar.expert/explorer/public/tx/${cleanHash}`, 'STELLAR': `https://stellar.expert/explorer/public/tx/${cleanHash}`, 'XDC': `https://xdcscan.com/tx/${cleanHash}`, 'FLARE': `https://flare-explorer.flare.network/tx/${cleanHash}`, 'FLR': `https://flare-explorer.flare.network/tx/${cleanHash}` };
  return EXPLORERS[chain.toUpperCase()] || `https://xrpscan.com/tx/${cleanHash}`;
};

// ==========================================
// ISOLATED SUB-COMPONENTS
// ==========================================

// 🖼️ NFT Image Engine (Fixed State Update Bug, Burn Support, & Dead Link Catcher)
const ThumbnailImage = React.memo(({ alt, nftId, ipfsUri, isBurned }) => {
  const [assetData, setAssetData] = useState(null);
  const [imgError, setImgError] = useState(false); // 🚀 1. State to track dead IPFS links
  const [retries, setRetries] = useState(0);

  useEffect(() => {
    if (isBurned) return;
    setImgError(false);
    setRetries(0);


    let rawUrl = '';
    if (DIRECT_NFT_OVERRIDES && DIRECT_NFT_OVERRIDES[nftId]) {
      const override = DIRECT_NFT_OVERRIDES[nftId];
      if (override && override.image) rawUrl = override.image;
    }
    if (!rawUrl && ipfsUri) rawUrl = ipfsUri;

    if (rawUrl) {
      let cleanUrl = String(rawUrl).trim().replace(/\0/g, '');
      if (cleanUrl.includes('seagull-xlm.xyz/ipfs/')) cleanUrl = cleanUrl.replace('/ipfs/', '/thumb/');
      else if (cleanUrl.startsWith('ipfs://')) cleanUrl = `https://seagull-xlm.xyz/thumb/${cleanUrl.replace('ipfs://', '')}`;
      else if (/^(Qm[1-9A-HJ-NP-Za-km-z]{44}|bafy[a-z0-9]{55})/i.test(cleanUrl)) cleanUrl = `https://seagull-xlm.xyz/thumb/${cleanUrl}`;
      setAssetData(cleanUrl);
    } else {
      setAssetData(null);
    }
  }, [nftId, ipfsUri, isBurned]);

 const handleImageError = () => {
    if (retries < 2) {
      setTimeout(() => {
        setRetries(r => r + 1);
      }, 1500); // Wait 1.5s, then try fetching again
    } else {
      setImgError(true);
    }
  };

  // 🚀 FIRE EMOJI FOR ON-CHAIN BURN TRANSACTIONS
  if (isBurned) {
    return (
      <div style={{ width: '100%', height: '100%', background: 'rgba(255, 51, 102, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <span style={{ fontSize: '16px', filter: 'drop-shadow(0 0 5px #ff3366)' }}>🔥</span>
      </div>
    );
  }

  if (!assetData) return <div style={{ width: '100%', height: '100%', background: '#0a0a0a', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><span style={{ color: '#444', fontSize: '9px', fontFamily: 'monospace' }}>NO ASSET</span></div>;

  // 🚀 2. CLEAN FALLBACK FOR DEAD/BURNT IPFS LINKS (Kills the ugly browser icon)
  if (imgError) {
    return (
      <div style={{ width: '100%', height: '100%', background: 'rgba(255, 51, 102, 0.05)', border: '1px solid rgba(255, 51, 102, 0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <span style={{ color: '#ff3366', fontSize: '7px', fontFamily: 'monospace', fontWeight: 'bold' }}>🔥</span>
      </div>
    );
  }

 // Append a cache-busting timestamp if it's a retry attempt
  const retrySuffix = retries > 0 ? `?retry=${retries}` : '';

  if (/\.(mp4|webm|mov)(\?.*)?$/i.test(assetData)) return <video src={assetData} autoPlay loop muted playsInline style={{ width: '100%', height: '100%', objectFit: 'cover', border: 'none' }} onError={() => setImgError(true)} />;

  // 🚀 3. ADD onError LISTENER TO TRIGGER THE CLEAN FALLBACK
  return <img src={`${assetData}${retrySuffix}`} alt={alt || ''} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover', border: 'none' }} onError={handleImageError} />;
});



// ==========================================
// VAULT AUTHENTICATION & XRPL UTILITIES
// ==========================================
const XRPL_NODES = [
  'wss://xrplcluster.com',
  'wss://s1-clio.ripple.com',
  'wss://s2-clio.ripple.com',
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

const getPrfSalt = () => {
  const salt = new Uint8Array(32);
  salt.set(new TextEncoder().encode("seagull_vault_static_salt_000000"));
  return salt;
};

const authenticateBiometricVault = async () => {
  const credentialIdB64 = localStorage.getItem('webauthn_credential_id');
  if (!credentialIdB64) throw new Error("No hardware credential bound to this device.");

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
    throw new Error("Hardware authenticator failed to evaluate PRF extension.");
  }

  const prfBytes = new Uint8Array(extensionResults.prf.results.first);
  return Array.from(prfBytes).map(b => b.toString(16).padStart(2, '0')).join('');
};

const getDecryptedMnemonic = async () => {
  const activeSession = sessionStorage.getItem('encrypted_secret');
  if (activeSession && activeSession.split(/\s+/).length >= 12) return activeSession;

  const credId = localStorage.getItem('webauthn_credential_id');
  const bioVault = localStorage.getItem('encrypted_secret_bio');
  if (window.PublicKeyCredential && credId && bioVault) {
    try {
      const derivedPrfKey = await authenticateBiometricVault();
      const bytes = CryptoJS.AES.decrypt(bioVault, derivedPrfKey);
      const decryptedMnemonic = bytes.toString(CryptoJS.enc.Utf8);
      if (decryptedMnemonic && decryptedMnemonic.split(/\s+/).length >= 12) {
        sessionStorage.setItem('encrypted_secret', decryptedMnemonic);
        return decryptedMnemonic;
      }
    } catch (e) {
      console.warn("Passkey PRF decryption skipped or failed, falling back to vault password.");
    }
  }

  const rawSecret = localStorage.getItem('encrypted_secret_pwd') || localStorage.getItem('encrypted_secret_bio');
  if (rawSecret && rawSecret.split(/\s+/).length >= 12) return rawSecret;

  const manualPwd = prompt("🔒 Vault Locked. Enter your Vault Password to authorize this transaction:");
  if (!manualPwd) throw new Error("Vault authorization cancelled.");

  try {
    const bytes = CryptoJS.AES.decrypt(rawSecret || sessionStorage.getItem('encrypted_secret') || '', manualPwd);
    const decrypted = bytes.toString(CryptoJS.enc.Utf8);
    if (decrypted && decrypted.split(/\s+/).length >= 12) {
      sessionStorage.setItem('encrypted_secret', decrypted);
      return decrypted;
    }
  } catch (e) {}

  const storedMnemonic = localStorage.getItem('secret') || sessionStorage.getItem('secret') || localStorage.getItem('seagull_mnemonic');
  if (storedMnemonic) return storedMnemonic;

  throw new Error("Vault locked or password required. Please unlock via main dashboard.");
};


// ==========================================
// MAIN EXPLORER COMPONENT
// ==========================================
  const SeagullExplorer = ({ standalone = false, userAddress = null, holdings = [], stakedHoldings = [], onInitiateStake, onUnstake, onClaim, showNotification }) => {
  const currentActiveUser = userAddress || localStorage.getItem('cached_xrpl_address') || localStorage.getItem('sovereign_local');
  const isUserLogged = Boolean(currentActiveUser && currentActiveUser !== 'GUEST_MODE');

  const [search, setSearch] = useState('');
  const [results, setResults] = useState(standalone ? [] : null);
  const [tokenAssets, setTokenAssets] = useState([]);
  const [nftAssets, setNftAssets] = useState([]);
  const [loading, setLoading] = useState(false);
  const [globalTxs, setGlobalTxs] = useState(() => {
    try { const cached = localStorage.getItem('seagull_cached_txs'); return cached ? JSON.parse(cached) : []; } catch (e) { return []; }
  });

  const [txPage, setTxPage] = useState(1);
  const [txTotalPages, setTxTotalPages] = useState(1);
  const [txTypeFilter, setTxTypeFilter] = useState('ALL');
  const [loadingTxs, setLoadingTxs] = useState(false);
  const [selectedTxDetail, setSelectedTxDetail] = useState(null);
  const [modalNftMedia, setModalNftMedia] = useState(null);
  const [loadingNftMedia, setLoadingNftMedia] = useState(false);
  const [globalMetrics, setGlobalMetrics] = useState({ sgcTopBalances: [], sgcshTopBalances: [] });
  const searchCache = useRef({});
  const [searchError, setSearchError] = useState('');

  const [stakedNftIds, setStakedNftIds] = useState(() => {
  try {
    const saved = localStorage.getItem(`btc_staked_tokens_${currentActiveUser}`);
    return saved ? JSON.parse(saved) : [];
  } catch (e) { return []; }
});
const [stakingModalAsset, setStakingModalAsset] = useState(null);

  const [marketModal, setMarketModal] = useState({ show: false, mode: '', targetAsset: null });
  const [modalInput, setModalInput] = useState('');
  const [actionLoading, setActionLoading] = useState(false);
  const [nftSuggestions, setNftSuggestions] = useState([]);

  const markerHistory = useRef([]);
  const currentMarkerRef = useRef(null);
  const [nextMarker, setNextMarker] = useState(null);

  const [appAlert, setAppAlert] = useState({ show: false, message: '', type: 'error' }); // 🚀 ADD THIS

  const [stakeSecondsElapsed, setStakeSecondsElapsed] = useState(0);

  const [fiatMatrix, setFiatMatrix] = useState({});
  const [fiatChanges, setFiatChanges] = useState({});


  const [activeTab, setActiveTab] = useState('transactions');
  const [sgcChainFilter, setSgcChainFilter] = useState('ALL');
  const [sgcshChainFilter, setSgcshChainFilter] = useState('ALL');
  const [sgcPage, setSgcPage] = useState(1);
  const [sgcshPage, setSgcshPage] = useState(1);
  const [expandedIndexVal, setExpandedIndexVal] = useState(null);
  const [activeIsoTxHash, setActiveIsoTxHash] = useState(null);
  const [ammChainFilter, setAmmChainFilter] = useState('');

  const [sortOrder, setSortOrder] = useState(() => localStorage.getItem('seagull_sort_order') || 'DESC');
  const [tokenTypeFilter, setTokenTypeFilter] = useState('ALL');
  const [txTotalCount, setTxTotalCount] = useState(0);

  // 🚀 1. ADD THIS REF TO TRACK THE ACTIVE DROPDOWN FILTER
  const activeFilterRef = useRef('ALL');
  useEffect(() => {
    activeFilterRef.current = tokenTypeFilter;
  }, [tokenTypeFilter]);

  const [minAmount, setMinAmount] = useState('');
  const [maxAmount, setMaxAmount] = useState('');
  const [debouncedMin, setDebouncedMin] = useState('');
  const [debouncedMax, setDebouncedMax] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const txQueryCache = useRef(new Map());
  const abortControllerRef = useRef(null);

  const [filterId, setFilterId] = useState('');

  const [isChainLocked, setIsChainLocked] = useState(false);
  const lockTimerRef = useRef(null);
  const [genesisModalTx, setGenesisModalTx] = useState(null);
 const STAKING_DESTINATION = 'rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf';
 const SEAGULL_COIN_HEX = '53656167756C6C43617368000000000000000000';
 const SGH_ISSUER = 'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK';


const sortOrderRef = useRef(sortOrder);
useEffect(() => { sortOrderRef.current = sortOrder; }, [sortOrder]);


  // 🚀 LISTEN FOR GALLERY UPDATES
  useEffect(() => {
    const syncExplorerStakes = () => {
      try {
        const saved = localStorage.getItem(`btc_staked_tokens_${currentActiveUser}`);
        if (saved) setStakedNftIds(JSON.parse(saved));
      } catch(e){}
    };
    window.addEventListener('seagull_stakes_updated', syncExplorerStakes);
    window.addEventListener('storage', syncExplorerStakes);
    return () => {
      window.removeEventListener('seagull_stakes_updated', syncExplorerStakes);
      window.removeEventListener('storage', syncExplorerStakes);
    };
  }, [currentActiveUser]);


  // Sync Preferences
  useEffect(() => { localStorage.setItem('seagull_sort_order', sortOrder); }, [sortOrder]);
  useEffect(() => { localStorage.setItem('seagull_token_filter', tokenTypeFilter); }, [tokenTypeFilter]);

  // Safe Debounce
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedMin(minAmount);
      setDebouncedMax(maxAmount);
    }, 400);
    return () => clearTimeout(handler);
  }, [minAmount, maxAmount]);

  // Modal Media Fetcher
  useEffect(() => {
    const fetchMediaForModal = async () => {
      if (!selectedTxDetail || !selectedTxDetail.nftTokenId) return setModalNftMedia(null);
      setLoadingNftMedia(true);
      try {
        const res = await axios.get(`/api/nft-media/${selectedTxDetail.nftTokenId}`);
        if (res.data && res.data.success) setModalNftMedia(res.data);
        else setModalNftMedia(null);
      } catch (err) { setModalNftMedia(null); }
      finally { setLoadingNftMedia(false); }
    };
    fetchMediaForModal();
  }, [selectedTxDetail]);

    useEffect(() => {
    const socket = io(process.env.REACT_APP_BACKEND_URL || window.location.origin, {
      path: '/socket.io/',
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 3000,
      timeout: 20000
    });

    socket.on('connect', () => {
      console.log('⚡ Connected to live explorer socket feed');
      socket.emit('subscribe_feed', 'ALL');
    });

    socket.on('disconnect', (reason) => {
      console.warn(`⚠️ Socket disconnected: ${reason}. Attempting reconnect...`);
    });

    socket.on('connect_error', (err) => {
      console.warn('⚠️ Socket connection error, retrying...', err.message);
    });

        socket.on('new_transaction', (newTx) => {
      setGlobalTxs((prevTxs) => {
        const currentFilter = activeFilterRef.current;

        if (currentFilter !== 'ALL') {
          const targetChain = currentFilter.split('-')[0];
          const targetToken = currentFilter.includes('SGCSH') ? 'SeagullCash' : 'SeagullCoin';

          if (newTx.chain !== targetChain || newTx.currency !== targetToken) {
            return prevTxs;
          }
        }

        if (prevTxs.some(tx => tx.hash === newTx.hash)) return prevTxs;

        // 🚀 FIX: Do not shove live transactions to the top if user is looking at OLDEST
        if (sortOrderRef.current === 'ASC') return prevTxs;

        const updatedList = [newTx, ...prevTxs];
        if (updatedList.length > 15) updatedList.pop();

        setTxTotalCount(count => count + 1);
        return updatedList;
      });
    });


    return () => {
      socket.disconnect();
    };
  }, []);

useEffect(() => {
    const fetchPrices = async () => {
      try {
        const res = await axios.get('https://seagull-xlm.xyz/api/prices/live-matrix');
        if (res.data?.success && res.data?.pairs) {
          setFiatMatrix(res.data.pairs);
          if (res.data.changes) setFiatChanges(res.data.changes);
        }
      } catch (e) {}
    };
    fetchPrices();
    const priceInterval = setInterval(fetchPrices, 60000);
    return () => clearInterval(priceInterval);
  }, []);

useEffect(() => {
  let timer;
  if (stakingModalAsset) {
    const nftId = String(stakingModalAsset.nftId || stakingModalAsset.id || stakingModalAsset.NFTokenID || '');
    const activeAddr = currentActiveUser;

    let liveGlobalStakes = [];
    try {
      liveGlobalStakes = JSON.parse(localStorage.getItem(`btc_staked_tokens_${activeAddr}`)) || [];
    } catch (e) {}

    // 🚀 THE SYNC FIX: Ignore uppercase/lowercase so Explorer finds the Gallery's exact timestamp
    const globalRecord = liveGlobalStakes.find(n =>
      String(n.id || n.nft_id || n.NFTokenID || n.nftId).toLowerCase() === nftId.toLowerCase()
    );

    let stakingRecordTime = globalRecord?.stakedAt || stakingModalAsset.stakedAt;

    if (!stakingRecordTime) {
      const fallbackKey = `persistent_stake_time_${nftId}`;
      const savedFallback = localStorage.getItem(fallbackKey);
      if (savedFallback) {
        stakingRecordTime = parseInt(savedFallback, 10);
      } else {
        stakingRecordTime = Date.now();
        localStorage.setItem(fallbackKey, stakingRecordTime.toString());
      }
    }

    const updateElapsed = () => {
      setStakeSecondsElapsed(Math.max(0, Math.floor((Date.now() - stakingRecordTime) / 1000)));
    };

    updateElapsed();
    timer = setInterval(updateElapsed, 1000);
  } else {
    setStakeSecondsElapsed(0);
  }
  return () => clearInterval(timer);
}, [stakingModalAsset, currentActiveUser]);



  // Global Metrics Initialization
  useEffect(() => {
    const fetchGlobalMetricsOnLoad = async () => {
      const cachedRichlist = sessionStorage.getItem('cached_richlist');
      if (cachedRichlist) {
        try {
          const parsed = JSON.parse(cachedRichlist);
          setGlobalMetrics({ sgcTopBalances: sanitizeAndMergeWhales(parsed.sgcTopBalances), sgcshTopBalances: sanitizeAndMergeWhales(parsed.sgcshTopBalances) });
        } catch (e) {}
      }
      try {
        const res = await axios.get('/api/explorer/scout/richlist-preload');
        if (res.data && res.data.richlist) {
          const cleanedRichlist = { sgcTopBalances: sanitizeAndMergeWhales(res.data.richlist.sgcTopBalances), sgcshTopBalances: sanitizeAndMergeWhales(res.data.richlist.sgcshTopBalances) };
          setGlobalMetrics(cleanedRichlist);
          sessionStorage.setItem('cached_richlist', JSON.stringify(cleanedRichlist));
        }
      } catch (err) {}
    };
    fetchGlobalMetricsOnLoad();
  }, []);

  const resolveNftMetadata = async (tokenUri, fallbackMeta = {}) => {
  if (!tokenUri) return fallbackMeta;
  try {
    let uriString = tokenUri;
    if (/^[0-9A-Fa-f]+$/.test(tokenUri)) {
      uriString = new TextDecoder().decode(new Uint8Array(tokenUri.match(/.{1,2}/g).map(byte => parseInt(byte, 16))));
    }
    let fetchUrl = uriString.trim();
    if (fetchUrl.startsWith('ipfs://')) fetchUrl = `https://seagull-xlm.xyz/ipfs/${fetchUrl.replace('ipfs://', '')}`;
    else if (fetchUrl.includes('/ipfs/')) fetchUrl = `https://seagull-xlm.xyz/ipfs/${fetchUrl.substring(fetchUrl.indexOf('/ipfs/') + 6)}`;

    // 🚀 CACHE CHECK: Stop network spam
    if (metadataCache.has(fetchUrl)) return metadataCache.get(fetchUrl);

    const response = await fetch(fetchUrl);
    if (response.ok) {
      const jsonMeta = await response.json();
      const finalResult = {
        name: jsonMeta.name || fallbackMeta.name || 'Ecosystem Asset',
        image: jsonMeta.image ? (jsonMeta.image.startsWith('ipfs://') ? `https://seagull-xlm.xyz/ipfs/${jsonMeta.image.replace('ipfs://', '')}` : jsonMeta.image) : fallbackMeta.image,
        description: jsonMeta.description || '',
        attributes: jsonMeta.attributes || []
      };

      // 🚀 SAVE TO CACHE
      metadataCache.set(fetchUrl, finalResult);
      return finalResult;
    }
  } catch (err) {}
  return fallbackMeta;
};

const handleOpenMarketModal = (mode, asset) => {
    setMarketModal({ show: true, mode, targetAsset: asset });
    setModalInput('');
  };


  const handleCancelOffer = async (asset) => {
    if (!asset.sellOfferIndex) return;
    setActionLoading(true);
    try {
      const mnemonic = await getDecryptedMnemonic();
      const client = await connectWithNodeFallback();
      const wallet = xrpl.Wallet.fromMnemonic(mnemonic);

      const tx = {
        TransactionType: "NFTokenCancelOffer",
        Account: wallet.address,
        NFTokenOffers: [asset.sellOfferIndex]
      };

      const prepared = await client.autofill(tx);
      const signed = wallet.sign(prepared);
      const result = await client.submitAndWait(signed.tx_blob);

      if (result.result.meta.TransactionResult !== "tesSUCCESS") {
        throw new Error(result.result.meta.TransactionResult);
      }

      setAppAlert({ show: true, message: 'Success: Listing cancelled successfully!', type: 'success' });
      await handleSearch(asset.nftId);
      await client.disconnect();
    } catch (err) {
      setAppAlert({ show: true, message: `Transaction Failed: ${err.message}`, type: 'error' });
    } finally {
      setActionLoading(false);
    }
  };


 const handleDirectBuy = async (asset) => {
    setActionLoading(true);
    try {
      const mnemonic = await getDecryptedMnemonic();
      const client = await connectWithNodeFallback();
      const wallet = xrpl.Wallet.fromMnemonic(mnemonic);

      const sellOfferIdx = asset.sellOfferIndex;
      if (!sellOfferIdx) throw new Error("No active sell offer index found on this asset.");

      const accountInfo = await client.request({
        command: 'account_info',
        account: wallet.address,
        ledger_index: 'validated'
      });

      const balanceDrops = BigInt(accountInfo.result.account_data.Balance);
      let costDrops = 0n;

      // Parse list price safely
      if (asset.listPrice) {
        const numericXrp = parseFloat(asset.listPrice.replace(' XRP', ''));
        if (!isNaN(numericXrp)) costDrops = BigInt(Math.floor(numericXrp * 1000000));
      }

      const safetyBufferDrops = 200000n;
      if (balanceDrops < (costDrops + safetyBufferDrops)) {
        const requiredXrp = (Number(costDrops + safetyBufferDrops) / 1000000).toFixed(2);
        const currentXrp = (Number(balanceDrops) / 1000000).toFixed(2);
        throw new Error(`Insufficient funds: Need ${requiredXrp} XRP, balance is ${currentXrp} XRP.`);
      }

      const tx = {
        TransactionType: "NFTokenAcceptOffer",
        Account: wallet.address,
        NFTokenSellOffer: sellOfferIdx
      };

      const prepared = await client.autofill(tx);
      const signed = wallet.sign(prepared);
      const result = await client.submitAndWait(signed.tx_blob);

      if (result.result.meta.TransactionResult !== "tesSUCCESS") {
        throw new Error(result.result.meta.TransactionResult);
      }

      setSearchError('');
      setAppAlert({ show: true, message: 'Success: NFT purchased successfully!', type: 'success' });
      await handleSearch(asset.nftId);

      await client.disconnect();
    } catch (err) {
      setAppAlert({ show: true, message: `Transaction Failed: ${err.message}`, type: 'error' });
    } finally {
      setActionLoading(false);
    }
  };


 // 1. INITIATE STAKE
const handleExplorerStake = async (asset) => {
  setActionLoading(true);
  try {
    const mnemonic = await getDecryptedMnemonic();
    const client = await connectWithNodeFallback();
    const wallet = xrpl.Wallet.fromMnemonic(mnemonic);

    const tx = {
      TransactionType: "NFTokenCreateOffer",
      Account: wallet.address,
      NFTokenID: asset.nftId,
      Destination: STAKING_DESTINATION,
      Amount: "0",
      Flags: 1
    };

    const prepared = await client.autofill(tx);
    const signed = wallet.sign(prepared);
    const result = await client.submitAndWait(signed.tx_blob);

    if (result.result.meta.TransactionResult !== "tesSUCCESS") {
      throw new Error(result.result.meta.TransactionResult);
    }

    // 🔗 SYNC STATE WITH NFT GALLERY
    const newStakedRecord = { ...asset, stakedAt: Date.now(), isStaked: true, id: asset.nftId };
    const nextStaked = [...stakedNftIds, newStakedRecord];
        setStakedNftIds(nextStaked);
    localStorage.setItem(`btc_staked_tokens_${currentActiveUser}`, JSON.stringify(nextStaked));
    window.dispatchEvent(new Event('seagull_stakes_updated'));

    setAppAlert({ show: true, message: 'Success: NFT successfully staked to treasury!', type: 'success' });
    await handleSearch(asset.nftId);
    await client.disconnect();
  } catch (err) {
    setAppAlert({ show: true, message: `Stake failed: ${err.message}`, type: 'error' });
  } finally {
    setActionLoading(false);
  }
};

// 2. CLAIM REWARDS
const handleExplorerClaim = async ({ nftId, earnedRewards }) => {
  setActionLoading(true);
  try {
    const activeAddr = currentActiveUser;
    if (!activeAddr || activeAddr === 'GUEST_MODE') {
      throw new Error("Wallet not connected. Connect your wallet to claim rewards.");
    }

    const client = await connectWithNodeFallback();
    try {
      let isEscrowed = false;
      let marker = undefined;
      do {
        const treasuryRes = await client.request({
          command: 'account_nfts',
          account: STAKING_DESTINATION,
          limit: 400,
          marker
        });
        const nfts = treasuryRes?.result?.account_nfts || [];
        if (nfts.some(n => (n.nft_id || n.NFTokenID) === nftId)) {
          isEscrowed = true;
          break;
        }
        marker = treasuryRes?.result?.marker;
      } while (marker);

      if (!isEscrowed) {
        throw new Error("Validation Failed: Asset is not actively escrowed in the staking treasury wallet.");
      }
    } finally {
      await client.disconnect();
    }

    // 🚀 FIXED: Using axios with the required auth headers
    const response = await axios.post('/api/claim', {
      userAddress: activeAddr,
      earnedRewards: earnedRewards,
      currencyHex: SEAGULL_COIN_HEX,
      nftId: nftId
    }, {
      headers: {
        'Content-Type': 'application/json',
        'X-Wallet-Address': activeAddr || 'GUEST_MODE'
      }
    });

    if (!response.data || !response.data.success) {
      throw new Error(response.data.error || 'Server failed to process claim payout.');
    }

    // 🔗 SYNC STATE WITH NFT GALLERY
    const nextStaked = stakedNftIds.map(n => {
      if ((n.id || n.nft_id || n.NFTokenID || n.nftId) === nftId) {
        return { ...n, stakedAt: Date.now() };
      }
      return n;
    });
    setStakedNftIds(nextStaked);
    localStorage.setItem(`btc_staked_tokens_${activeAddr}`, JSON.stringify(nextStaked));
    window.dispatchEvent(new Event('seagull_stakes_updated'));

    setAppAlert({ show: true, message: `Successfully claimed ${earnedRewards} SeagullCash (SGH)!`, type: 'success' });
  } catch (err) {
    // 🚀 PROTECTED CATCH: Only wipe local state if explicitly missing from treasury
    if (err.message && err.message.includes("not actively escrowed")) {
      const stuckNft = stakedNftIds.find(n => (n.id || n.nft_id || n.NFTokenID || n.nftId) === nftId);
      if (stuckNft) {
        const activeAddr = currentActiveUser;
        const nextStaked = stakedNftIds.filter(n => (n.id || n.nft_id || n.NFTokenID || n.nftId) !== nftId);
        setStakedNftIds(nextStaked);
        localStorage.setItem(`btc_staked_tokens_${activeAddr}`, JSON.stringify(nextStaked));
        window.dispatchEvent(new Event('seagull_stakes_updated'));
      }
    }
    setAppAlert({ show: true, message: `Claim failed: ${err.response?.data?.error || err.message}`, type: 'error' });
  } finally {
    setActionLoading(false);
  }
};

// 3. UNSTAKE & WITHDRAW
const handleExplorerUnstake = async ({ nftId, earnedRewards }) => {
  setActionLoading(true);
  try {
    const activeAddr = currentActiveUser;
    if (!activeAddr || activeAddr === 'GUEST_MODE') {
      throw new Error("Wallet not connected. Connect your wallet to unstake.");
    }

    const client = await connectWithNodeFallback();
    try {
      let isEscrowed = false;
      let marker = undefined;
      do {
        const treasuryRes = await client.request({
          command: 'account_nfts',
          account: STAKING_DESTINATION,
          limit: 400,
          marker
        });
        const nfts = treasuryRes?.result?.account_nfts || [];
        if (nfts.some(n => (n.nft_id || n.NFTokenID) === nftId)) {
          isEscrowed = true;
          break;
        }
        marker = treasuryRes?.result?.marker;
      } while (marker);

      if (!isEscrowed) {
        throw new Error("Validation Failed: Asset is not actively escrowed in the staking treasury wallet.");
      }
    } finally {
      await client.disconnect();
    }

    // 🚀 FIXED: Using axios with the required auth headers
    const response = await axios.post('/api/unstake', {
      nftId: nftId,
      userAddress: activeAddr,
      earnedRewards: earnedRewards
    }, {
      headers: {
        'Content-Type': 'application/json',
        'X-Wallet-Address': activeAddr || 'GUEST_MODE'
      }
    });

    if (!response.data || !response.data.success) {
      throw new Error(response.data.error || 'Server failed to process unstake offer.');
    }

    // 🔗 SYNC STATE WITH NFT GALLERY
    const nextStaked = stakedNftIds.filter(n => (n.id || n.nft_id || n.NFTokenID || n.nftId) !== nftId);
    setStakedNftIds(nextStaked);
    localStorage.setItem(`btc_staked_tokens_${activeAddr}`, JSON.stringify(nextStaked));
    window.dispatchEvent(new Event('seagull_stakes_updated'));

    setAppAlert({ show: true, message: 'NFT successfully unstaked and returned to vault!', type: 'success' });
    await handleSearch(nftId);
  } catch (err) {
    // 🚀 PROTECTED CATCH: Leaves the UI lock intact on random network drops
    setAppAlert({ show: true, message: `Unstake failed: ${err.response?.data?.error || err.message}`, type: 'error' });
  } finally {                                                                                                                                                 setActionLoading(false);
  }
};



    const executeExplorerMarketAction = async () => {
    if (!marketModal.targetAsset) return;
    const { mode, targetAsset } = marketModal;
    const nftId = targetAsset.nftId;

    setActionLoading(true);
    try {
      const mnemonic = await getDecryptedMnemonic();
      const client = await connectWithNodeFallback();
      const wallet = xrpl.Wallet.fromMnemonic(mnemonic);

      let tx = {};
      const parsedInput = parseFloat(modalInput);
      const amountInDrops = !isNaN(parsedInput) ? BigInt(Math.floor(parsedInput * 1000000)).toString() : "0";

      let liveOwner = null;
      try {
        const res = await axios.get(`https://api.xrpscan.com/api/v1/nft/${nftId}`);
        if (res.data && res.data.owner) liveOwner = res.data.owner;
      } catch (e) {}

      if (!liveOwner) {
        try {
          const nftInfo = await client.request({ command: 'nft_info', nft_id: nftId });
          if (nftInfo?.result?.owner) liveOwner = nftInfo.result.owner;
        } catch (err) {}
      }
      liveOwner = liveOwner || targetAsset.issuer || 'rftc7W745AzRikYjWDn669nCE4CNNttzcz';

      if (mode === 'SELL') {
        if (amountInDrops === "0") throw new Error("Please enter a valid price greater than 0 XRP.");
        tx = {
          TransactionType: "NFTokenCreateOffer",
          Account: wallet.address,
          NFTokenID: nftId,
          Amount: amountInDrops,
          Flags: 1
        };
      } else if (mode === 'OFFER') {
        if (amountInDrops === "0") throw new Error("Please enter a valid offer amount.");
        tx = {
          TransactionType: "NFTokenCreateOffer",
          Account: wallet.address,
          NFTokenID: nftId,
          Owner: liveOwner,
          Amount: amountInDrops,
          Flags: 0
        };
      } else if (mode === 'TRANSFER') {
        if (!modalInput || !modalInput.trim().startsWith('r')) throw new Error("Invalid destination XRPL address.");
        tx = {
          TransactionType: "NFTokenCreateOffer",
          Account: wallet.address,
          NFTokenID: nftId,
          Amount: "0",
          Destination: modalInput.trim(),
          Flags: 1
        };
      }                                                                                                                                                   
      const prepared = await client.autofill(tx);
      const signed = wallet.sign(prepared);
      const result = await client.submitAndWait(signed.tx_blob);

      if (result.result.meta.TransactionResult !== "tesSUCCESS") {
        throw new Error(result.result.meta.TransactionResult);
      }

      setSearchError('');
      setAppAlert({ show: true, message: `Success: ${mode} transaction completed on-chain!`, type: 'success' });
      setMarketModal({ show: false, mode: '', targetAsset: null });
      setModalInput('');

      await handleSearch(nftId);
      await client.disconnect();
    } catch (err) {
      setAppAlert({ show: true, message: `Transaction Failed: ${err.message}`, type: 'error' });
    } finally {
      setActionLoading(false);
    }
  };

   // 🚀 1. CACHE REF FOR INSTANT ZERO-LATENCY RESPONSE

  const fetchGlobalTransactions = async (marker = null, type = 'ALL', token = 'ALL', sort = 'DESC', minAmt = '', maxAmt = '', startDate = '', endDate = '', idFilter = '', isSilent = false, isPrev = false) => {
    // Cancel any ongoing inflight request to prevent request queuing/lag
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    abortControllerRef.current = new AbortController();

    if (!isSilent) setLoadingTxs(true);
    if (!marker) setGlobalTxs([]);

    try {
      let apiTokenParam = 'ALL';
      let apiChainParam = 'ALL';

      if (token && token !== 'ALL') {
        const parts = token.split('-');
        apiChainParam = parts[0] || 'ALL';
        const tokenSuffix = parts[1] || '';
        if (tokenSuffix === 'SGC') apiTokenParam = 'SeagullCoin';
        else if (tokenSuffix === 'SGCSH') apiTokenParam = 'SeagullCash';
        else apiTokenParam = token;
      }

      if (type === 'AMM' && ammChainFilter) {
        apiChainParam = ammChainFilter;
      }

      const requestUrl = `/api/explorer/transactions?limit=15&type=${type}&token=${encodeURIComponent(apiTokenParam)}&chain=${apiChainParam}&sort=${sort}&minAmt=${minAmt}&maxAmt=${maxAmt}&startDate=${startDate}&endDate=${endDate}&searchId=${idFilter}${marker ? `&marker=${marker}` : ''}`;

      // Check memory cache first for instant load
      if (!marker && txQueryCache.current.has(requestUrl)) {
        const cachedData = txQueryCache.current.get(requestUrl);
        setGlobalTxs(cachedData.transactions);
        setNextMarker(cachedData.nextMarker);
        if (!isSilent) setLoadingTxs(false);
        setIsChainLocked(false);
        return;
      }

      const res = await axios.get(requestUrl, { signal: abortControllerRef.current.signal });

      if (res.data && res.data.success) {
        const newTxs = res.data.transactions || [];

        if (newTxs && newTxs.length > 0) {
          newTxs.sort((a, b) => {
            const timeA = new Date(a.timestamp || 0).getTime();
            const timeB = new Date(b.timestamp || 0).getTime();
            if (!isNaN(timeA) && !isNaN(timeB) && timeA !== timeB) {
              return sort === 'DESC' ? timeB - timeA : timeA - timeB;
            }
            return sort === 'DESC'
              ? (b.ledgerIndex || 0) - (a.ledgerIndex || 0)
              : (a.ledgerIndex || 0) - (b.ledgerIndex || 0);
          });
        }

        setGlobalTxs(newTxs);
        setNextMarker(res.data.nextMarker || null);

        // Save to memory cache
        if (!marker) {
          txQueryCache.current.set(requestUrl, { transactions: newTxs, nextMarker: res.data.nextMarker || null });
          // Limit cache size to prevent memory bloat
          if (txQueryCache.current.size > 50) {
            const firstKey = txQueryCache.current.keys().next().value;
            txQueryCache.current.delete(firstKey);
          }
        }

        if (marker && !isPrev && currentMarkerRef.current !== marker) {
          markerHistory.current.push(currentMarkerRef.current);
        } else if (!marker && !isPrev) {
          markerHistory.current = [];
        }
        currentMarkerRef.current = marker;

        try { localStorage.setItem('seagull_cached_txs', JSON.stringify(newTxs)); } catch (e) {}
      }
    } catch (err) {
      if (!axios.isCancel(err)) {
        console.warn("⚠️ Sync deferred, maintaining current table view.");
      }
    } finally {
      if (!isSilent) setLoadingTxs(false);
      setIsChainLocked(false);
    }
  };



useEffect(() => {
    if (activeTab === 'transactions') {
      setTxPage(1);
      currentMarkerRef.current = null;
      markerHistory.current = [];
      fetchGlobalTransactions(null, txTypeFilter, tokenTypeFilter, sortOrder, debouncedMin, debouncedMax, startDate, endDate, filterId, false);
    }
  }, [activeTab, txTypeFilter, tokenTypeFilter, sortOrder, debouncedMin, debouncedMax, startDate, endDate, filterId, ammChainFilter]);





   const handleSearch = async (overrideAddress = null) => {
    const rawAddress = typeof overrideAddress === 'string' ? overrideAddress : search;
    if (!rawAddress || !rawAddress.trim()) return;

    const typedQuery = rawAddress.trim();
    let targetAddress = typedQuery;
    setSearchError('');
    setNftSuggestions([]); // Close dropdown on search

    // 🚀 NAME-TO-ID REVERSE LOOKUP (Keeps typed text intact)
    if (DIRECT_NFT_OVERRIDES && typeof DIRECT_NFT_OVERRIDES === 'object') {                                                                                     const lowerQuery = targetAddress.toLowerCase();
      const matchedNftId = Object.keys(DIRECT_NFT_OVERRIDES).find(nftId => {
        const item = DIRECT_NFT_OVERRIDES[nftId];
        return item && item.name && item.name.toLowerCase().includes(lowerQuery);
      });
      if (matchedNftId) {
        targetAddress = matchedNftId;                                                                                                                           }
    }

    const isValidFormat = targetAddress.startsWith('r') || targetAddress.startsWith('G') || targetAddress.startsWith('0.0.') || targetAddress.startsWith('xdc') || targetAddress.startsWith('0x') || targetAddress.includes('-') || targetAddress.includes('@') || /^[a-fA-F0-9]{32,}$/.test(targetAddress);
                                                                                                                                                             if (!isValidFormat && targetAddress.length < 15) {
  setSearchError("⚠️ Invalid address, transaction hash, or NFToken ID format.");
  return;
}


    setSearch(targetAddress);
    setExpandedIndexVal(null);
    setActiveIsoTxHash(null);
                                                                                                                                                                  // 🎯 STRICT TYPE DETECTION: Prevent hashes and NFToken IDs from crossing wires
    const isNftTokenId = targetAddress.length === 64 && targetAddress.startsWith('0008');
    const isTxHash = /^[a-fA-F0-9]{64}$/.test(targetAddress) && !isNftTokenId;
    const isLikelyHashOrId = targetAddress.length >= 32 || targetAddress.startsWith('0x') || targetAddress.startsWith('G') || targetAddress.startsWith('0.0.') || targetAddress.includes('-') || targetAddress.includes('@') || /^\d{10}\.\d{1,9}$/.test(targetAddress) || /^[a-fA-F0-9]{32,}$/.test(targetAddress);

    if (isTxHash || isLikelyHashOrId) {
      setLoading(true);
      try {
        const endpoint = isNftTokenId ? `/api/nft-media/${encodeURIComponent(targetAddress)}` : `/api/explorer/resolve/${encodeURIComponent(targetAddress)}`;
        const res = await axios.get(endpoint, { timeout: 20000 });


        if (res.data && res.data.success) {
             if (isNftTokenId) {

            // 🚀 PASTE THE LIVE OWNER LOOKUP HERE:
            let realOwner = res.data.owner || res.data.account || res.data.issuer || 'N/A';
            try {
              const ownerRes = await axios.get(`https://api.xrpscan.com/api/v1/nft/${targetAddress}`, { timeout: 10000 });
              if (ownerRes.data && ownerRes.data.owner) {
                realOwner = ownerRes.data.owner;
              }
            } catch (e) {}


            const nftMeta = DIRECT_NFT_OVERRIDES?.[targetAddress] || { name: 'Sovereign Collectible', image: res.data.imageUrl || '' };
            const resolvedMeta = await resolveNftMetadata(nftMeta.image, nftMeta);

       let activeSellOffer = null;
            try {
              const client = await connectWithNodeFallback();

              // 🚀 FIX: Ask the live ledger exactly who owns it right now, bypassing XRPScan's cache delay
              try {
                const infoResp = await client.request({ command: 'nft_info', nft_id: targetAddress });
                if (infoResp?.result?.owner) {
                  realOwner = infoResp.result.owner;
                }
              } catch (e) {}

              const sellResp = await client.request({ command: 'nft_sell_offers', nft_id: targetAddress });
              const offers = sellResp?.result?.offers || [];

              // Now this filter matches the true, real-time owner (RL9Q), ignoring old ghost offers
              const validOffer = offers.find(offer => offer.owner === realOwner);

              if (validOffer) {
                activeSellOffer = validOffer;
              }

              await client.disconnect();
            } catch (e) {}


             // 🚀 Determine if it's locked by an external broker
            const localUserMatch = userAddress || localStorage.getItem('cached_xrpl_address') || localStorage.getItem('sovereign_local');
            const isBrokered = activeSellOffer && activeSellOffer.destination && activeSellOffer.destination !== localUserMatch;

            const listPriceXrp = activeSellOffer && typeof activeSellOffer.amount === 'string'
              ? `${Number(activeSellOffer.amount) / 1000000} XRP`
              : null;

              const mockNftAsset = [{
              chain: 'XRPL',
              name: resolvedMeta.name,
              balance: 1,
              symbol: 'NFT',
              issuer: res.data.issuer || 'Bored Seagull Ecosystem',
              owner: realOwner,
              uri: res.data.uri || '',
              nftId: targetAddress,
              image: resolvedMeta.image,
              description: resolvedMeta.description || res.data.description || '',
              attributes: resolvedMeta.attributes || res.data.attributes || [],
              listPrice: listPriceXrp,
              sellOfferIndex: activeSellOffer?.nft_offer_index || activeSellOffer?.index || null,
              isBrokered: isBrokered, // Passed to UI
              history: []
            }];


            setResults(mockNftAsset);
            setNftAssets(mockNftAsset);
            setTokenAssets([]);
            setActiveTab('nfts');
            setLoading(false);
            window.scrollTo({ top: 0, behavior: 'smooth' });
            return;
          }
        }


      } catch (err) {
        console.error("Lookup error:", err);
      } finally {
        setLoading(false);
      }
    }



    const registry = (typeof DIRECT_NFT_OVERRIDES === 'object' && DIRECT_NFT_OVERRIDES !== null) ? DIRECT_NFT_OVERRIDES : {};
    if (registry[targetAddress] || targetAddress.startsWith('ipfs://') || targetAddress.includes('seagull-xlm.xyz/ipfs/')) {
      const nftMeta = registry[targetAddress] || { name: 'Sovereign Asset', image: targetAddress };
      const resolvedMeta = await resolveNftMetadata(nftMeta.image, nftMeta);
            const mockNftAsset = [{ chain: 'XRPL', name: resolvedMeta.name, balance: 1, symbol: 'NFT', issuer: 'Bored Seagull Ecosystem', owner: registry[targetAddress]?.owner || 'N/A', uri: '', nftId: targetAddress, image: resolvedMeta.image, description: resolvedMeta.description || '', attributes: resolvedMeta.attributes || [], history: [] }];

      setResults(mockNftAsset);                                                                                                                                 setNftAssets(mockNftAsset);
      setTokenAssets([]);
      setActiveTab('nfts');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }



    if (searchCache.current[targetAddress]) {
      const cached = searchCache.current[targetAddress];
      setResults(cached.data);
      setTokenAssets(cached.tokens);
      setNftAssets(cached.nfts);

      setActiveTab(cached.tokens.length > 0 ? 'tokens' : (cached.nfts.length > 0 ? 'nfts' : 'transactions'));
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    setLoading(true);
    setResults([]);

            try {
      const res = await axios.get(`/api/explorer/scout/${encodeURIComponent(targetAddress)}`, { timeout: 20000 });
      if (res.data && res.data.success && (res.data.data?.length > 0 || res.data.richlist)) {
        let payloadData = res.data.data || [];
        const payloadRichlist = res.data.richlist;

                // 1. STELLAR CLEANUP (Remove spam, keep XLM and SGH)
        payloadData = payloadData.filter(item => {
          const symUpper = (item.symbol || '').toUpperCase();
          if (item.chain === 'STELLAR' || item.name?.includes('Stellar') || symUpper === 'XLM') {
             const isNative = symUpper === 'XLM';
             const isSGH = symUpper === 'SGH' || symUpper === 'SGCSH' || symUpper === 'SEAGULLCASH';
             return isNative || isSGH;
          }
          return true;
        });


        // 2. CHAIN FIXES & SGC-X20 OVERRIDE
        const processedData = payloadData.map(item => {
          let correctChain = item.chain;
          let correctName = item.name;
          const symUpper = (item.symbol || '').toUpperCase();

          // Fix missing chain tags
          if (!correctChain) {
            if (item.name?.includes('Stellar') || symUpper === 'XLM') correctChain = 'STELLAR';
            else if (item.name?.includes('Hedera') || symUpper === 'HBAR') correctChain = 'HBAR';
            else if (item.name?.includes('XDC')) correctChain = 'XDC';
            else if (item.name?.includes('Flare') || symUpper === 'FLR') correctChain = 'FLARE';
            else correctChain = 'XRPL';
          }

          // Force proper Stellar names instead of "Stellar Asset"
          if (correctChain === 'STELLAR') {
            if (symUpper === 'XLM') correctName = 'Stellar Network';
            if (symUpper === 'SGH' || symUpper === 'SGCSH' || symUpper === 'SEAGULLCASH') correctName = 'SeagullCash';
          }

          // Apply the unified SGC-X20 chain label
          if (['SGC', 'SGCN', 'SGH', 'SGCSH', 'SEAGULLCASH'].includes(symUpper) || (correctName || '').includes('Seagull')) {
            correctChain = 'SGC-X20';
          }

          if (item.symbol === 'NFT' || item.nftId) {
            const override = registry[item.nftId] || registry[targetAddress] || {};
            return { ...item, chain: correctChain, symbol: 'NFT', name: override.name || correctName || item.name, image: override.image || item.image || '', description: override.description || item.description || '', attributes: override.attributes || item.attributes || [] };
          }

          return { ...item, chain: correctChain, name: correctName };
        });



                const tokens = processedData.filter(item => item.symbol !== 'NFT');
        const nfts = processedData.filter(item => item === 'NFT' || item.symbol === 'NFT' || item.nftId);

        // 🚀 FORCE-INJECT NFTs FROM REGISTRY IF THE ADDRESS IS THE RECORDED OWNER
        if (DIRECT_NFT_OVERRIDES && typeof DIRECT_NFT_OVERRIDES === 'object') {
          Object.entries(DIRECT_NFT_OVERRIDES).forEach(([regNftId, meta]) => {
            if (meta.owner && meta.owner.toLowerCase() === targetAddress.toLowerCase()) {
              // Only push if it isn't already found by the backend
              if (!nfts.find(n => n.nftId === regNftId)) {
                nfts.push({
                  chain: 'XRPL',
                  symbol: 'NFT',
                  name: meta.name || 'Sovereign Asset',
                  image: meta.image || '',
                  description: meta.description || '',
                  nftId: regNftId,
                  owner: targetAddress,
                  attributes: meta.attributes || []
                });
              }
            }
          });
        }

        searchCache.current[targetAddress] = { data: processedData, tokens, nfts, richlist: payloadRichlist };

        setResults(processedData);
        setTokenAssets(tokens);
        setNftAssets(nfts);


        setActiveTab(tokens.length > 0 ? 'tokens' : (nfts.length > 0 ? 'nfts' : 'transactions'));
        window.scrollTo({ top: 0, behavior: 'smooth' });

      } else {
        setSearchError(`⚠️ Search failed for target: "${targetAddress}". Falling back to global transactions feed.`);
        setResults([]); setTokenAssets([]); setNftAssets([]); setActiveTab('transactions');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch (err) {
      setSearchError(`⚠️ Lookup failed or endpoint unreachable. Falling back to global transactions feed.`);
      setResults([]); setTokenAssets([]); setNftAssets([]); setActiveTab('transactions');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setLoading(false);
    }

 };

  const toggleCardTransactions = (index) => {
    setExpandedIndexVal(expandedIndexVal === index ? null : index);
    setActiveIsoTxHash(null);
  };

return (
    <div style={containerStyle}>
      <div style={oceanSkyGradient}></div>
      <div style={synthwaveHorizonLine}></div>
      <div style={perspectiveBeachGrid}></div>
      <div style={neonSunGlow}></div>
      <div style={ambientWaterReflection}></div>

      <div style={uiCanvasFrame}>
        <div style={{ textAlign: 'center', marginBottom: '25px', position: 'relative', width: '100%', padding: '0 10px', boxSizing: 'border-box' }}>
          <div style={logoBadgeStyle}>𓅰</div>
          <h1 style={titleStyle}>
            SEAGULL <span style={{ color: '#00d4ff', textShadow: '0 0 20px #00d4ff, 0 0 40px #0055ff' }}>EXPLORER</span>
          </h1>
          <p style={subtitleStyle}>Bored Seagull Club L2 Explorer // ISO 20022 Block Explorer</p>
        </div>

                <div style={{ position: 'relative', width: '100%' }}>
          <div style={searchContainerStyle}>
            <div style={inputPrefixStyle}>Address:</div>
            <input
              type="text"
              placeholder="Address / Hash / NFT Name (e.g. Bored Seagull #260)"
              style={inputFieldStyle}
              value={search}
              onChange={(e) => {
                const val = e.target.value;
                setSearch(val);

                // Live Dropdown Matcher Logic
                if (val.trim().length > 1 && DIRECT_NFT_OVERRIDES) {
                  const lowerVal = val.toLowerCase();
                  const matches = Object.entries(DIRECT_NFT_OVERRIDES)
                    .filter(([id, data]) => data.name && data.name.toLowerCase().includes(lowerVal))
                    .slice(0, 5)
                    .map(([id, data]) => ({ id, name: data.name, image: data.image }));
                  setNftSuggestions(matches);
                } else {
                  setNftSuggestions([]);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setNftSuggestions([]);
                  handleSearch();
                }
              }}
            />
            <button onClick={() => { setNftSuggestions([]); handleSearch(); }} style={scoutButtonStyle}>
              {loading ? 'SCAN...' : 'Search'}
            </button>
          </div>

          {/* 🎯 PREDICTIVE DROPDOWN RESULTS OVERLAY */}
          {nftSuggestions.length > 0 && (
            <div style={{
              position: 'absolute',
              top: '100%',
              left: 0,
              right: 0,
              marginTop: '4px',
              backgroundColor: '#050c16',
              border: '1px solid rgba(0,212,255,0.3)',
              borderRadius: '12px',
              boxShadow: '0 15px 35px rgba(0,0,0,0.9), 0 0 20px rgba(0,212,255,0.1)',
              zIndex: 100,
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column'
            }}>
              {nftSuggestions.map((item) => (
                <div
                  key={item.id}
                  onClick={() => {
                    setSearch(item.name);
                    setNftSuggestions([]);
                    handleSearch(item.id);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    padding: '10px 14px',
                    cursor: 'pointer',
                    borderBottom: '1px solid rgba(255,255,255,0.03)',
                    transition: 'background 0.2s'
                  }}
                  onMouseEnter={(e) => e.currentTarget.style.backgroundColor = 'rgba(0,212,255,0.08)'}
                  onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                >
                  <div style={{ width: '28px', height: '28px', borderRadius: '6px', overflow: 'hidden', background: '#000', flexShrink: 0 }}>
                    <ThumbnailImage nftId={item.id} ipfsUri={item.image} alt={item.name} />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', minWidth: '0' }}>
                    <span style={{ fontSize: '11px', fontFamily: 'monospace', fontWeight: 'bold', color: '#fff' }}>{item.name}</span>
                    <span style={{ fontSize: '8px', fontFamily: 'monospace', color: '#00d4ff' }}>NFT Collectible // Ecosystem Vault</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>


        {searchError && (
          <div style={{ color: '#ff3366', fontFamily: 'monospace', fontSize: '10px', padding: '8px', textAlign: 'center', width: '100%', marginBottom: '10px' }}>
            {searchError}
          </div>
        )}

        {!loading && (
          <div style={tabContainerStyle}>                                                                                                                             <button onClick={() => setActiveTab('transactions')} style={{...tabButtonStyle, color: activeTab === 'transactions' ? '#00d4ff' : '#6c7d93', borderBottomColor: activeTab === 'transactions' ? '#00d4ff' : 'transparent'}}>
              📊 TRANSACTIONS
            </button>
            {tokenAssets.length > 0 && (
              <button onClick={() => setActiveTab('tokens')} style={{...tabButtonStyle, color: activeTab === 'tokens' ? '#00ffcc' : '#6c7d93', borderBottomColor: activeTab === 'tokens' ? '#00ffcc' : 'transparent'}}>
                🪙 TOKENS ({tokenAssets.length})
              </button>
            )}
            {nftAssets.length > 0 && (
              <button onClick={() => setActiveTab('nfts')} style={{...tabButtonStyle, color: activeTab === 'nfts' ? '#00d4ff' : '#6c7d93', borderBottomColor: activeTab === 'nfts' ? '#00d4ff' : 'transparent'}}>
                🖼️ NFTs ({nftAssets.length})
              </button>
            )}
            <button onClick={() => setActiveTab('richlist')} style={{...tabButtonStyle, color: activeTab === 'richlist' ? '#ff007f' : '#6c7d93', borderBottomColor: activeTab === 'richlist' ? '#ff007f' : 'transparent'}}>
              👑 RICHLISTS
            </button>
          </div>
        )}

        <div style={{ width: '100%', display: 'flex', flexDirection: 'column', padding: '0 4px', boxSizing: 'border-box' }}>
         {loading && (
  <div style={{ textAlign: 'center', margin: '40px 0', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
      <div style={{ width: '12px', height: '12px', border: '2px solid rgba(0,212,255,0.2)', borderTop: '2px solid #00d4ff', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }}></div>                                                                                                                         <p style={{ textTransform: 'uppercase', fontFamily: 'monospace', fontSize: '10px', color: '#00d4ff', letterSpacing: '1.5px', margin: 0, fontWeight: 'bold' }}>LOADING...</p>
    </div>
    <div style={{ width: '140px', height: '3px', background: 'rgba(255,255,255,0.05)', borderRadius: '2px', overflow: 'hidden', position: 'relative' }}>
      <div style={{ width: '40%', height: '100%', background: 'linear-gradient(90deg, #00d4ff, #00ffcc)', position: 'absolute', animation: 'pulseBar 1.2s infinite ease-in-out' }}></div>
    </div>
  </div>
)}

  {/* 🎯 TAB VIEW ROUTING: TOKENS */}
          {!loading && activeTab === 'tokens' && tokenAssets.length > 0 && (
            <>
              <div style={tableHeaderStyle}><span>EXTRACTED QUANTITIES (TOKENS)</span><span style={liveBadgeStyle}>MAINNET</span></div>
                            {tokenAssets.map((asset, i) => {
                const isExpanded = expandedIndexVal === i;
                const rawBalance = typeof asset.balance === 'number' ? asset.balance : parseFloat(asset.balance || 0);
                const formattedBalance = isNaN(rawBalance) ? "0.00" : rawBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 });
                const cleanIssuer = asset.issuer && asset.issuer !== 'Native' ? `${asset.issuer.slice(0, 6)}...${asset.issuer.slice(-6)}` : 'Core Chain Anchor';
                const fallbackLogo = "https://cryptologos.cc/logos/xrp-xrp-logo.png";
                const assetSymbolKey = asset.symbol || asset.ticker || 'XRP';
                const historyList = asset.history || [];

                // 🦅 TRUE ISOLATED CHAIN-AGNOSTIC FIAT MAPPING WITH 24H DELTAS
                let usdRate = 0;
                let pctChange = 0;
                const sym = assetSymbolKey.toUpperCase().trim();
                const chainUpper = (asset.chain || '').toUpperCase().trim();
                const nameUpper = (asset.name || '').toUpperCase().trim();

                const isSGC = nameUpper.includes('SEAGULLCOIN') || sym === 'SGCN' || sym === 'SGC';
                const isSGH = nameUpper.includes('SEAGULLCASH') || sym === 'SGCSH' || sym === 'SGH';

                if (chainUpper === 'XRPL' || chainUpper === 'SGC-X20') {
                  if (isSGC) { usdRate = fiatMatrix.SGC_USD || 0; pctChange = fiatChanges?.SGC_USD || 0; }
                  else if (isSGH) { usdRate = fiatMatrix.SGH_USD || 0; pctChange = fiatChanges?.SGH_USD || 0; }
                  else if (sym === 'RLUSD') { usdRate = 1.00; pctChange = 0; }
                  else { usdRate = fiatMatrix.XRP_USD || 0; pctChange = fiatChanges?.XRP_USD || 0; }
                } else if (chainUpper === 'STELLAR' || chainUpper === 'XLM') {
                  if (isSGH) { usdRate = fiatMatrix.SGH_USD || 0; pctChange = fiatChanges?.SGH_USD || 0; }
                  else { usdRate = fiatMatrix.XLM_USD || 0; pctChange = fiatChanges?.XLM_USD || 0; }
                } else if (chainUpper === 'HBAR' || chainUpper === 'HEDERA') {
                  if (isSGH) { usdRate = fiatMatrix.SGH_USD || 0; pctChange = fiatChanges?.SGH_USD || 0; }
                  else { usdRate = fiatMatrix.HBAR_USD || 0; pctChange = fiatChanges?.HBAR_USD || 0; }
                } else if (chainUpper === 'XDC') {
                  if (isSGC) { usdRate = fiatMatrix.SGC_USD || 0; pctChange = fiatChanges?.SGC_USD || 0; }
                  else { usdRate = fiatMatrix.XDC_USD || 0; pctChange = fiatChanges?.XDC_USD || 0; }
                } else if (chainUpper === 'FLARE' || chainUpper === 'FLR') {
                  if (isSGC) { usdRate = fiatMatrix.SGC_USD || 0; pctChange = fiatChanges?.SGC_USD || 0; }
                  else { usdRate = fiatMatrix.FLR_USD || 0; pctChange = fiatChanges?.FLR_USD || 0; }
                }

                const fiatVal = rawBalance * (isNaN(usdRate) ? 0 : usdRate);

                return (
                  <div key={i} style={{ marginBottom: '12px', width: '100%', minWidth: '0' }}>
                    <div onClick={() => toggleCardTransactions(i)} style={{ ...resultCardStyle, borderColor: isExpanded ? '#00ffcc' : 'rgba(255, 255, 255, 0.05)', background: isExpanded ? 'rgba(10, 25, 40, 0.55)' : 'rgba(5, 10, 15, 0.4)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: '0' }}>
                        <div style={logoWrapperStyle}><img src={asset.image || ASSET_LOGOS[assetSymbolKey] || ASSET_LOGOS[asset.chain] || fallbackLogo} alt={asset.name} style={logoImageStyle} onError={(e) => { e.target.src = fallbackLogo; }} /></div>
                        <div style={{ minWidth: '0' }}>
                          <h4 style={assetNameStyle}>{asset.name}</h4>
                          <div style={metaDataStyle}>{renderChainTag(asset.chain)}<span style={{ color: 'rgba(255,255,255,0.1)' }}>•</span><span style={{ color: '#777', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cleanIssuer}</span></div>
                        </div>
                      </div>
                      
                      <div style={resultCardRightBlock}>
                        <div style={{ textAlign: 'right', minWidth: '0' }}>
                          <div style={balanceValueStyle}>{formattedBalance}</div>
                          <div style={balanceLabelStyle}>{assetSymbolKey} POOL</div>
                          
                          {/* 🦅 FIAT BALANCE + 24H DELTA PILL */}
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px', marginTop: '4px' }}>
                            <p style={{ margin: 0, fontSize: '10px', color: '#888', fontFamily: 'monospace' }}>
                              ≈ ${fiatVal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </p>
                            <span style={{
                              fontSize: '9px',
                              fontWeight: '900',
                              color: pctChange > 0 ? '#00ffcc' : (pctChange < 0 ? '#ff4444' : '#888'),
                              background: pctChange > 0 ? 'rgba(0, 255, 204, 0.1)' : (pctChange < 0 ? 'rgba(255, 68, 68, 0.1)' : 'rgba(255, 255, 255, 0.05)'),
                              padding: '2px 5px',
                              borderRadius: '4px',
                              letterSpacing: '0.5px'
                            }}>
                              {pctChange > 0 ? '▲' : (pctChange < 0 ? '▼' : '●')} {Math.abs(pctChange).toFixed(2)}%
                            </span>
                          </div>

                        </div>
                        <div style={{ color: isExpanded ? '#00ffcc' : '#444', fontSize: '9px', paddingLeft: '4px' }}>{isExpanded ? '▲' : '▼'}</div>
                      </div>
                    </div>


                    {isExpanded && (
                      <div style={drawerPanelStyle}>
                        <div style={drawerMetaLine}><span style={{ color: '#00ffcc' }}>🗲 LAYER FEED TELEMETRY</span></div>
                        {asset.description && (<div style={{ color: '#aaa', fontSize: '9px', marginBottom: '8px', fontFamily: 'monospace', background: 'rgba(0,0,0,0.3)', padding: '8px', borderRadius: '6px' }}><span style={{ color: '#00d4ff' }}>Description:</span> {asset.description}</div>)}
                        {asset.attributes && asset.attributes.length > 0 && (
                          <div style={{ marginBottom: '10px' }}>
                            <div style={{ color: '#ff007f', fontSize: '8px', fontFamily: 'monospace', marginBottom: '4px', fontWeight: 'bold' }}>TRAITS / ATTRIBUTES:</div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                              {asset.attributes.map((attr, attrIdx) => (
                                <div key={attrIdx} style={{ background: 'rgba(0,212,255,0.05)', border: '1px solid rgba(0,212,255,0.2)', borderRadius: '6px', padding: '4px 8px', fontFamily: 'monospace' }}>
                                  <div style={{ fontSize: '7px', color: '#888', textTransform: 'uppercase' }}>{attr.trait_type}</div><div style={{ fontSize: '9px', color: '#00ffcc', fontWeight: 'bold' }}>{attr.value}</div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                        {asset.image && (<div style={{ color: '#777', fontSize: '8px', fontFamily: 'monospace', marginBottom: '10px', wordBreak: 'break-all' }}><span style={{ color: '#00d4ff' }}>IPFS URI:</span> <a href={asset.image} target="_blank" rel="noreferrer" style={{ color: '#00d4ff', textDecoration: 'none' }}>{asset.image} ↗</a></div>)}
                        {historyList.length > 0 ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', width: '100%' }}>
                            {historyList.map((tx, txIdx) => {
                              const isTxDetailOpen = activeIsoTxHash === tx.hash;
                              return (
                                <div key={txIdx} style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
                                  <div onClick={(e) => { e.stopPropagation(); setSelectedTxDetail(tx); }} style={{...txRowStyle, borderColor: isTxDetailOpen ? '#00ffcc' : 'rgba(255,255,255,0.02)'}}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0', flex: 1 }}>
                                      <span style={{ color: tx.type === 'SEND' ? '#ff3366' : '#00ffcc', fontWeight: 'bold', fontSize: '9px', fontFamily: 'monospace', flexShrink: 0 }}>{tx.type === 'SEND' ? '[-] OUT' : '[+] IN'}</span>
                                      <div style={{ minWidth: '0', flex: 1 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                          <div style={txHashTextStyle}>{tx.messageType || 'pacs.008'} //<a href={getMainnetExplorerUrl(asset.chain, tx.hash)} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} style={{ color: '#00d4ff', textDecoration: 'none', marginLeft: '4px' }}>{tx.hash ? `${tx.hash.slice(0, 6)}...${tx.hash.slice(-6)} ↗` : 'UNKNOWN'}</a></div>
                                          {tx.bridgeMatch && (<span style={{ background: '#ff007f', color: '#fff', fontSize: '7px', padding: '1px 4px', borderRadius: '4px', fontWeight: 'bold' }}>BRIDGED ➔ {tx.bridgeMatch.toChain}</span>)}
                                        </div>
                                        <div style={{...txCounterpartyStyle, cursor: 'pointer', color: '#aaa'}} onClick={(e) => { e.stopPropagation(); handleSearch(tx.counterparty); }} onMouseEnter={(e) => e.target.style.color = '#00ffcc'} onMouseLeave={(e) => e.target.style.color = '#aaa'}>{tx.type === 'SEND' ? `Dest: ${tx.counterparty}` : `Src: ${tx.counterparty}`}</div>
                                      </div>
                                    </div>
                                    <div style={{ textAlign: 'right', flexShrink: 0, paddingLeft: '6px' }}><div style={{ fontFamily: 'monospace', fontSize: '12px', fontWeight: '900', color: tx.type === 'SEND' ? '#ff3366' : '#00ffcc' }}>{tx.type === 'SEND' ? '-' : '+'}{parseFloat(tx.amount || 0).toFixed(2)}</div><div style={txTimeStyle}>{tx.timestamp ? tx.timestamp.split(',')[0] : 'N/A'}</div></div>
                                  </div>                                                                                                                                                    {isTxDetailOpen && (
                                    <div style={isoTerminalWrapperStyle}>
                                      <div style={terminalHeaderBar}><span>Document Viewer // UETR: {tx.uetr || 'N/A'}</span><span style={{color: '#ff007f'}}>RAW_LOG</span></div>
                                      {tx.remittanceInfo && (<div style={{color: '#00d4ff', fontSize: '9px', marginBottom: '8px', borderBottom: '1px solid #222', paddingBottom: '6px'}}><span style={{color: '#666'}}>Remittance Info:</span> {tx.remittanceInfo}</div>)}
                                      <pre style={rawPayloadCodeBlock}>{JSON.stringify(tx.rawPayload, null, 2)}</pre>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>                                                                                                                                                  ) : (<div style={txStatusTextStyle}>No recent transactions caught on this layer.</div>)}
                      </div>
                    )}
                  </div>
                );
              })}
            </>
          )}

          {/* 🎯 TAB VIEW ROUTING: GLOBAL TRANSACTIONS */}
          {!loading && activeTab === 'transactions' && (
            <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{...tableHeaderStyle, flexDirection: 'column', alignItems: 'flex-start', gap: '8px' }}>
                
                <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', alignItems: 'center' }}>
                  <span>GLOBAL LEDGER TRANSACTIONS FEED</span>
                  <span style={{ color: '#00ffcc', fontFamily: 'monospace', fontSize: '9px', fontWeight: 'bold' }}>[ LIVE STREAMING INDEX ]</span>
                </div>

                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', width: '100%' }}>
                  <button onClick={() => { setSortOrder(prev => prev === 'DESC' ? 'ASC' : 'DESC'); setTxPage(1); }} style={{ ...filterButtonStyle(true), backgroundColor: 'rgba(0,212,255,0.1)', color: '#00d4ff', border: '1px solid rgba(0,212,255,0.3)', padding: '5px 10px' }}>
                    {sortOrder === 'DESC' ? '🔃 NEWEST' : '🔃 OLDEST'}
                  </button>

                  {/* 🚀 CONDITIONAL DROPDOWN WRAPPER */}
                  {(txTypeFilter === 'ALL' || txTypeFilter === 'PAYMENT') && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', position: 'relative' }}>
                      <div
                        onClick={() => !isChainLocked && setExpandedIndexVal(expandedIndexVal === 'dropdown' ? null : 'dropdown')}
                        style={{
                          ...selectDropdownStyle,
                          opacity: isChainLocked ? 0.6 : 1,
                          cursor: isChainLocked ? 'not-allowed' : 'pointer',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          minWidth: '160px',
                          userSelect: 'none'
                        }}
                      >
                        <span>{tokenTypeFilter === 'ALL' ? 'ALL TOKENS / NETWORKS' : tokenTypeFilter.replace('-', ' ➔ ')}</span>
                        <span style={{ fontSize: '8px', color: '#ff007f' }}>▼</span>
                      </div>

                      {expandedIndexVal === 'dropdown' && !isChainLocked && (
                        <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: '4px', backgroundColor: '#050c16', border: '1px solid rgba(255,0,127,0.4)', borderRadius: '8px', boxShadow: '0 10px 30px rgba(0,0,0,0.8), 0 0 15px rgba(255,0,127,0.1)', zIndex: 100, display: 'flex', flexDirection: 'column', width: '200px', overflow: 'hidden' }}>
                          {[
                            { label: 'ALL TOKENS / NETWORKS', value: 'ALL' },
                            { label: 'XRPL ➔ SGC', value: 'XRPL-SGC' },
                            { label: 'XDC ➔ SGC', value: 'XDC-SGC' },
                            { label: 'FLARE ➔ SGC', value: 'FLARE-SGC' },
                            { label: 'XRPL ➔ SGCSH', value: 'XRPL-SGCSH' },
                            { label: 'XLM ➔ SGCSH', value: 'XLM-SGCSH' },
                            { label: 'HBAR ➔ SGCSH', value: 'HBAR-SGCSH' }
                          ].map((opt) => (
                            <div
                              key={opt.value}
                              onClick={() => {
                                setGlobalTxs([]);
                                setLoadingTxs(true);
                                setTokenTypeFilter(opt.value);
                                setTxPage(1);
                                setTxTotalCount(0);
                                setExpandedIndexVal(null);
                                if (opt.value !== 'ALL') {
                                  setIsChainLocked(true);
                                  if (lockTimerRef.current) clearTimeout(lockTimerRef.current);
                                } else {
                                  setIsChainLocked(false);
                                }
                              }}
                              style={{ padding: '10px 12px', fontSize: '10px', fontFamily: 'monospace', color: tokenTypeFilter === opt.value ? '#00ffcc' : '#fff', backgroundColor: tokenTypeFilter === opt.value ? 'rgba(0,255,204,0.08)' : 'transparent', cursor: 'pointer', borderBottom: '1px solid rgba(255,255,255,0.03)', transition: 'background 0.2s' }}
                              onMouseEnter={(e) => e.target.style.backgroundColor = 'rgba(0,212,255,0.1)'}
                              onMouseLeave={(e) => e.target.style.backgroundColor = tokenTypeFilter === opt.value ? 'rgba(0,255,204,0.08)' : 'transparent'}
                            >
                              {opt.label}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 🚀 THE SPINNER */}
                  {(loadingTxs || isChainLocked) && (
                    <span style={{ fontFamily: 'monospace', fontSize: '9px', color: '#00ffcc', fontWeight: 'bold', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                      <span style={{ width: '10px', height: '10px', border: '2px solid rgba(0,255,204,0.2)', borderTop: '2px solid #00ffcc', borderRadius: '50%', animation: 'spin 0.8s linear infinite', display: 'inline-block' }}></span>
                      {isChainLocked ? 'LOADING...' : 'SYNCING...'}
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'rgba(0,0,0,0.4)', padding: '4px 8px', borderRadius: '4px', border: '1px solid rgba(255,255,255,0.05)', flexWrap: 'wrap' }}>
                  
                  {/* AMOUNT FILTERS */}
                   {txTypeFilter !== 'NFT' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span style={{ fontSize: '9px', color: '#6c7d93', fontFamily: 'monospace', fontWeight: 'bold' }}>MIN:</span>
                  <input type="number" placeholder="0" value={minAmount} onChange={e => setMinAmount(e.target.value)} style={amountInputStyle} />
                  <span style={{ fontSize: '9px', color: '#6c7d93', fontFamily: 'monospace', fontWeight: 'bold' }}>MAX:</span>
                  <input type="number" placeholder="∞" value={maxAmount} onChange={e => setMaxAmount(e.target.value)} style={amountInputStyle} />
                  <span style={{ color: 'rgba(255,255,255,0.1)', margin: '0 2px' }}>|</span>
                   </div>
                  )}

                  {/* TYPE FILTER (CUSTOM DROPDOWN) */}
                  <div style={{ position: 'relative' }}>
                    <div onClick={() => setExpandedIndexVal(expandedIndexVal === 'typeDropdown' ? null : 'typeDropdown')} style={{ ...selectDropdownStyle, display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <span>{txTypeFilter === 'ALL' ? 'ALL TYPES' : txTypeFilter === 'AMM' ? 'AMM POOL' : txTypeFilter === 'NFT' ? 'NFT ACTIVITY' : txTypeFilter}</span>
                      <span style={{ fontSize: '8px' }}>▼</span>
                    </div>
                    {expandedIndexVal === 'typeDropdown' && (
                      <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: '4px', backgroundColor: '#050c16', border: '1px solid rgba(255,0,127,0.4)', borderRadius: '8px', zIndex: 100, display: 'flex', flexDirection: 'column', width: '120px', overflow: 'hidden', boxShadow: '0 10px 30px rgba(0,0,0,0.8)' }}>
                        {[ {label: 'ALL TYPES', val: 'ALL'}, {label: 'PAYMENT', val: 'PAYMENT'}, {label: 'AMM POOL', val: 'AMM'}, {label: 'NFT ACTIVITY', val: 'NFT'} ].map(opt => (
                          <div key={opt.val} onClick={() => { 
                            setTxTypeFilter(opt.val); 
                            if (opt.val !== 'NFT') setFilterId(''); 
                            if (opt.val !== 'AMM') setAmmChainFilter('');
                            if (opt.val === 'AMM' || opt.val === 'NFT') setTokenTypeFilter('ALL'); 
                            setExpandedIndexVal(null); 
                          }} style={{ padding: '8px 10px', fontSize: '9px', fontFamily: 'monospace', color: txTypeFilter === opt.val ? '#ff007f' : '#fff', cursor: 'pointer', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                            {opt.label}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <span style={{ color: 'rgba(255,255,255,0.1)', margin: '0 2px' }}>|</span>

                                    {/* CONDITIONAL NFT COLLECTION DROPDOWN OR AMM CHAIN DROPDOWN (Redundant Hash input removed) */}
                  {txTypeFilter === 'NFT' ? (
                    <div style={{ position: 'relative', flex: 1, minWidth: '120px' }}>
                      <div onClick={() => setExpandedIndexVal(expandedIndexVal === 'collectionDropdown' ? null : 'collectionDropdown')} style={{ ...selectDropdownStyle, border: '1px solid rgba(0,212,255,0.3)', color: '#00d4ff', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span>{filterId ? COLLECTION_REGISTRY.find(c => `${c.issuer}:${c.taxon}` === filterId)?.label || 'COLLECTION' : 'ALL COLLECTIONS'}</span>
                        <span style={{ fontSize: '8px' }}>▼</span>
                      </div>
                      {expandedIndexVal === 'collectionDropdown' && (
                        <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: '4px', backgroundColor: '#050c16', border: '1px solid rgba(0,212,255,0.3)', borderRadius: '8px', zIndex: 100, display: 'flex', flexDirection: 'column', width: '160px', maxHeight: '250px', overflowY: 'auto', boxShadow: '0 10px 30px rgba(0,0,0,0.8)' }}>
                          <div onClick={() => { setFilterId(''); setExpandedIndexVal(null); }} style={{ padding: '10px', fontSize: '9px', fontFamily: 'monospace', color: !filterId ? '#00d4ff' : '#fff', cursor: 'pointer', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>ALL COLLECTIONS</div>
                          {COLLECTION_REGISTRY.map(c => (
                            <div key={c.name} onClick={() => { setFilterId(`${c.issuer}:${c.taxon}`); setExpandedIndexVal(null); }} style={{ padding: '10px', fontSize: '9px', fontFamily: 'monospace', color: filterId === `${c.issuer}:${c.taxon}` ? '#00d4ff' : '#aaa', cursor: 'pointer', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                              {c.label}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : txTypeFilter === 'AMM' ? (
                    <div style={{ position: 'relative', flex: 1, minWidth: '110px' }}>
                      <div onClick={() => setExpandedIndexVal(expandedIndexVal === 'ammChainDropdown' ? null : 'ammChainDropdown')} style={{ ...selectDropdownStyle, border: '1px solid rgba(0,255,204,0.3)', color: '#00ffcc', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span>{ammChainFilter ? ammChainFilter : 'ALL CHAINS'}</span>
                        <span style={{ fontSize: '8px' }}>▼</span>
                      </div>
                      {expandedIndexVal === 'ammChainDropdown' && (
                        <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: '4px', backgroundColor: '#050c16', border: '1px solid rgba(0,255,204,0.3)', borderRadius: '8px', zIndex: 100, display: 'flex', flexDirection: 'column', width: '120px', overflow: 'hidden', boxShadow: '0 10px 30px rgba(0,0,0,0.8)' }}>
                          <div onClick={() => { setAmmChainFilter(''); setExpandedIndexVal(null); fetchGlobalTransactions(null, txTypeFilter, tokenTypeFilter, sortOrder, minAmount, maxAmount, startDate, endDate, filterId, false); }} style={{ padding: '8px 10px', fontSize: '9px', fontFamily: 'monospace', color: !ammChainFilter ? '#00ffcc' : '#fff', cursor: 'pointer', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>ALL CHAINS</div>
                          {['XRP', 'XLM', 'FLR', 'XDC', 'HBAR'].map(chain => (
                            <div key={chain} onClick={() => { 
                              setAmmChainFilter(chain); 
                              setExpandedIndexVal(null); 
                              setTxPage(1); 
                              currentMarkerRef.current = null; 
                              markerHistory.current = []; 
                              fetchGlobalTransactions(null, txTypeFilter, tokenTypeFilter, sortOrder, minAmount, maxAmount, startDate, endDate, filterId, false); 
                            }} style={{ padding: '8px 10px', fontSize: '9px', fontFamily: 'monospace', color: ammChainFilter === chain ? '#00ffcc' : '#aaa', cursor: 'pointer', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                              {chain}
                             </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}
                 

                  <span style={{ color: 'rgba(255,255,255,0.1)', margin: '0 2px' }}>|</span>

                  {/* DATE RANGE FILTER */}
                  <span style={{ fontSize: '9px', color: '#6c7d93', fontFamily: 'monospace', fontWeight: 'bold' }}>FROM:</span>
                  <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} style={{ ...amountInputStyle, width: '115px', padding: '0 2px' }} />

                  <span style={{ fontSize: '9px', color: '#6c7d93', fontFamily: 'monospace', fontWeight: 'bold' }}>TO:</span>
                  <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} style={{ ...amountInputStyle, width: '115px', padding: '0 2px' }} />

                  {/* FIXED GO BUTTON */}
                  <button onClick={() => { setTxPage(1); currentMarkerRef.current = null; markerHistory.current = []; fetchGlobalTransactions(null, txTypeFilter, tokenTypeFilter, sortOrder, minAmount, maxAmount, startDate, endDate, filterId, false); }} style={{ ...filterButtonStyle(true), backgroundColor: '#ff007f', color: '#fff', marginLeft: '4px', padding: '4px 10px' }}>
                    GO
                  </button>
                </div>
              </div>
              {/* --- END HEADER & FILTERS --- */}

        {/* 🚀 THE EXTRACTED TRANSACTION LIST */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: isChainLocked ? '480px' : 'none', overflowY: isChainLocked ? 'hidden' : 'visible', transition: 'all 0.3s ease', opacity: loadingTxs ? 0.4 : 1, pointerEvents: loadingTxs ? 'none' : 'auto' }}>
                {globalTxs.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                        {globalTxs.map((tx, idx) => {
                      const isGenesis = GENESIS_HASHES.includes(tx.hash);
                      return (
                        <div key={tx.hash || idx} style={{ pointerEvents: 'auto' }}>
                          <TransactionRow 
                            tx={tx} 
                            onClick={setSelectedTxDetail} 
                            fiatMatrix={fiatMatrix} // 🦅 ADD THIS PROP
                          />
                        </div>
                      );
                    })}


                    <div style={paginationFooterStyle}>
                      <button disabled={txPage === 1 || isChainLocked} onClick={() => { const prevMarker = markerHistory.current.pop() || null; setTxPage(p => Math.max(p - 1, 1)); fetchGlobalTransactions(prevMarker, txTypeFilter, tokenTypeFilter, sortOrder, minAmount, maxAmount, startDate, endDate, filterId, false, true); }} style={pageNavButtonStyle(txPage === 1 || isChainLocked)}>
                        ◀ PREV
                      </button>
                      <span style={pageIndicatorStyle}>PAGE {txPage}</span>
                      <button disabled={!nextMarker || isChainLocked} onClick={() => { setTxPage(p => p + 1); fetchGlobalTransactions(nextMarker, txTypeFilter, tokenTypeFilter, sortOrder, minAmount, maxAmount, startDate, endDate, filterId, false, false); }} style={pageNavButtonStyle(!nextMarker || isChainLocked)}>
                        NEXT ▶
                      </button>
                    </div>
                  </div>
                ) : (
                  !isChainLocked && !loadingTxs && (
                    <div style={emptyStateCardStyle}>No recorded transactions found matching this token layer.</div>
                  )
                )}
              </div>
            </div>
          )}


                     {/* 🎯 TAB VIEW ROUTING: NFTs */}
          {!loading && activeTab === 'nfts' && (
            <>
              <div style={tableHeaderStyle}><span>WALLET NFT VAULT</span><span style={liveBadgeStyle}>MAINNET</span></div>
              {nftAssets.length > 0 ? (
                nftAssets.map((asset, i) => {
                  const isExpanded = expandedIndexVal === i;
                  const isLocallyStaked = stakedNftIds.some(staked => (staked.id || staked.nft_id || staked.NFTokenID || staked.nftId) === asset.nftId);
                  return (

                    <div key={i} style={{ marginBottom: '12px', width: '100%', minWidth: '0' }}>
                      <div onClick={() => toggleCardTransactions(i)} style={{ ...resultCardStyle, borderColor: isExpanded ? '#00ffcc' : 'rgba(255, 255, 255, 0.05)', background: isExpanded ? 'rgba(10, 25, 40, 0.55)' : 'rgba(5, 10, 15, 0.4)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: '0' }}>
                          <div style={logoWrapperStyle}><ThumbnailImage nftId={asset.nftId} ipfsUri={asset.image} alt={asset.name} /></div>
                          <div style={{ minWidth: '0' }}>
                            <h4 style={assetNameStyle}>{asset.name}</h4>
                            <div style={metaDataStyle}><span style={chainBadgeStyle(asset.chain)}>{asset.chain || 'XRPL'}</span><span style={{ color: 'rgba(255,255,255,0.1)' }}>•</span><span style={{ color: '#777', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{asset.issuer || 'Vault Mint'}</span></div>
                            {asset.owner && (<div style={{ fontSize: '7px', color: '#ff007f', fontFamily: 'monospace', marginTop: '3px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '220px' }}>Owner: {asset.owner && asset.owner !== 'N/A' ? asset.owner : search}</div>)}
                            {asset.uri && (<div style={{ fontSize: '7px', color: '#00d4ff', fontFamily: 'monospace', marginTop: '1px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '220px' }}>URI: {asset.uri}</div>)}
                            {asset.nftId && (<div style={{ fontSize: '7px', color: '#00ffcc', fontFamily: 'monospace', marginTop: '1px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '220px' }}>ID: {asset.nftId}</div>)}
                          </div>
                        </div>
                        <div style={resultCardRightBlock}>
                          <div style={{ textAlign: 'right', minWidth: '0' }}><div style={balanceValueStyle}>1</div><div style={balanceLabelStyle}>NFT VAULT</div></div>
                          <div style={{ color: isExpanded ? '#00ffcc' : '#444', fontSize: '9px', paddingLeft: '4px' }}>{isExpanded ? '▲' : '▼'}</div>
                        </div>
                      </div>

                                            {isExpanded && (
                        <div style={drawerPanelStyle}>
                          <div style={drawerMetaLine}><span style={{ color: '#00ffcc' }}>🗲 SOVEREIGN NFT TELEMETRY</span></div>
                          <div style={{ color: '#aaa', fontSize: '9px', marginBottom: '6px', fontFamily: 'monospace', background: 'rgba(0,0,0,0.3)', padding: '6px', borderRadius: '6px', wordBreak: 'break-all' }}><span style={{ color: '#ff007f' }}>Owner:</span> {asset.owner && asset.owner !== 'N/A' ? asset.owner : search}</div>

                          <div style={{ color: '#aaa', fontSize: '9px', marginBottom: '8px', fontFamily: 'monospace', background: 'rgba(0,0,0,0.3)', padding: '6px', borderRadius: '6px', wordBreak: 'break-all' }}><span style={{ color: '#00d4ff' }}>URI Schema:</span> {asset.uri || 'N/A'}</div>
                          <div style={{ color: '#aaa', fontSize: '9px', marginBottom: '8px', fontFamily: 'monospace', background: 'rgba(0,0,0,0.3)', padding: '6px', borderRadius: '6px', wordBreak: 'break-all' }}><span style={{ color: '#00ffcc' }}>NFToken ID:</span> {asset.nftId || 'N/A'}</div>
                          {asset.description && (<div style={{ color: '#aaa', fontSize: '9px', marginBottom: '8px', fontFamily: 'monospace', background: 'rgba(0,0,0,0.3)', padding: '8px', borderRadius: '6px' }}><span style={{ color: '#00d4ff' }}>Description:</span> {asset.description}</div>)}

                         {/* 🛒 NFT MARKETPLACE & STAKING ACTION PANEL */}
<div style={{ marginTop: '15px', marginBottom: '12px', padding: '12px', background: 'rgba(0,212,255,0.05)', border: '1px solid rgba(0,212,255,0.2)', borderRadius: '8px' }}>
  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
    <span style={{ color: '#00d4ff', fontSize: '9px', fontWeight: 'bold', fontFamily: 'monospace' }}>ASSET UTILITY & MARKETPLACE</span>
    {isLocallyStaked ? (
      <span style={{ color: '#00ffcc', fontSize: '9px', fontWeight: 'bold', fontFamily: 'monospace' }}>🔒 ESCROWED (STAKED)</span>
    ) : asset.listPrice && asset.listPrice !== '0 XRP' ? (
      <span style={{ color: '#00ffcc', fontSize: '10px', fontWeight: 'bold', fontFamily: 'monospace' }}>LISTED FOR {asset.listPrice}</span>
    ) : (
      <span style={{ color: '#6c7d93', fontSize: '9px', fontFamily: 'monospace' }}>VAULT SECURED</span>
    )}
  </div>
                                                                                                                                                            {isUserLogged ? (
    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
      {isLocallyStaked ? (
        // 🔒 IF STAKED: Disable selling/transferring, open Stake/Unstake/Claim management modal
        <button
          onClick={() => setStakingModalAsset(asset)}
          style={{ width: '100%', padding: '10px', background: 'rgba(0,255,204,0.15)', color: '#00ffcc', border: '1px solid #00ffcc', borderRadius: '4px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace' }}
        >
          MANAGE STAKE [ UNSTAKE / CLAIM ] ⚙
        </button>
      ) : !(currentActiveUser && asset.owner && currentActiveUser.toLowerCase() === asset.owner.toLowerCase()) ? (
        <>
          {asset.isBrokered ? (
            <button
              onClick={() => window.open(`https://xrp.cafe/nft/${asset.nftId}`, '_blank')}                                                                              style={{ flex: 1, padding: '8px', background: 'rgba(255, 204, 0, 0.1)', color: '#ffcc00', border: '1px solid #ffcc00', borderRadius: '4px', fontSize: '9px', fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace' }}>
              BUY VIA EXTERNAL BROKER ↗
            </button>
          ) : asset.listPrice ? (
            <button
              disabled={actionLoading}                                                                                                                                  onClick={() => handleDirectBuy(asset)}
              style={{ flex: 1, padding: '8px', background: actionLoading ? '#555' : '#00ffcc', color: '#000', border: 'none', borderRadius: '4px', fontSize: '9px', fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace' }}>
              {actionLoading ? 'PROCESSING...' : `BUY FOR ${asset.listPrice}`}
            </button>
          ) : null}

          <button
            onClick={() => handleOpenMarketModal('OFFER', asset)}
            style={{ flex: 1, padding: '8px', background: 'transparent', color: '#00d4ff', border: '1px solid #00d4ff', borderRadius: '4px', fontSize: '9px', fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace' }}>
            MAKE OFFER
          </button>
        </>
      ) : (
        <>
          {asset.listPrice ? (
            <>
              <button
                onClick={() => handleOpenMarketModal('SELL', asset)}
                style={{ flex: 1, padding: '8px', background: 'transparent', color: '#ff007f', border: '1px solid #ff007f', borderRadius: '4px', fontSize: '9px', fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace' }}>
                CHANGE PRICE
              </button>
              <button
                onClick={() => handleCancelOffer(asset)}
                disabled={actionLoading}
                style={{ flex: 1, padding: '8px', background: 'transparent', color: '#ff3366', border: '1px solid #ff3366', borderRadius: '4px', fontSize: '9px', fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace' }}>
                {actionLoading ? '...' : 'CANCEL LISTING'}
              </button>
            </>
          ) : (
            <button
              onClick={() => handleOpenMarketModal('SELL', asset)}
              style={{ flex: 1, padding: '8px', background: 'transparent', color: '#ff007f', border: '1px solid #ff007f', borderRadius: '4px', fontSize: '9px', fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace' }}>
              LIST FOR SALE
            </button>
          )}
          <button
            onClick={() => handleOpenMarketModal('TRANSFER', asset)}
            style={{ flex: 1, padding: '8px', background: 'transparent', color: '#ffa500', border: '1px solid #ffa500', borderRadius: '4px', fontSize: '9px', fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace' }}>
            TRANSFER
          </button>
          {/* ⚡ INITIATE STAKE BUTTON FOR UNSTAKED ASSETS */}
          <button
            onClick={() => handleExplorerStake(asset)}
            style={{ flex: 1, padding: '8px', background: 'rgba(0,212,255,0.1)', color: '#00d4ff', border: '1px solid #00d4ff', borderRadius: '4px', fontSize: '9px', fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace' }}>
            STAKE ASSET ⚡
          </button>
        </>
      )}
    </div>
  ) : (
    <button
      onClick={() => window.location.href = 'https://seagull-xlm.xyz'}
      style={{ width: '100%', padding: '10px', background: 'rgba(0,0,0,0.4)', color: '#fff', border: '1px dashed #6c7d93', borderRadius: '4px', fontSize: '9px', fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace' }}
    >
      🔒 CONNECT WALLET TO TRADE
    </button>
  )}
</div>

   {asset.attributes && asset.attributes.length > 0 && (
                            <div style={{ marginBottom: '10px' }}>
                              <div style={{ color: '#ff007f', fontSize: '8px', fontFamily: 'monospace', marginBottom: '4px', fontWeight: 'bold' }}>TRAITS / ATTRIBUTES:</div>
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                {asset.attributes.map((attr, attrIdx) => (
                                  <div key={attrIdx} style={{ background: 'rgba(0,212,255,0.05)', border: '1px solid rgba(0,212,255,0.2)', borderRadius: '6px', padding: '4px 8px', fontFamily: 'monospace' }}>
                                    <div style={{ fontSize: '7px', color: '#888', textTransform: 'uppercase' }}>{attr.trait_type}</div>
                                    <div style={{ fontSize: '9px', color: '#00ffcc', fontWeight: 'bold' }}>{attr.value}</div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {asset.image && (<div style={{ color: '#777', fontSize: '8px', fontFamily: 'monospace', marginBottom: '10px', wordBreak: 'break-all' }}><span style={{ color: '#00d4ff' }}>IPFS Image:</span> <a href={asset.image} target="_blank" rel="noreferrer" style={{ color: '#00d4ff', textDecoration: 'none' }}>{asset.image} ↗</a></div>)}
                          </div>
                      )}

                    </div>
                  );
                })
                 ) : (
                <div style={emptyStateCardStyle}><p style={{ margin: 0, color: '#555', fontSize: '11px', letterSpacing: '1px' }}>⚠️ NO SOVEREIGN COLLECTIBLES FOUND IN THIS VAULT.</p></div>
              )}
            </>                                                                                                                                                     )}                                                                                                                                              


          {/* 🎯 INSTITUTIONAL TRANSACTION RECEIPT MODAL */}
          {selectedTxDetail && (() => {
            const isModalSuccess = getTxSuccessState(selectedTxDetail);
            const isModalGenesis = GENESIS_HASHES.includes(selectedTxDetail.hash);

            // 🦅 MODAL FIAT CALCULATION ENGINE
            const nativeCurrencyMap = { 'STELLAR': 'XLM', 'XLM': 'XLM', 'HBAR': 'HBAR', 'XRPL': 'XRP', 'XDC': 'XDC', 'FLARE': 'FLR' };
            const coinKey = selectedTxDetail.currency || nativeCurrencyMap[selectedTxDetail.chain?.toUpperCase()] || 'XRP';
            
            let usdRate = 0;
            const sym = coinKey.toUpperCase();
            if (sym.includes('SGC') || sym.includes('SEAGULLCOIN')) usdRate = fiatMatrix?.SGC_USD || 0;
            else if (sym.includes('SGH') || sym.includes('SEAGULLCASH')) usdRate = fiatMatrix?.SGH_USD || 0;
            else if (sym === 'XRP') usdRate = fiatMatrix?.XRP_USD || 0;
            else if (sym === 'XLM') usdRate = fiatMatrix?.XLM_USD || 0;
            else if (sym === 'HBAR') usdRate = fiatMatrix?.HBAR_USD || 0;
            else if (sym === 'XDC') usdRate = fiatMatrix?.XDC_USD || 0;
            else if (sym === 'FLR' || sym === 'FLARE') usdRate = fiatMatrix?.FLR_USD || 0;
            else if (sym === 'RLUSD') usdRate = 1.00;

            const parsedModalAmount = parseFloat(selectedTxDetail.amount || 0);
            const modalFiatValue = parsedModalAmount * usdRate;

            return (
              <div style={modalOverlayStyle} onClick={() => setSelectedTxDetail(null)}>
                <div style={{
                  ...modalContentStyle,
                  borderColor: isModalGenesis ? '#eab308' : 'rgba(0, 212, 255, 0.2)',
                  boxShadow: isModalGenesis ? '0 0 50px rgba(0,0,0,0.8), inset 0 0 20px rgba(234,179,8,0.15)' : '0 0 50px rgba(0,0,0,0.8), inset 0 0 20px rgba(0,212,255,0.05)'
                }} onClick={(e) => e.stopPropagation()}>
                  <div style={{
                    ...modalHeaderStyle,
                    backgroundColor: isModalGenesis ? 'rgba(234,179,8,0.1)' : 'rgba(0,0,0,0.3)'
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      {isModalGenesis ? (
                        <span style={{ fontSize: '16px' }}>👑</span>
                      ) : (
                        <span style={{ color: isModalSuccess ? '#00ffcc' : '#ff3366', fontSize: '14px' }}>{isModalSuccess ? '✔' : '✖'}</span>
                      )}

                      <span style={{ fontSize: '14px', fontWeight: '900', color: isModalGenesis ? '#eab308' : '#fff', fontFamily: 'monospace' }}>
                        {isModalGenesis ? `GENESIS ${selectedTxDetail.type}` : selectedTxDetail.type}
                      </span>

                      <span style={{ ...modalSuccessBadge, color: isModalSuccess ? '#00ffcc' : '#ff3366', backgroundColor: isModalSuccess ? 'rgba(0,255,204,0.1)' : 'rgba(255,51,102,0.1)', borderColor: isModalSuccess ? 'rgba(0,255,204,0.3)' : 'rgba(255,51,102,0.3)' }}>
                        {isModalSuccess ? 'SUCCESS' : 'FAILED'}
                      </span>
                    </div>
                    <button onClick={() => setSelectedTxDetail(null)} style={modalCloseButtonStyle}>✕</button>
                  </div>

                  <div style={modalBodyStyle}>
                    <div style={modalRowStyle}><span style={modalLabelStyle}>HASH</span><a href={getChainDetails(selectedTxDetail).explorerUrl} target="_blank" rel="noreferrer" style={modalLinkStyle}>{selectedTxDetail.hash} ↗</a></div>
                    <div style={modalRowStyle}><span style={modalLabelStyle}>DATE / TIME</span><span style={modalValueStyle}>{selectedTxDetail.timestamp}</span></div>
                    <div style={modalRowStyle}><span style={modalLabelStyle}>ACCOUNT (SENDER)</span><span onClick={() => { setSelectedTxDetail(null); handleSearch(selectedTxDetail.sender); }} style={{...modalValueStyle, color: '#00d4ff', cursor: 'pointer'}}>{selectedTxDetail.sender}</span></div>
                    <div style={modalRowStyle}><span style={modalLabelStyle}>DESTINATION</span><span onClick={() => { setSelectedTxDetail(null); handleSearch(selectedTxDetail.destination); }} style={{...modalValueStyle, color: '#ff007f', cursor: 'pointer'}}>{selectedTxDetail.destination || 'N/A'}</span></div>

                    <div style={modalRowStyle}>
                      <span style={modalLabelStyle}>TRANSFER AMOUNT</span>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                        <span style={{...modalValueStyle, color: '#00ffcc', fontWeight: 'bold', fontSize: '13px'}}>
                          {(() => {
                            const rawTx = selectedTxDetail.rawPayload?.tx_json || selectedTxDetail.rawPayload || {};
                            const txTypeUpper = String(selectedTxDetail.type || '').toUpperCase();
                            const rawTxType = String(rawTx.TransactionType || rawTx.method || rawTx.op || '').toUpperCase();

                            const isAmm = txTypeUpper.includes('AMM')
                              || rawTxType.includes('AMM')
                              || rawTxType.includes('ADDLIQUIDITY')
                              || rawTxType.includes('REMOVELIQUIDITY')
                              || rawTxType.includes('LIQUIDITYPOOL');

                            let primaryAmt = `${parseFloat(selectedTxDetail.amount || 0).toLocaleString()} ${selectedTxDetail.currency}`;

                            if (isAmm && (rawTx.Asset2 || rawTx.Amount2)) {
                              const rawAmt2 = rawTx.Amount2 || rawTx.Asset2 || {};
                              const asset2Currency = rawAmt2.currency || 'LP';
                              const cleanAsset2Currency = asset2Currency.length > 10 ? 'CUSTOM' : asset2Currency;
                              const amount2Val = rawAmt2.value || rawTx.Asset2Value || '';

                              if (amount2Val) {
                                return (
                                  <span>
                                    {primaryAmt} <span style={{ color: '#ff007f' }}>+</span> {parseFloat(amount2Val).toLocaleString()} {cleanAsset2Currency}
                                  </span>
                                );
                              }
                            }
                            return primaryAmt;
                          })()}
                        </span>
                        
                        {/* 🦅 FIAT VALUE RENDER */}
                        {modalFiatValue > 0 && (
                          <span style={{ color: '#00d4ff', fontSize: '11px', fontFamily: 'monospace', opacity: 0.8 }}>
                            (≈ ${modalFiatValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })})
                          </span>
                        )}
                      </div>
                    </div>

                    <div style={modalRowStyle}><span style={modalLabelStyle}>{getChainDetails(selectedTxDetail).ledgerLabel}</span><span style={modalValueStyle}>{getChainDetails(selectedTxDetail).ledgerValue}</span></div>
                    <div style={modalRowStyle}><span style={modalLabelStyle}>NETWORK FEE ({getChainDetails(selectedTxDetail).nativeCurrency} ORIGIN)</span><span style={modalValueStyle}>{getChainDetails(selectedTxDetail).feeDisplay}</span></div>


                     {(() => {
  const rawTx = selectedTxDetail.rawPayload?.tx_json || {};
  const rawMeta = selectedTxDetail.rawPayload?.meta || {};

    const isBurnTx = String(selectedTxDetail.type || '').toUpperCase().includes('BURN') || rawTx.TransactionType === 'NFTokenBurn';



  // 🚀 Check all locations where XRPL stores the NFTokenID
  const nftId = selectedTxDetail.nftTokenId
    || rawTx.NFTokenID
    || rawMeta.nftoken_id
    || rawMeta.NFTokenID
    || '';

  const isNftTx = Boolean(
    nftId ||
    selectedTxDetail.type?.toUpperCase().includes('NFT') ||
    rawTx.TransactionType?.includes('NFToken')
  );

  if (!isNftTx) return null;

  // Extract raw hex URI if present in tx_json
  let inlineUri = selectedTxDetail.uri || '';
  if (!inlineUri && rawTx.URI) {
    try {
            const hexArray = rawTx.URI.match(/.{1,2}/g).map(byte => parseInt(byte, 16));
      inlineUri = new TextDecoder().decode(new Uint8Array(hexArray)).replace(/\0/g, '').trim();
    } catch (e) {
      inlineUri = rawTx.URI;
    }
  }

  const override = (DIRECT_NFT_OVERRIDES && DIRECT_NFT_OVERRIDES[nftId]) || {};
  const targetImage = override.image || modalNftMedia?.imageUrl || inlineUri || '';

  return (
    <div style={{ marginTop: '10px', padding: '10px', background: 'rgba(0,212,255,0.03)', border: '1px solid rgba(0,212,255,0.15)', borderRadius: '8px', display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'center' }}>
      <span style={{ fontSize: '8px', color: '#00d4ff', fontFamily: 'monospace', fontWeight: 'bold', alignSelf: 'flex-start' }}>
        {override.name || modalNftMedia?.name || selectedTxDetail.collection || 'SOVEREIGN ASSET PREVIEW'}
      </span>
            <div style={{ width: '120px', height: '120px', minWidth: '120px', minHeight: '120px', borderRadius: '8px', overflow: 'hidden', border: '1px solid rgba(255,255,255,0.1)', background: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative' }}>
        {loadingNftMedia ? (
          <span style={{ fontSize: '8px', color: '#00d4ff', fontFamily: 'monospace' }}>LOADING...</span>
        ) : (
          <ThumbnailImage nftId={nftId} ipfsUri={targetImage} alt="NFT Preview" isBurned={isBurnTx} />
        )}
      </div>

      <span style={{ fontSize: '8px', color: '#00ffcc', fontFamily: 'monospace', textAlign: 'center', wordBreak: 'break-all' }}>
        Token ID: {nftId || 'N/A'}
      </span>
    </div>
  );
})()}



                    {selectedTxDetail.nftTokenId && (<div style={modalRowStyle}><span style={modalLabelStyle}>NFTOKEN ID</span><span onClick={() => { setSelectedTxDetail(null); handleSearch(selectedTxDetail.nftTokenId); }} style={{...modalValueStyle, color: '#00ffcc', cursor: 'pointer'}}>{selectedTxDetail.nftTokenId} (Search Vault)</span></div>)}
                    {selectedTxDetail.uri && (<div style={modalRowStyle}><span style={modalLabelStyle}>ATTACHED URI / PAYLOAD METADATA</span><a href={selectedTxDetail.uri.startsWith('ipfs://') ? `https://seagull-xlm.xyz/ipfs/${selectedTxDetail.uri.replace('ipfs://', '')}` : selectedTxDetail.uri} target="_blank" rel="noreferrer" style={modalLinkStyle}>{selectedTxDetail.uri} ↗</a></div>)}

                    <div style={{ marginTop: '16px', display: 'flex', justifyContent: 'flex-end' }}>
                      <button onClick={() => setActiveIsoTxHash(activeIsoTxHash === selectedTxDetail.hash ? null : selectedTxDetail.hash)} style={rawJsonToggleStyle}>{activeIsoTxHash === selectedTxDetail.hash ? 'Hide Raw ISO/JSON' : 'View Raw ISO Payload 📋'}</button>
                    </div>
                    {activeIsoTxHash === selectedTxDetail.hash && (<pre style={rawPayloadCodeBlock}>{JSON.stringify(selectedTxDetail.rawPayload, null, 2)}</pre>)}
                  </div>
                </div>
              </div>
            );
          })()}




      {/* 🎯 MARKETPLACE ACTION MODAL */}
      {marketModal.show && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
          <div style={{ background: '#111', border: marketModal.mode === 'SELL' ? '1px solid #ff007f' : '1px solid #00d4ff', padding: '24px', borderRadius: '16px', maxWidth: '320px', width: '100%', textAlign: 'center' }}>
            <h3 style={{ color: marketModal.mode === 'SELL' ? '#ff007f' : '#00d4ff', fontSize: '14px', fontFamily: 'monospace', marginBottom: '8px' }}>
              {marketModal.mode === 'SELL' ? 'LIST NFT FOR SALE' : marketModal.mode === 'TRANSFER' ? 'TRANSFER ASSET' : 'MAKE ON-CHAIN OFFER'}
            </h3>
            <p style={{ color: '#888', fontSize: '10px', fontFamily: 'monospace', marginBottom: '16px' }}>
              {marketModal.mode === 'TRANSFER' ? 'Enter Destination XRP Address:' : 'Enter amount in XRP:'}
            </p>

            <input
              type={marketModal.mode === 'TRANSFER' ? 'text' : 'number'}
              step={marketModal.mode === 'TRANSFER' ? undefined : '0.1'}
              min="0"
              placeholder={marketModal.mode === 'TRANSFER' ? 'r...' : 'Amount in XRP...'}
              value={modalInput}
              onChange={(e) => setModalInput(e.target.value)}
              style={{ width: '100%', padding: '12px', background: '#000', border: '1px solid #333', color: '#00ffcc', borderRadius: '8px', fontSize: '14px', textAlign: 'center', boxSizing: 'border-box', marginBottom: '16px', outline: 'none', fontFamily: 'monospace' }}
            />

            <div style={{ display: 'flex', gap: '8px' }}>
              <button onClick={() => setMarketModal({ show: false, mode: '', targetAsset: null })} style={{ flex: 1, padding: '10px', background: '#222', color: '#888', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: 'pointer', fontSize: '10px' }}>CANCEL</button>
              <button onClick={executeExplorerMarketAction} disabled={actionLoading} style={{ flex: 1, padding: '10px', background: marketModal.mode === 'SELL' ? '#ff007f' : '#00d4ff', color: '#000', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: actionLoading ? 'not-allowed' : 'pointer', fontSize: '10px' }}>
                {actionLoading ? 'PROCESSING...' : 'SUBMIT'}
              </button>
            </div>
          </div>
        </div>
      )}



{/* ⚙ STAKED ASSET MANAGEMENT MODAL */}
{stakingModalAsset && (() => {
  const nftId = stakingModalAsset.nftId || stakingModalAsset.id || stakingModalAsset.NFTokenID;

  // 1. Live read from shared local storage
  let liveGlobalStakes = [];
  try {
    liveGlobalStakes = JSON.parse(localStorage.getItem(`btc_staked_tokens_${currentActiveUser}`)) || [];
  } catch(e) {}

  const globalStakedRecord = liveGlobalStakes.find(n => (n.id || n.nft_id || n.NFTokenID || n.nftId) === nftId) || {};

  // 2. 🎯 PARSE ON-CHAIN DATA (Fixes the 50 vs 150 SGH/day bug)
  let trueIssuer = String(stakingModalAsset.issuer || globalStakedRecord.issuer || '').toLowerCase();
  let trueTaxon = stakingModalAsset.taxon ?? globalStakedRecord.taxon;

  try {
    if (nftId && nftId.length === 64) {
      const parsed = xrpl.parseNFTokenID(nftId);
      trueIssuer = parsed.Issuer.toLowerCase();
      trueTaxon = parsed.Taxon;
    }
  } catch (e) {}

  const match = COLLECTION_REGISTRY.find(c => {
    if (c.issuer.toLowerCase() !== trueIssuer) return false;                                                                                                  const targetTaxon = parseInt(c.taxon, 10);
    if (targetTaxon === 0) return trueTaxon === 0 || trueTaxon === null || isNaN(trueTaxon);
    return trueTaxon === targetTaxon;
  });

  // Strict yield determination
  const dailyYield = Number(match?.yieldAmount || globalStakedRecord.yieldAmount || stakingModalAsset.yieldAmount || 50);
                                                                                                                                                            // 3. Math matches NFTUtility identically
  const earnedRewards = ((dailyYield / 86400) * stakeSecondsElapsed).toFixed(4);

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
      <div style={{ background: '#111', border: '1px solid #00ffcc', padding: '24px', borderRadius: '16px', maxWidth: '320px', width: '100%', textAlign: 'center' }}>
        <h3 style={{ color: '#00ffcc', fontSize: '14px', fontFamily: 'monospace', marginBottom: '8px' }}>
          MANAGE STAKE
        </h3>                                                                                                                                                     <p style={{ color: '#888', fontSize: '10px', fontFamily: 'monospace', marginBottom: '16px' }}>
          Asset: {stakingModalAsset.name || 'Sovereign Asset'}
        </p>

        {/* ⚡ REAL-TIME EARNED REWARDS COUNTER BOX */}                                                                                                           <div style={{ background: 'rgba(0,0,0,0.6)', border: '1px solid rgba(0,255,204,0.3)', borderRadius: '8px', padding: '10px', marginBottom: '16px', textAlign: 'left' }}>
          <div style={{ fontSize: '7px', color: '#6c7d93', fontFamily: 'monospace', marginBottom: '4px', letterSpacing: '1px' }}>EARNED SEAGULL CASH:</div>
          <div style={{ fontSize: '16px', fontFamily: 'monospace', fontWeight: 'bold', color: '#00ffcc' }}>
            {earnedRewards} <span style={{ fontSize: '11px', color: '#ff007f' }}>SGH</span>
          </div>
          <div style={{ fontSize: '7px', color: '#00d4ff', fontFamily: 'monospace', marginTop: '4px' }}>
            ⚡ Yield Rate: {dailyYield} SGH/day
          </div>
        </div>                                                                                                                                            
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>                                                                                      <button
            disabled={actionLoading}
            onClick={async () => {
              await handleExplorerClaim({ nftId: nftId, earnedRewards });                                                                                               localStorage.setItem(`persistent_stake_time_${nftId}`, Date.now().toString());
              setStakingModalAsset(null);
            }}
            style={{ width: '100%', padding: '12px', background: actionLoading ? '#555' : '#00ffcc', color: '#000', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: actionLoading ? 'not-allowed' : 'pointer', fontFamily: 'monospace', fontSize: '10px' }}
          >
            {actionLoading ? 'PROCESSING...' : '( CLAIM REWARDS )'}
          </button>

          <button
            disabled={actionLoading}
            onClick={async () => {
              await handleExplorerUnstake({ nftId: nftId, earnedRewards });
              localStorage.removeItem(`persistent_stake_time_${nftId}`);
              setStakingModalAsset(null);                                                                                                                             }}
            style={{ width: '100%', padding: '12px', background: actionLoading ? '#555' : '#ff3366', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: actionLoading ? 'not-allowed' : 'pointer', fontFamily: 'monospace', fontSize: '10px' }}
          >
            {actionLoading ? 'PROCESSING...' : '( UNSTAKE )'}
          </button>

          <button
            onClick={() => setStakingModalAsset(null)}
            style={{ width: '100%', padding: '8px', background: 'transparent', color: '#666', border: 'none', cursor: 'pointer', fontFamily: 'monospace', fontSize: '9px', marginTop: '4px' }}
          >
            CLOSE                                                                                                                                                   </button>
        </div>
      </div>
    </div>                                                                                                                                                  );
})()}

                                                                                                                                                                {/* 🚀 CUSTOM ALERT MODAL REPLACING NATIVE ALERTS */}
      {appAlert.show && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 11000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
          <div style={{ background: '#111', border: appAlert.type === 'error' ? '1px solid #ff3366' : '1px solid #00ffcc', padding: '24px', borderRadius: '16px', maxWidth: '320px', width: '100%', textAlign: 'center', boxShadow: appAlert.type === 'error' ? '0 0 30px rgba(255,51,102,0.2)' : '0 0 30px rgba(0,255,204,0.2)' }}>
            <h3 style={{ color: appAlert.type === 'error' ? '#ff3366' : '#00ffcc', fontSize: '14px', fontFamily: 'monospace', marginBottom: '12px', textTransform: 'uppercase' }}>                                                                                                                                                {appAlert.type === 'error' ? '⚠️ TRANSACTION FAILED' : '✔ SUCCESS'}
            </h3>
            <p style={{ color: '#aaa', fontSize: '11px', fontFamily: 'monospace', marginBottom: '20px', wordBreak: 'break-word' }}>
              {appAlert.message.replace('Transaction Failed: ', '')}                                                                                                  </p>
            <button
              onClick={() => setAppAlert({ show: false, message: '', type: 'error' })}
              style={{ width: '100%', padding: '10px', background: appAlert.type === 'error' ? 'rgba(255,51,102,0.1)' : 'rgba(0,255,204,0.1)', color: appAlert.type === 'error' ? '#ff3366' : '#00ffcc', border: appAlert.type === 'error' ? '1px solid #ff3366' : '1px solid #00ffcc', borderRadius: '8px', fontWeight: '900', cursor: 'pointer', fontSize: '11px', fontFamily: 'monospace' }}                                                                                           >
              ACKNOWLEDGE
            </button>
          </div>
        </div>
      )}
                                                                                                                                                                  {/* 👑 GENESIS MODAL */}                                                                                                                                {genesisModalTx && (
        <div style={modalOverlayStyle} onClick={() => setGenesisModalTx(null)}>
          <div style={{...modalContentStyle, border: '2px solid #eab308', textAlign: 'center', padding: '30px', maxWidth: '400px'}} onClick={(e) => e.stopPropagation()}>
            <span style={{ fontSize: '40px', display: 'block', marginBottom: '10px' }}>👑</span>
            <h2 style={{ color: '#eab308', fontSize: '20px', fontFamily: 'monospace', margin: '0 0 20px 0', letterSpacing: '2px' }}>NETWORK GENESIS</h2>
            <div style={{ background: '#000', padding: '15px', borderRadius: '8px', border: '1px solid rgba(234,179,8,0.3)', marginBottom: '20px' }}>
              <p style={{ color: '#eab308', fontSize: '10px', margin: '0 0 5px 0', fontFamily: 'monospace' }}>HASH</p>                                                  <p style={{ color: '#fff', fontSize: '11px', margin: 0, fontFamily: 'monospace', wordBreak: 'break-all' }}>{genesisModalTx.hash}</p>
            </div>
            <button onClick={() => setGenesisModalTx(null)} style={{ background: '#eab308', color: '#000', border: 'none', padding: '10px 30px', borderRadius: '6px', fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace' }}>CLOSE</button>
          </div>
        </div>
      )}                                                                                                                                                                                                                                                                                                            
                                                                                                                                                          {/* 🎯 TAB VIEW ROUTING: LEADERBOARDS / RICHLISTS */}
{!loading && activeTab === 'richlist' && (
  <div style={leaderboardGridStyle}>                                                                                                                                                                                                                                                                                    {/* ========================================= */}
    {/* 👑 SEAGULLCOIN (SGC) COLUMN               */}
    {/* ========================================= */}
    <div style={boardColumnStyle}>                                                                                                                              <div style={subTableHeaderStyle}>                                                                                                                           <span style={{color: '#00d4ff', fontSize: '10px', fontWeight: 'bold'}}>👑 SEAGULLCOIN WHALES (SGC)</span>
        <div style={buttonGroupStyle}>{['ALL', 'XRPL', 'XDC', 'FLARE'].map((opt) => (<button key={opt} onClick={() => { setSgcChainFilter(opt); setSgcPage(1); }} style={filterButtonStyle(sgcChainFilter === opt)}>{opt}</button>))}</div>
      </div>
                                                                                                                                                                {(() => {
        const safeSgcBalances = globalMetrics?.sgcTopBalances || [];                                                                                      
        // 🚀 IF SEARCHING: ONLY SHOW THE TARGET WALLET
        if (search) {
          const walletIndex = safeSgcBalances.findIndex(w => w.wallet.toLowerCase() === search.toLowerCase());

          if (walletIndex !== -1) {
            const w = safeSgcBalances[walletIndex];
            return (
              <div style={{...emptyStateCardStyle, padding: '15px', borderColor: '#00d4ff', boxShadow: '0 0 20px rgba(0,212,255,0.2)'}}>
                <h4 style={{ color: '#00d4ff', margin: '0 0 12px 0', fontFamily: 'monospace', fontSize: '12px' }}>🏆 FOUND ON SGC LEADERBOARD!</h4>
                <div style={leaderRowStyle}>
                  <div style={{display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0', flex: 1}}>
                    <span style={rankBadgeStyle}>#{walletIndex + 1}</span>
                    <span style={{...whaleAddressStyle, color: '#fff'}}>{w.wallet}</span>
                  </div>
                  <div style={{textAlign: 'right', flexShrink: 0, paddingLeft: '4px'}}>
                    <div style={leaderBalanceValueStyle}>{parseFloat(w.balance || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}</div>
                    {renderChainTag(w.chain)}
                  </div>
                </div>                                                                                                                                                  </div>
            );
          } else {
            return (
              <div style={emptyStateCardStyle}>
                <h4 style={{ color: 'gray', margin: '0 0 8px 0', fontFamily: 'monospace' }}>Rank: &gt; 100</h4>
                <p style={{ margin: 0, color: '#aaa', fontSize: '10px', fontFamily: 'monospace', lineHeight: '1.4' }}>
                  This searched wallet ({search.substring(0, 8)}...) is not currently in the top 100 whales for SGC.                                                      </p>
              </div>
            );
          }
        }

        // 🚀 IF NOT SEARCHING: SHOW THE NORMAL LEADERBOARD
        const filtered = safeSgcBalances.filter(w => sgcChainFilter === 'ALL' || w.chain?.toUpperCase() === sgcChainFilter);
        const startIndex = (sgcPage - 1) * RECORDS_PER_PAGE;
        const pageRows = filtered.slice(startIndex, startIndex + RECORDS_PER_PAGE);
        const totalPages = Math.ceil(filtered.length / RECORDS_PER_PAGE) || 1;

        if (pageRows.length === 0) {
          return <div style={emptyStateCardStyle}>No top holder data found for this network.</div>;
        }

        return (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', minHeight: 'auto' }}>
              {pageRows.map((whale, idx) => (
                <div key={idx} style={leaderRowStyle}>
                  <div style={{display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0', flex: 1}}>
                    <span style={rankBadgeStyle}>{startIndex + idx + 1}</span>
                    <span style={{...whaleAddressStyle, cursor: 'pointer'}} onClick={() => handleSearch(whale.wallet)} onMouseEnter={(e) => e.target.style.color = '#00d4ff'} onMouseLeave={(e) => e.target.style.color = '#aaa'}>{whale.wallet}</span>
                  </div>
                  <div style={{textAlign: 'right', flexShrink: 0, paddingLeft: '4px'}}>
                    <div style={leaderBalanceValueStyle}>{parseFloat(whale.balance || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}</div>
                    {renderChainTag(whale.chain)}
                  </div>
                </div>
              ))}
            </div>

            {filtered.length > RECORDS_PER_PAGE && (
              <div style={paginationFooterStyle}>
                <button disabled={sgcPage === 1} onClick={() => setSgcPage(p => p - 1)} style={pageNavButtonStyle(sgcPage === 1)}>◀ PREV</button>
                <span style={pageIndicatorStyle}>PAGE {sgcPage} / {totalPages}</span>
                <button disabled={sgcPage === totalPages} onClick={() => setSgcPage(p => p + 1)} style={pageNavButtonStyle(sgcPage === totalPages)}>NEXT ▶</button>
              </div>
            )}
          </>
        );
      })()}
    </div>

    {/* ========================================= */}
    {/* 👑 SEAGULLCASH (SGCSH) COLUMN             */}
    {/* ========================================= */}
    <div style={boardColumnStyle}>
      <div style={subTableHeaderStyle}>
        <span style={{color: '#ff007f', fontSize: '10px', fontWeight: 'bold'}}>👑 SEAGULLCASH WHALES (SGCSH)</span>
        <div style={buttonGroupStyle}>{['ALL', 'XRPL', 'HEDERA', 'STELLAR'].map((opt) => (<button key={opt} onClick={() => { setSgcshChainFilter(opt); setSgcshPage(1); }} style={filterButtonStyle(sgcshChainFilter === opt)}>{opt}</button>))}</div>
      </div>

      {(() => {
        const safeSgcshBalances = globalMetrics?.sgcshTopBalances || [];

        // 🚀 IF SEARCHING: ONLY SHOW THE TARGET WALLET
        if (search) {
          const walletIndex = safeSgcshBalances.findIndex(w => w.wallet.toLowerCase() === search.toLowerCase());

          if (walletIndex !== -1) {
            const w = safeSgcshBalances[walletIndex];
            return (
              <div style={{...emptyStateCardStyle, padding: '15px', borderColor: '#ff007f', boxShadow: '0 0 20px rgba(255,0,127,0.2)'}}>
                <h4 style={{ color: '#ff007f', margin: '0 0 12px 0', fontFamily: 'monospace', fontSize: '12px' }}>🏆 FOUND ON SGCSH LEADERBOARD!</h4>
                <div style={leaderRowStyle}>
                  <div style={{display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0', flex: 1}}>
                    <span style={{...rankBadgeStyle, color: '#ff007f', borderColor: 'rgba(255,0,127,0.2)'}}>#{walletIndex + 1}</span>
                    <span style={{...whaleAddressStyle, color: '#fff'}}>{w.wallet}</span>
                  </div>
                  <div style={{textAlign: 'right', flexShrink: 0, paddingLeft: '4px'}}>
                    <div style={leaderBalanceValueStyle}>{parseFloat(w.balance || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}</div>
                    <span style={chainBadgeStyle(w.chain)}>{w.chain}</span>
                  </div>
                </div>
              </div>
            );
          } else {
            return (
              <div style={emptyStateCardStyle}>                                                                                                                           <h4 style={{ color: 'gray', margin: '0 0 8px 0', fontFamily: 'monospace' }}>Rank: &gt; 100</h4>
                <p style={{ margin: 0, color: '#aaa', fontSize: '10px', fontFamily: 'monospace', lineHeight: '1.4' }}>                                                      This searched wallet ({search.substring(0, 8)}...) is not currently in the top 100 whales for SGCSH.
                </p>
              </div>
            );
          }
        }
                                                                                                                                                                  // 🚀 IF NOT SEARCHING: SHOW THE NORMAL LEADERBOARD
        const filtered = safeSgcshBalances.filter(w => sgcshChainFilter === 'ALL' || w.chain?.toUpperCase() === sgcshChainFilter);
        const startIndex = (sgcshPage - 1) * RECORDS_PER_PAGE;
        const pageRows = filtered.slice(startIndex, startIndex + RECORDS_PER_PAGE);
        const totalPages = Math.ceil(filtered.length / RECORDS_PER_PAGE) || 1;

        if (pageRows.length === 0) {
          return <div style={emptyStateCardStyle}>No top holder data found for this network.</div>;
        }

        return (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', minHeight: 'auto' }}>                                                                   {pageRows.map((whale, idx) => (
                <div key={idx} style={leaderRowStyle}>                                                                                                                      <div style={{display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0', flex: 1}}>
                    <span style={{...rankBadgeStyle, color: '#ff007f', borderColor: 'rgba(255,0,127,0.2)'}}>{startIndex + idx + 1}</span>
                    <span style={{...whaleAddressStyle, cursor: 'pointer'}} onClick={() => handleSearch(whale.wallet)} onMouseEnter={(e) => e.target.style.color = '#00d4ff'} onMouseLeave={(e) => e.target.style.color = '#aaa'}>{whale.wallet}</span>
                  </div>                                                                                                                                                    <div style={{textAlign: 'right', flexShrink: 0, paddingLeft: '4px'}}>                                                                                       <div style={leaderBalanceValueStyle}>{parseFloat(whale.balance || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}</div>
                    <span style={chainBadgeStyle(whale.chain)}>{whale.chain}</span>                                                                                         </div>
                </div>                                                                                                                                                  ))}                                                                                                                                                     </div>

            {filtered.length > RECORDS_PER_PAGE && (
              <div style={paginationFooterStyle}>
                <button disabled={sgcshPage === 1} onClick={() => setSgcshPage(p => p - 1)} style={pageNavButtonStyle(sgcshPage === 1)}>◀ PREV</button>
                <span style={pageIndicatorStyle}>PAGE {sgcshPage} / {totalPages}</span>
                <button disabled={sgcshPage === totalPages} onClick={() => setSgcshPage(p => p + 1)} style={pageNavButtonStyle(sgcshPage === totalPages)}>NEXT ▶</button>
              </div>
            )}
          </>
        );
      })()}
    </div>                                                                                                                                                
  </div>                                                                                                                                                  )}


          {!loading && results && results.length === 0 && activeTab === 'search' && (
            <div style={emptyStateCardStyle}><p style={{ margin: 0, color: '#555', fontSize: '11px', letterSpacing: '1px' }}>⚠️ NO LEDGER ALLOCATIONS FOUND FOR THIS IDENTITY TARGET.</p></div>                                                                                                                                )}
        </div>                                                                                                                                                  </div>
    </div>
  );                                                                                                                                                      };                                                                                                                                                        
// ==========================================
// STYLES MATRIX (Hoisted to prevent re-renders)
// ==========================================
const containerStyle = { minHeight: '100vh', backgroundColor: '#02050a', display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '16px 12px', position: 'relative', overflowX: 'hidden', color: '#fff', boxSizing: 'border-box', width: '100%' };
const oceanSkyGradient = { position: 'absolute', inset: 0, background: 'linear-gradient(to bottom, #010a15 0%, #051932 40%, #1a0b2e 70%, #0d2646 100%)', zIndex: 1 };
const synthwaveHorizonLine = { position: 'absolute', top: '55%', left: 0, width: '100%', height: '2px', background: 'linear-gradient(90deg, transparent, #00d4ff, #ff007f, #00d4ff, transparent)', zIndex: 2, opacity: 0.6 };                                                                                       const perspectiveBeachGrid = { position: 'absolute', top: '55%', bottom: 0, left: '-50%', right: '-50%', backgroundImage: 'linear-gradient(rgba(0, 212, 255, 0.15) 1px, transparent 1px), linear-gradient(90deg, rgba(0, 212, 255, 0.15) 1px, transparent 1px)', backgroundSize: '50px 50px', transform: 'perspective(180px) rotateX(65deg)', transformOrigin: 'top center', zIndex: 2, opacity: 0.5 };
const neonSunGlow = { position: 'absolute', top: '25%', left: '50%', transform: 'translate(-50%, -50%)', width: '100%', maxWidth: '500px', height: '500px', background: 'radial-gradient(circle, rgba(0,212,255,0.08) 0%, rgba(255,0,127,0.03) 50%, transparent 100%)', filter: 'blur(60px)', pointerEvents: 'none', zIndex: 2 };                                                                                                                                             const ambientWaterReflection = { position: 'absolute', bottom: 0, left: 0, width: '100%', height: '40%', background: 'linear-gradient(to top, rgba(0, 255, 204, 0.04), transparent)', pointerEvents: 'none', zIndex: 3 };
const uiCanvasFrame = { width: '100%', maxWidth: '740px', position: 'relative', zIndex: '10', display: 'flex', flexDirection: 'column', alignItems: 'center', boxSizing: 'border-box' };
const logoBadgeStyle = { width: '48px', height: '48px', borderRadius: '14px', border: '1px solid rgba(0, 212, 255, 0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '20px', backgroundColor: 'rgba(5, 15, 25, 0.8)', marginBottom: '12px', boxShadow: '0 0 25px rgba(0,212,255,0.2)', color: '#00d4ff', lineHeight: '48px', textAlign: 'center' };
const titleStyle = { margin: 0, fontSize: '26px', fontWeight: '900', fontStyle: 'italic', letterSpacing: '-0.5px', textTransform: 'uppercase', textAlign: 'center' };
const subtitleStyle = { margin: '4px 0 0 0', fontSize: '8px', color: '#6c7d93', letterSpacing: '1.5px', fontWeight: 'bold', fontFamily: 'monospace', textAlign: 'center' };
                                                                                                                                                          const searchContainerStyle = { width: '100%', backgroundColor: 'rgba(4, 12, 22, 0.7)', backdropFilter: 'blur(20px)', border: '1px solid rgba(255, 255, 255, 0.05)', borderRadius: '12px', display: 'flex', alignItems: 'center', overflow: 'hidden', marginBottom: '20px', boxShadow: '0 15px 35px rgba(0,0,0,0.5)', boxSizing: 'border-box' };
const inputPrefixStyle = { paddingLeft: '14px', color: '#ff007f', fontFamily: 'monospace', fontSize: '11px', fontWeight: 'bold', flexShrink: 0, whiteSpace: 'nowrap' };
const inputFieldStyle = { width: '100%', backgroundColor: 'transparent', border: 'none', padding: '14px 10px', outline: 'none', color: '#fff', fontFamily: 'monospace', fontSize: '12px', boxSizing: 'border-box', minWidth: '0' };
const scoutButtonStyle = { padding: '0 16px', height: '46px', backgroundColor: '#00d4ff', color: '#000', fontWeight: '900', fontStyle: 'italic', border: 'none', cursor: 'pointer', fontSize: '11px', letterSpacing: '0.5px', flexShrink: 0 };

const tableHeaderStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 4px', fontSize: '8px', fontWeight: 'bold', letterSpacing: '0.5px', width: '100%', marginBottom: '8px', color: '#4a5d78', fontFamily: 'monospace' };                                                  const liveBadgeStyle = { color: '#00ffcc', backgroundColor: 'rgba(0,255,204,0.03)', border: '1px solid rgba(0,255,204,0.12)', padding: '2px 6px', borderRadius: '4px' };

const resultCardStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', backdropFilter: 'blur(10px)', border: '1px solid rgba(255, 255, 255, 0.04)', borderRadius: '12px', padding: '12px 14px', width: '100%', boxSizing: 'border-box', cursor: 'pointer', transition: 'all 0.2s ease-in-out', gap: '8px', flexWrap: 'wrap' };
const resultCardRightBlock = { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px', flexShrink: 0, marginLeft: 'auto', textAlign: 'right', minWidth: '120px' };

const logoWrapperStyle = { width: '54px', height: '54px', backgroundColor: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '2px', boxSizing: 'border-box', flexShrink: 0, overflow: 'hidden', position: 'relative' };
const logoImageStyle = { width: '100%', height: '100%', objectFit: 'contain' };

const modalOverlayStyle = { position: 'fixed', inset: 0, backgroundColor: 'rgba(1, 5, 10, 0.85)', backdropFilter: 'blur(15px)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px', boxSizing: 'border-box' };
const modalContentStyle = { backgroundColor: '#050c16', border: '1px solid rgba(0, 212, 255, 0.2)', borderRadius: '16px', width: '100%', maxWidth: '600px', maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 0 50px rgba(0,0,0,0.8), inset 0 0 20px rgba(0,212,255,0.05)', boxSizing: 'border-box' };
const modalHeaderStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderBottom: '1px solid rgba(255,255,255,0.05)', backgroundColor: 'rgba(0,0,0,0.3)' };
const modalSuccessBadge = { backgroundColor: 'rgba(0,255,204,0.1)', color: '#00ffcc', border: '1px solid rgba(0,255,204,0.3)', padding: '2px 8px', borderRadius: '4px', fontSize: '8px', fontFamily: 'monospace', fontWeight: 'bold' };
const modalCloseButtonStyle = { background: 'transparent', border: 'none', color: '#888', fontSize: '16px', cursor: 'pointer', fontFamily: 'monospace' };
const modalBodyStyle = { padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px' };
const modalRowStyle = { display: 'flex', flexDirection: 'column', gap: '4px', borderBottom: '1px solid rgba(255,255,255,0.02)', paddingBottom: '8px' };
const modalLabelStyle = { fontSize: '8px', color: '#6c7d93', fontFamily: 'monospace', letterSpacing: '1px', fontWeight: 'bold' };
const modalValueStyle = { fontSize: '11px', color: '#fff', fontFamily: 'monospace', wordBreak: 'break-all' };
const modalLinkStyle = { fontSize: '11px', color: '#00d4ff', fontFamily: 'monospace', textDecoration: 'none', wordBreak: 'break-all' };
const rawJsonToggleStyle = { backgroundColor: 'rgba(0,212,255,0.1)', border: '1px solid rgba(0,212,255,0.3)', color: '#00d4ff', padding: '6px 12px', borderRadius: '6px', fontSize: '9px', fontFamily: 'monospace', cursor: 'pointer', fontWeight: 'bold' };

const assetNameStyle = { margin: 0, fontSize: '14px', fontWeight: '900', fontStyle: 'italic', textTransform: 'uppercase', color: '#fff' };
const metaDataStyle = { display: 'flex', alignItems: 'center', gap: '4px', marginTop: '2px', fontFamily: 'monospace', fontSize: '9px', minWidth: '0' };

const balanceValueStyle = { fontSize: '16px', fontFamily: 'monospace', fontWeight: 'bold', color: '#00ffcc', lineHeight: '1.1', wordBreak: 'break-all' };
const balanceLabelStyle = { color: '#4a5d78', fontSize: '7px', fontWeight: '900', marginTop: '2px', letterSpacing: '0.5px', fontFamily: 'monospace' };

const loadingStatusStyle = { textTransform: 'uppercase', fontFamily: 'monospace', fontSize: '9px', color: '#00d4ff', letterSpacing: '1px', marginBottom: '8px' };
const loadingPulseBar = { width: '100px', height: '2px', background: 'linear-gradient(90deg, transparent, #00ffcc, transparent)', margin: '0 auto' };
const emptyStateCardStyle = {
  backgroundColor: 'rgba(5, 12, 22, 0.9)',
  border: '1px solid rgba(0, 212, 255, 0.2)',
  borderRadius: '12px',
  padding: '35px 15px',
  textAlign: 'center',
  width: '100%',
  boxShadow: '0 0 30px rgba(0,0,0,0.8), inset 0 0 15px rgba(0,212,255,0.05)'
};

const drawerPanelStyle = { background: 'linear-gradient(135deg, rgba(2, 8, 16, 0.95), rgba(8, 20, 35, 0.95))', backdropFilter: 'blur(20px)', border: '1px solid rgba(0, 212, 255, 0.15)', borderTop: 'none', borderBottomLeftRadius: '12px', borderBottomRightRadius: '12px', padding: '14px', marginTop: '-8px', position: 'relative', zIndex: 5, boxShadow: 'inset 0 10px 25px rgba(0,0,0,0.8), 0 10px 30px rgba(0,0,0,0.5)', width: '100%', boxSizing: 'border-box' };

const drawerMetaLine = { fontSize: '8px', fontFamily: 'monospace', color: '#4a5d78', letterSpacing: '0.5px', marginBottom: '10px' };
const txStatusTextStyle = { fontSize: '10px', fontFamily: 'monospace', color: '#4a5d78', textAlign: 'center', padding: '8px 0' };
const txRowStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.02)', padding: '10px 12px', borderRadius: '8px', cursor: 'pointer', width: '100%', boxSizing: 'border-box', gap: '6px' };
const txHashTextStyle = { fontFamily: 'monospace', fontSize: '9px', color: '#eee', fontWeight: 'bold' };
const txCounterpartyStyle = { fontFamily: 'monospace', fontSize: '9px', color: '#555', marginTop: '1px', maxWidth: '160px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const txTimeStyle = { fontSize: '8px', color: '#3a4b61', marginTop: '1px', fontFamily: 'monospace' };
const isoTerminalWrapperStyle = { background: 'linear-gradient(180deg, #010408, #030a14)', border: '1px solid rgba(0,212,255,0.2)', borderRadius: '8px', padding: '12px', marginTop: '8px', width: '100%', boxSizing: 'border-box', fontFamily: 'monospace', boxShadow: 'inset 0 0 15px rgba(0,0,0,0.9)' };         const terminalHeaderBar = { display: 'flex', justifyContent: 'space-between', fontSize: '8px', color: '#555', borderBottom: '1px solid #222', paddingBottom: '4px', marginBottom: '6px', fontWeight: 'bold' };
const rawPayloadCodeBlock = { margin: 0, padding: 0, color: '#00ffcc', fontSize: '9px', overflowX: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all', lineHeight: '1.3' };
const selectDropdownStyle = { colorScheme: 'dark', backgroundColor: 'rgba(5, 12, 22, 0.9)', color: '#ff007f', border: '1px solid rgba(255,0,127,0.3)', borderRadius: '4px', padding: '5px 8px', fontFamily: 'monospace', fontSize: '10px', fontWeight: 'bold', outline: 'none', cursor: 'pointer' };
const amountInputStyle = { colorScheme: 'dark', backgroundColor: 'transparent', color: '#00ffcc', border: 'none', borderBottom: '1px solid rgba(0,212,204,0.3)', width: '50px', fontFamily: 'monospace', fontSize: '11px', outline: 'none', textAlign: 'center' };


const tabContainerStyle = { display: 'flex', gap: '8px', width: '100%', marginBottom: '16px', borderBottom: '1px solid rgba(255,255,255,0.05)', boxSizing: 'border-box' };
const tabButtonStyle = { flex: 1, backgroundColor: 'transparent', border: 'none', borderBottom: '2px solid transparent', padding: '10px', cursor: 'pointer', fontFamily: 'monospace', fontSize: '10px', fontWeight: 'bold', letterSpacing: '0.5px', outline: 'none' };                                              
const leaderboardGridStyle = { display: 'flex', width: '100%', gap: '16px', flexDirection: 'row', flexWrap: 'wrap', boxSizing: 'border-box' };
const boardColumnStyle = { flex: '1 1 300px', display: 'flex', flexDirection: 'column', gap: '8px', minWidth: '0' };

const leaderRowStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(5, 12, 22, 0.4)', backdropFilter: 'blur(10px)', border: '1px solid rgba(255,255,255,0.03)', borderRadius: '10px', padding: '10px 12px', boxSizing: 'border-box', minWidth: '0', gap: '6px' };
const rankBadgeStyle = { width: '20px', height: '20px', borderRadius: '5px', border: '1px solid rgba(0,212,255,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '9px', fontFamily: 'monospace', color: '#00d4ff', backgroundColor: 'rgba(0,0,0,0.3)', flexShrink: 0 };
const whaleAddressStyle = { fontFamily: 'monospace', fontSize: '10px', color: '#aaa', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const leaderBalanceValueStyle = { fontFamily: 'monospace', fontSize: '12px', fontWeight: 'bold', color: '#fff', lineHeight: '1.1', wordBreak: 'break-all' };
const subTableHeaderStyle = { display: 'flex', flexDirection: 'column', gap: '6px', padding: '2px 0', width: '100%', marginBottom: '4px' };
const buttonGroupStyle = { display: 'flex', gap: '2px', backgroundColor: 'rgba(0, 0, 0, 0.4)', padding: '2px', borderRadius: '5px', border: '1px solid rgba(255,255,255,0.03)', alignSelf: 'flex-start' };

const filterButtonStyle = (isActive) => ({ padding: '3px 8px', fontSize: '8px', fontWeight: 'bold', fontFamily: 'monospace', border: 'none', borderRadius: '3px', cursor: 'pointer', backgroundColor: isActive ? '#ff007f' : 'transparent', color: isActive ? '#fff' : '#6c7d93', boxShadow: isActive ? '0 0 8px rgba(255,0,127,0.3)' : 'none' });

const paginationFooterStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '8px', padding: '4px', backgroundColor: 'rgba(0,0,0,0.2)', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.02)' };
const pageIndicatorStyle = { fontFamily: 'monospace', fontSize: '9px', color: '#6c7d93', fontWeight: 'bold' };
const pageNavButtonStyle = (isDisabled) => ({ backgroundColor: isDisabled ? 'transparent' : 'rgba(255, 255, 255, 0.03)', border: '1px solid ' + (isDisabled ? 'rgba(255,255,255,0.05)' : 'rgba(0, 212, 255, 0.2)'), color: isDisabled ? '#334155' : '#00d4ff', padding: '4px 8px', borderRadius: '3px', fontSize: '8px', fontWeight: 'bold', fontFamily: 'monospace', cursor: isDisabled ? 'not-allowed' : 'pointer' });

const TransactionRow = React.memo(({ tx, onClick, fiatMatrix }) => { // 🦅 ADD fiatMatrix PROP HERE
  const rawTx = tx.rawPayload?.tx_json || {};
  const isGenesis = GENESIS_HASHES.includes(tx.hash);
  const isBurnTx = String(tx.type || '').toUpperCase().includes('BURN') || rawTx.TransactionType === 'NFTokenBurn';
  const hasNft = Boolean(tx.nftTokenId || rawTx.NFTokenID || isBurnTx);
  const hasUriOrMemo = Boolean(tx.uri || (rawTx.Memos && rawTx.Memos.length > 0));
  const hasAnyMetadata = hasNft || hasUriOrMemo;
  const isTxSuccess = getTxSuccessState(tx);
  const isAmm = rawTx.TransactionType === 'AMMDeposit' || rawTx.TransactionType === 'AMMWithdraw';

  // 🚀 Extract dual assets for AMM pools
  let displayAmount = formatTruncatedAmount(tx.amount, tx.currency);
  if (isAmm && (rawTx.Asset2 || rawTx.Amount2)) {
    const rawAsset2 = rawTx.Asset2 || {};
    const rawAmt2 = rawTx.Amount2 || {};
    const asset2Currency = rawAmt2.currency || rawAsset2.currency || 'LP';
    const cleanAsset2Currency = decodeAmmCurrency(asset2Currency);
    const amount2Val = rawAmt2.value || rawTx.Asset2Value || '';
    if (amount2Val) {
      displayAmount = (
        <span>
          {formatTruncatedAmount(tx.amount, tx.currency)} <span style={{ color: '#ff007f' }}>+</span> {formatTruncatedAmount(amount2Val, cleanAsset2Currency)}
        </span>
      );
    }
  }

  const nativeCurrencyMap = { 'STELLAR': 'XLM', 'XLM': 'XLM', 'HBAR': 'HBAR', 'XRPL': 'XRP', 'XDC': 'XDC', 'FLARE': 'FLR' };
  const coinKey = tx.currency || nativeCurrencyMap[tx.chain?.toUpperCase()] || 'XRP';

  // 🦅 FIAT CALCULATION ENGINE
  let usdRate = 0;
  const sym = coinKey.toUpperCase();
  if (sym.includes('SGC') || sym.includes('SEAGULLCOIN')) usdRate = fiatMatrix?.SGC_USD || 0;
  else if (sym.includes('SGH') || sym.includes('SEAGULLCASH')) usdRate = fiatMatrix?.SGH_USD || 0;
  else if (sym === 'XRP') usdRate = fiatMatrix?.XRP_USD || 0;
  else if (sym === 'XLM') usdRate = fiatMatrix?.XLM_USD || 0;
  else if (sym === 'HBAR') usdRate = fiatMatrix?.HBAR_USD || 0;
  else if (sym === 'XDC') usdRate = fiatMatrix?.XDC_USD || 0;
  else if (sym === 'FLR' || sym === 'FLARE') usdRate = fiatMatrix?.FLR_USD || 0;
  else if (sym === 'RLUSD') usdRate = 1.00;

  const parsedAmount = parseFloat(tx.amount || 0);
  const fiatValue = parsedAmount * usdRate;

  let coinLogo = ASSET_LOGOS[coinKey] || ASSET_LOGOS[tx.chain];
  if (!coinLogo && DIRECT_NFT_OVERRIDES && (tx.nftTokenId || rawTx.NFTokenID) && DIRECT_NFT_OVERRIDES[tx.nftTokenId || rawTx.NFTokenID]) {
    coinLogo = DIRECT_NFT_OVERRIDES[tx.nftTokenId || rawTx.NFTokenID].image;
  }
  if (!coinLogo) coinLogo = 'https://files.catbox.moe/kl2ii3.png';

  return (
    <div onClick={() => onClick(tx)} style={{ ...resultCardStyle, borderColor: hasAnyMetadata ? 'rgba(0, 255, 204, 0.3)' : 'rgba(255, 255, 255, 0.05)', background: 'rgba(5, 10, 15, 0.4)', padding: '12px 14px', cursor: 'pointer' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0', flex: 1, paddingRight: '4px' }}>
        {isGenesis ? (
          <span style={{ fontSize: '14px', flexShrink: 0 }}>👑</span>
        ) : (
          <span style={{ color: isTxSuccess ? '#00ffcc' : '#ff3366', fontSize: '12px', fontWeight: 'bold', flexShrink: 0 }}>
            {isTxSuccess ? '✔' : '✖'}
          </span>
        )}

        <div style={{ width: '28px', height: '28px', minWidth: '28px', borderRadius: '50%', overflow: 'hidden', background: 'rgba(0,0,0,0.5)', border: '1px solid rgba(255,255,255,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          {isBurnTx ? (
            <ThumbnailImage isBurned={true} />
          ) : hasNft ? (
            <ThumbnailImage nftId={tx.nftTokenId || rawTx.NFTokenID} ipfsUri={tx.uri} alt={coinKey} isBurned={false} />
          ) : (
            <img src={coinLogo} alt={coinKey} style={{ width: '100%', height: '100%', objectFit: 'cover' }} onError={(e) => { e.target.src = 'https://files.catbox.moe/kl2ii3.png'; }} />
          )}
        </div>

        <div style={{ minWidth: '0', flex: 1, overflow: 'hidden' }}>
          <div style={{ fontSize: '11px', fontWeight: '900', color: '#fff', fontFamily: 'monospace', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {isGenesis ? `GENESIS ${cleanTxType(tx.type)}` : cleanTxType(tx.type)} {isAmm && <span style={{ color: '#00d4ff', fontSize: '8px' }}>[DUAL ASSET]</span>}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginTop: '3px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '7px', color: '#6c7d93', fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
              {tx.timestamp ? tx.timestamp.replace(/,\s*\d{4}/, '') : 'N/A'}
            </span>
            {hasNft && (
              <span title="Contains NFToken / NFT Asset Data" onClick={(e) => { e.stopPropagation(); onClick(tx); }} style={{ color: '#ff007f', fontSize: '7px', cursor: 'pointer', background: 'rgba(255,0,127,0.1)', padding: '1px 4px', borderRadius: '4px', fontWeight: 'bold', fontFamily: 'monospace' }}>
                GALLERY
              </span>
            )}
            {hasUriOrMemo && (
              <span title="Contains ISO / URI Remittance Metadata" onClick={(e) => { e.stopPropagation(); onClick(tx); }} style={{ color: '#00d4ff', fontSize: '7px', cursor: 'pointer', background: 'rgba(0,212,255,0.1)', padding: '1px 4px', borderRadius: '4px', fontWeight: 'bold', fontFamily: 'monospace' }}>
                ISO
              </span>
            )}
          </div>
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', minWidth: '110px', maxWidth: '190px', overflow: 'hidden' }}>
        <div style={{ fontFamily: 'monospace', fontSize: '11px', fontWeight: 'bold', color: '#00ffcc', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap', width: '100%', textAlign: 'right' }}>
          {displayAmount}
        </div>
        
        {/* 🦅 NEW FIAT RENDER BLOCK */}
        {fiatValue > 0 && (
          <div style={{ fontFamily: 'monospace', fontSize: '10px', color: '#00ffcc', marginTop: '2px', opacity: 0.8 }}>
            ≈ ${fiatValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        )}

        <div style={{ fontFamily: 'monospace', fontSize: '8px', color: '#00d4ff', marginTop: '2px' }}>
          {tx.hash ? `${tx.hash.slice(0, 6)}...${tx.hash.slice(-6)} ↗` : ''}
        </div>
      </div>
    </div>
  );
});


export default SeagullExplorer;
