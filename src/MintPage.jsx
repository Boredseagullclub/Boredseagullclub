import React, { useState, useEffect, useMemo, useRef } from 'react';
import axios from 'axios';

const TREASURY_ADDRESS = 'rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf';
const POLL_INTERVAL_MS = 3000;
const API_BASE_URL = process.env.REACT_APP_API_URL || '';

// Your custom GIF spinner link
const SPINNER_GIF_URL = 'https://files.catbox.moe/7plsvm.gif';

const XRPL_RPC_ENDPOINTS = [
  'https://xrplcluster.com',
  'https://s1.ripple.com:51234',
  'https://s2.ripple.com:51234'
];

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

// Converts any IPFS URI / CID into your high-speed seagull-assets/gif-backups URL first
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

// Look up the Apartment NFT's real URI from localStorage cache, XRPScan, or XRPL JSON-RPC
async function fetchRealApartmentNftMeta(nftId) {
  const seq = getSequenceFromNftId(nftId);
  let resolvedName = seq !== null ? `Seagullapartments #${seq}` : 'Seagullapartments';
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

  // 2. Query XRPScan API for the on-chain NFT URI & metadata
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

  const numMatch = String(resolvedName).match(/#(\d+)/);
  if (numMatch) {
    resolvedName = `Seagullapartments #${numMatch[1]}`;
  }

  const gatewayUrls = getOrderedGatewayUrls(rawUri);

  return {
    nftId,
    name: resolvedName,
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
        <span style={{ fontSize: '10px', color: '#00d4ff' }}>LOADING APARTMENT ASSET...</span>
      </div>
    );
  }

  return (
    <img
      src={activeSrc}
      alt={alt || 'Seagull Apartment NFT'}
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

export default function MintPage({ userAddress }) {
  const [loading, setLoading] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [ticket, setTicket] = useState(null);
  const [mintStatus, setMintStatus] = useState(null);
  const [error, setError] = useState('');
  const [mintedNftMeta, setMintedNftMeta] = useState(null);

  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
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

  // Whenever the mint completes with an nftId, resolve its real on-chain Apartment URI
  useEffect(() => {
    let active = true;
    if (mintStatus === 'COMPLETED' && ticket?.nftId) {
      fetchRealApartmentNftMeta(String(ticket.nftId).trim()).then(meta => {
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
        destinationAddress: payloadAddress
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

      <h2>APARTMENT TOKEN MINT</h2>
      <p style={{ color: '#888', fontSize: '12px', marginBottom: '20px' }}>
        Send 1 SeagullApartment token to {TREASURY_ADDRESS}
      </p>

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
        {loading ? statusText : isWaiting ? 'WAITING FOR PAYMENT...' : 'MINT APARTMENT NFT'}
      </button>

      {error && (
        <p style={{ color: '#ff4444', marginTop: '15px', fontSize: '14px' }}>
          ERROR: {error}
        </p>
      )}

      {ticket && (
        <div style={{ marginTop: '20px', background: '#111', padding: '20px', borderRadius: '10px', border: '1px solid #333', textAlign: 'left', display: 'inline-block', width: '100%', maxWidth: '400px', boxSizing: 'border-box' }}>
          <p style={{ color: '#00ffcc', fontWeight: 'bold', marginTop: 0 }}>✅ Mint Intent Initialized</p>
          <p style={{ fontSize: '13px', wordBreak: 'break-all' }}><strong>Deposit Address:</strong><br/><code>{ticket.depositAddress}</code></p>
          <p style={{ fontSize: '13px', wordBreak: 'break-all' }}><strong>Memo / Tag:</strong><br/><code>{ticket.memo}</code></p>

          <div style={{ marginTop: '12px', padding: '14px', background: '#1a1a1a', borderRadius: '8px', fontSize: '12px', textAlign: 'center' }}>

            {/* WAITING SPINNER USING YOUR GIF LINK */}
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
                    src={SPINNER_GIF_URL}
                    alt="Minting Spinner"
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover'
                    }}
                  />
                </div>

                <p style={{ margin: 0, color: '#facc15', fontWeight: 'bold' }}>
                  ⏳ Waiting for XRPL deposit...
                </p>
                <p style={{ margin: '6px 0 0 0', color: '#888', fontSize: '11px', lineHeight: '1.4' }}>
                  Send exactly <strong style={{ color: '#fff' }}>1 SeagullApartment</strong> token referencing memo <strong style={{ color: '#00ffcc' }}>{ticket.memo}</strong>.
                </p>
              </div>
            )}

            {/* COMPLETED SUCCESS VIEW WITH REAL ON-CHAIN APARTMENT ASSET */}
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
                      alt={mintedNftMeta?.name || 'Seagullapartments'}
                    />
                  </div>

                  <div style={{ marginTop: '8px' }}>
                    <h4 style={{ margin: '0 0 2px 0', fontSize: '12px', fontWeight: '900', color: '#fff' }}>
                      {mintedNftMeta?.name || 'Seagullapartments'}
                    </h4>
                    <p style={{ margin: '0 0 4px 0', fontSize: '10px', color: '#00ffcc', fontWeight: 'bold' }}>
                      ⚡ 50 SGH/day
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
