import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';

const TREASURY_ADDRESS = 'rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf';
const PROPERTY_NFT_ISSUER = 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55';
const POLL_INTERVAL_MS = 3000;
const API_BASE_URL = process.env.REACT_APP_API_URL || '';

const SPINNER_IMAGE_URL = 'https://files.catbox.moe/reof78.jpg';

const XRPL_RPC_ENDPOINTS = [
  'https://xrplcluster.com',
  'https://s1.ripple.com:51234',
  'https://s2.ripple.com:51234'
];

// The 5 Exclusive Whole Mansion NFT IDs (1 Full SeagullMansions Token)
const WHOLE_MANSION_NFT_IDS = new Set([
  '00081F40FC69103C8AEBE206163BC88C42EA2ED6CEF190C7A30B8F2A0405C68F',
  '00081F40FC69103C8AEBE206163BC88C42EA2ED6CEF190C78C25BE290405C68E',
  '00081F40FC69103C8AEBE206163BC88C42EA2ED6CEF190C7753FED280405C68D',
  '00081F40FC69103C8AEBE206163BC88C42EA2ED6CEF190C75E5A1C270405C68C',
  '00081F40FC69103C8AEBE206163BC88C42EA2ED6CEF190C7308E7A250405C68A'
]);

const getSequenceFromNftId = (nftId) => {
  if (!nftId || nftId.length !== 64) return null;
  try { return parseInt(nftId.slice(-8), 16); } catch (e) { return null; }
};

// Exact hex decoder from your NFTMarketplace.jsx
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

// Converts any IPFS URI / CID into:
// https://seagull-xlm.xyz/seagull-assets/gif-backups/QmWQ3aAXehcSjLJjxWXXzNsjmmYZ9qUz9PRUxhhnrGWFgV.gif
const getOrderedGatewayUrls = (ipfsUri) => {
  if (!ipfsUri) return [];
  let cleanUri = String(ipfsUri).trim().replace(/\0/g, '');

  if (cleanUri.includes('/seagull-assets/gif-backups/') && !cleanUri.includes('/gif-backups/bafkrei')) {
    return [cleanUri];
  }

  const cidMatch = cleanUri.match(/(Qm[1-9A-HJ-NP-Za-km-z]{44}|baf[a-z0-9]{50,62})(.*)/i);
  if (cidMatch) {
    const rootHash = cidMatch[1];
    let remainingRoute = '';
    if (cidMatch[2]) {
      const slashIdx = cidMatch[2].indexOf('/');
      if (slashIdx !== -1) remainingRoute = cidMatch[2].substring(slashIdx);
    }
    const cleanPath = rootHash + remainingRoute;
    const isBafkreiNoPath = rootHash.toLowerCase().startsWith('bafkrei') && !remainingRoute;
    const urls = [];

    if (!isBafkreiNoPath) {
      const backupFileName = cleanPath.replace(/\//g, '_').replace(/\./g, '_') + '.gif';
      urls.push(`https://seagull-xlm.xyz/seagull-assets/gif-backups/${backupFileName}`);
    }
    urls.push(`https://seagull-xlm.xyz/ipfs/${cleanPath}`);
    return urls;
  }

  return [cleanUri];
};

// Query live XRPL treasury to see how many Whole Mansions & Rooms are left
async function fetchTreasuryMansionInventory() {
  for (const rpcUrl of XRPL_RPC_ENDPOINTS) {
    try {
      let allNfts = [];
      let marker = undefined;

      do {
        const res = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            method: 'account_nfts',
            params: [{
              account: TREASURY_ADDRESS,
              limit: 400,
              ...(marker ? { marker } : {})
            }]
          })
        });
        if (!res.ok) break;
        const data = await res.json();
        const page = data?.result?.account_nfts || [];
        allNfts = allNfts.concat(page);
        marker = data?.result?.marker;
      } while (marker);

      let wholeMansionsLeft = 0;
      let roomsLeft = 0;

      for (const nft of allNfts) {
        if (nft.Issuer !== PROPERTY_NFT_ISSUER) continue;
        const idUpper = String(nft.NFTokenID || '').toUpperCase();
        const taxon = Number(nft.NFTokenTaxon);

        if (WHOLE_MANSION_NFT_IDS.has(idUpper)) {
          wholeMansionsLeft++;
        } else if (taxon === 0) {
          roomsLeft++;
        }
      }

      return { wholeMansionsLeft, roomsLeft, loaded: true };
    } catch (e) {}
  }
  return { wholeMansionsLeft: 5, roomsLeft: 50, loaded: false };
}

// EXACT WORKING LOOKUP FROM YOUR WORKING FILE (No TREASURY_URI_MAP bypassing XRPScan!)
async function fetchRealNftImageAndName(nftId) {
  const isWholeMansion = WHOLE_MANSION_NFT_IDS.has(String(nftId || '').toUpperCase());
  const seq = getSequenceFromNftId(nftId);
  let resolvedName = isWholeMansion
    ? (seq !== null ? `Seagullmansions #M_${seq}` : 'Seagullmansions #M')
    : (seq !== null ? `Seagullmansions #${seq}` : 'Seagullmansions');
  let rawUri = '';

  // 1. Check if Marketplace already cached this NFT in localStorage
  try {
    const cachedImg =
      localStorage.getItem(`btc_market_img_${nftId}`) ||
      localStorage.getItem(`btc_market_img_${nftId.toLowerCase()}`) ||
      localStorage.getItem(`btc_market_img_${nftId.toUpperCase()}`);
    if (cachedImg) rawUri = cachedImg;

    const cachedState =
      localStorage.getItem(`btc_nft_state_${nftId}`) ||
      localStorage.getItem(`btc_nft_state_${nftId.toLowerCase()}`);
    if (cachedState) {
      const parsed = JSON.parse(cachedState);
      if (parsed?.name) resolvedName = parsed.name;
      if (!rawUri && (parsed?.src || parsed?.image)) rawUri = parsed.src || parsed.image;
    }
  } catch (e) {}

  // 2. Query XRPScan API for the on-chain NFT URI & metadata (Gets data.metadata.image -> QmWQ3aAX...)
  if (!rawUri) {
    try {
      const res = await fetch(`https://api.xrpscan.com/api/v1/nft/${nftId}`);
      if (res.ok) {
        const data = await res.json();
        if (data?.metadata?.name) resolvedName = data.metadata.name;
        if (data?.metadata?.image) {
          rawUri = decodeHexUri(data.metadata.image);
        } else if (data?.uri) {
          rawUri = decodeHexUri(data.uri);
        } else if (data?.URI) {
          rawUri = decodeHexUri(data.URI);
        }
      }
    } catch (e) {}
  }

  // 3. Query XRPL Treasury / clio nft_info directly if XRPScan didn't have it yet
  if (!rawUri) {
    for (const rpcUrl of XRPL_RPC_ENDPOINTS) {
      try {
        const rpcRes = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            method: 'nft_info',
            params: [{ nft_id: nftId }]
          })
        });
        if (rpcRes.ok) {
          const rpcData = await rpcRes.json();
          const hexUri = rpcData?.result?.uri || rpcData?.result?.URI;
          if (hexUri) {
            rawUri = decodeHexUri(hexUri);
            break;
          }
        }
      } catch (e) {}
    }
  }

  // 4. If the decoded URI points to a metadata .json file on IPFS, fetch the JSON to grab the image field
  if (rawUri && (rawUri.endsWith('.json') || rawUri.includes('/json'))) {
    try {
      const metaRes = await fetch(rawUri);
      if (metaRes.ok) {
        const metaJson = await metaRes.json();
        if (metaJson?.name) resolvedName = metaJson.name;
        if (metaJson?.image || metaJson?.image_url) {
          rawUri = decodeHexUri(metaJson.image || metaJson.image_url);
        }
      }
    } catch (e) {}
  }

  // Preserve #M_ for Whole Mansions or #_ for Rooms
  const mMatch = String(resolvedName).match(/#(M_?\d+|\d+)/i);
  if (mMatch) {
    resolvedName = `Seagullmansions #${mMatch[1]}`;
  }

  const gatewayUrls = getOrderedGatewayUrls(rawUri);

  return {
    nftId,
    name: resolvedName,
    isWholeMansion,
    gatewayUrls,
    rawIpfsUrl: gatewayUrls[0] || rawUri || ''
  };
}

const MintThumbnail = ({ gatewayUrls, alt }) => {
  const [fallbackIdx, setFallbackIdx] = useState(0);

  useEffect(() => {
    setFallbackIdx(0);
  }, [gatewayUrls]);

  const activeSrc = gatewayUrls?.[fallbackIdx] || '';

  if (!activeSrc) {
    return (
      <div style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#080e18',
        color: '#00ffcc'
      }}>
        <div style={{
          width: '40px',
          height: '40px',
          border: '4px solid rgba(0, 212, 255, 0.2)',
          borderTop: '4px solid #00ffcc',
          borderRadius: '50%',
          animation: 'mintSpin 0.8s linear infinite',
          marginBottom: '8px'
        }} />
        <span style={{ fontSize: '10px', color: '#00d4ff' }}>LOADING MANSIONS ASSET...</span>
      </div>
    );
  }

  return (
    <img
      src={activeSrc}
      alt={alt || 'Seagull Mansions NFT'}
      onError={() => {
        if (gatewayUrls && fallbackIdx < gatewayUrls.length - 1) {
          setFallbackIdx(fallbackIdx + 1);
        }
      }}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        objectFit: 'cover'
      }}
    />
  );
};

// Polished Custom Dark-Mode Dropdown Component
const CustomDropdown = ({ value, options, onChange, disabled }) => {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef(null);

  const selectedOpt = options.find(o => o.value === value) || options[0];

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return (
    <div ref={dropdownRef} style={{ position: 'relative', width: '100%', textAlign: 'left', fontFamily: 'monospace' }}>
      <div
        onClick={() => { if (!disabled) setIsOpen(!isOpen); }}
        style={{
          padding: '14px 16px',
          background: '#0a0a0a',
          border: '1px solid #00d4ff',
          color: '#fff',
          borderRadius: '10px',
          cursor: disabled ? 'not-allowed' : 'pointer',
          fontSize: '12px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          boxShadow: '0 0 15px rgba(0, 212, 255, 0.1)',
          opacity: disabled ? 0.6 : 1
        }}
      >
        <span style={{ fontWeight: 'bold' }}>{selectedOpt.label}</span>
        <span style={{ fontSize: '10px', color: '#00d4ff', transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.2s' }}>▼</span>
      </div>

      {isOpen && !disabled && (
        <div style={{
          position: 'absolute',
          top: 'calc(100% + 6px)',
          left: 0,
          width: '100%',
          background: '#0d0d0d',
          border: '1px solid #00d4ff',
          borderRadius: '10px',
          boxShadow: '0 10px 30px rgba(0,0,0,0.9)',
          zIndex: 9999,
          overflow: 'hidden'
        }}>
          {options.map((opt) => (
            <div
              key={opt.value}
              onClick={() => {
                if (!opt.disabled) {
                  onChange(opt.value);
                  setIsOpen(false);
                }
              }}
              style={{
                padding: '14px 16px',
                fontSize: '12px',
                color: opt.disabled ? '#555' : (value === opt.value ? '#00ffcc' : '#ccc'),
                background: value === opt.value ? '#141414' : 'transparent',
                cursor: opt.disabled ? 'not-allowed' : 'pointer',
                borderBottom: '1px solid #1a1a1a',
                transition: 'background 0.2s',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center'
              }}
              onMouseEnter={(e) => { if (!opt.disabled) e.currentTarget.style.background = '#161616'; }}
              onMouseLeave={(e) => { if (!opt.disabled) e.currentTarget.style.background = value === opt.value ? '#141414' : 'transparent'; }}
            >
              <span>{opt.label}</span>
              {opt.disabled && <span style={{ fontSize: '9px', color: '#ff4444', fontWeight: 'bold' }}>SOLD OUT</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default function MintPage2({ userAddress }) {
  const [loading, setLoading] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [ticket, setTicket] = useState(null);
  const [mintStatus, setMintStatus] = useState(null);
  const [error, setError] = useState('');
  const [mintedNftMeta, setMintedNftMeta] = useState(null);

  // Tier selection: 'ROOM' (0.15 token) or 'WHOLE_MANSION' (1 token)
  const [selectedTier, setSelectedTier] = useState('ROOM');
  const [inventory, setInventory] = useState({ wholeMansionsLeft: 5, roomsLeft: 50, loaded: false });

  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    fetchTreasuryMansionInventory().then(inv => {
      if (isMountedRef.current) {
        setInventory(inv);
        if (inv.wholeMansionsLeft === 0) {
          setSelectedTier('ROOM');
        }
      }
    });
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const isWaiting = Boolean(
    ticket &&
    mintStatus !== 'COMPLETED' &&
    mintStatus !== 'EXPIRED' &&
    mintStatus !== 'ERROR'
  );

  const requiredTokenAmount = selectedTier === 'WHOLE_MANSION' ? '1' : '0.15';
  const tierLabel = selectedTier === 'WHOLE_MANSION' ? 'Whole Mansion (#M_)' : 'Mansion Room';

  const dropdownOptions = React.useMemo(() => [
    {
      value: 'ROOM',
      label: `🚪 Mansion Room — 0.15 SeagullMansions (${inventory.loaded ? `${inventory.roomsLeft} left` : 'Available'})`,
      disabled: false
    },
    {
      value: 'WHOLE_MANSION',
      label: inventory.wholeMansionsLeft > 0
        ? `🏰 Whole Mansion (#M_) — 1.0 SeagullMansions (${inventory.wholeMansionsLeft}/5 left)`
        : `🏰 Whole Mansion (#M_) — 1.0 SeagullMansions (0/5 left)`,
      disabled: inventory.wholeMansionsLeft === 0
    }
  ], [inventory]);

  // Poll status matching your backend GET /api/mint/status/:memo route
  useEffect(() => {
    let intervalId = null;

    if (ticket?.memo && mintStatus !== 'COMPLETED' && mintStatus !== 'EXPIRED') {
      intervalId = setInterval(async () => {
        try {
          const res = await axios.get(`${API_BASE_URL}/api/mint/status/${encodeURIComponent(ticket.memo)}`, {
            timeout: 5000
          });

          if (!isMountedRef.current) return;

          if (res.data && res.data.ticket) {
            const nextStatus = res.data.ticket.status;
            setMintStatus(nextStatus);

            if (res.data.ticket.nftId) {
              setTicket(prev => ({
                ...prev,
                nftId: res.data.ticket.nftId,
                inboundTxHash: res.data.ticket.inboundTxHash
              }));
            }

            if (nextStatus === 'COMPLETED' || nextStatus === 'EXPIRED') {
              clearInterval(intervalId);
              fetchTreasuryMansionInventory().then(inv => {
                if (isMountedRef.current) setInventory(inv);
              });
            }
          }
        } catch (err) {
          console.error('Status poll error:', err.message);
        }
      }, POLL_INTERVAL_MS);
    }

    return () => {
      if (intervalId) clearInterval(intervalId);
    };
  }, [ticket?.memo, mintStatus]);

  // Whenever the mint completes with an nftId, resolve its real on-chain Mansion URI
  useEffect(() => {
    let active = true;
    if (mintStatus === 'COMPLETED' && ticket?.nftId) {
      fetchRealNftImageAndName(String(ticket.nftId).trim()).then(meta => {
        if (active && isMountedRef.current) {
          setMintedNftMeta(meta);
        }
      });
    } else {
      setMintedNftMeta(null);
    }
    return () => { active = false; };
  }, [mintStatus, ticket?.nftId]);

  const handleMint = async () => {
    if (loading) return;

    setLoading(true);
    setStatusText('GENERATING INTENT...');
    setTicket(null);
    setMintedNftMeta(null);
    setError('');
    setMintStatus('PENDING');

    try {
      const payloadAddress = userAddress && typeof userAddress === 'string' && userAddress.trim().length > 0
        ? userAddress.trim()
        : 'GUEST_MINT';

      const res = await axios.post(`${API_BASE_URL}/api/mint/intent`, {
        destinationAddress: payloadAddress,
        mintType: selectedTier === 'WHOLE_MANSION' ? 'WHOLE_MANSION' : 'MANSION_ROOM',
        expectedAmount: requiredTokenAmount
      }, {
        timeout: 10000
      });

      if (!isMountedRef.current) return;

      if (res.data && res.data.success && res.data.ticket) {
        setTicket(res.data.ticket);
        setMintStatus('WAITING_FOR_PAYMENT');
      } else {
        throw new Error(res.data?.error || 'Failed to generate valid mint ticket from server.');
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      const errorMsg = err.response?.data?.error || err.message || 'Unknown network error occurred.';
      setError(errorMsg);
      setMintStatus('ERROR');
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
        setStatusText('');
      }
    }
  };

  return (
    <div style={{ padding: '40px 20px', color: '#fff', background: '#000', fontFamily: 'monospace', textAlign: 'center' }}>
      <style>{`
        @keyframes mintSpin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `}</style>

      <h2>SEAGULL MANSIONS MINT</h2>
      <p style={{ color: '#888', fontSize: '12px', marginBottom: '20px' }}>
        Select your Mansion tier below & send SeagullMansions token to {TREASURY_ADDRESS}
      </p>

      {/* POLISHED CUSTOM DROPDOWN SELECTOR */}
      <div style={{ maxWidth: '380px', margin: '0 auto 20px auto' }}>
        <label style={{ display: 'block', fontSize: '11px', color: '#00ffcc', marginBottom: '6px', fontWeight: 'bold', textAlign: 'left' }}>
          SELECT MINT TIER:
        </label>
        <CustomDropdown
          value={selectedTier}
          options={dropdownOptions}
          onChange={(val) => setSelectedTier(val)}
          disabled={loading || isWaiting}
        />
      </div>

      <button
        onClick={handleMint}
        disabled={loading || isWaiting}
        style={{
          padding: '15px 30px',
          background: (loading || isWaiting) ? '#333' : '#00d4ff',
          color: (loading || isWaiting) ? '#888' : '#000',
          fontWeight: 'bold',
          border: 'none',
          borderRadius: '10px',
          cursor: (loading || isWaiting) ? 'not-allowed' : 'pointer'
        }}
      >
        {loading
          ? statusText
          : isWaiting
          ? 'WAITING FOR PAYMENT...'
          : `MINT ${selectedTier === 'WHOLE_MANSION' ? 'WHOLE MANSION (1 TOKEN)' : 'MANSION ROOM (0.15 TOKEN)'}`}
      </button>

      {error && (
        <p style={{ color: '#ff4444', marginTop: '15px', fontSize: '14px' }}>
          ERROR: {error}
        </p>
      )}

      {ticket && (
        <div style={{ marginTop: '20px', background: '#111', padding: '20px', borderRadius: '10px', border: '1px solid #333', textAlign: 'left', display: 'inline-block', width: '100%', maxWidth: '400px', boxSizing: 'border-box' }}>
          <p style={{ color: '#00ffcc', fontWeight: 'bold', marginTop: 0 }}>
            ✅ {tierLabel} Intent Initialized
          </p>
          <p style={{ fontSize: '13px', wordBreak: 'break-all' }}><strong>Deposit Address:</strong><br/><code>{ticket.depositAddress}</code></p>
          <p style={{ fontSize: '13px', wordBreak: 'break-all' }}><strong>Memo / Tag:</strong><br/><code>{ticket.memo}</code></p>
          <p style={{ fontSize: '13px', color: '#facc15' }}>
            <strong>Required Deposit:</strong> <code>{requiredTokenAmount} SeagullMansions</code>
          </p>

          <div style={{ marginTop: '12px', padding: '14px', background: '#1a1a1a', borderRadius: '8px', fontSize: '12px', textAlign: 'center' }}>

            {/* WAITING SPINNER WITH YOUR KEY IMAGE */}
            {isWaiting && (
              <div>
                <div style={{
                  width: '120px',
                  height: '120px',
                  margin: '0 auto 14px auto',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: '#0d0d0d',
                  borderRadius: '50%',
                  border: '2px solid rgba(0, 212, 255, 0.4)',
                  boxShadow: '0 0 20px rgba(0, 212, 255, 0.2)',
                  overflow: 'hidden'
                }}>
                  <img
                    src={SPINNER_IMAGE_URL}
                    alt="Minting Spinner"
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      animation: 'mintSpin 2s linear infinite'
                    }}
                  />
                </div>

                <p style={{ margin: 0, color: '#facc15', fontWeight: 'bold' }}>
                  ⏳ Waiting for XRPL deposit...
                </p>
                <p style={{ margin: '6px 0 0 0', color: '#888', fontSize: '11px', lineHeight: '1.4' }}>
                  Send exactly <strong style={{ color: '#fff' }}>{requiredTokenAmount} SeagullMansions</strong> token referencing memo <strong style={{ color: '#00ffcc' }}>{ticket.memo}</strong>.
                </p>
              </div>
            )}

            {/* COMPLETED SUCCESS VIEW WITH REAL ON-CHAIN MANSION ASSET */}
            {mintStatus === 'COMPLETED' && (
              <div>
                <p style={{ margin: '0 0 12px 0', color: '#4ade80', fontSize: '14px', fontWeight: 'bold' }}>
                  🎉 MINT SUCCESSFUL!
                </p>

                <div style={{
                  background: '#0d0d0d',
                  border: '1px solid #00ffcc',
                  borderRadius: '14px',
                  padding: '10px',
                  marginBottom: '12px',
                  textAlign: 'left'
                }}>
                  <div style={{
                    width: '100%',
                    aspectRatio: '1 / 1',
                    position: 'relative',
                    borderRadius: '10px',
                    overflow: 'hidden',
                    background: '#0d0d0d',
                    border: '1px solid #111'
                  }}>
                    <MintThumbnail
                      gatewayUrls={mintedNftMeta?.gatewayUrls || []}
                      alt={mintedNftMeta?.name || 'Seagullmansions'}
                    />
                  </div>

                  <div style={{ marginTop: '8px' }}>
                    <h4 style={{ margin: '0 0 2px 0', fontSize: '12px', fontWeight: '900', color: '#fff' }}>
                      {mintedNftMeta?.name || 'Seagullmansions'}
                    </h4>
                    <p style={{ margin: '0 0 4px 0', fontSize: '10px', color: '#00ffcc', fontWeight: 'bold' }}>
                      ⚡ 500 SGH/day
                    </p>
                    {mintedNftMeta?.rawIpfsUrl && (
                      <a
                        href={mintedNftMeta.rawIpfsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '9px', color: '#888', textDecoration: 'none', borderBottom: '1px solid #333', paddingBottom: '2px' }}
                      >
                        <span>🔗</span> VIEW RAW IPFS
                      </a>
                    )}
                  </div>
                </div>

                <p style={{ margin: '8px 0 0 0', color: '#ccc', wordBreak: 'break-all', fontSize: '12px' }}>
                  <strong>Dispatched NFT ID:</strong><br/>
                  <code style={{ color: '#00ffcc' }}>{ticket.nftId || 'Offer Dispatched'}</code>
                </p>
                {ticket.inboundTxHash && (
                  <p style={{ margin: '6px 0 0 0', color: '#888', wordBreak: 'break-all', fontSize: '11px' }}>
                    <strong>Tx:</strong> {ticket.inboundTxHash.slice(0, 16)}...
                  </p>
                )}
              </div>
            )}

            {mintStatus === 'ERROR' && (
              <p style={{ margin: '5px 0 0 0', color: '#ff4444' }}>
                Bridge encountered an error processing transaction.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
