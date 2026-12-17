import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import * as xrpl from 'xrpl';
import CryptoJS from 'crypto-js';
import { DIRECT_NFT_OVERRIDES } from './nftRegistry';

const XRPL_NODES = [
  'wss://xrplcluster.com',
  'wss://s1-clio.ripple.com',
  'wss://s2-clio.ripple.com',
  'wss://s1.ripple.com',
  'wss://s2.ripple.com'
];

const BACKEND_NODES = [
  'https://seagull-xlm.xyz',
  'https://backup-node.seagull-xlm.xyz',
  'https://decentralized-worker.seagull.workers.dev'
];

const COLLECTION_REGISTRY = [
  { name: 'GENESIS', issuer: 'rftc7W745AzRikYjWDn669nCE4CNNttzcz', taxon: 23173, yieldAmount: 150, label: 'Genesis Tier', prefix: 'Seagull' },
  { name: '2ND_EDITION', issuer: 'rnCVggVUH7F76JBKNEEASZB8QahfYzc6fT', taxon: 148407461, yieldAmount: 50, label: '2nd Edition', prefix: 'Bored Seagull' },
  { name: '3RD_EDITION', issuer: 'rKoREYA3cFXPbAUtfj1Y2duMMymuWpuNDE', taxon: 3, yieldAmount: 25, label: '3rd Edition', prefix: 'Bored Seagull Club' },
  { name: 'MANSIONS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 0, yieldAmount: 500, label: 'Seagullmansions', prefix: 'Seagullmansions' },
  { name: 'BUSINESS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 3, yieldAmount: 250, label: 'Commercial Business', prefix: 'SeagullBusiness' },
  { name: 'APARTMENTS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 2, yieldAmount: 50, label: 'Luxury Apartment', prefix: 'Seagullapartments' },
  { name: 'HERON', issuer: 'rKoREYA3cFXPbAUtfj1Y2duMMymuWpuNDE', taxon: 1, yieldAmount: 1, label: 'Heron Asset', prefix: 'Heron' },
  { name: 'SEAGULLVERSE', issuer: 'rnCVggVUH7F76JBKNEEASZB8QahfYzc6fT', taxon: 2, yieldAmount: 10, label: 'Seagullverse Base', prefix: 'Seagullverse' }
];

const STAKING_DESTINATION = 'rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf';
const SEAGULL_COIN_HEX = '53656167756C6C436F696E000000000000000000';
const SERVER_FALLBACK_IMAGE = 'https://seagull-xlm.xyz/seagull-assets/gif-backups/QmePkAxcx4TJC9BMyjpU2dxf54CDaD3V5L2h7sxTHfGFZC.gif';

async function fetchWithBackendRedundancy(endpointPath, options = {}) {
  for (const baseUrl of BACKEND_NODES) {
    try {
      const res = await fetch(`${baseUrl}${endpointPath}`, options);
      if (res.ok) return res;
    } catch (err) {
      console.warn(`⚠️ Backend node failed for ${baseUrl}, shifting to redundant region...`);
    }
  }
  throw new Error("All redundant backend synchronization nodes failed.");
}

// 🧠 SMART COLLECTION MATCHER
const getCollectionName = (nftName) => {
  if (!nftName) return 'UNKNOWN';
  const clean = nftName.trim().toLowerCase();

  if (clean.includes('seagullmansions') || clean.includes('mansions')) return 'MANSIONS';
  if (clean.includes('bored seagull club') || clean.includes('bored seagul club')) return '3RD_EDITION';
  if (clean.includes('bored seagull #')) return '2ND_EDITION';
  if (clean.includes('business')) return 'BUSINESS';
  if (clean.includes('apartment')) return 'APARTMENTS';
  if (clean.includes('heron')) return 'HERON';
  if (clean.includes('metro')) return 'SEAGULLVERSE';

  if (/#\d{4}$/.test(clean) || /^\d{4}$/.test(clean)) {
    return 'SEAGULLVERSE';
  }

  if (clean.endsWith('seagull') || (clean.includes('seagull') && !clean.includes('bored') && !clean.includes('seagullverse'))) {
    return 'GENESIS';
  }

  if (
    !clean.startsWith('seagull') &&
    !clean.startsWith('bored') &&
    !clean.includes('heron') &&
    ( /#\d{4}$/.test(clean) || /^\d{4}$/.test(clean) || (clean.split(/\s+/).length >= 2 && !clean.startsWith('seagull')) )
  ) {
    return 'SEAGULLVERSE';
  }

  if (clean.includes('seagullverse')) return 'SEAGULLVERSE';

  const words = clean.split(/\s+/);
  if (words.length >= 2 && words.length <= 7 && words[words.length - 1] === 'seagull') {
    return 'GENESIS';
  }

  return 'UNKNOWN';
};

const getSequenceFromNftId = (nftId) => {
  if (!nftId || nftId.length !== 64) return null;
  try { return parseInt(nftId.slice(-8), 16); } catch (e) { return null; }
};

// 🔎 CASE-INSENSITIVE REGISTRY + COLLECTION/SEQUENCE FALLBACK MAP
const { NORMALIZED_OVERRIDES, BY_COL_SEQ_OVERRIDES, BY_COLLECTION_IMAGES } = (() => {
  const map = {};
  const byColSeq = {};
  const byColImages = {};

  if (typeof DIRECT_NFT_OVERRIDES === 'object' && DIRECT_NFT_OVERRIDES !== null) {
    Object.keys(DIRECT_NFT_OVERRIDES).forEach(k => {
      const entry = DIRECT_NFT_OVERRIDES[k];
      map[k.toLowerCase()] = entry;

      if (entry?.name && entry?.image) {
        const col = getCollectionName(entry.name);
        const imgStr = String(entry.image);
        const hasValidQm = /Qm[1-9A-HJ-NP-Za-km-z]{44}/.test(imgStr) || imgStr.includes('gif-backups/Qm');

        if (col && col !== 'UNKNOWN' && hasValidQm) {
          if (!byColImages[col]) byColImages[col] = [];
          if (!byColImages[col].includes(entry.image)) {
            byColImages[col].push(entry.image);
          }

          const numMatch = entry.name.match(/#(\d+)/);
          if (numMatch) {
            const num = parseInt(numMatch[1], 10);
            byColSeq[`${col}_${num}`] = entry;
          }
          const seq = getSequenceFromNftId(k);
          if (seq !== null && !byColSeq[`${col}_${seq}`]) {
            byColSeq[`${col}_${seq}`] = entry;
          }
        }
      }
    });
  }
  return { NORMALIZED_OVERRIDES: map, BY_COL_SEQ_OVERRIDES: byColSeq, BY_COLLECTION_IMAGES: byColImages };
})();

// Standardizes names so you never get 3 different versions ("Luxury Apartment", "Seagull Apartments", "Seagullapartments #31")
const normalizeNftDisplayName = (rawName, collectionKey, sequenceNum) => {
  const colObj = COLLECTION_REGISTRY.find(c => c.name === collectionKey);
  const seqSuffix = sequenceNum !== null && sequenceNum !== undefined ? ` #${sequenceNum}` : '';

  if (collectionKey === 'APARTMENTS') {
    if (rawName) {
      const numMatch = String(rawName).match(/#(\d+)/);
      if (numMatch) return `Seagullapartments #${numMatch[1]}`;
    }
    return `Seagullapartments${seqSuffix}`;
  }

  if (collectionKey === 'BUSINESS') {
    if (rawName) {
      const numMatch = String(rawName).match(/#(\d+)/);
      if (numMatch) return `SeagullBusiness #${numMatch[1]}`;
    }
    return `SeagullBusiness${seqSuffix}`;
  }

  if (collectionKey === 'MANSIONS') {
    if (rawName) {
      const numMatch = String(rawName).match(/#(\d+)/);
      if (numMatch) return `Seagullmansions #${numMatch[1]}`;
    }
    return `Seagullmansions${seqSuffix}`;
  }

  if (rawName && rawName !== colObj?.label && rawName !== 'Seagull Apartments') {
    return rawName;
  }

  return `${colObj?.prefix || colObj?.label || 'Seagull Asset'}${seqSuffix}`;
};

const getOverrideForNft = (nftId, fallbackCollection) => {
  if (nftId) {
    const direct = DIRECT_NFT_OVERRIDES?.[nftId] || NORMALIZED_OVERRIDES[String(nftId).toLowerCase()];
    if (direct) return direct;
  }

  const seq = getSequenceFromNftId(nftId);
  if (fallbackCollection && seq !== null && BY_COL_SEQ_OVERRIDES[`${fallbackCollection}_${seq}`]) {
    return BY_COL_SEQ_OVERRIDES[`${fallbackCollection}_${seq}`];
  }

  if (fallbackCollection && BY_COLLECTION_IMAGES[fallbackCollection]?.length > 0) {
    const pool = BY_COLLECTION_IMAGES[fallbackCollection];
    const deterministicIdx = seq !== null ? Math.abs(seq) % pool.length : 0;
    return {
      image: pool[deterministicIdx],
      name: normalizeNftDisplayName(null, fallbackCollection, seq)
    };
  }

  return null;
};

const isInvalidCachedGifUrl = (url) => {
  if (!url || typeof url !== 'string') return true;
  if (url.includes('bithomp.com')) return true;
  if (url.includes('bdxuGXK-Bj.jpg')) return true;
  if (url.includes('/gif-backups/bafkrei')) return true;
  if (/bafkrei[a-z0-9]{50,62}$/i.test(url)) return true;
  return false;
};

const getPersistedNftState = (nftId) => {
  if (!nftId) return null;
  try {
    const saved = localStorage.getItem(`btc_nft_state_${nftId}`) ||
                  localStorage.getItem(`btc_nft_state_${String(nftId).toLowerCase()}`) ||
                  localStorage.getItem(`btc_nft_state_${String(nftId).toUpperCase()}`);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed?.src && isInvalidCachedGifUrl(parsed.src)) {
        delete parsed.src;
      }
      if (parsed?.image && isInvalidCachedGifUrl(parsed.image)) {
        delete parsed.image;
      }
      return parsed;
    }
  } catch (e) {}
  return null;
};

const getSyncVaultImage = (nftId) => {
  if (!nftId) return null;
  try {
    const cachedUrl = localStorage.getItem(`btc_market_img_${nftId}`) ||
                      localStorage.getItem(`btc_market_img_${String(nftId).toLowerCase()}`) ||
                      localStorage.getItem(`btc_market_img_${String(nftId).toUpperCase()}`);
    if (cachedUrl && !isInvalidCachedGifUrl(cachedUrl)) {
      return cachedUrl;
    }
    const persisted = getPersistedNftState(nftId);
    const pImg = persisted?.src || persisted?.image || persisted?.image_url;
    if (pImg && !isInvalidCachedGifUrl(pImg)) {
      return pImg;
    }
  } catch (e) {}
  return null;
};

// 💾 LIGHTWEIGHT VAULT: URL String Cache
const getVaultImage = async (nftId) => {
  return getSyncVaultImage(nftId);
};

const saveToVault = async (nftId, url, optionalName) => {
  if (!nftId || isInvalidCachedGifUrl(url)) return;
  try {
    localStorage.setItem(`btc_market_img_${nftId}`, url);
    const currentState = getPersistedNftState(nftId) || {};
    currentState.src = url;
    if (optionalName && !currentState.name) {
      currentState.name = optionalName;
    }
    localStorage.setItem(`btc_nft_state_${nftId}`, JSON.stringify(currentState));
  } catch (e) {}
};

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

const GATEWAY_BLACKLIST = {};
const banGateway = (gwName) => {
  GATEWAY_BLACKLIST[gwName] = Date.now() + 3 * 60 * 1000;
};
const isGatewayBanned = (gwName) => {
  if (!GATEWAY_BLACKLIST[gwName]) return false;
  if (Date.now() > GATEWAY_BLACKLIST[gwName]) {
    delete GATEWAY_BLACKLIST[gwName];
    return false;
  }
  return true;
};

// ⚡ EXACT FAST GATEWAY ORDER FROM 1ST CODE (gif-backups FIRST)
const getOrderedGatewayUrls = (ipfsUri) => {
  if (!ipfsUri) return [{ name: 'server_fallback', url: SERVER_FALLBACK_IMAGE }];
  let cleanUri = String(ipfsUri).trim().replace(/\0/g, '');

  if (cleanUri.includes('/seagull-assets/gif-backups/') && !cleanUri.includes('/gif-backups/bafkrei')) {
    return [
      { name: 'fast_local_cache', url: cleanUri },
      { name: 'server_fallback', url: SERVER_FALLBACK_IMAGE }
    ];
  }

  let pool = [];
  const cidMatch = cleanUri.match(/(Qm[1-9A-HJ-NP-Za-km-z]{44}|baf[a-z0-9]{50,62})(.*)/i);

  if (cidMatch) {
    const rootHash = cidMatch[1];
    let remainingRoute = '';

    if (cidMatch[2]) {
      const slashIdx = cidMatch[2].indexOf('/');
      if (slashIdx !== -1) {
        remainingRoute = cidMatch[2].substring(slashIdx);
      }
    }

    let cleanPath = rootHash + remainingRoute;
    const isBafkreiNoPath = rootHash.toLowerCase().startsWith('bafkrei') && !remainingRoute;

    if (!isBafkreiNoPath) {
      const backupFileName = cleanPath.replace(/\//g, '_').replace(/\./g, '_') + '.gif';
      pool.push({ name: 'fast_local_cache', url: `https://seagull-xlm.xyz/seagull-assets/gif-backups/${backupFileName}` });
    }

    pool.push(
      { name: 'sovereign_local', url: `https://seagull-xlm.xyz/ipfs/${cleanPath}` },
      { name: 'server_fallback', url: SERVER_FALLBACK_IMAGE }
    );
  } else {
    pool = [
      { name: 'direct', url: cleanUri },
      { name: 'server_fallback', url: SERVER_FALLBACK_IMAGE }
    ];
  }

  const activePool = pool.filter(gw => !isGatewayBanned(gw.name));
  return activePool.length > 0 ? activePool : pool;
};

const decodeHexUri = (str) => {
  if (!str) return '';
  let cleanStr = String(str).trim();
  if (cleanStr.startsWith('ipfs://')) {
    cleanStr = cleanStr.replace('ipfs://', 'https://seagull-xlm.xyz/ipfs/');
  }
  if (cleanStr.startsWith('http')) return cleanStr;
  if (/^[0-9a-fA-F]+$/.test(cleanStr) && cleanStr.length % 2 === 0) {
    try {
      let decoded = '';
      for (let i = 0; i < cleanStr.length; i += 2) {
        decoded += String.fromCharCode(parseInt(cleanStr.substr(i, 2), 16));
      }
      decoded = decoded.replace(/\0/g, '').trim();
      if (decoded.startsWith('ipfs://')) {
        decoded = decoded.replace('ipfs://', 'https://seagull-xlm.xyz/ipfs/');
      }
      return decoded;
    } catch (e) { return cleanStr; }
  }
  return cleanStr;
};

async function simulateAndVerifyTransaction(client, tx, expectedDestination) {
  try {
    const prepared = await client.autofill(tx);
    const destAccountCheck = await client.request({
      command: 'account_info',
      account: expectedDestination
    });

    if (!destAccountCheck?.result?.account_data) {
      throw new Error("Simulation Failed: Target destination account does not exist on the XRPL ledger.");
    }

    return prepared;
  } catch (err) {
    throw new Error(`Transaction pre-flight simulation failed: ${err.message}`);
  }
}

const formatPrice = (amt) => {
  if (!amt) return '0 XRP';
  if (typeof amt === 'string') return `${Number(amt) / 1000000} XRP`;
  if (amt.value) return `${amt.value} ${amt.currency || 'TOKEN'}`;
  return '0 XRP';
};

// ⚡ PERMANENT IN-MEMORY CACHE
const MEMORY_MEDIA_CACHE = new Map();

// 🚀 FAST THUMBNAIL COMPONENT (Identical on Marketplace & Staking)
const ThumbnailImage = React.memo(({ alt, nftId, ipfsUri, collectionName }) => {
  const cachedDirect = MEMORY_MEDIA_CACHE.get(nftId) || getSyncVaultImage(nftId);
  const [fallbackIndex, setFallbackIndex] = useState(0);

  useEffect(() => {
    setFallbackIndex(0);
  }, [nftId, ipfsUri]);

  const assetUrls = useMemo(() => {
    if (cachedDirect && !isInvalidCachedGifUrl(cachedDirect)) return [cachedDirect];
    try {
      let rawUrl = '';
      const override = getOverrideForNft(nftId, collectionName);
      if (override && override.image) {
        rawUrl = override.image;
      }
      if (!rawUrl && ipfsUri) {
        const decoded = decodeHexUri(ipfsUri);
        if (!isInvalidCachedGifUrl(decoded)) {
          rawUrl = decoded;
        }
      }
      if (rawUrl) {
        const gateways = getOrderedGatewayUrls(rawUrl);
        const urls = gateways.map(g => g.url);
        if (!urls.includes(SERVER_FALLBACK_IMAGE)) {
          urls.push(SERVER_FALLBACK_IMAGE);
        }
        return urls;
      }
    } catch (e) {}
    return [SERVER_FALLBACK_IMAGE];
  }, [nftId, ipfsUri, collectionName, cachedDirect]);

  const activeSrc = assetUrls[fallbackIndex] || SERVER_FALLBACK_IMAGE;
  const isJson = activeSrc && (typeof activeSrc === 'string') && (activeSrc.includes('.json') || activeSrc.includes('/json'));

  if (!activeSrc || isJson) {
    return (
      <img
        src={SERVER_FALLBACK_IMAGE}
        alt={alt || "Seagull Asset"}
        style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', objectFit: 'cover', border: 'none' }}
      />
    );
  }

  const isVideo = /\.(mp4|webm|mov)(\?.*)?$/i.test(activeSrc);

  if (isVideo) {
    return (
      <video
        src={activeSrc}
        autoPlay
        loop
        muted
        playsInline
        onError={() => {
          if (fallbackIndex < assetUrls.length - 1) {
            setFallbackIndex(fallbackIndex + 1);
          } else {
            const fallbackIdx = assetUrls.indexOf(SERVER_FALLBACK_IMAGE);
            if (fallbackIdx !== -1) setFallbackIndex(fallbackIdx);
          }
        }}
        style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', objectFit: 'cover', border: 'none' }}
      />
    );
  }

  return (
    <img
      src={activeSrc}
      alt={alt || ""}
      loading="eager"
      decoding="async"
      onLoad={() => {
        if (activeSrc && !isInvalidCachedGifUrl(activeSrc)) {
          MEMORY_MEDIA_CACHE.set(nftId, activeSrc);
          saveToVault(nftId, activeSrc);
        }
      }}
      onError={() => {
        if (fallbackIndex < assetUrls.length - 1) {
          setFallbackIndex(fallbackIndex + 1);
        } else {
          const fallbackIdx = assetUrls.indexOf(SERVER_FALLBACK_IMAGE);
          if (fallbackIdx !== -1) setFallbackIndex(fallbackIdx);
        }
      }}
      style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', objectFit: 'cover', border: 'none' }}
    />
  );
});

// 🔽 CUSTOM DROPDOWN COMPONENT
const CustomDropdown = ({ value, options, onChange, accentColor = '#00d4ff' }) => {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef(null);

  const selectedLabel = options.find(o => o.value === value)?.label || value;

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, []);

  return (
    <div ref={dropdownRef} style={{ position: 'relative', flex: '1 1 120px' }}>
      <div
        onClick={() => setIsOpen(!isOpen)}
        style={{
          padding: '12px', background: '#0a0a0a', border: '1px solid #333',
          color: accentColor, borderRadius: '8px', fontFamily: 'monospace',
          cursor: 'pointer', fontSize: '10px', display: 'flex', justifyContent: 'space-between',
          alignItems: 'center', userSelect: 'none', boxSizing: 'border-box'
        }}
      >
        <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{selectedLabel}</span>
        <span style={{ fontSize: '8px', marginLeft: '6px', color: '#666' }}>▼</span>
      </div>

      {isOpen && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 4px)', left: 0, width: '100%', minWidth: '160px',
          background: '#0d0d0d', border: '1px solid #222', borderRadius: '10px',
          boxShadow: '0 10px 30px rgba(0,0,0,0.8)', zIndex: 99999, overflow: 'hidden'
        }}>
          {options.map((opt) => (
            <div
              key={opt.value}
              onClick={() => {
                onChange(opt.value);
                setIsOpen(false);
              }}
              style={{
                padding: '12px 14px', fontSize: '10px', fontFamily: 'monospace',
                color: value === opt.value ? accentColor : '#bbb',
                background: value === opt.value ? '#141414' : 'transparent',
                cursor: 'pointer', borderBottom: '1px solid #141414',
                transition: 'background 0.2s'
              }}
              onMouseEnter={(e) => e.currentTarget.style.background = '#161616'}
              onMouseLeave={(e) => e.currentTarget.style.background = value === opt.value ? '#141414' : 'transparent'}
            >
              {opt.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// ⚡ INVISIBLE BACKGROUND PRE-LOADER
const GlobalAssetPreloader = React.memo(({ allListings }) => {
  useEffect(() => {
    if (!allListings || allListings.length === 0) return;

    const timer = setTimeout(() => {
      allListings.forEach(item => {
        const nftId = item.id || item.nftId || item.NFTokenID;
        const override = getOverrideForNft(nftId, item.displayName || item.collectionMatch);
        const rawUrl = override?.image || item.image || item.uri || item.url || decodeHexUri(item.URI || item.URIHex);
        if (rawUrl) {
          const gateways = getOrderedGatewayUrls(rawUrl);
          const fastLocalUrl = gateways[0]?.url;

          if (fastLocalUrl && fastLocalUrl.includes('gif-backups') && !fastLocalUrl.includes('/gif-backups/bafkrei')) {
            const img = new Image();
            img.onload = () => {
              if (nftId) MEMORY_MEDIA_CACHE.set(nftId, fastLocalUrl);
            };
            img.src = fastLocalUrl;
          }
        }
      });
    }, 300);

    return () => clearTimeout(timer);
  }, [allListings]);

  return null;
});

// ⚡ RIGID SYNCHRONIZED GRID
const SynchronizedGrid = ({ children, pageKey }) => {
  return (
    <div
      key={pageKey}
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))',
        gap: '12px',
        width: '100%',
        contain: 'layout style',
        contentVisibility: 'visible',
        transform: 'translateZ(0)'
      }}
    >
      {children}
    </div>
  );
};

// =========================================================================
// MARKETPLACE CARD COMPONENT
// =========================================================================
const MarketCard = React.memo(({ nft, index, onMakeOffer, onCancelOffer, onBuyNft, onListNft, showNotification, userAddress, onOpenLogin, onSelectNft }) => {
  const [imageWaterfalls, setImageWaterfalls] = useState([]);
  const [fallbackIndex, setFallbackIndex] = useState(0);
  const [actionLoading, setActionLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [sellOffers, setSellOffers] = useState([]);
  const [userBuyOffers, setUserBuyOffers] = useState([]);
  const [showModal, setShowModal] = useState(false);
  const [modalMode, setModalMode] = useState('OFFER');
  const [modalPriceXrp, setModalPriceXrp] = useState('');
  const cardRef = useRef(null);

  const nftId = nft?.id || '';
  const override = nft || {};

  const [nftOwner, setNftOwner] = useState(override.issuer || 'rftc7W745AzRikYjWDn669nCE4CNNttzcz');

  const isUserLoggedIn = Boolean(
    (sessionStorage.getItem('encrypted_secret') || localStorage.getItem('encrypted_secret_pwd')) &&
    userAddress &&
    userAddress !== 'GUEST_MODE'
  );

  const isOwner = Boolean(
    isUserLoggedIn &&
    nftOwner &&
    userAddress &&
    nftOwner.toLowerCase() === userAddress.toLowerCase()
  );

  useEffect(() => {
    let isMounted = true;
    async function checkVault() {
      const blobUrl = await getVaultImage(nftId);
      if (blobUrl && isMounted) {
        setImageWaterfalls([blobUrl]);
        return;
      }
      const cachedUrl = localStorage.getItem(`btc_market_img_${nftId}`);
      if (cachedUrl && isMounted) {
        setImageWaterfalls([cachedUrl]);
      }
    }
    checkVault();
    return () => { isMounted = false; };
  }, [nftId]);

  const fetchOnChainMarketData = useCallback(async () => {
    if (!nftId || nftId.length !== 64) return;

    try {
      const res = await fetch(`https://api.xrpscan.com/api/v1/nft/${nftId}`);
      if (res.ok) {
        const data = await res.json();
        if (data.owner) setNftOwner(data.owner);
      }
    } catch (e) {}

    try {
      const client = await connectWithNodeFallback();
      try {
        let activeSells = [];
        try {
          const sellResp = await client.request({ command: 'nft_sell_offers', nft_id: nftId });
          activeSells = sellResp?.result?.offers || [];
        } catch (e) {}

        let activeBuys = [];
        try {
          const buyResp = await client.request({ command: 'nft_buy_offers', nft_id: nftId });
          activeBuys = buyResp?.result?.offers || [];
        } catch (e) {}

        setSellOffers(activeSells);
        setUserBuyOffers(activeBuys);
      } finally {
        await client.disconnect();
      }
    } catch (err) {}
  }, [nftId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchOnChainMarketData();
    }, 150);
    return () => clearTimeout(timer);
  }, [fetchOnChainMarketData]);

  const triggerDataRefresh = () => {
    setTimeout(() => fetchOnChainMarketData(), 2000);
    setTimeout(() => fetchOnChainMarketData(), 5000);
  };

  const handleOpenModal = (mode) => {
    if (!isUserLoggedIn) {
      showNotification('WARNING', 'Please unlock or log into your sovereign wallet.');
      return;
    }
    setModalMode(mode);
    setShowModal(true);
  };

  const handleModalSubmit = async () => {
    const parsedXrp = parseFloat(modalPriceXrp);

    if (isNaN(parsedXrp) || parsedXrp <= 0) {
      showNotification('ERROR', 'Please enter a valid XRP amount.');
      return;
    }
    if (parsedXrp > 100000000000) {
      showNotification('ERROR', 'Amount exceeds realistic XRP supply limits.');
      return;
    }

    setShowModal(false);
    try {
      setActionLoading(true);
      setStatusMessage(modalMode === 'SELL' ? 'LISTING FOR SALE...' : 'SUBMITTING OFFER...');

      const amountInDrops = BigInt(Math.floor(parsedXrp * 1000000)).toString();

      if (modalMode === 'SELL') {
        await onListNft({ nftId, amount: amountInDrops });
        showNotification('SUCCESS', `NFT listed for sale at ${modalPriceXrp} XRP!`);
      } else {
        await onMakeOffer({
          nftId,
          amount: amountInDrops,
          currentOwner: nftOwner
        });
        showNotification('SUCCESS', `Buy offer of ${modalPriceXrp} XRP submitted on-chain successfully!`);
      }
      setModalPriceXrp('');
      triggerDataRefresh();
    } catch (err) {
      showNotification('ERROR', `Transaction failed: ${err.message}`);
    } finally {
      setActionLoading(false);
      setStatusMessage('');
    }
  };

  const handleBuyAction = async (sellOfferIndex, amount) => {
    if (!isUserLoggedIn) {
      showNotification('WARNING', 'Please unlock or log into your sovereign wallet to purchase assets.');
      return;
    }
    try {
      setActionLoading(true);
      setStatusMessage('EXECUTING PURCHASE...');
      await onBuyNft({ sellOfferIndex, amount });
      showNotification('SUCCESS', 'NFT purchased successfully!');
      triggerDataRefresh();
    } catch (err) {
      showNotification('ERROR', `Purchase failed: ${err.message}`);
    } finally {
      setActionLoading(false);
      setStatusMessage('');
    }
  };

  const handleCancelAction = async (buyOfferIndex) => {
    if (!isUserLoggedIn) {
      showNotification('WARNING', 'Please unlock or log into your sovereign wallet.');
      return;
    }
    try {
      setActionLoading(true);
      setStatusMessage('CANCELLING...');
      await onCancelOffer({ buyOfferIndex });

      try {
        const savedState = JSON.parse(localStorage.getItem('seagull_market_state') || '{}');
        if (savedState[nftId]) {
          savedState[nftId].price = null;
          localStorage.setItem('seagull_market_state', JSON.stringify(savedState));
        }
      } catch (e) {}

      showNotification('SUCCESS', 'Offer cancelled successfully!');
      triggerDataRefresh();
    } catch (err) {
      showNotification('ERROR', `Cancellation failed: ${err.message}`);
    } finally {
      setActionLoading(false);
      setStatusMessage('');
    }
  };

  const activeSellOffer = sellOffers.length > 0 ? sellOffers[0] : (nft.globalPrice ? { amount: String(nft.globalPrice * 1000000) } : null);
  const hasZeroOffer = sellOffers.some(o => o.amount === "0" || Number(o.amount) === 0);
  const livePriceStr = activeSellOffer ? formatPrice(activeSellOffer.amount) : null;
  const displayPriceStr = livePriceStr || (nft.globalPrice ? `${nft.globalPrice} XRP` : null);

  const userExistingOffer = userBuyOffers.find(o =>
    userAddress && o.owner && o.owner.toLowerCase() === userAddress.toLowerCase()
  );
  const userOfferPriceStr = userExistingOffer ? formatPrice(userExistingOffer.amount) : null;

  const userExistingSellOffer = sellOffers.find(o =>
    userAddress && o.owner && o.owner.toLowerCase() === userAddress.toLowerCase()
  );
  const userSellOfferPriceStr = userExistingSellOffer ? formatPrice(userExistingSellOffer.amount) : null;

  return (
    <div ref={cardRef} style={{ background: '#0d0d0d', border: '1px solid #1a1a1a', borderRadius: '16px', padding: '10px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', boxSizing: 'border-box', position: 'relative' }}>
      {displayPriceStr ? (
        <div style={{ position: 'absolute', top: '16px', left: '16px', zIndex: 10, background: '#00ffcc', color: '#000', padding: '3px 8px', borderRadius: '6px', fontSize: '8px', fontWeight: '900', fontFamily: 'monospace' }}>
          FOR SALE: {displayPriceStr}
        </div>
      ) : hasZeroOffer && (
        <div style={{ position: 'absolute', top: '16px', left: '16px', zIndex: 10, background: '#ffaa00', color: '#000', padding: '3px 8px', borderRadius: '6px', fontSize: '8px', fontWeight: '900', fontFamily: 'monospace' }}>
          TRANSFER / 0 OFFER
        </div>
      )}

      <div
        onClick={() => onSelectNft && onSelectNft(nftId)}
        style={{
          width: '100%',
          aspectRatio: '1 / 1',
          position: 'relative',
          borderRadius: '10px',
          overflow: 'hidden',
          background: '#0d0d0d',
          border: '1px solid #111',
          cursor: 'pointer',
          transform: 'translateZ(0)'
        }}
      >
        <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
          <ThumbnailImage nftId={nftId} ipfsUri={override.image || nft.uri || nft.url} alt={override.name || 'Ecosystem Asset'} collectionName={nft.collectionMatch} />
        </div>
      </div>

      <div style={{ marginTop: '8px' }}>
        <h4 style={{ margin: '0 0 4px 0', fontSize: '11px', fontWeight: '900', color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{override.name || `Asset #${index + 1}`}</h4>

        {userBuyOffers.length > 0 && isUserLoggedIn && (
          <div style={{ background: '#141414', border: '1px solid #333', borderRadius: '6px', padding: '6px', marginBottom: '6px' }}>
            {userBuyOffers.map((offer, idx) => {
              const offerPriceStr = formatPrice(offer.amount);
              const isUserOffer = userAddress && offer.owner && offer.owner.toLowerCase() === userAddress.toLowerCase();
              return (
                <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '8px', color: isUserOffer ? '#00ffcc' : '#00d4ff', fontFamily: 'monospace', marginBottom: '2px' }}>
                  <span>{isUserOffer ? 'Your Offer' : 'Offer'}: {offerPriceStr}</span>
                  {isUserOffer && (
                    <button
                      onClick={() => handleCancelAction(offer.nft_offer_index || offer.index)}
                      style={{ background: '#ff3366', color: '#fff', border: 'none', borderRadius: '4px', width: '16px', height: '16px', fontSize: '9px', fontWeight: '900', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                      title="Cancel Offer"
                    >
                      ✕
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {isOwner ? (
          userExistingSellOffer ? (
            <button onClick={() => handleCancelAction(userExistingSellOffer.nft_offer_index || userExistingSellOffer.index)} disabled={actionLoading} style={{ width: '100%', padding: '6px 0', background: '#ff3366', color: '#fff', border: 'none', borderRadius: '8px', fontSize: '9px', fontWeight: '900', cursor: 'pointer', marginTop: '4px' }}>
              {actionLoading ? (statusMessage || 'PROCESSING...') : `✕ CANCEL LISTING (${userSellOfferPriceStr})`}
            </button>
          ) : (
            <button onClick={() => handleOpenModal('SELL')} disabled={actionLoading} style={{ width: '100%', padding: '6px 0', background: '#ffa500', color: '#000', border: 'none', borderRadius: '8px', fontSize: '9px', fontWeight: '900', cursor: 'pointer', marginTop: '4px' }}>
              {actionLoading ? (statusMessage || 'PROCESSING...') : '🏷️ LIST FOR SALE'}
            </button>
          )
        ) : activeSellOffer ? (
          isUserLoggedIn ? (
            <button onClick={() => handleBuyAction(activeSellOffer.nft_offer_index || activeSellOffer.index, activeSellOffer.amount)} disabled={actionLoading} style={{ width: '100%', padding: '6px 0', background: '#00ffcc', color: '#000', border: 'none', borderRadius: '8px', fontSize: '9px', fontWeight: '900', cursor: 'pointer', marginTop: '4px' }}>
              {actionLoading ? (statusMessage || 'PROCESSING...') : `⚡ BUY FOR ${displayPriceStr}`}
            </button>
          ) : (
            <button
              onClick={() => {
                if (onOpenLogin) {
                  onOpenLogin();
                } else {
                  showNotification('WARNING', 'Please unlock or log into your sovereign wallet to purchase assets.');
                }
              }}
              style={{ width: '100%', padding: '6px 0', background: '#333', color: '#00ffcc', border: '1px solid #00ffcc', borderRadius: '8px', fontSize: '9px', fontWeight: '900', cursor: 'pointer', marginTop: '4px' }}
            >
              🔒 LOGIN TO BUY
            </button>
          )
        ) : userExistingOffer ? (
          <button onClick={() => handleCancelAction(userExistingOffer.nft_offer_index || userExistingOffer.index)} disabled={actionLoading} style={{ width: '100%', padding: '6px 0', background: '#ff3366', color: '#fff', border: 'none', borderRadius: '8px', fontSize: '9px', fontWeight: '900', cursor: 'pointer', marginTop: '4px' }}>
            {actionLoading ? (statusMessage || 'PROCESSING...') : `✕ CANCEL OFFER (${userOfferPriceStr})`}
          </button>
        ) : (
          isUserLoggedIn ? (
            <button onClick={() => handleOpenModal('OFFER')} disabled={actionLoading} style={{ width: '100%', padding: '6px 0', background: '#00d4ff', color: '#000', border: 'none', borderRadius: '8px', fontSize: '9px', fontWeight: '900', cursor: 'pointer', marginTop: '4px' }}>
              {actionLoading ? (statusMessage || 'PROCESSING...') : '🪙 MAKE OFFER'}
            </button>
          ) : (
            <button
              onClick={() => {
                if (onOpenLogin) {
                  onOpenLogin();
                } else {
                  showNotification('WARNING', 'Please unlock or log into your sovereign wallet to make offers.');
                }
              }}
              style={{ width: '100%', padding: '6px 0', background: '#1a1a1a', color: '#00d4ff', border: '1px solid #00d4ff', borderRadius: '8px', fontSize: '9px', fontWeight: '900', cursor: 'pointer', marginTop: '4px' }}
            >
              🔒 LOGIN TO OFFER
            </button>
          )
        )}
      </div>

      {showModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
          <div style={{ background: '#111', border: modalMode === 'SELL' ? '1px solid #ffa500' : '1px solid #00d4ff', padding: '24px', borderRadius: '16px', maxWidth: '320px', width: '100%', textAlign: 'center' }}>
            <h3 style={{ color: modalMode === 'SELL' ? '#ffa500' : '#00d4ff', fontSize: '14px', fontFamily: 'monospace', marginBottom: '8px' }}>
              {modalMode === 'SELL' ? 'LIST NFT FOR SALE' : 'MAKE ON-CHAIN OFFER'}
            </h3>
            <p style={{ color: '#888', fontSize: '10px', fontFamily: 'monospace', marginBottom: '16px' }}>
              {modalMode === 'SELL' ? 'Enter your listing price in XRP:' : 'Enter your custom offer price in XRP:'}
            </p>

            <input
              type="number"
              step="0.1"
              min="0"
              placeholder="Amount in XRP..."
              value={modalPriceXrp}
              onChange={(e) => setModalPriceXrp(e.target.value)}
              style={{ width: '100%', padding: '12px', background: '#000', border: '1px solid #333', color: '#00ffcc', borderRadius: '8px', fontSize: '14px', textAlign: 'center', boxSizing: 'border-box', marginBottom: '16px', outline: 'none', fontFamily: 'monospace' }}
            />

            <div style={{ display: 'flex', gap: '8px' }}>
              <button onClick={() => setShowModal(false)} style={{ flex: 1, padding: '10px', background: '#222', color: '#888', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: 'pointer', fontSize: '10px' }}>CANCEL</button>
              <button onClick={handleModalSubmit} style={{ flex: 1, padding: '10px', background: modalMode === 'SELL' ? '#ffa500' : '#00d4ff', color: '#000', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: 'pointer', fontSize: '10px' }}>SUBMIT</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

// =========================================================================
// UTILITY STAKING CARD COMPONENT (Unified Name & Image Pipeline)
// =========================================================================
const UtilityNftCard = React.memo(({ nft, onClaim, onInitiateStake, onUnstake, onListNft, onSelectNft, showNotification }) => {
  const nftId = String(nft.id || nft.nft_id || nft.NFTokenID || '').trim();
  const override = getOverrideForNft(nftId, nft.displayName) || {};

  const [isStaked, setIsStaked] = useState(nft.isStaked || false);
  const [showSellModal, setShowSellModal] = useState(false);
  const [sellPriceXrp, setSellPriceXrp] = useState('');

  const metadataName = nft.label;

  const [secondsElapsed, setSecondsElapsed] = useState(0);
  const [actionLoading, setActionLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');

  useEffect(() => {
    let timer;
    if (isStaked) {
      const updateElapsed = () => {
        const stakingRecordTime = nft.stakedAt || Date.now();
        const diffInSeconds = Math.max(0, Math.floor((Date.now() - stakingRecordTime) / 1000));
        setSecondsElapsed(diffInSeconds);
      };
      updateElapsed();
      timer = setInterval(updateElapsed, 1000);
    } else {
      setSecondsElapsed(0);
    }
    return () => clearInterval(timer);
  }, [isStaked, nft.stakedAt]);

  const dailyYield = Number(nft.yieldAmount || 0);
  const earnedRewards = ((dailyYield / 86400) * secondsElapsed).toFixed(4);

  const handleStakeAction = async () => {
    try {
      setActionLoading(true);
      setStatusMessage('SUBMITTING OFFER (60s)...');

      let timeLeft = 60;
      const countdownInterval = setInterval(() => {
        timeLeft -= 1;
        if (timeLeft > 0) {
          setStatusMessage(`PROCESSING (${timeLeft}s)...`);
        } else {
          setStatusMessage('FAILED (TIMEOUT)');
        }
      }, 1000);

      const stakePromise = onInitiateStake({
        nftId,
        destination: STAKING_DESTINATION,
        nftObject: nft
      });

      const timerPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Transaction processing timed out after 60 seconds.')), 60000));
      await Promise.race([stakePromise, timerPromise]);

      clearInterval(countdownInterval);
      setIsStaked(true);
      setStatusMessage('');
      showNotification('SUCCESS', 'NFT successfully staked on-chain!');
    } catch (err) {
      console.error("Stake failed:", err);
      setStatusMessage('FAILED (TIMEOUT)');
      await new Promise(r => setTimeout(r, 2000));
      setStatusMessage('');
      showNotification('ERROR', `Stake failed: ${err.message}`);
    } finally {
      setActionLoading(false);
    }
  };

  const handleUnstakeAction = async () => {
    try {
      setActionLoading(true);
      setStatusMessage('WITHDRAWING (60s)...');

      let timeLeft = 60;
      const countdownInterval = setInterval(() => {
        timeLeft -= 1;
        if (timeLeft > 0) {
          setStatusMessage(`WITHDRAWING (${timeLeft}s)...`);
        } else {
          setStatusMessage('FAILED (TIMEOUT)');
        }
      }, 1000);

      const unstakePromise = onUnstake({ nftId, earnedRewards, currencyHex: SEAGULL_COIN_HEX });
      const timerPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Unstake request timed out after 60 seconds.')), 60000));
      await Promise.race([unstakePromise, timerPromise]);

      clearInterval(countdownInterval);
      setIsStaked(false);
      setSecondsElapsed(0);
      setStatusMessage('');
      showNotification('SUCCESS', 'NFT successfully unstaked and SeagullCash Rewards delivered!');
    } catch (err) {
      console.error("Unstake failed:", err);
      setStatusMessage('FAILED (TIMEOUT)');
      await new Promise(r => setTimeout(r, 2000));
      setStatusMessage('');
      showNotification('ERROR', `Unstake failed: ${err.message}`);
    } finally {
      setActionLoading(false);
    }
  };

  const handleClaimAction = async () => {
    try {
      setActionLoading(true);
      setStatusMessage('CLAIMING (60s)...');

      let timeLeft = 60;
      const countdownInterval = setInterval(() => {
        timeLeft -= 1;
        if (timeLeft > 0) {
          setStatusMessage(`CLAIMING (${timeLeft}s)...`);
        } else {
          setStatusMessage('FAILED (TIMEOUT)');
        }
      }, 1000);

      const claimPromise = onClaim({ nftId, earnedRewards, currencyHex: SEAGULL_COIN_HEX });
      const timerPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Claim request timed out after 60 seconds.')), 60000));
      await Promise.race([claimPromise, timerPromise]);

      clearInterval(countdownInterval);
      setSecondsElapsed(0);
      setStatusMessage('');
      showNotification('SUCCESS', `Successfully claimed ${earnedRewards} SGH!`);
    } catch (err) {
      console.error("Claim failed:", err);
      setStatusMessage('FAILED (TIMEOUT)');
      await new Promise(r => setTimeout(r, 2000));
      setStatusMessage('');
      showNotification('ERROR', `Claim failed: ${err.message}`);
    } finally {
      setActionLoading(false);
    }
  };

  const handleSellSubmit = async () => {
    const parsedXrp = parseFloat(sellPriceXrp);
    if (isNaN(parsedXrp) || parsedXrp <= 0) {
      showNotification('ERROR', 'Please enter a valid XRP amount.');
      return;
    }
    setShowSellModal(false);
    try {
      setActionLoading(true);
      setStatusMessage('LISTING FOR SALE...');
      const amountInDrops = BigInt(Math.floor(parsedXrp * 1000000)).toString();
      await onListNft({ nftId, amount: amountInDrops });
      showNotification('SUCCESS', `NFT listed for sale at ${sellPriceXrp} XRP!`);
      setSellPriceXrp('');
    } catch (err) {
      showNotification('ERROR', `Listing failed: ${err.message}`);
    } finally {
      setActionLoading(false);
      setStatusMessage('');
    }
  };

  const resolvedIpfsProp = override.image || nft.image || SERVER_FALLBACK_IMAGE;

  return (
    <div style={{
      background: '#0d0d0d',
      border: isStaked ? '2px solid #00ffcc' : '1px solid #1a1a1a',
      boxShadow: isStaked ? '0 0 15px rgba(0, 255, 204, 0.25)' : 'none',
      borderRadius: '16px', padding: '10px',
      display: 'flex', flexDirection: 'column', justifyContent: 'space-between', boxSizing: 'border-box',
      position: 'relative'
    }}>
      {isStaked && (
        <div style={{
          position: 'absolute', top: '16px', right: '16px', zIndex: 10,
          background: 'rgba(0, 255, 204, 0.9)', color: '#000',
          padding: '3px 8px', borderRadius: '6px', fontSize: '8px', fontWeight: '900',
          fontFamily: 'monospace', display: 'flex', alignItems: 'center', gap: '4px',
          boxShadow: '0 2px 8px rgba(0,0,0,0.5)'
        }}>
          🔒 STAKED VAULT
        </div>
      )}

      <div
        onClick={() => onSelectNft && onSelectNft(nftId)}
        style={{
          width: '100%',
          aspectRatio: '1 / 1',
          position: 'relative',
          borderRadius: '10px',
          overflow: 'hidden',
          background: '#0d0d0d',
          border: isStaked ? '1px solid #00ffcc' : '1px solid #111',
          cursor: 'pointer',
          transform: 'translateZ(0)'
        }}
      >
        <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
          <ThumbnailImage
            nftId={nftId}
            ipfsUri={resolvedIpfsProp}
            alt={metadataName}
            collectionName={nft.displayName}
          />
        </div>
      </div>

      <div style={{ marginTop: '8px' }}>
        <h4 style={{ margin: '0 0 2px 0', fontSize: '11px', fontWeight: '900', color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {metadataName}
        </h4>
        <p style={{ margin: '0 0 2px 0', fontSize: '8px', color: '#444', fontFamily: 'monospace' }}>Taxon: {nft.taxon}</p>
        <p style={{ margin: '0 0 4px 0', fontSize: '10px', color: '#00ffcc', fontWeight: 'bold' }}>⚡ {nft.yieldAmount} SGH/day</p>

        {(() => {
          const gateways = getOrderedGatewayUrls(resolvedIpfsProp);
          const ipfsLink = MEMORY_MEDIA_CACHE.get(nftId) || gateways[0]?.url || SERVER_FALLBACK_IMAGE;
          return (
            <a href={ipfsLink} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', margin: '0 0 6px 0', fontSize: '8px', color: '#888', textDecoration: 'none', fontFamily: 'monospace', borderBottom: '1px solid #333', paddingBottom: '2px' }}>
              <span>🔗</span> VIEW RAW IPFS
            </a>
          );
        })()}

        {!isStaked && (
          <div style={{
            background: '#141414', border: '1px solid #222', borderRadius: '4px', padding: '4px', margin: '4px 0',
            fontSize: '7px', color: '#ffa500', fontFamily: 'monospace', textAlign: 'center', lineHeight: '1.2'
          }}>
            ⚠️ 0.2 XRP reserve required to initiate offer but will be returned upon stake approval
          </div>
        )}

        {isStaked && (
          <div style={{ background: '#111', border: '1px solid #222', borderRadius: '6px', padding: '6px', marginBottom: '8px' }}>
            <p style={{ margin: '0 0 2px 0', fontSize: '7px', color: '#888', fontFamily: 'monospace' }}>EARNED SEAGULL CASH:</p>
            <p style={{ margin: 0, fontSize: '11px', color: '#00d4ff', fontWeight: '900', fontFamily: 'monospace' }}>{earnedRewards} SGH</p>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {!isStaked ? (
            <>
              <button
                onClick={handleStakeAction}
                disabled={actionLoading}
                style={{
                  width: '100%', padding: '6px 0', background: statusMessage.includes('FAILED') ? '#ff3366' : '#00d4ff', color: '#000', border: 'none',
                  borderRadius: '8px', fontSize: '9px', fontWeight: '900', cursor: actionLoading ? 'wait' : 'pointer',
                  opacity: actionLoading ? 0.7 : 1
                }}
              >
                {actionLoading ? (statusMessage || 'PROCESSING...') : 'INITIATE_STAKE'}
              </button>
              {onListNft && (
                <button
                  onClick={() => setShowSellModal(true)}
                  disabled={actionLoading}
                  style={{
                    width: '100%', padding: '6px 0', background: '#ffa500', color: '#000', border: 'none',
                    borderRadius: '8px', fontSize: '9px', fontWeight: '900', cursor: actionLoading ? 'wait' : 'pointer',
                    opacity: actionLoading ? 0.7 : 1
                  }}
                >
                  🏷️ LIST FOR SALE
                </button>
              )}
            </>
          ) : (
            <>
              <button
                onClick={handleClaimAction}
                disabled={actionLoading}
                style={{
                  width: '100%', padding: '6px 0', background: statusMessage.includes('FAILED') ? '#ff3366' : '#fff', color: '#000', border: 'none',
                  borderRadius: '8px', fontSize: '9px', fontWeight: '900', cursor: actionLoading ? 'wait' : 'pointer',
                  opacity: actionLoading ? 0.7 : 1
                }}
              >
                {actionLoading ? (statusMessage || 'PROCESSING...') : 'CLAIM CREDITS'}
              </button>
              <button
                onClick={handleUnstakeAction}
                disabled={actionLoading}
                style={{
                  width: '100%', padding: '6px 0', background: '#ff3366', color: '#fff', border: 'none',
                  borderRadius: '8px', fontSize: '9px', fontWeight: '900', cursor: actionLoading ? 'wait' : 'pointer',
                  opacity: actionLoading ? 0.7 : 1
                }}
              >
                {actionLoading ? (statusMessage || 'PROCESSING...') : 'UNSTAKE & WITHDRAW'}
              </button>
            </>
          )}
        </div>
      </div>

      {showSellModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
          <div style={{ background: '#111', border: '1px solid #ffa500', padding: '24px', borderRadius: '16px', maxWidth: '320px', width: '100%', textAlign: 'center' }}>
            <h3 style={{ color: '#ffa500', fontSize: '14px', fontFamily: 'monospace', marginBottom: '8px' }}>
              LIST NFT FOR SALE
            </h3>
            <p style={{ color: '#888', fontSize: '10px', fontFamily: 'monospace', marginBottom: '16px' }}>
              Enter your listing price in XRP:
            </p>
            <input
              type="number"
              step="0.1"
              min="0"
              placeholder="Amount in XRP..."
              value={sellPriceXrp}
              onChange={(e) => setSellPriceXrp(e.target.value)}
              style={{ width: '100%', padding: '12px', background: '#000', border: '1px solid #333', color: '#00ffcc', borderRadius: '8px', fontSize: '14px', textAlign: 'center', boxSizing: 'border-box', marginBottom: '16px', outline: 'none', fontFamily: 'monospace' }}
            />
            <div style={{ display: 'flex', gap: '8px' }}>
              <button onClick={() => setShowSellModal(false)} style={{ flex: 1, padding: '10px', background: '#222', color: '#888', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: 'pointer', fontSize: '10px' }}>CANCEL</button>
              <button onClick={handleSellSubmit} style={{ flex: 1, padding: '10px', background: '#ffa500', color: '#000', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: 'pointer', fontSize: '10px' }}>SUBMIT</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

// =========================================================================
// INCOMING OFFERS DASHBOARD
// =========================================================================
const IncomingOffersTab = ({ userAddress, onAcceptOffer, showNotification }) => {
  const [incomingOffers, setIncomingOffers] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;
    async function fetchIncoming() {
      if (!userAddress) return;
      try {
        const client = await connectWithNodeFallback();
        const nftsResp = await client.request({
          command: 'account_nfts',
          account: userAddress,
          limit: 400
        });
        const ownedNfts = nftsResp?.result?.account_nfts || [];

        const overrides = (typeof DIRECT_NFT_OVERRIDES === 'object' && DIRECT_NFT_OVERRIDES !== null) ? DIRECT_NFT_OVERRIDES : {};
        const curatedOwnedNfts = ownedNfts.filter(nft => overrides[nft.NFTokenID]);

        let offersFound = [];
        for (const nft of curatedOwnedNfts) {
          try {
            const buyResp = await client.request({ command: 'nft_buy_offers', nft_id: nft.NFTokenID });
            const offers = buyResp?.result?.offers || [];

            offers.forEach(o => {
              offersFound.push({
                ...o,
                nftId: nft.NFTokenID,
                nftName: overrides[nft.NFTokenID].name,
                nftImage: overrides[nft.NFTokenID].image
              });
            });
          } catch (e) {}
        }

        if (isMounted) {
          setIncomingOffers(offersFound);
          setLoading(false);
        }
        await client.disconnect();
      } catch (err) {
        console.error(err);
        if (isMounted) setLoading(false);
      }
    }
    fetchIncoming();
    return () => { isMounted = false; };
  }, [userAddress]);

  if (loading) return <div style={{ color: '#00d4ff', fontFamily: 'monospace', textAlign: 'center', padding: '40px' }}>SCANNING LEDGER FOR INCOMING BIDS...</div>;

  if (incomingOffers.length === 0) {
    return <div style={{ color: '#666', fontFamily: 'monospace', textAlign: 'center', padding: '40px' }}>NO INCOMING OFFERS ON YOUR ASSETS.</div>;
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '16px' }}>
      {incomingOffers.map((offer, idx) => {
        const priceStr = formatPrice(offer.amount);
        return (
          <div key={idx} style={{ background: '#111', border: '1px solid #333', borderRadius: '12px', padding: '12px', textAlign: 'center' }}>
            <ThumbnailImage nftId={offer.nftId} ipfsUri={offer.nftImage} alt={offer.nftName} />
            <h4 style={{ color: '#fff', fontSize: '12px', margin: '0 0 10px 0', fontFamily: 'monospace' }}>{offer.nftName}</h4>
            <div style={{ background: '#000', padding: '10px', borderRadius: '8px', marginBottom: '10px', border: '1px dashed #00ffcc' }}>
              <span style={{ color: '#00ffcc', fontSize: '10px', display: 'block', marginBottom: '4px' }}>BID RECEIVED:</span>
              <span style={{ color: '#fff', fontSize: '16px', fontWeight: '900', fontFamily: 'monospace' }}>{priceStr}</span>
            </div>
            <button
              onClick={() => onAcceptOffer(offer.nft_offer_index)}
              style={{ width: '100%', padding: '10px', background: '#00ffcc', color: '#000', border: 'none', borderRadius: '8px', fontWeight: '900', fontSize: '10px', cursor: 'pointer' }}
            >
              ACCEPT FOR {priceStr}
            </button>
          </div>
        );
      })}
    </div>
  );
};

// =========================================================================
// OUTGOING OFFERS DASHBOARD
// =========================================================================
const OutgoingOffersTab = ({ userAddress, onCancelOffer, showNotification }) => {
  const [outgoingOffers, setOutgoingOffers] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;
    async function fetchOutgoing() {
      if (!userAddress) return;
      try {
        const client = await connectWithNodeFallback();
        const objResp = await client.request({
          command: 'account_objects',
          account: userAddress,
          type: 'nft_offer'
        });

        const allUserOffers = objResp?.result?.account_objects || [];
        const overrides = (typeof DIRECT_NFT_OVERRIDES === 'object' && DIRECT_NFT_OVERRIDES !== null) ? DIRECT_NFT_OVERRIDES : {};

        const outgoingBids = allUserOffers.filter(o =>
          o.Flags === 0 && overrides[o.NFTokenID]
        ).map(o => ({
          ...o,
          nftName: overrides[o.NFTokenID].name,
          nftImage: overrides[o.NFTokenID].image
        }));

        if (isMounted) {
          setOutgoingOffers(outgoingBids);
          setLoading(false);
        }
        await client.disconnect();
      } catch (err) {
        console.error(err);
        if (isMounted) setLoading(false);
      }
    }
    fetchOutgoing();
    return () => { isMounted = false; };
  }, [userAddress]);

  if (loading) return <div style={{ color: '#00d4ff', fontFamily: 'monospace', textAlign: 'center', padding: '40px' }}>FETCHING YOUR ACTIVE BIDS...</div>;

  if (outgoingOffers.length === 0) {
    return <div style={{ color: '#666', fontFamily: 'monospace', textAlign: 'center', padding: '40px' }}>YOU HAVE NO ACTIVE OUTGOING BIDS.</div>;
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '16px' }}>
      {outgoingOffers.map((offer, idx) => {
        const priceStr = formatPrice(offer.Amount);
        return (
          <div key={idx} style={{ background: '#111', border: '1px solid #333', borderRadius: '12px', padding: '12px', textAlign: 'center' }}>
            <ThumbnailImage nftId={offer.NFTokenID} ipfsUri={offer.nftImage} alt={offer.nftName} />
            <h4 style={{ color: '#fff', fontSize: '12px', margin: '0 0 10px 0', fontFamily: 'monospace' }}>{offer.nftName}</h4>
            <div style={{ background: '#000', padding: '10px', borderRadius: '8px', marginBottom: '10px', border: '1px dashed #ff3366' }}>
              <span style={{ color: '#ff3366', fontSize: '10px', display: 'block', marginBottom: '4px' }}>YOUR PENDING BID:</span>
              <span style={{ color: '#fff', fontSize: '16px', fontWeight: '900', fontFamily: 'monospace' }}>{priceStr}</span>
            </div>
            <button
              onClick={() => onCancelOffer(offer.index)}
              style={{ width: '100%', padding: '10px', background: '#ff3366', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '900', fontSize: '10px', cursor: 'pointer' }}
            >
              ✕ CANCEL ({priceStr})
            </button>
          </div>
        );
      })}
    </div>
  );
};

// =========================================================================
// MY NFTS & STAKING TAB (Treasury Vault & Staking integrated)
// =========================================================================
const StakingTab = ({ userAddress, onClaim, onInitiateStake, onUnstake, onListNft, onSelectNft, showNotification }) => {
  const targetAddr = userAddress && userAddress !== 'GUEST_MODE' ? userAddress : null;

  const [holdings, setHoldings] = useState(() => {
    if (!targetAddr) return [];
    try {
      const cached = localStorage.getItem(`btc_holdings_cache_${targetAddr}`);
      return cached ? JSON.parse(cached) : [];
    } catch (e) {
      return [];
    }
  });

  const [stakedHoldings, setStakedHoldings] = useState(() => {
    if (!targetAddr) return [];
    try {
      const saved = localStorage.getItem(`btc_staked_tokens_${targetAddr}`);
      return saved ? JSON.parse(saved) : [];
    } catch (e) {
      return [];
    }
  });

  const [loading, setLoading] = useState(() => holdings.length === 0 && stakedHoldings.length === 0);
  const [activeTab, setActiveTab] = useState('ALL');
  const [currentPage, setCurrentPage] = useState(1);
  const ITEMS_PER_PAGE = 20;

  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab]);

  useEffect(() => {
    const syncStakesFromExplorer = () => {
      if (targetAddr) {
        try {
          const saved = localStorage.getItem(`btc_staked_tokens_${targetAddr}`);
          if (saved) setStakedHoldings(JSON.parse(saved));
        } catch(e){}
      }
    };
    window.addEventListener('seagull_stakes_updated', syncStakesFromExplorer);
    window.addEventListener('storage', syncStakesFromExplorer);
    return () => {
      window.removeEventListener('seagull_stakes_updated', syncStakesFromExplorer);
      window.removeEventListener('storage', syncStakesFromExplorer);
    };
  }, [targetAddr]);

  useEffect(() => {
    let isMounted = true;
    async function fetchHoldings() {
      if (!targetAddr) {
        if (isMounted) setLoading(false);
        return;
      }
      try {
        let allNfts = [];
        let marker = undefined;
        const client = await connectWithNodeFallback();

        try {
          do {
            const response = await client.request({
              command: 'account_nfts',
              account: targetAddr,
              limit: 400,
              marker: marker
            });
            const nfts = response?.result?.account_nfts || [];
            allNfts = allNfts.concat(nfts);
            marker = response?.result?.marker;
          } while (marker);
        } finally {
          await client.disconnect();
        }

        if (isMounted) {
          const currentSavedStakes = JSON.parse(localStorage.getItem(`btc_staked_tokens_${targetAddr}`) || '[]');
          const stakedIds = new Set(currentSavedStakes.map(s => s.id || s.nft_id || s.NFTokenID || s.nftId));
          const filteredHoldings = allNfts.filter(n => !stakedIds.has(n.id || n.nft_id || n.NFTokenID || n.nftId));

          setHoldings(filteredHoldings);
          setStakedHoldings(currentSavedStakes);
          localStorage.setItem(`btc_holdings_cache_${targetAddr}`, JSON.stringify(filteredHoldings));
          setLoading(false);
        }
      } catch (err) {
        if (isMounted) setLoading(false);
      }
    }

    fetchHoldings();
    return () => { isMounted = false; };
  }, [targetAddr]);

  // 🎯 STRICTLY SYNCHRONIZED RESOLUTION PIPELINE FOR STAKING (Consistent Names + Qm...gif Images)
  const mapNft = (nft, forcedStakedState) => {
    if (!nft) return null;
    const resolvedId = String(nft.id || nft.nft_id || nft.NFTokenID || nft.nftId || '').trim();
    if (!resolvedId || resolvedId.length !== 64) return null;

    const persisted = getPersistedNftState(resolvedId) || {};
    const vaultImg = getSyncVaultImage(resolvedId);

    let trueIssuer = '';
    let trueTaxon = null;
    try {
      const parsed = xrpl.parseNFTokenID(resolvedId);
      trueIssuer = parsed.Issuer.toLowerCase();
      trueTaxon = parsed.Taxon;
    } catch (e) {
      trueIssuer = String(nft.issuer || nft.Issuer || '').trim().toLowerCase();
      let rawTaxon = nft.taxon ?? nft.NFTokenTaxon;
      trueTaxon = rawTaxon !== undefined && rawTaxon !== null ? parseInt(rawTaxon, 10) : null;
    }

    const match = COLLECTION_REGISTRY.find(c => {
      if (c.issuer.toLowerCase() !== trueIssuer) return false;
      const targetTaxon = parseInt(c.taxon, 10);
      if (targetTaxon === 0) {
        return trueTaxon === 0 || trueTaxon === null || isNaN(trueTaxon);
      }
      return trueTaxon === targetTaxon;
    });

    if (!match) return null;

    const derivedSeq = getSequenceFromNftId(resolvedId);
    const override = getOverrideForNft(resolvedId, match.name) || {};

    const rawCandidateName = override.name || persisted.name || nft.name;
    const standardizedName = normalizeNftDisplayName(rawCandidateName, match.name, derivedSeq);
    const bestUri = override.image || vaultImg || SERVER_FALLBACK_IMAGE;

    return {
      ...nft,
      ...override,
      id: resolvedId,
      name: standardizedName,
      issuer: trueIssuer,
      taxon: trueTaxon,
      displayName: match.name,
      yieldAmount: match.yieldAmount,
      label: standardizedName,
      sequenceNum: derivedSeq,
      isStaked: forcedStakedState,
      stakedAt: nft.stakedAt || Date.now(),
      image: bestUri,
      uri: bestUri
    };
  };

  const validMappedHoldings = holdings.map(n => mapNft(n, false)).filter(Boolean);
  const validMappedStaked = stakedHoldings.map(n => mapNft(n, true)).filter(Boolean);
  const allListings = useMemo(() => [...validMappedHoldings, ...validMappedStaked], [holdings, stakedHoldings]);

  const uniqueCollectionsInWallet = Array.from(new Set(allListings.map(n => n.displayName)));
  const tabNames = ['ALL', '🔒 CURRENT STAKES', ...uniqueCollectionsInWallet];

  const rawFilteredHoldings = activeTab === '🔒 CURRENT STAKES'
    ? validMappedStaked
    : activeTab === 'ALL'
    ? validMappedHoldings
    : validMappedHoldings.filter(n => n.displayName === activeTab);

  const totalPages = Math.ceil(rawFilteredHoldings.length / ITEMS_PER_PAGE) || 1;
  const paginatedHoldings = rawFilteredHoldings.slice((currentPage - 1) * ITEMS_PER_PAGE, currentPage * ITEMS_PER_PAGE);

  if (loading && validMappedHoldings.length === 0 && validMappedStaked.length === 0) {
    return (
      <div style={{ color: '#00d4ff', fontFamily: 'monospace', padding: '40px', textAlign: 'center' }}>
        SCANNING SOVEREIGN LEDGER FOR TREASURY ASSETS...
      </div>
    );
  }

  return (
    <div style={{ width: '100%', boxSizing: 'border-box', fontFamily: 'sans-serif' }}>
      <GlobalAssetPreloader allListings={allListings} />

      <div style={{
        display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '12px', marginBottom: '20px',
        scrollbarWidth: 'none'
      }}>
        {tabNames.map((name) => {
          const count = name === 'ALL'
            ? validMappedHoldings.length
            : name === '🔒 CURRENT STAKES'
            ? validMappedStaked.length
            : validMappedHoldings.filter(n => n.displayName === name).length;

          const isStakesTab = name === '🔒 CURRENT STAKES';
          const isActive = activeTab === name;

          return (
            <button
              key={name}
              onClick={() => setActiveTab(name)}
              style={{
                padding: '6px 12px',
                background: isActive ? (isStakesTab ? '#00ffcc' : '#00d4ff') : '#111',
                color: isActive ? '#000' : '#666',
                border: isActive ? `1px solid ${isStakesTab ? '#00ffcc' : '#00d4ff'}` : '1px solid #222',
                borderRadius: '20px',
                fontSize: '10px',
                fontWeight: '900',
                cursor: 'pointer',
                whiteSpace: 'nowrap'
              }}
            >
              {name} ({count})
            </button>
          );
        })}
      </div>

      {paginatedHoldings.length === 0 ? (
        <div style={{ padding: '40px 0', textAlign: 'center', borderTop: '1px solid #111' }}>
          <p style={{ fontSize: '13px', color: '#444', margin: 0 }}>
            {activeTab === '🔒 CURRENT STAKES' ? 'No active staked assets found in your vault.' : 'No recognized treasury assets found.'}
          </p>
        </div>
      ) : (
        <>
          <SynchronizedGrid pageKey={`${currentPage}-${activeTab}`}>
            {paginatedHoldings.map((nft) => (
              <UtilityNftCard
                key={nft.id}
                nft={nft}
                onClaim={onClaim}
                onInitiateStake={onInitiateStake}
                onUnstake={onUnstake}
                onListNft={onListNft}
                onSelectNft={onSelectNft}
                showNotification={showNotification}
              />
            ))}
          </SynchronizedGrid>

          {totalPages > 1 && (
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '15px', marginTop: '30px', fontFamily: 'monospace' }}>
              <button
                onClick={() => setCurrentPage(p => Math.max(p - 1, 1))}
                disabled={currentPage === 1}
                style={{
                  padding: '8px 16px', background: currentPage === 1 ? '#111' : '#00d4ff', color: currentPage === 1 ? '#444' : '#000',
                  border: 'none', borderRadius: '8px', fontSize: '10px', fontWeight: '900', cursor: currentPage === 1 ? 'not-allowed' : 'pointer'
                }}
              >
                PREV
              </button>
              <span style={{ fontSize: '11px', color: '#888' }}>
                PAGE {currentPage} OF {totalPages}
              </span>
              <button
                onClick={() => setCurrentPage(p => Math.min(p + 1, totalPages))}
                disabled={currentPage === totalPages}
                style={{
                  padding: '8px 16px', background: currentPage === totalPages ? '#111' : '#00d4ff', color: currentPage === totalPages ? '#444' : '#000',
                  border: 'none', borderRadius: '8px', fontSize: '10px', fontWeight: '900', cursor: currentPage === totalPages ? 'not-allowed' : 'pointer'
                }}
              >
                NEXT
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};

// =========================================================================
// MASTER NFT MARKETPLACE COMPONENT (All Tabs Integrated)
// =========================================================================
const NFTMarketplace = ({ userAddress, onOpenLogin }) => {
  const [notification, setNotification] = useState(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [activeTab, setActiveTab] = useState('marketplace');

  const [searchQuery, setSearchQuery] = useState('');
  const [filterCollection, setFilterCollection] = useState('ALL');
  const [saleStatus, setSaleStatus] = useState('ALL');
  const [sortOrder, setSortOrder] = useState('DEFAULT');

  const [inspectingNft, setInspectingNft] = useState(null);
  const [inspectLoading, setInspectLoading] = useState(false);

  const [globalMarketState, setGlobalMarketState] = useState(() => {
    try {
      const saved = localStorage.getItem('seagull_market_state');
      return saved ? JSON.parse(saved) : {};
    } catch (e) {
      return {};
    }
  });

  const [isSyncing, setIsSyncing] = useState(false);
  const itemsPerPage = 12;

  // Staking Security / Vault State Modal Handlers
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [vaultPassword, setVaultPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [pendingAction, setPendingAction] = useState(null);
  const [hasBiometrics, setHasBiometrics] = useState(false);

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

  const executeWithVaultCheck = async (actionCallback) => {
    const credId = localStorage.getItem('webauthn_credential_id');
    const bioVault = localStorage.getItem('encrypted_secret_bio');

    if (hasBiometrics && credId && bioVault) {
      try {
        const derivedPrfKey = await authenticateBiometricVault();
        const bytes = CryptoJS.AES.decrypt(bioVault, derivedPrfKey);
        const decryptedMnemonic = bytes.toString(CryptoJS.enc.Utf8);

        if (decryptedMnemonic && decryptedMnemonic.split(/\s+/).length >= 12) {
          sessionStorage.setItem('encrypted_secret', CryptoJS.AES.encrypt(decryptedMnemonic, derivedPrfKey).toString());
          return actionCallback(decryptedMnemonic);
        }
      } catch (bioErr) {}
    }

    setPendingAction(() => actionCallback);
    setPasswordError("");
    setShowPasswordModal(true);
  };

  const handlePasswordSubmit = () => {
    const rawSecret = sessionStorage.getItem('encrypted_secret') || localStorage.getItem('encrypted_secret_pwd');

    if (!rawSecret) {
      setPasswordError("⚠️ No active session vault found. Please log in again.");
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

      if (pendingAction) {
        pendingAction(unlockedMnemonic);
        setPendingAction(null);
      }
    } catch (e) {
      setPasswordError("⚠️ Invalid Vault Password. Try again.");
      setVaultPassword("");
    }
  };

  const showNotification = useCallback((type, message) => {
    setNotification({ type, message });
  }, []);

  useEffect(() => {
    let isMounted = true;

    async function fetchServerMarketPrices() {
      setIsSyncing(true);
      try {
        const response = await fetch('https://seagull-xlm.xyz/api/market-prices');
        if (response.ok) {
          const data = await response.json();
          if (isMounted && data && Object.keys(data).length > 0) {
            setGlobalMarketState(data);
            localStorage.setItem('seagull_market_state', JSON.stringify(data));
          }
        }
      } catch (err) {
        console.warn("Backend indexer unreachable, falling back to local cache.");
      } finally {
        if (isMounted) setIsSyncing(false);
      }
    }

    fetchServerMarketPrices();
    const interval = setInterval(fetchServerMarketPrices, 15000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, []);

  const listings = useMemo(() => {
    const overrides = (typeof DIRECT_NFT_OVERRIDES === 'object' && DIRECT_NFT_OVERRIDES !== null) ? DIRECT_NFT_OVERRIDES : {};

    let items = Object.keys(overrides).map(id => ({
      id,
      ...overrides[id],
      collectionMatch: getCollectionName(overrides[id].name),
      globalPrice: globalMarketState[id]?.price !== undefined ? globalMarketState[id]?.price : null,
      hasBids: globalMarketState[id]?.hasBids || false
    }));

    if (searchQuery) {
      const sq = searchQuery.toLowerCase();
      items = items.filter(item =>
        item.name?.toLowerCase().includes(sq) ||
        item.id.toLowerCase().includes(sq)
      );
    }

    if (filterCollection !== 'ALL') {
      items = items.filter(item => item.collectionMatch === filterCollection);
    }

    if (saleStatus === 'FOR_SALE') {
      items = items.filter(item => item.globalPrice !== null);
    } else if (saleStatus === 'AUCTIONS') {
      items = items.filter(item => item.hasBids === true);
    }

    if (sortOrder === 'PRICE_LOW_HIGH') {
      items.sort((a, b) => {
        if (a.globalPrice === null && b.globalPrice === null) return 0;
        if (a.globalPrice === null) return 1;
        if (b.globalPrice === null) return -1;
        return a.globalPrice - b.globalPrice;
      });
    } else if (sortOrder === 'PRICE_HIGH_LOW') {
      items.sort((a, b) => {
        if (a.globalPrice === null && b.globalPrice === null) return 0;
        if (a.globalPrice === null) return 1;
        if (b.globalPrice === null) return -1;
        return b.globalPrice - a.globalPrice;
      });
    }

    return items;
  }, [filterCollection, searchQuery, saleStatus, sortOrder, globalMarketState]);

  const totalPages = Math.ceil(listings.length / itemsPerPage) || 1;
  const startIndex = (currentPage - 1) * itemsPerPage;
  const currentListings = listings.slice(startIndex, startIndex + itemsPerPage);

  const handleInspectNft = useCallback(async (nftId) => {
    setInspectLoading(true);
    try {
      let realOwner = 'N/A';
      try {
        const ownerRes = await fetch(`https://api.xrpscan.com/api/v1/nft/${nftId}`);
        if (ownerRes.ok) {
          const data = await ownerRes.json();
          if (data.owner) realOwner = data.owner;
        }
      } catch (e) {}

      let colKey = null;
      try {
        const parsed = xrpl.parseNFTokenID(nftId);
        const match = COLLECTION_REGISTRY.find(c => c.issuer.toLowerCase() === parsed.Issuer.toLowerCase() && parseInt(c.taxon, 10) === parsed.Taxon);
        if (match) colKey = match.name;
      } catch (e) {}

      const overrideMeta = getOverrideForNft(nftId, colKey);
      const seq = getSequenceFromNftId(nftId);
      const bestName = normalizeNftDisplayName(overrideMeta?.name, colKey, seq);
      const bestImage = overrideMeta?.image || MEMORY_MEDIA_CACHE.get(nftId) || getSyncVaultImage(nftId) || SERVER_FALLBACK_IMAGE;

      setInspectingNft({
        nftId,
        name: bestName,
        image: bestImage,
        owner: realOwner,
        description: overrideMeta?.description || '',
        attributes: overrideMeta?.attributes || []
      });
    } finally {
      setInspectLoading(false);
    }
  }, []);

  const handleAcceptIncomingOffer = async (offerIndex) => {
    const mnemonic = await getDecryptedMnemonic();
    const client = await connectWithNodeFallback();
    try {
      const wallet = xrpl.Wallet.fromMnemonic(mnemonic);
      showNotification('SUCCESS', 'Executing Accept Offer transaction...');
      const tx = {
        TransactionType: "NFTokenAcceptOffer",
        Account: wallet.address,
        NFTokenBuyOffer: offerIndex
      };
      const prepared = await client.autofill(tx);
      const signed = wallet.sign(prepared);
      await client.submitAndWait(signed.tx_blob);
      showNotification('SUCCESS', 'Offer Accepted Successfully! XRP deposited.');
    } catch (e) {
      showNotification('ERROR', `Transaction failed: ${e.message}`);
    } finally {
      await client.disconnect();
    }
  };

  const handleMakeOffer = async ({ nftId, amount, currentOwner }) => {
    const mnemonic = await getDecryptedMnemonic();
    const client = await connectWithNodeFallback();
    try {
      const wallet = xrpl.Wallet.fromMnemonic(mnemonic);

      let targetOwner = currentOwner;
      if (!targetOwner) {
        try {
          const res = await fetch(`https://api.xrpscan.com/api/v1/nft/${nftId}`);
          if (res.ok) {
            const data = await res.json();
            if (data.owner) targetOwner = data.owner;
          }
        } catch (err) {}
      }
      if (!targetOwner) {
        const registryOverrides = (typeof DIRECT_NFT_OVERRIDES === 'object' && DIRECT_NFT_OVERRIDES !== null) ? DIRECT_NFT_OVERRIDES : {};
        const tokenMeta = registryOverrides[nftId] || {};
        targetOwner = tokenMeta.issuer || 'rftc7W745AzRikYjWDn669nCE4CNNttzcz';
      }

      const accountInfo = await client.request({
        command: 'account_info',
        account: wallet.address,
        ledger_index: 'validated'
      });

      const balanceDrops = BigInt(accountInfo.result.account_data.Balance);
      const offerDrops = BigInt(amount || "0");
      const reserveDrops = 200000n;

      if (balanceDrops < (offerDrops + reserveDrops)) {
        const requiredXrp = (Number(offerDrops + reserveDrops) / 1000000).toFixed(2);
        const currentXrp = (Number(balanceDrops) / 1000000).toFixed(2);
        throw new Error(`Insufficient funds: Need ${requiredXrp} XRP (includes 0.2 XRP reserve), balance is ${currentXrp} XRP.`);
      }

      const tx = {
        TransactionType: "NFTokenCreateOffer",
        Account: wallet.address,
        NFTokenID: nftId,
        Owner: targetOwner,
        Amount: amount || "0",
        Flags: 0
      };

      const prepared = await client.autofill(tx);
      const signed = wallet.sign(prepared);
      const result = await client.submitAndWait(signed.tx_blob);

      const resultCode = result.result.meta.TransactionResult;
      if (resultCode !== "tesSUCCESS") {
        throw new Error(`Ledger error: ${resultCode}`);
      }

      return result;
    } finally {
      await client.disconnect();
    }
  };

  const handleListNft = async ({ nftId, amount }) => {
    const mnemonic = await getDecryptedMnemonic();
    const client = await connectWithNodeFallback();
    try {
      const wallet = xrpl.Wallet.fromMnemonic(mnemonic);

      const accountInfo = await client.request({
        command: 'account_info',
        account: wallet.address,
        ledger_index: 'validated'
      });

      const balanceDrops = BigInt(accountInfo.result.account_data.Balance);
      const reserveDrops = 200000n;

      if (balanceDrops < reserveDrops) {
        const currentXrp = (Number(balanceDrops) / 1000000).toFixed(2);
        throw new Error(`Insufficient funds: Listing requires 0.20 XRP base reserve, balance is ${currentXrp} XRP.`);
      }

      const tx = {
        TransactionType: "NFTokenCreateOffer",
        Account: wallet.address,
        NFTokenID: nftId,
        Amount: amount,
        Flags: 1
      };
      const prepared = await client.autofill(tx);
      const signed = wallet.sign(prepared);
      return await client.submitAndWait(signed.tx_blob);
    } finally {
      await client.disconnect();
    }
  };

  const handleCancelOffer = async ({ buyOfferIndex }) => {
    const mnemonic = await getDecryptedMnemonic();
    const client = await connectWithNodeFallback();
    try {
      const wallet = xrpl.Wallet.fromMnemonic(mnemonic);
      const tx = {
        TransactionType: "NFTokenCancelOffer",
        Account: wallet.address,
        NFTokenOffers: [buyOfferIndex]
      };
      const prepared = await client.autofill(tx);
      const signed = wallet.sign(prepared);
      return await client.submitAndWait(signed.tx_blob);
    } finally {
      await client.disconnect();
    }
  };

  const handleBuyNft = async ({ sellOfferIndex, amount }) => {
    const mnemonic = await getDecryptedMnemonic();
    const client = await connectWithNodeFallback();
    try {
      const wallet = xrpl.Wallet.fromMnemonic(mnemonic);

      const accountInfo = await client.request({
        command: 'account_info',
        account: wallet.address,
        ledger_index: 'validated'
      });

      const balanceDrops = BigInt(accountInfo.result.account_data.Balance);

      let costDrops = 0n;
      if (amount) {
        if (typeof amount === 'string') {
          costDrops = BigInt(amount);
        } else if (amount.value) {
          costDrops = BigInt(Math.floor(Number(amount.value) * 1000000));
        }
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
        NFTokenSellOffer: sellOfferIndex
      };
      const prepared = await client.autofill(tx);
      const signed = wallet.sign(prepared);
      return await client.submitAndWait(signed.tx_blob);
    } finally {
      await client.disconnect();
    }
  };

  // Staking Handlers integrated into Marketplace
  const handleInitiateStake = async ({ nftId, destination, nftObject }) => {
    return new Promise((resolve, reject) => {
      executeWithVaultCheck(async (mnemonic) => {
        try {
          const wallet = xrpl.Wallet.fromMnemonic(mnemonic);
          const client = await connectWithNodeFallback();
          try {
            const tx = {
              TransactionType: "NFTokenCreateOffer",
              Account: wallet.address,
              NFTokenID: nftId,
              Destination: destination,
              Amount: "0",
              Flags: 1
            };
            const prepared = await simulateAndVerifyTransaction(client, tx, destination);
            const signed = wallet.sign(prepared);
            const result = await client.submitAndWait(signed.tx_blob);

            const targetAddr = userAddress;
            const currentSavedStakes = JSON.parse(localStorage.getItem(`btc_staked_tokens_${targetAddr}`) || '[]');
            const stakedPayload = { ...(nftObject || {}), id: nftId, stakedAt: Date.now() };
            const nextStaked = [...currentSavedStakes, stakedPayload];
            localStorage.setItem(`btc_staked_tokens_${targetAddr}`, JSON.stringify(nextStaked));
            window.dispatchEvent(new Event('seagull_stakes_updated'));

            resolve(result);
          } finally {
            await client.disconnect();
          }
        } catch (err) {
          reject(err);
        }
      });
    });
  };

  const handleUnstake = async ({ nftId, earnedRewards }) => {
    return new Promise((resolve, reject) => {
      executeWithVaultCheck(async (mnemonic) => {
        try {
          const activeAddr = userAddress;
          const response = await fetchWithBackendRedundancy('/api/unstake', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Wallet-Address': activeAddr || 'GUEST_MODE'
            },
            body: JSON.stringify({
              nftId: nftId,
              userAddress: activeAddr,
              earnedRewards: earnedRewards
            })
          });

          const data = await response.json();
          if (!response.ok || !data.success) {
            throw new Error(data.error || 'Server failed to process unstake offer.');
          }

          const currentSavedStakes = JSON.parse(localStorage.getItem(`btc_staked_tokens_${activeAddr}`) || '[]');
          const nextStaked = currentSavedStakes.filter(n => (n.id || n.nft_id || n.NFTokenID) !== nftId);
          localStorage.setItem(`btc_staked_tokens_${activeAddr}`, JSON.stringify(nextStaked));
          window.dispatchEvent(new Event('seagull_stakes_updated'));

          resolve(data.result);
        } catch (err) {
          reject(err);
        }
      });
    });
  };

  const handleClaim = async ({ nftId, earnedRewards, currencyHex }) => {
    return new Promise((resolve, reject) => {
      executeWithVaultCheck(async (mnemonic) => {
        try {
          const activeAddr = userAddress;
          const client = await connectWithNodeFallback();
          try {
            const treasuryResponse = await client.request({
              command: 'account_nfts',
              account: STAKING_DESTINATION
            });
            const treasuryNfts = treasuryResponse?.result?.account_nfts || [];
            const isEscrowedInTreasury = treasuryNfts.some(n => (n.nft_id || n.NFTokenID) === nftId);

            if (!isEscrowedInTreasury) {
              throw new Error("Validation Failed: Asset is not actively escrowed in the staking treasury wallet.");
            }
          } catch (ledgerErr) {
            await client.disconnect();
            throw new Error(`State verification failed: ${ledgerErr.message}`);
          }
          await client.disconnect();

          const response = await fetchWithBackendRedundancy('/api/claim', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Wallet-Address': activeAddr || 'GUEST_MODE'
            },
            body: JSON.stringify({
              userAddress: activeAddr,
              earnedRewards: earnedRewards,
              currencyHex: currencyHex,
              nftId: nftId
            })
          });

          const data = await response.json();
          if (!response.ok || !data.success) {
            throw new Error(data.error || 'Server failed to process claim payout.');
          }

          const currentSavedStakes = JSON.parse(localStorage.getItem(`btc_staked_tokens_${activeAddr}`) || '[]');
          const nextStaked = currentSavedStakes.map(n => {
            if ((n.id || n.nft_id || n.NFTokenID) === nftId) {
              return { ...n, stakedAt: Date.now() };
            }
            return n;
          });
          localStorage.setItem(`btc_staked_tokens_${activeAddr}`, JSON.stringify(nextStaked));
          window.dispatchEvent(new Event('seagull_stakes_updated'));

          resolve(data);
        } catch (err) {
          reject(err);
        }
      });
    });
  };

  return (
    <div style={{ width: '100%', maxWidth: '1200px', boxSizing: 'border-box', fontFamily: 'sans-serif', padding: '10px' }}>
      <GlobalAssetPreloader allListings={listings} />

      {/* 🗂️ MASTER NAVIGATION TABS */}
      <div style={{ display: 'flex', gap: '8px', marginBottom: '20px', borderBottom: '1px solid #1a1a1a', paddingBottom: '15px', overflowX: 'auto' }}>
        <button
          onClick={() => { setActiveTab('marketplace'); setCurrentPage(1); }}
          style={{ flexShrink: 0, padding: '10px 16px', background: activeTab === 'marketplace' ? '#00d4ff' : '#111', color: activeTab === 'marketplace' ? '#000' : '#888', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: 'pointer', fontSize: '11px', fontFamily: 'monospace' }}
        >
          🌐 MARKETPLACE
        </button>
        <button
          onClick={() => {
            if (!userAddress || userAddress === 'GUEST_MODE') return showNotification('WARNING', 'Login required to view your NFTs & Staking.');
            setActiveTab('staking');
          }}
          style={{ flexShrink: 0, padding: '10px 16px', background: activeTab === 'staking' ? '#00ffcc' : '#111', color: activeTab === 'staking' ? '#000' : '#888', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: 'pointer', fontSize: '11px', fontFamily: 'monospace' }}
        >
          🔒 MY NFTS & STAKING
        </button>
        <button
          onClick={() => {
            if (!userAddress || userAddress === 'GUEST_MODE') return showNotification('WARNING', 'Login required to view offers.');
            setActiveTab('incoming');
          }}
          style={{ flexShrink: 0, padding: '10px 16px', background: activeTab === 'incoming' ? '#00ffcc' : '#111', color: activeTab === 'incoming' ? '#000' : '#888', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: 'pointer', fontSize: '11px', fontFamily: 'monospace' }}
        >
          📥 INCOMING OFFERS
        </button>
        <button
          onClick={() => {
            if (!userAddress || userAddress === 'GUEST_MODE') return showNotification('WARNING', 'Login required to view offers.');
            setActiveTab('outgoing');
          }}
          style={{ flexShrink: 0, padding: '10px 16px', background: activeTab === 'outgoing' ? '#ff3366' : '#111', color: activeTab === 'outgoing' ? '#fff' : '#888', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: 'pointer', fontSize: '11px', fontFamily: 'monospace' }}
        >
          📤 OUTGOING OFFERS
        </button>
      </div>

      {/* 🌐 MARKETPLACE TAB */}
      {activeTab === 'marketplace' && (
        <>
          <div style={{ marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <h2 style={{ color: '#fff', fontSize: '18px', fontWeight: '900', fontStyle: 'italic', margin: '0 0 5px 0' }}>COMMUNITY NFT BROWSER</h2>
              <p style={{ color: '#666', fontSize: '10px', fontFamily: 'monospace', margin: 0 }}>EXPLORE, BUY & MAKE OFFERS ({listings.length} LISTED)</p>
            </div>
            {isSyncing && (
              <div style={{ color: '#00d4ff', fontSize: '10px', fontFamily: 'monospace', background: '#0a1a2a', padding: '6px 12px', borderRadius: '8px', border: '1px solid #00d4ff' }}>
                🔄 SYNCING LIVE PRICES...
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: '8px', marginBottom: '20px', flexWrap: 'wrap' }}>
            <input
              type="text"
              placeholder="🔍 Search by Seagull Name or ID..."
              value={searchQuery}
              onChange={e => { setSearchQuery(e.target.value); setCurrentPage(1); }}
              style={{ flex: '1 1 200px', padding: '12px', background: '#050505', border: '1px solid #333', color: '#00d4ff', borderRadius: '8px', outline: 'none', fontFamily: 'monospace', fontSize: '11px' }}
            />
            <CustomDropdown
              value={filterCollection}
              accentColor="#00d4ff"
              options={[
                { value: 'ALL', label: '📦 ALL COLLECTIONS' },
                ...COLLECTION_REGISTRY.map(c => ({ value: c.name, label: c.label.toUpperCase() }))
              ]}
              onChange={(val) => { setFilterCollection(val); setCurrentPage(1); }}
            />
            <CustomDropdown
              value={saleStatus}
              accentColor="#ffa500"
              options={[
                { value: 'ALL', label: '🏷️ ALL STATUSES' },
                { value: 'FOR_SALE', label: '✅ FOR SALE (BUY NOW)' },
                { value: 'AUCTIONS', label: '🔥 HAS BIDS (AUCTIONS)' }
              ]}
              onChange={(val) => { setSaleStatus(val); setCurrentPage(1); }}
            />
            <CustomDropdown
              value={sortOrder}
              accentColor="#00ffcc"
              options={[
                { value: 'DEFAULT', label: '🔀 DEFAULT SORT' },
                { value: 'PRICE_LOW_HIGH', label: '📉 PRICE: LOW TO HIGH' },
                { value: 'PRICE_HIGH_LOW', label: '📈 PRICE: HIGH TO LOW' }
              ]}
              onChange={(val) => { setSortOrder(val); setCurrentPage(1); }}
            />
          </div>

          {listings.length === 0 ? (
            <div style={{ padding: '40px 0', textAlign: 'center' }}>
              <p style={{ fontSize: '13px', color: '#444', fontFamily: 'monospace' }}>No assets match your current filters.</p>
            </div>
          ) : (
            <>
              <SynchronizedGrid pageKey={`${currentPage}-${filterCollection}-${saleStatus}`}>
                {currentListings.map((nft, idx) => (
                  <MarketCard
                    key={nft.id || idx}
                    index={startIndex + idx}
                    nft={nft}
                    onMakeOffer={handleMakeOffer}
                    onCancelOffer={handleCancelOffer}
                    onBuyNft={handleBuyNft}
                    onListNft={handleListNft}
                    showNotification={showNotification}
                    userAddress={userAddress}
                    onOpenLogin={onOpenLogin}
                    onSelectNft={handleInspectNft}
                  />
                ))}
              </SynchronizedGrid>

              {totalPages > 1 && (
                <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '10px', marginTop: '30px', paddingBottom: '20px' }}>
                  <button
                    onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                    disabled={currentPage === 1}
                    style={{ padding: '8px 16px', background: '#111', color: currentPage === 1 ? '#444' : '#00d4ff', border: '1px solid #222', borderRadius: '8px', fontWeight: '900', cursor: currentPage === 1 ? 'not-allowed' : 'pointer', fontSize: '10px' }}
                  >
                    ← PREV
                  </button>
                  <span style={{ color: '#888', fontFamily: 'monospace', fontSize: '11px' }}>
                    PAGE {currentPage} OF {totalPages}
                  </span>
                  <button
                    onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                    disabled={currentPage === totalPages}
                    style={{ padding: '8px 16px', background: '#111', color: currentPage === totalPages ? '#444' : '#00d4ff', border: '1px solid #222', borderRadius: '8px', fontWeight: '900', cursor: currentPage === totalPages ? 'not-allowed' : 'pointer', fontSize: '10px' }}
                  >
                    NEXT →
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}

      {/* 🔒 MY NFTS & STAKING TAB */}
      {activeTab === 'staking' && (
        <StakingTab
          userAddress={userAddress}
          onClaim={handleClaim}
          onInitiateStake={handleInitiateStake}
          onUnstake={handleUnstake}
          onListNft={handleListNft}
          onSelectNft={handleInspectNft}
          showNotification={showNotification}
        />
      )}

      {/* 📥 INCOMING OFFERS TAB */}
      {activeTab === 'incoming' && (
        <IncomingOffersTab
          userAddress={userAddress}
          onAcceptOffer={async (index) => {
            await handleAcceptIncomingOffer(index);
            setActiveTab('marketplace');
            setTimeout(() => setActiveTab('incoming'), 2000);
          }}
          showNotification={showNotification}
        />
      )}

      {/* 📤 OUTGOING OFFERS TAB */}
      {activeTab === 'outgoing' && (
        <OutgoingOffersTab
          userAddress={userAddress}
          onCancelOffer={async (index) => {
            await handleCancelOffer({ buyOfferIndex: index });
            showNotification('SUCCESS', 'Offer cancelled successfully. Refreshing...');
            setActiveTab('marketplace');
            setTimeout(() => setActiveTab('outgoing'), 2000);
          }}
          showNotification={showNotification}
        />
      )}

      {/* 🖼 DIRECT NFT INSPECT MODAL */}
      {inspectingNft && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(1, 5, 10, 0.85)', backdropFilter: 'blur(15px)', zIndex: 20000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px', boxSizing: 'border-box' }} onClick={() => setInspectingNft(null)}>
          <div style={{ backgroundColor: '#050c16', border: '1px solid rgba(0, 212, 255, 0.3)', borderRadius: '16px', width: '100%', maxWidth: '420px', maxHeight: '90vh', overflowY: 'auto', padding: '24px', boxShadow: '0 0 50px rgba(0,0,0,0.8), inset 0 0 20px rgba(0,212,255,0.05)', boxSizing: 'border-box' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: '12px' }}>
              <span style={{ fontSize: '14px', fontWeight: '900', color: '#fff', fontFamily: 'monospace' }}>{inspectingNft.name}</span>
              <button onClick={() => setInspectingNft(null)} style={{ background: 'transparent', border: 'none', color: '#888', fontSize: '16px', cursor: 'pointer', fontFamily: 'monospace' }}>✕</button>
            </div>

            <div style={{ width: '100%', paddingTop: '100%', position: 'relative', borderRadius: '10px', overflow: 'hidden', background: '#000', border: '1px solid rgba(255,255,255,0.1)', marginBottom: '16px' }}>
              <div style={{ position: 'absolute', inset: 0 }}>
                <ThumbnailImage nftId={inspectingNft.nftId} ipfsUri={inspectingNft.image} alt={inspectingNft.name} />
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontFamily: 'monospace', fontSize: '10px', marginBottom: '16px' }}>
              <div style={{ background: 'rgba(0,0,0,0.4)', padding: '8px', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.03)' }}>
                <span style={{ color: '#ff007f' }}>Owner:</span> <span style={{ color: '#fff', wordBreak: 'break-all' }}>{inspectingNft.owner}</span>
              </div>
              <div style={{ background: 'rgba(0,0,0,0.4)', padding: '8px', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.03)' }}>
                <span style={{ color: '#00d4ff' }}>NFToken ID:</span> <span style={{ color: '#00ffcc', wordBreak: 'break-all' }}>{inspectingNft.nftId}</span>
              </div>
              {inspectingNft.description && (
                <div style={{ background: 'rgba(0,0,0,0.4)', padding: '8px', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.03)' }}>
                  <span style={{ color: '#00d4ff' }}>Description:</span> <span style={{ color: '#aaa' }}>{inspectingNft.description}</span>
                </div>
              )}

              {inspectingNft.attributes && inspectingNft.attributes.length > 0 && (
                <div style={{ marginTop: '4px' }}>
                  <div style={{ color: '#ff007f', fontSize: '8px', fontFamily: 'monospace', marginBottom: '6px', fontWeight: 'bold' }}>TRAITS / ATTRIBUTES:</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {inspectingNft.attributes.map((attr, attrIdx) => (
                      <div key={attrIdx} style={{ background: 'rgba(0,212,255,0.05)', border: '1px solid rgba(0,212,255,0.2)', borderRadius: '6px', padding: '4px 8px', fontFamily: 'monospace' }}>
                        <div style={{ fontSize: '7px', color: '#888', textTransform: 'uppercase' }}>{attr.trait_type}</div>
                        <div style={{ fontSize: '9px', color: '#00ffcc', fontWeight: 'bold' }}>{attr.value}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <button onClick={() => setInspectingNft(null)} style={{ width: '100%', padding: '12px', background: '#00d4ff', color: '#000', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: 'pointer', fontFamily: 'monospace', fontSize: '11px' }}>
              CLOSE INSPECT
            </button>
          </div>
        </div>
      )}

      {/* VAULT PASSWORD MODAL FOR STAKING/UNSTAKING/CLAIMING */}
      {showPasswordModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, width: '100%', height: '100%', background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(8px)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 99999 }}>
          <div style={{ background: '#0a0a0a', border: '1px solid #00d4ff', padding: '30px', borderRadius: '25px', width: '85%', maxWidth: '360px', textAlign: 'center', boxShadow: '0 15px 50px rgba(0, 212, 255, 0.15)' }}>
            <h3 style={{ margin: '0 0 10px 0', color: '#00d4ff', fontStyle: 'italic', fontWeight: '900', letterSpacing: '1px' }}>
              🔐 VAULT LOCKED
            </h3>
            <p style={{ fontSize: '11px', color: '#888', marginBottom: '20px', lineHeight: '1.4' }}>
              Biometrics canceled or unavailable. Enter your Vault Password to authorize this transaction.
            </p>
            <input
              type="password"
              placeholder="Vault Password..."
              value={vaultPassword}
              onChange={(e) => { setVaultPassword(e.target.value); setPasswordError(""); }}
              style={{ width: '100%', padding: '15px', background: '#000', border: passwordError ? '1px solid #ff4444' : '1px solid #222', color: '#00d4ff', borderRadius: '12px', fontSize: '14px', boxSizing: 'border-box', letterSpacing: '2px', textAlign: 'center', outline: 'none' }}
            />
            {passwordError && (
              <div style={{ color: '#ff4444', fontSize: '10px', marginTop: '8px', fontWeight: 'bold', letterSpacing: '0.5px' }}>
                {passwordError}
              </div>
            )}
            <div style={{ display: 'flex', gap: '10px', marginTop: '25px' }}>
              <button
                onClick={() => { setShowPasswordModal(false); setVaultPassword(""); setPasswordError(""); setPendingAction(null); }}
                style={{ flex: 1, padding: '14px', background: 'transparent', border: '1px solid #333', color: '#666', borderRadius: '12px', cursor: 'pointer', fontWeight: 'bold', fontSize: '11px', letterSpacing: '1px' }}
              >
                CANCEL
              </button>
              <button
                onClick={handlePasswordSubmit}
                style={{ flex: 1, padding: '14px', background: 'linear-gradient(45deg, #00d4ff, #00ffcc)', border: 'none', color: '#000', borderRadius: '12px', cursor: 'pointer', fontWeight: '900', fontSize: '11px', letterSpacing: '1px' }}
              >
                AUTHORIZE ACTION
              </button>
            </div>
          </div>
        </div>
      )}

      {/* NOTIFICATION OVERLAY */}
      {notification && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ background: '#111', border: notification.type === 'SUCCESS' ? '1px solid #00ffcc' : '1px solid #ff3366', padding: '24px', borderRadius: '16px', textAlign: 'center', maxWidth: '380px' }}>
            <h3 style={{ color: notification.type === 'SUCCESS' ? '#00ffcc' : '#ff3366', fontFamily: 'monospace' }}>{notification.type}</h3>
            <p style={{ color: '#aaa', fontSize: '11px', fontFamily: 'monospace' }}>{notification.message}</p>
            <button onClick={() => setNotification(null)} style={{ width: '100%', padding: '10px', background: notification.type === 'SUCCESS' ? '#00ffcc' : '#ff3366', color: '#000', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: 'pointer' }}>DISMISS</button>
          </div>
        </div>
      )}
    </div>
  );
};

export default NFTMarketplace;
