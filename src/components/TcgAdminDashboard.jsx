import React, { useState, useMemo } from 'react';
import axios from 'axios';

export default function TcgAdminDashboard() {
  const [adminKey, setAdminKey] = useState('');
  const [authenticated, setAuthenticated] = useState(false);
  const [authError, setAuthError] = useState('');
  const [loading, setLoading] = useState(false);

  const [activeTab, setActiveTab] = useState('ORDERS'); // 'ORDERS' | 'FLAGS' | 'WATCHLIST'
  const [orderFilter, setOrderFilter] = useState('ALL'); // 'ALL' | 'DISPUTED' | 'PAID' | 'FAILED_PAYOUT' | 'COMPLETED'

  const [orders, setOrders] = useState([]);
  const [flaggedListings, setFlaggedListings] = useState([]);
  const [trackingEdits, setTrackingEdits] = useState({});
  const [statusMsg, setStatusMsg] = useState('');

  const getHeaders = (keyOverride) => ({
    'x-admin-key': String(keyOverride ?? adminKey).trim()
  });

  const fetchAll = async (keyOverride) => {
    const cleanKey = String(keyOverride ?? adminKey).trim();
    if (!cleanKey) {
      setAuthError('Enter your TCG_ADMIN_PASSCODE.');
      return;
    }
    setLoading(true);
    setAuthError('');
    try {
      const [ordersRes, flagsRes] = await Promise.all([
        axios.get('/api/tcg/admin/orders', { headers: getHeaders(cleanKey) }),
        axios.get('/api/tcg/admin/flagged-listings', { headers: getHeaders(cleanKey) })
      ]);
      if (ordersRes.data?.success) {
        setOrders(ordersRes.data.orders || []);
        setFlaggedListings(flagsRes.data?.flaggedListings || []);
        setAdminKey(cleanKey);
        setAuthenticated(true);
      }
    } catch (err) {
      const msg = err.response?.data?.error || `Auth failed (${err.response?.status || 'Network Error'})`;
      setAuthError(msg);
    } finally {
      setLoading(false);
    }
  };

  const updateOrder = async (memo, payload, successLabel = 'Order updated.') => {
    setStatusMsg('');
    try {
      await axios.patch(`/api/tcg/admin/orders/${encodeURIComponent(memo)}`, payload, {
        headers: getHeaders()
      });
      setStatusMsg(`✅ #${memo}: ${successLabel}`);
      await fetchAll();
    } catch (err) {
      setStatusMsg(`❌ #${memo}: ${err.response?.data?.error || 'Update failed.'}`);
    }
  };

  const clearListingFlags = async (listingId, cardName) => {
    setStatusMsg('');
    try {
      await axios.patch(`/api/tcg/admin/listings/${listingId}/clear-flag`, {}, {
        headers: getHeaders()
      });
      setStatusMsg(`✅ Cleared flags & restored "${cardName}".`);
      await fetchAll();
    } catch (err) {
      setStatusMsg(`❌ ${err.response?.data?.error || 'Failed to clear flags.'}`);
    }
  };

  const deleteListing = async (listingId, cardName) => {
    if (!window.confirm(`Permanently delete listing "${cardName}"?`)) return;
    setStatusMsg('');
    try {
      await axios.delete(`/api/tcg/admin/listings/${listingId}`, {
        headers: getHeaders()
      });
      setStatusMsg(`🗑️ Deleted listing "${cardName}".`);
      await fetchAll();
    } catch (err) {
      setStatusMsg(`❌ ${err.response?.data?.error || 'Failed to delete listing.'}`);
    }
  };

  // Build Seller Watchlist from orders + flagged listings
  const watchlist = useMemo(() => {
    const map = new Map();
    const ensure = (addr) => {
      const key = String(addr || 'UNKNOWN');
      if (!map.has(key)) {
        map.set(key, {
          wallet: key,
          completed: 0,
          disputes: 0,
          refunds: 0,
          starSum: 0,
          starCount: 0,
          lowReviews: [],
          flaggedCount: 0,
          totalReports: 0
        });
      }
      return map.get(key);
    };

    for (const o of orders) {
      const s = ensure(o.sellerPayoutAddress);
      if (o.status === 'COMPLETED') s.completed += 1;
      if (o.status === 'DISPUTED') s.disputes += 1;
      if (o.status === 'REFUNDED') s.refunds += 1;
      if (typeof o.sellerRating === 'number' && o.sellerRating >= 1 && o.sellerRating <= 5) {
        s.starSum += o.sellerRating;
        s.starCount += 1;
        if (o.sellerRating <= 3) {
          s.lowReviews.push({ memo: o.memo, stars: o.sellerRating, note: o.sellerReview || '' });
        }
      }
    }

    for (const l of flaggedListings) {
      const s = ensure(l.sellerPayoutAddress);
      s.flaggedCount += 1;
      s.totalReports += Number(l.reportCount || l.reports?.length || 0);
    }

    return Array.from(map.values())
      .map(s => {
        const avgStars = s.starCount > 0 ? Math.round((s.starSum / s.starCount) * 10) / 10 : null;
        const riskScore =
          s.disputes * 5 +
          s.refunds * 4 +
          s.totalReports * 2 +
          (avgStars !== null && avgStars < 4 ? Math.ceil((4 - avgStars) * 4) : 0);
        return { ...s, avgStars, riskScore };
      })
      .filter(s => s.riskScore > 0)
      .sort((a, b) => b.riskScore - a.riskScore);
  }, [orders, flaggedListings]);

  const disputedCount = orders.filter(o => o.status === 'DISPUTED').length;
  const failedPayoutCount = orders.filter(o => o.payoutFailed).length;

  const filteredOrders = orders.filter(o => {
    if (orderFilter === 'DISPUTED') return o.status === 'DISPUTED';
    if (orderFilter === 'PAID') return ['PAID', 'SHIPPED', 'DELIVERED'].includes(o.status);
    if (orderFilter === 'FAILED_PAYOUT') return Boolean(o.payoutFailed);
    if (orderFilter === 'COMPLETED') return ['COMPLETED', 'REFUNDED'].includes(o.status);
    return true;
  });

  if (!authenticated) {
    return (
      <form
        onSubmit={(e) => { e.preventDefault(); fetchAll(); }}
        style={{ maxWidth: '380px', margin: '80px auto', padding: '24px', background: '#0b0b0b', border: '1px solid #00d4ff', borderRadius: '12px', fontFamily: 'monospace', color: '#fff', textAlign: 'center' }}
      >
        <h3 style={{ color: '#00d4ff', marginTop: 0 }}>🔒 TCG ADMIN HQ</h3>
        <input
          type="password"
          placeholder="Enter TCG_ADMIN_PASSCODE..."
          value={adminKey}
          onChange={e => setAdminKey(e.target.value)}
          style={{ width: '100%', padding: '12px', background: '#000', color: '#fff', border: '1px solid #333', borderRadius: '8px', marginBottom: '12px', boxSizing: 'border-box', fontFamily: 'monospace' }}
        />
        {authError && <p style={{ color: '#ff4444', fontSize: '11px', margin: '0 0 12px 0' }}>❌ {authError}</p>}
        <button
          type="submit"
          disabled={loading}
          style={{ width: '100%', padding: '12px', background: '#00ffcc', color: '#000', fontWeight: 'bold', border: 'none', borderRadius: '8px', cursor: 'pointer', fontFamily: 'monospace' }}
        >
          {loading ? 'VERIFYING...' : 'UNLOCK DASHBOARD'}
        </button>
      </form>
    );
  }

  return (
    <div style={{ maxWidth: '1060px', margin: '0 auto', padding: '20px', color: '#fff', fontFamily: 'monospace' }}>
      {/* HEADER */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '18px' }}>
        <h2 style={{ color: '#00ffcc', margin: 0 }}>🛡️ TCG ADMIN HQ</h2>
        <button
          onClick={() => fetchAll()}
          disabled={loading}
          style={{ padding: '8px 14px', background: '#111', color: '#00d4ff', border: '1px solid #00d4ff', borderRadius: '6px', cursor: 'pointer', fontFamily: 'monospace', fontSize: '11px' }}
        >
          {loading ? 'SYNCING...' : '🔄 REFRESH ALL'}
        </button>
      </div>

      {/* TOP TABS */}
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginBottom: '18px' }}>
        <button onClick={() => setActiveTab('ORDERS')} style={tabBtn(activeTab === 'ORDERS', '#00ffcc')}>
          📦 ORDERS &amp; ESCROW ({orders.length}){disputedCount > 0 ? ` • ⚠️ ${disputedCount} DISPUTE` : ''}
        </button>
        <button onClick={() => setActiveTab('FLAGS')} style={tabBtn(activeTab === 'FLAGS', '#ff4444')}>
          🚩 FLAGGED LISTINGS ({flaggedListings.length})
        </button>
        <button onClick={() => setActiveTab('WATCHLIST')} style={tabBtn(activeTab === 'WATCHLIST', '#facc15')}>
          ⚠️ SELLER WATCHLIST ({watchlist.length})
        </button>
      </div>

      {statusMsg && (
        <div style={{ padding: '10px 14px', marginBottom: '16px', background: '#0b0b0b', border: `1px solid ${statusMsg.includes('❌') ? '#ff4444' : '#4ade80'}`, borderRadius: '8px', fontSize: '12px', color: statusMsg.includes('❌') ? '#ff6b6b' : '#4ade80' }}>
          {statusMsg}
        </div>
      )}

      {/* TAB 1: ORDERS & ESCROW */}
      {activeTab === 'ORDERS' && (
        <>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' }}>
            {[
              { id: 'ALL', label: `All (${orders.length})` },
              { id: 'DISPUTED', label: `Disputes (${disputedCount})` },
              { id: 'PAID', label: 'Active Fulfillment' },
              { id: 'FAILED_PAYOUT', label: `Failed Payouts (${failedPayoutCount})` },
              { id: 'COMPLETED', label: 'Closed' }
            ].map(f => (
              <button
                key={f.id}
                onClick={() => setOrderFilter(f.id)}
                style={{
                  padding: '6px 12px',
                  background: orderFilter === f.id ? '#1a2e2a' : '#0b0b0b',
                  color: orderFilter === f.id ? '#00ffcc' : '#888',
                  border: `1px solid ${orderFilter === f.id ? '#00ffcc' : '#222'}`,
                  borderRadius: '16px',
                  fontSize: '11px',
                  cursor: 'pointer',
                  fontFamily: 'monospace'
                }}
              >
                {f.label}
              </button>
            ))}
          </div>

          {filteredOrders.length === 0 ? (
            <p style={{ color: '#666', textAlign: 'center', padding: '30px' }}>No orders match this filter.</p>
          ) : (
            filteredOrders.map(o => {
              const edit = trackingEdits[o.memo] || { carrier: o.carrier || 'USPS', trackingNumber: o.trackingNumber || '' };
              const borderColor = o.status === 'DISPUTED' || o.payoutFailed ? '#ff4444' : o.status === 'PAID' ? '#4ade80' : '#222';

              return (
                <div key={o._id} style={{ background: '#0b0b0b', border: `1px solid ${borderColor}`, borderRadius: '12px', padding: '16px', marginBottom: '14px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                    <strong style={{ color: '#fff', fontSize: '14px' }}>
                      {o.game} — {o.cardName} ({o.condition} / {o.grade})
                    </strong>
                    <span style={{
                      padding: '3px 10px',
                      borderRadius: '12px',
                      fontSize: '11px',
                      fontWeight: 'bold',
                      background: o.status === 'DISPUTED' ? '#7f1d1d' : o.status === 'PAID' ? '#14532d' : o.status === 'SHIPPED' ? '#1e3a8a' : '#222',
                      color: '#fff'
                    }}>
                      {o.status}
                    </span>
                  </div>

                  {o.status === 'DISPUTED' && (
                    <div style={{ background: 'rgba(255,68,68,0.12)', border: '1px solid #ff4444', borderRadius: '8px', padding: '10px', marginBottom: '10px', fontSize: '11px', color: '#fca5a5' }}>
                      🛡️ <strong>DISPUTE REASON:</strong> {o.disputeReason || 'No reason provided'}
                    </div>
                  )}

                  {o.payoutFailed && (
                    <div style={{ background: 'rgba(250,204,21,0.1)', border: '1px solid #facc15', borderRadius: '8px', padding: '10px', marginBottom: '10px', fontSize: '11px', color: '#facc15' }}>
                      ⚠️ <strong>PAYOUT FAILED:</strong> {o.payoutError || 'Check seller SeagullCash trustline'}
                    </div>
                  )}

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px', fontSize: '11px', color: '#ccc', marginBottom: '12px' }}>
                    <div>
                      <strong style={{ color: '#00ffcc' }}>BUYER SHIPPING:</strong><br />
                      {o.buyerName}<br />
                      <span style={{ whiteSpace: 'pre-wrap' }}>{o.shippingAddress}</span>
                    </div>
                    <div>
                      <strong style={{ color: '#facc15' }}>PAYMENT INFO:</strong><br />
                      Memo: <code>{o.memo}</code><br />
                      Amount: {Number(o.paidAmountSgh || o.expectedAmountSgh).toLocaleString()} SGH<br />
                      Inbound TX: {o.inboundTxHash ? (
                        <a href={`https://xrpscan.com/tx/${o.inboundTxHash}`} target="_blank" rel="noreferrer" style={{ color: '#00d4ff' }}>
                          {o.inboundTxHash.slice(0, 12)}...
                        </a>
                      ) : 'Pending'}
                    </div>
                    <div>
                      <strong style={{ color: '#00d4ff' }}>SELLER &amp; PAYOUT:</strong><br />
                      Contact: {o.sellerContact}<br />
                      Wallet: <code>{o.sellerPayoutAddress}</code><br />
                      Payout Sent: {o.payoutSent ? '✅ YES' : '❌ NO'}
                      {o.sellerRating && (
                        <div style={{ color: '#facc15', marginTop: '4px' }}>
                          ⭐ Buyer Rated: {o.sellerRating}/5 {o.sellerReview ? `— "${o.sellerReview}"` : ''}
                        </div>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', borderTop: '1px solid #1a1a1a', paddingTop: '10px' }}>
                    <input
                      placeholder="Carrier"
                      value={edit.carrier}
                      onChange={e => setTrackingEdits(prev => ({ ...prev, [o.memo]: { ...edit, carrier: e.target.value } }))}
                      style={{ padding: '8px', background: '#000', color: '#fff', border: '1px solid #333', borderRadius: '6px', width: '90px', fontSize: '11px', fontFamily: 'monospace' }}
                    />
                    <input
                      placeholder="Tracking Number..."
                      value={edit.trackingNumber}
                      onChange={e => setTrackingEdits(prev => ({ ...prev, [o.memo]: { ...edit, trackingNumber: e.target.value } }))}
                      style={{ padding: '8px', background: '#000', color: '#fff', border: '1px solid #333', borderRadius: '6px', flex: 1, minWidth: '150px', fontSize: '11px', fontFamily: 'monospace' }}
                    />
                    <button
                      onClick={() => updateOrder(o.memo, { carrier: edit.carrier, trackingNumber: edit.trackingNumber, status: 'SHIPPED' }, 'Marked SHIPPED.')}
                      style={actionBtn('#00d4ff', '#000')}
                    >
                      MARK SHIPPED
                    </button>
                    <button
                      onClick={() => updateOrder(o.memo, { status: 'DELIVERED' }, 'Marked DELIVERED (48h timer started).')}
                      style={actionBtn('#facc15', '#000')}
                    >
                      MARK DELIVERED
                    </button>
                    {!o.payoutSent && (
                      <button
                        onClick={() => updateOrder(o.memo, { status: 'COMPLETED' }, 'Queued for XRPL payout.')}
                        style={actionBtn('#4ade80', '#000')}
                      >
                        RELEASE PAYOUT
                      </button>
                    )}
                    {o.payoutFailed && (
                      <button
                        onClick={() => updateOrder(o.memo, { retryPayout: true }, 'Payout retry queued.')}
                        style={actionBtn('#a855f7', '#fff')}
                      >
                        RETRY PAYOUT
                      </button>
                    )}
                    {!o.payoutSent && o.status !== 'REFUNDED' && (
                      <button
                        onClick={() => updateOrder(o.memo, { status: 'REFUNDED' }, 'Marked REFUNDED (escrow frozen).')}
                        style={actionBtn('#ff4444', '#fff')}
                      >
                        REFUND BUYER
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </>
      )}

      {/* TAB 2: FLAGGED LISTINGS */}
      {activeTab === 'FLAGS' && (
        flaggedListings.length === 0 ? (
          <div style={{ textAlign: 'center', color: '#4ade80', padding: '40px', background: '#0b0b0b', borderRadius: '12px', border: '1px solid #1a1a1a' }}>
            ✅ No flagged listings right now.
          </div>
        ) : (
          flaggedListings.map(l => (
            <div key={l._id} style={{ background: '#0b0b0b', border: `1px solid ${l.status === 'FLAGGED' ? '#ff4444' : '#facc15'}`, borderRadius: '12px', padding: '16px', marginBottom: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                <strong style={{ fontSize: '14px' }}>
                  🚩 {l.cardName} ({l.game}{l.rarity ? ` • ${l.rarity}` : ''})
                </strong>
                <span style={{ fontSize: '11px', padding: '3px 10px', borderRadius: '12px', background: l.status === 'FLAGGED' ? '#7f1d1d' : '#422006', color: '#fff', fontWeight: 'bold' }}>
                  {l.status} • {l.reportCount || l.reports?.length || 0} REPORT(S)
                </span>
              </div>

              <div style={{ fontSize: '11px', color: '#ccc', marginBottom: '10px', lineHeight: '1.6' }}>
                <div><strong>Listing ID:</strong> <code>{l._id}</code></div>
                <div><strong>Price:</strong> {Number(l.priceSgh || 0).toLocaleString()} SGH (+ {Number(l.shippingCostSgh || 0).toLocaleString()} shipping)</div>
                <div><strong>Seller Wallet:</strong> <code>{l.sellerPayoutAddress}</code></div>
              </div>

              {l.reports?.length > 0 && (
                <div style={{ background: '#050505', border: '1px solid #222', borderRadius: '8px', padding: '10px', marginBottom: '12px', fontSize: '11px' }}>
                  <strong style={{ color: '#ff6b6b' }}>USER REPORTS:</strong>
                  {l.reports.map((r, i) => (
                    <div key={i} style={{ marginTop: '6px', paddingTop: '6px', borderTop: i > 0 ? '1px solid #1a1a1a' : 'none', color: '#ddd' }}>
                      <span style={{ color: '#facc15', fontWeight: 'bold' }}>{r.reason}</span>
                      {r.details && <span> — "{r.details}"</span>}
                    </div>
                  ))}
                </div>
              )}

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button onClick={() => clearListingFlags(l._id, l.cardName)} style={actionBtn('#4ade80', '#000')}>
                  ✅ CLEAR FLAGS &amp; RESTORE
                </button>
                <button onClick={() => deleteListing(l._id, l.cardName)} style={actionBtn('#ff4444', '#fff')}>
                  🗑️ DELETE LISTING
                </button>
              </div>
            </div>
          ))
        )
      )}

      {/* TAB 3: SELLER WATCHLIST */}
      {activeTab === 'WATCHLIST' && (
        watchlist.length === 0 ? (
          <div style={{ textAlign: 'center', color: '#4ade80', padding: '40px', background: '#0b0b0b', borderRadius: '12px', border: '1px solid #1a1a1a' }}>
            ✅ No sellers on the watchlist (no open disputes, refunds, flags, or low ratings).
          </div>
        ) : (
          watchlist.map(s => (
            <div key={s.wallet} style={{ background: '#0b0b0b', border: `1px solid ${s.disputes > 0 || s.refunds > 0 ? '#ff4444' : '#facc15'}`, borderRadius: '12px', padding: '16px', marginBottom: '12px', fontSize: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                <strong style={{ color: '#fff' }}>Wallet: <code>{s.wallet}</code></strong>
                <span style={{ color: '#ff6b6b', fontWeight: 'bold' }}>RISK SCORE: {s.riskScore}</span>
              </div>
              <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', fontSize: '11px', color: '#ccc' }}>
                <span>✅ Completed: {s.completed}</span>
                <span style={{ color: s.disputes > 0 ? '#ff6b6b' : '#888' }}>🛡️ Open Disputes: {s.disputes}</span>
                <span style={{ color: s.refunds > 0 ? '#facc15' : '#888' }}>↩️ Refunds: {s.refunds}</span>
                <span style={{ color: s.totalReports > 0 ? '#ff6b6b' : '#888' }}>🚩 Listing Reports: {s.totalReports} ({s.flaggedCount} listing{s.flaggedCount === 1 ? '' : 's'})</span>
                <span style={{ color: s.avgStars !== null && s.avgStars < 4 ? '#facc15' : '#888' }}>
                  ⭐ Avg Stars: {s.avgStars !== null ? `${s.avgStars}/5 (${s.starCount})` : 'No ratings'}
                </span>
              </div>
              {s.lowReviews.length > 0 && (
                <div style={{ marginTop: '8px', padding: '8px', background: '#050505', borderRadius: '6px', fontSize: '11px', color: '#fca5a5' }}>
                  <strong>Low Star Reviews:</strong>
                  {s.lowReviews.map((r, i) => (
                    <div key={i}>• Order #{r.memo}: {r.stars}★ {r.note ? `— "${r.note}"` : ''}</div>
                  ))}
                </div>
              )}
            </div>
          ))
        )
      )}
    </div>
  );
}

const tabBtn = (active, color) => ({
  padding: '10px 16px',
  background: active ? color : '#111',
  color: active ? '#000' : '#aaa',
  border: `1px solid ${active ? color : '#333'}`,
  borderRadius: '8px',
  fontWeight: 'bold',
  fontSize: '11px',
  cursor: 'pointer',
  fontFamily: 'monospace'
});

const actionBtn = (bg, color) => ({
  padding: '8px 12px',
  background: bg,
  color,
  fontWeight: 'bold',
  border: 'none',
  borderRadius: '6px',
  cursor: 'pointer',
  fontSize: '11px',
  fontFamily: 'monospace'
});
