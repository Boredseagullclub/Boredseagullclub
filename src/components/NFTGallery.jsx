import React, { useState, useEffect, useMemo, useRef } from 'react';
import * as xrpl from 'xrpl';
import CryptoJS from 'crypto-js';
import { DIRECT_NFT_OVERRIDES } from './nftRegistry';

// 🦅 Master Collection Definition
const COLLECTION_REGISTRY = [
  { name: 'GENESIS', issuer: 'rftc7W745AzRikYjWDn669nCE4CNNttzcz', taxon: 23173, yieldAmount: 150, label: 'Genesis Tier' },
  { name: '2ND_EDITION', issuer: 'rnCVggVUH7F76JBKNEEASZB8QahfYzc6fT', taxon: 148407461, yieldAmount: 50, label: '2nd Edition' },
  { name: '3RD_EDITION', issuer: 'rKoREYA3cFXPbAUtfj1Y2duMMymuWpuNDE', taxon: 3, yieldAmount: 25, label: '3rd Edition' },
  { name: 'MANSIONS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 0, yieldAmount: 500, label: 'Seagullmansions' },
  { name: 'BUSINESS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 3, yieldAmount: 250, label: 'Commercial Business' },
  { name: 'APARTMENTS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 2, yieldAmount: 50, label: 'Luxury Apartment' },
  { name: 'HERON', issuer: 'rKoREYA3cFXPbAUtfj1Y2duMMymuWpuNDE', taxon: 1, yieldAmount: 1, label: 'Heron Asset' },
  { name: 'SEAGULLVERSE', issuer: 'rnCVggVUH7F76JBKNEEASZB8QahfYzc6fT', taxon: 2, yieldAmount: 10, label: 'Seagullverse Base' }
];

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

const STAKING_DESTINATION = 'rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf';
const SEAGULL_COIN_HEX = '53656167756C6C436F696E000000000000000000';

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

// 🔎 CASE-INSENSITIVE REGISTRY LOOKUP MAP (Built once in memory)
const NORMALIZED_OVERRIDES = (() => {
  const map = {};
  if (typeof DIRECT_NFT_OVERRIDES === 'object' && DIRECT_NFT_OVERRIDES !== null) {
    Object.keys(DIRECT_NFT_OVERRIDES).forEach(k => {
      map[k.toLowerCase()] = DIRECT_NFT_OVERRIDES[k];
    });
  }
  return map;
})();

const getOverrideForNft = (nftId) => {
  if (!nftId) return null;
  return DIRECT_NFT_OVERRIDES?.[nftId] || NORMALIZED_OVERRIDES[String(nftId).toLowerCase()] || null;
};

// =========================================================================
// 🔥 EXACT IPFS LOADING LOGIC PULLED DIRECTLY FROM MARKETPLACE
// =========================================================================
const initDB = () => {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('SeagullMediaVault', 1);
    request.onupgradeneeded = (e) => {
      e.target.result.createObjectStore('nft_blobs');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject('IndexedDB failed to open');
  });
};

const getVaultImage = async (nftId) => {
  try {
    const cachedUrl = localStorage.getItem(`btc_market_img_${nftId}`) ||
                      localStorage.getItem(`btc_market_img_${String(nftId).toLowerCase()}`) ||
                      localStorage.getItem(`btc_market_img_${String(nftId).toUpperCase()}`);
    if (cachedUrl && !cachedUrl.includes('bithomp.com')) {
      return cachedUrl;
    }
    return null;
  } catch (e) {
    return null;
  }
};

const saveToVault = async (nftId, url) => {
  try {
    localStorage.setItem(`btc_market_img_${nftId}`, url);
    const currentState = localStorage.getItem(`btc_nft_state_${nftId}`);
    if (currentState) {
      const parsed = JSON.parse(currentState);
      parsed.src = url;
      localStorage.setItem(`btc_nft_state_${nftId}`, JSON.stringify(parsed));
    }
  } catch (e) {}
};

const getOrderedGatewayUrls = (ipfsUri) => {
  if (!ipfsUri) return [];
  let cleanUri = String(ipfsUri).trim().replace(/\0/g, '');

  let pool = [];
  const cidMatch = cleanUri.match(/(Qm[1-9A-HJ-NP-Za-km-z]{44}|baf[a-z0-9]{56})(.*)/i);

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
    const backupFileName = cleanPath.replace(/\//g, '_').replace(/\./g, '_') + '.gif';

    pool = [
      { name: 'fast_local_cache', url: `https://seagull-xlm.xyz/seagull-assets/gif-backups/${backupFileName}` },
      { name: 'sovereign_local', url: `https://seagull-xlm.xyz/ipfs/${cleanPath}` }
    ];
  } else {
    pool = [{ name: 'direct', url: cleanUri }];
  }

  const activePool = pool.filter(gw => !isGatewayBanned(gw.name));
  return activePool.length > 0 ? activePool : pool;
};
// =========================================================================

const decodeHexUri = (str) => {
  if (!str) return '';
  const cleanStr = String(str).trim();
  if (cleanStr.startsWith('ipfs://') || cleanStr.startsWith('http')) return cleanStr;
  if (/^[0-9a-fA-F]+$/.test(cleanStr) && cleanStr.length % 2 === 0) {
    try {
      let decoded = '';
      for (let i = 0; i < cleanStr.length; i += 2) {
        decoded += String.fromCharCode(parseInt(cleanStr.substr(i, 2), 16));
      }
      return decoded.replace(/\0/g, '').trim();
    } catch (e) { return cleanStr; }
  }
  return cleanStr;
};

const getSequenceFromNftId = (nftId) => {
  if (!nftId || nftId.length !== 64) return null;
  try { return parseInt(nftId.slice(-8), 16); } catch (e) { return null; }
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

// =========================================================================
// 🔥 EXACT THUMBNAIL COMPONENT PULLED DIRECTLY FROM MARKETPLACE
// =========================================================================
const MEMORY_MEDIA_CACHE = new Map();

// ⚡ LIGHTWEIGHT THUMBNAIL RENDERER (Matches Marketplace Performance)
// 🚀 LIGHTWEIGHT DIRECT THUMBNAIL RENDERER (Bypasses IPFS, uses direct URLs like the marketplace)
const ThumbnailImage = React.memo(({ alt, nftId }) => {
  const [hasError, setHasError] = useState(false);

  const activeSrc = useMemo(() => {
    // 1. Direct Hardcoded Override (Images, GIFs, PNGs)
    if (DIRECT_NFT_OVERRIDES && DIRECT_NFT_OVERRIDES[nftId]) {
      const override = DIRECT_NFT_OVERRIDES[nftId];
      const directImg = override.image || override.url || override.uri;
      if (directImg && !directImg.startsWith('ipfs://')) {
        return directImg;
      }
    }

    // 2. Local Vault / Marketplace Cache
    const cached = localStorage.getItem(`btc_market_img_${nftId}`) ||
                   localStorage.getItem(`btc_market_img_${String(nftId).toLowerCase()}`) ||
                   localStorage.getItem(`btc_market_img_${String(nftId).toUpperCase()}`);
    if (cached && !cached.includes('bithomp.com')) {
      return cached;
    }

    // 3. Fallback to override IPFS converted to direct https if needed
    if (DIRECT_NFT_OVERRIDES && DIRECT_NFT_OVERRIDES[nftId]) {
      const override = DIRECT_NFT_OVERRIDES[nftId];
      const ipfsFallback = override.image || override.uri || override.url;
      if (ipfsFallback && ipfsFallback.startsWith('ipfs://')) {
        return ipfsFallback.replace('ipfs://', 'https://seagull-xlm.xyz/ipfs/');
      }
      return ipfsFallback;
    }

    return '';
  }, [nftId]);

  if (!activeSrc || hasError) {
    return (
      <div style={{ position: 'absolute', inset: 0, background: '#0a0a0a', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
        <span style={{ color: '#00d4ff', fontSize: '10px' }}>🦅</span>
        <span style={{ color: '#666', fontSize: '8px', fontFamily: 'monospace' }}>SEAGULL VAULT</span>
      </div>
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
        onError={() => setHasError(true)}
        style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', objectFit: 'cover', border: 'none' }}
      />
    );
  }

  return (
    <img
      src={activeSrc}
      alt={alt || "Asset"}
      loading="eager"
      decoding="async"
      onLoad={() => {
        if (activeSrc && !activeSrc.includes('bithomp.com')) {
          localStorage.setItem(`btc_market_img_${nftId}`, activeSrc);
        }
      }}
      onError={() => setHasError(true)}
      style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', objectFit: 'cover', border: 'none' }}
    />
  );
});



// ⚡ INVISIBLE BACKGROUND PRE-LOADER (Exact from Marketplace)
const GlobalAssetPreloader = React.memo(({ allListings }) => {
  useEffect(() => {
    if (!allListings || allListings.length === 0) return;

    const timer = setTimeout(() => {
      allListings.forEach(item => {
        const override = getOverrideForNft(item.id);
        const rawUrl = override?.image || override?.uri || override?.url || item.image || item.uri || item.url || decodeHexUri(item.URI || item.URIHex);
        if (rawUrl) {
          const gateways = getOrderedGatewayUrls(rawUrl);
          const fastLocalUrl = gateways[0]?.url;

          if (fastLocalUrl && fastLocalUrl.includes('gif-backups')) {
            const img = new Image();
            img.src = fastLocalUrl;
          }
        }
      });
    }, 500);

    return () => clearTimeout(timer);
  }, [allListings]);

  return null;
});

// ⚡ RIGID SYNCHRONIZED GRID (Exact from Marketplace)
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


// 🖼 ===================== NFT CARD COMPONENT =====================
const NFTCard = React.memo(({ nft, onClaim, onInitiateStake, onUnstake, showNotification }) => {
  const nftId = String(nft.id || nft.nft_id || nft.NFTokenID || '').trim();
  const override = getOverrideForNft(nftId) || {};

  const [persistedState] = useState(() => {
    try {
      const saved = localStorage.getItem(`btc_nft_state_${nftId}`) ||
                    localStorage.getItem(`btc_nft_state_${nftId.toLowerCase()}`) ||
                    localStorage.getItem(`btc_nft_state_${nftId.toUpperCase()}`);
      if (saved) return JSON.parse(saved);
    } catch (e) {}
    return null;
  });

  const [isStaked, setIsStaked] = useState(nft.isStaked || false);
  const [imageWaterfalls, setImageWaterfalls] = useState(persistedState?.src ? [persistedState.src] : []);
  const [fallbackIndex] = useState(0);

  const metadataName = override.name || persistedState?.name || nft.label;

  const [secondsElapsed, setSecondsElapsed] = useState(0);
  const [actionLoading, setActionLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');

  useEffect(() => {
    let isMounted = true;
    async function checkVault() {
      const blobUrl = await getVaultImage(nftId);
      if (blobUrl && isMounted) {
        setImageWaterfalls([blobUrl]);
      }
    }
    checkVault();
    return () => { isMounted = false; };
  }, [nftId]);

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

  const currentImgSrc = imageWaterfalls[fallbackIndex]?.url || imageWaterfalls[fallbackIndex];
  const resolvedIpfsProp = override.image || override.uri || override.url || currentImgSrc || decodeHexUri(nft.uri || nft.URI || nft.URIHex || nft.url);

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

      <div style={{
        width: '100%',
        aspectRatio: '1 / 1',
        position: 'relative',
        borderRadius: '10px',
        overflow: 'hidden',
        background: '#0d0d0d',
        border: isStaked ? '1px solid #00ffcc' : '1px solid #111',
        transform: 'translateZ(0)'
      }}>
        <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
          <ThumbnailImage nftId={nftId} ipfsUri={resolvedIpfsProp} alt={metadataName || nft.label} />
        </div>
      </div>

      <div style={{ marginTop: '8px' }}>
        <h4 style={{ margin: '0 0 2px 0', fontSize: '11px', fontWeight: '900', color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {metadataName || nft.label}
        </h4>
        <p style={{ margin: '0 0 2px 0', fontSize: '8px', color: '#444', fontFamily: 'monospace' }}>Taxon: {nft.taxon}</p>
        <p style={{ margin: '0 0 4px 0', fontSize: '10px', color: '#00ffcc', fontWeight: 'bold' }}>⚡ {nft.yieldAmount} SGH/day</p>

        {(() => {
          if (!resolvedIpfsProp) return null;
          const gateways = getOrderedGatewayUrls(resolvedIpfsProp);
          const ipfsLink = gateways[0]?.url || resolvedIpfsProp;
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
    </div>
  );
});

// 🏛 ===================== GALLERY RECONCILER WITH PAGINATION =====================
const NFTGallery = ({ holdings = [], stakedHoldings = [], onClaim, onInitiateStake, onUnstake, showNotification }) => {
  const [activeTab, setActiveTab] = useState('ALL');
  const [currentPage, setCurrentPage] = useState(1);
  const ITEMS_PER_PAGE = 20;

  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab]);

  // Exact Old Version mapNft that showed all hundreds of NFTs
  const mapNft = (nft, forcedStakedState) => {
    if (!nft) return null;
    const resolvedId = String(nft.id || nft.nft_id || nft.NFTokenID || nft.nftId || '').trim();
    if (!resolvedId || resolvedId.length !== 64) return null;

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
    const override = getOverrideForNft(resolvedId) || {};

    return {
      ...nft,
      ...override,
      id: resolvedId,
      issuer: trueIssuer,
      taxon: trueTaxon,
      displayName: match.name,
      yieldAmount: match.yieldAmount,
      label: match.label,
      sequenceNum: derivedSeq,
      isStaked: forcedStakedState,
      stakedAt: nft.stakedAt || Date.now()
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
              <NFTCard key={nft.id} nft={nft} onClaim={onClaim} onInitiateStake={onInitiateStake} onUnstake={onUnstake} showNotification={showNotification} />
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

// 🖼 ===================== WRAPPER ROUTE COMPONENT (NFTUTILITY) =====================
const NFTUtility = ({ userAddress }) => {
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

  const getStorageAddress = () => {
    if (userAddress && userAddress !== 'GUEST_MODE') return userAddress;
    return localStorage.getItem('cached_xrpl_address') || localStorage.getItem('sovereign_local') || 'GUEST_MODE';
  };

  const resolvedAddress = getStorageAddress();

  const [holdings, setHoldings] = useState(() => {
    const targetAddr = getStorageAddress();
    if (!targetAddr || targetAddr === 'GUEST_MODE') return [];
    try {
      const savedHoldings = localStorage.getItem(`btc_holdings_cache_${targetAddr}`);
      return savedHoldings ? JSON.parse(savedHoldings) : [];
    } catch (e) {
      return [];
    }
  });

  const [stakedHoldings, setStakedHoldings] = useState(() => {
    const targetAddr = getStorageAddress();
    if (!targetAddr || targetAddr === 'GUEST_MODE') return [];
    try {
      const saved = localStorage.getItem(`btc_staked_tokens_${targetAddr}`);
      return saved ? JSON.parse(saved) : [];
    } catch (e) {
      return [];
    }
  });

  const [loading, setLoading] = useState(() => holdings.length === 0 && stakedHoldings.length === 0);
  const [notification, setNotification] = useState(null);

  const savePersistentStakes = (updatedStakes) => {
    setStakedHoldings(updatedStakes);
    const activeAddr = getStorageAddress();
    if (activeAddr && activeAddr !== 'GUEST_MODE') {
      localStorage.setItem(`btc_staked_tokens_${activeAddr}`, JSON.stringify(updatedStakes));
      window.dispatchEvent(new Event('seagull_stakes_updated'));

      fetchWithBackendRedundancy('/api/vault/sync-stakes', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Wallet-Address': activeAddr
        },
        body: JSON.stringify({ userAddress: activeAddr, stakedHoldings: updatedStakes })
      }).catch(err => console.error("Failed to sync stakes:", err));
    }
  };

  useEffect(() => {
    const syncStakesFromExplorer = () => {
      const targetAddr = getStorageAddress();
      if (targetAddr && targetAddr !== 'GUEST_MODE') {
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
  }, []);

  useEffect(() => {
    let isMounted = true;
    async function fetchHoldings() {
      const activeAddr = getStorageAddress();
      if (!activeAddr || activeAddr === 'GUEST_MODE') {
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
              account: activeAddr,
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
          const currentSavedStakes = JSON.parse(localStorage.getItem(`btc_staked_tokens_${activeAddr}`) || '[]');
          const stakedIds = new Set(currentSavedStakes.map(s => s.id || s.nft_id || s.NFTokenID || s.nftId));
          const filteredHoldings = allNfts.filter(n => !stakedIds.has(n.id || n.nft_id || n.NFTokenID || n.nftId));

          setHoldings(filteredHoldings);
          setStakedHoldings(currentSavedStakes);
          localStorage.setItem(`btc_holdings_cache_${activeAddr}`, JSON.stringify(filteredHoldings));
          setLoading(false);

          const nftIdsToFetch = filteredHoldings.map(n => n.id || n.nft_id || n.NFTokenID || n.nftId);

          if (nftIdsToFetch.length > 0) {
            try {
              const batchRes = await fetchWithBackendRedundancy('/api/nft-media/batch-cache', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'X-Wallet-Address': activeAddr
                },
                body: JSON.stringify({ nftIds: nftIdsToFetch })
              });

              if (batchRes.ok) {
                const { data: mediaMap } = await batchRes.json();
                Object.keys(mediaMap).forEach(id => {
                  const item = mediaMap[id];
                  if (item.imageUrl) {
                    localStorage.setItem(`btc_market_img_${id}`, item.imageUrl);
                    localStorage.setItem(`btc_nft_state_${id}`, JSON.stringify({
                      name: item.name,
                      src: item.imageUrl
                    }));
                  }
                });
              }
            } catch (batchErr) {
              console.warn("⚠️ Batch prefetch failed:", batchErr);
            }
          }
        }
      } catch (err) {
        if (isMounted) setLoading(false);
      }
    }

    fetchHoldings();
    return () => { isMounted = false; };
  }, [resolvedAddress]);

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

            const targetNft = holdings.find(n => (n.id || n.nft_id || n.NFTokenID) === nftId) || nftObject;
            if (targetNft) {
              const nextHoldings = holdings.filter(n => (n.id || n.nft_id || n.NFTokenID) !== nftId);
              const stakedPayload = { ...targetNft, stakedAt: Date.now() };
              const nextStaked = [...stakedHoldings, stakedPayload];
              setHoldings(nextHoldings);
              savePersistentStakes(nextStaked);
            }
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
          const activeAddr = getStorageAddress();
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

          const releasedNft = stakedHoldings.find(n => (n.id || n.nft_id || n.NFTokenID) === nftId);
          const nextStaked = stakedHoldings.filter(n => (n.id || n.nft_id || n.NFTokenID) !== nftId);
          const nextHoldings = releasedNft ? [...holdings, releasedNft] : holdings;

          setHoldings(nextHoldings);
          savePersistentStakes(nextStaked);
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
          const activeAddr = getStorageAddress();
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

          const nextStaked = stakedHoldings.map(n => {
            if ((n.id || n.nft_id || n.NFTokenID) === nftId) {
              return { ...n, stakedAt: Date.now() };
            }
            return n;
          });
          savePersistentStakes(nextStaked);
          resolve(data);
        } catch (err) {
          if (err.message && err.message.includes("not actively escrowed")) {
            const stuckNft = stakedHoldings.find(n => (n.id || n.nft_id || n.NFTokenID) === nftId);
            if (stuckNft) {
              const nextStaked = stakedHoldings.filter(n => (n.id || n.nft_id || n.NFTokenID) !== nftId);
              const nextHoldings = !holdings.some(h => (h.id || h.nft_id || h.NFTokenID) === nftId)
                ? [...holdings, stuckNft]
                : holdings;

              setHoldings(nextHoldings);
              savePersistentStakes(nextStaked);
            }
          }
          reject(err);
        }
      });
    });
  };

  const showNotification = (type, message) => {
    setNotification({ type, message });
  };

  const closeNotification = () => {
    setNotification(null);
  };

  if (loading && stakedHoldings.length === 0) {
    return (
      <div style={{ color: '#00d4ff', fontFamily: 'monospace', padding: '40px', textAlign: 'center' }}>
        SCANNING SOVEREIGN LEDGER FOR TREASURY ASSETS...
      </div>
    );
  }

  return (
    <div style={{ width: '100%', maxWidth: '1200px', boxSizing: 'border-box', position: 'relative' }}>
      <div style={{ marginBottom: '20px', borderBottom: '1px solid #1a1a1a', paddingBottom: '15px' }}>
        <h2 style={{ color: '#fff', fontSize: '18px', fontWeight: '900', fontStyle: 'italic', margin: '0 0 5px 0' }}>
          TREASURY VAULT & STAKING
        </h2>
        <p style={{ color: '#666', fontSize: '10px', fontFamily: 'monospace', margin: 0 }}>
          ACTIVE ACCOUNT: {resolvedAddress}
        </p>
      </div>
      <NFTGallery
        holdings={holdings}
        stakedHoldings={stakedHoldings}
        onInitiateStake={handleInitiateStake}
        onUnstake={handleUnstake}
        onClaim={handleClaim}
        showNotification={showNotification}
      />

      {showPasswordModal && (
        <div style={styles.modalOverlay}>
          <div style={styles.modalContent}>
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
                onClick={() => { setShowPasswordModal(false); setVaultPassword(""); setPasswordError(""); setPendingAction(null); }}
                style={styles.cancelBtn}
              >
                CANCEL
              </button>
              <button
                onClick={handlePasswordSubmit}
                style={styles.confirmBtn}
              >
                AUTHORIZE ACTION
              </button>
            </div>
          </div>
        </div>
      )}

      {notification && (
        <div style={{
          position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh',
          background: 'rgba(0, 0, 0, 0.8)', zIndex: 9999,
          display: 'flex', alignItems: 'center', justifyContent: 'center', backdropFilter: 'blur(4px)'
        }}>
          <div style={{
            background: '#111',
            border: notification.type === 'SUCCESS' ? '1px solid #00ffcc' : '1px solid #ff3366',
            borderRadius: '16px', padding: '24px', width: '90%', maxWidth: '380px',
            boxShadow: notification.type === 'SUCCESS' ? '0 0 25px rgba(0, 255, 204, 0.2)' : '0 0 25px rgba(255, 51, 102, 0.2)',
            textAlign: 'center', fontFamily: 'sans-serif', boxSizing: 'border-box'
          }}>
            <div style={{ fontSize: '28px', marginBottom: '10px' }}>
              {notification.type === 'SUCCESS' ? '⚡' : '⚠️'}
            </div>
            <h3 style={{
              margin: '0 0 8px 0', fontSize: '14px', fontWeight: '900', letterSpacing: '1px',
              color: notification.type === 'SUCCESS' ? '#00ffcc' : '#ff3366', fontFamily: 'monospace'
            }}>
              {notification.type === 'SUCCESS' ? 'TRANSACTION SUCCESSFUL' : 'ACTION FAILED'}
            </h3>
            <p style={{
              margin: '0 0 20px 0', fontSize: '11px', color: '#aaa', lineHeight: '1.4', fontFamily: 'monospace'
            }}>
              {notification.message}
            </p>
            <button
              onClick={closeNotification}
              style={{
                width: '100%', padding: '10px 0',
                background: notification.type === 'SUCCESS' ? '#00ffcc' : '#ff3366',
                color: '#000', border: 'none', borderRadius: '8px',
                fontSize: '10px', fontWeight: '900', cursor: 'pointer', fontFamily: 'monospace'
              }}
            >
              DISMISS
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

const styles = {
  modalOverlay: { position: 'fixed', top: 0, left: 0, width: '100%', height: '100%', background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(8px)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 99999 },
  modalContent: { background: '#0a0a0a', border: '1px solid #00d4ff', padding: '30px', borderRadius: '25px', width: '85%', maxWidth: '360px', textAlign: 'center', boxShadow: '0 15px 50px rgba(0, 212, 255, 0.15)' },
  modalInput: { width: '100%', padding: '15px', background: '#000', border: '1px solid #222', color: '#00d4ff', borderRadius: '12px', fontSize: '14px', boxSizing: 'border-box', letterSpacing: '2px', textAlign: 'center', outline: 'none' },
  cancelBtn: { flex: 1, padding: '14px', background: 'transparent', border: '1px solid #333', color: '#666', borderRadius: '12px', cursor: 'pointer', fontWeight: 'bold', fontSize: '11px', letterSpacing: '1px' },
  confirmBtn: { flex: 1, padding: '14px', background: 'linear-gradient(45deg, #00d4ff, #00ffcc)', border: 'none', color: '#000', borderRadius: '12px', cursor: 'pointer', fontWeight: '900', fontSize: '11px', letterSpacing: '1px' }
};

export default NFTUtility;

