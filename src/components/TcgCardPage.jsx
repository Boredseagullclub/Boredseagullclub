import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

export default function TcgCardPage() {
  const [card, setCard] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const m = window.location.pathname.match(/\/tcg\/card\/([a-fA-F0-9]{24})/);
    if (!m) {
      setError('Invalid card link.');
      setLoading(false);
      return;
    }
    fetch(`/api/tcg/listings/${m[1]}`)
      .then(async (r) => {
        const text = await r.text();
        try {
          return { ok: r.ok, data: JSON.parse(text) };
        } catch {
          throw new Error('API did not return JSON');
        }
      })
      .then(({ ok, data }) => {
        if (!ok || !data?.listing) {
          setError(data?.error || 'Card listing not found.');
        } else {
          setCard(data.listing);
        }
      })
      .catch(() => setError('Failed to load card listing.'))
      .finally(() => setLoading(false));
  }, []);

  const copyLink = () => {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(window.location.href).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', background: '#050505', color: '#00ffcc', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'monospace' }}>
        Loading card...
      </div>
    );
  }

  if (error || !card) {
    return (
      <div style={{ minHeight: '100vh', background: '#050505', color: '#fff', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '20px', textAlign: 'center' }}>
        <div style={{ color: '#f87171', fontSize: '16px', marginBottom: '16px' }}>{error || 'Card not found'}</div>
        <Link to="/tcg" style={{ padding: '10px 18px', background: '#00ffcc', color: '#000', borderRadius: '8px', fontWeight: '900', textDecoration: 'none', fontSize: '12px' }}>
          ← BACK TO SEAGULL TCG EXCHANGE
        </Link>
      </div>
    );
  }

  const imgSrc = card.imageUrl || card.image || (Array.isArray(card.images) && card.images[0]) || '';
  const title = card.title || card.cardName || 'TCG Card';
  const isAuction = card.listingType === 'AUCTION';

  return (
    <div style={{ minHeight: '100vh', background: '#050505', color: '#fff', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '24px 16px' }}>
      <div style={{ width: '100%', maxWidth: '480px', background: '#0b0f14', border: '1px solid rgba(0,255,204,0.4)', borderRadius: '16px', padding: '20px', boxShadow: '0 0 35px rgba(0,255,204,0.12)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
          <span style={{ color: '#00ffcc', fontSize: '11px', fontWeight: '900', letterSpacing: '1px' }}>
            🃏 SEAGULL TCG EXCHANGE
          </span>
          {card.status && (
            <span style={{ fontSize: '10px', fontWeight: '900', padding: '3px 8px', borderRadius: '6px', background: '#111827', color: card.status === 'AVAILABLE' ? '#00ffcc' : '#facc15', border: '1px solid rgba(255,255,255,0.1)' }}>
              {card.status}
            </span>
          )}
        </div>

        {imgSrc && (
          <img
            src={imgSrc}
            alt={title}
            style={{ width: '100%', maxHeight: '380px', objectFit: 'contain', borderRadius: '10px', background: '#000', marginBottom: '16px' }}
          />
        )}

        <h1 style={{ margin: '0 0 8px 0', fontSize: '20px', lineHeight: 1.3, color: '#fff' }}>{title}</h1>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '14px', fontSize: '11px', color: '#94a3b8' }}>
          {card.game && <span style={{ background: '#1e293b', padding: '4px 8px', borderRadius: '6px' }}>{card.game}</span>}
          {card.rarity && <span style={{ background: '#1e293b', padding: '4px 8px', borderRadius: '6px' }}>{card.rarity}</span>}
          {card.condition && <span style={{ background: '#1e293b', padding: '4px 8px', borderRadius: '6px' }}>{card.condition}</span>}
          {card.grade && <span style={{ background: '#1e293b', padding: '4px 8px', borderRadius: '6px', color: '#facc15' }}>{card.grade}</span>}
        </div>

        <div style={{ fontSize: '24px', fontWeight: '900', color: '#00ffcc', marginBottom: '6px' }}>
          {card.priceSgh ? `${Number(card.priceSgh).toLocaleString()} SGH` : card.priceUsd ? `$${card.priceUsd}` : ''}
        </div>

        {isAuction && (
          <div style={{ marginBottom: '12px', padding: '8px 10px', borderRadius: '8px', background: 'rgba(250, 204, 21, 0.1)', border: '1px solid rgba(250, 204, 21, 0.35)', fontSize: '12px', color: '#facc15' }}>
            🔨 Live Auction ({card.bidCount || 0} bids) — {Number(card.currentBidSgh || 0) > 0 ? `High Bid: ${Number(card.currentBidSgh).toLocaleString()} SGH` : `Starting Bid: ${Number(card.startingBidSgh || card.priceSgh).toLocaleString()} SGH`}
          </div>
        )}

        {card.description && (
          <p style={{ fontSize: '13px', color: '#cbd5e1', lineHeight: 1.5, margin: '0 0 16px 0' }}>
            {card.description}
          </p>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <Link
            to="/tcg"
            style={{ textAlign: 'center', padding: '12px', background: '#00ffcc', color: '#000', borderRadius: '8px', fontWeight: '900', fontSize: '13px', textDecoration: 'none' }}
          >
            {isAuction ? '🔨 BID ON SEAGULL TCG EXCHANGE' : '🛒 BUY ON SEAGULL TCG EXCHANGE'}
          </Link>
          <button
            type="button"
            onClick={copyLink}
            style={{ width: '100%', padding: '10px', background: '#111827', color: '#00ffcc', border: '1px solid rgba(0,255,204,0.4)', borderRadius: '8px', fontWeight: '800', fontSize: '12px', cursor: 'pointer' }}
          >
            {copied ? '✅ LINK COPIED!' : '🔗 COPY SHARE LINK'}
          </button>
        </div>
      </div>
    </div>
  );
}
