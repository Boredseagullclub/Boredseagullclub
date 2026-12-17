import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import { isBiometricsAvailable, getTcgBiometricKey, hasLocalTcgPasskey } from '../utils/tcgBiometrics';

const GAMES = ['ALL', 'Yu-Gi-Oh!', 'Pokemon', 'One Piece', 'Magic', 'Topps / Sports'];
const PAGE_SIZE = 12;

const SPORT_CATEGORIES = [
  'Baseball (MLB)',
  'Basketball (NBA)',
  'Football (NFL)',
  'Soccer (FIFA / UEFA)',
  'Hockey (NHL)',
  'Combat Sports (UFC / Boxing / WWE)',
  'Motorsports (F1 / NASCAR)',
  'Golf & Tennis'
];

const SPORT_CARD_TYPES = [
  'Base',
  'Parallel',
  'Insert',
  'Autograph (Auto)',
  'Memorabilia / Relic',
  'Vintage'
];

const SPORT_BRANDS = ['Topps', 'Panini', 'Upper Deck', 'Bowman', 'Other'];

const RARITIES_BY_GAME = {
  'Yu-Gi-Oh!': [
    'Common',
    'Rare',
    'Super Rare',
    'Ultra Rare',
    'Ultra Rare (TCG Extended Art)',
    'Ultra Rare (OCG Extended Art)',
    'Secret Rare',
    'Secret Rare (OCG Extended Art)',
    'Ultimate Rare',
    'Gold Rare',
    'Gold Secret Rare',
    'Premium Gold Rare',
    'Gold-Letter Rare',
    'Ghost/Gold Rare',
    'Ghost Rare',
    'Starlight Rare',
    'Starlight Rare (TCG Extended Art)',
    'Platinum Secret Rare',
    'Prismatic Rare',
    'Prismatic Rare (OCG Extended Art)',
    'Prismatic Secret Rare (OCG Extended Art)',
    'Quarter Century Secret Rare',
    'Grand Master Rare (001–100 Extended Art)'
  ],
  Pokemon: [
    'Common',
    'Uncommon',
    'Rare',
    'Double Rare',
    'Ultra Rare',
    'Illustration Rare',
    'Special Illustration Rare',
    'Hyper Rare'
  ],
  Magic: [
    'Common',
    'Uncommon',
    'Rare',
    'Mythic Rare',
    'Special / Serialized'
  ],
  'One Piece': [
    'Common',
    'Uncommon',
    'Rare',
    'Super Rare',
    'Secret Rare',
    'Leader',
    'Promo',
    'DON!!'
  ],
  'Topps / Sports': [
    'Common / Standard (Base)',
    'Rookie Card (RC)',
    'Parallel (Silver / Refractor / Holo / Mojo)',
    'Insert (Downtown / Kaboom / Stained Glass)',
    'Short Print (SP / Photo Variation)',
    'Super Short Print (SSP / Case Hit)',
    'Mid-Numbered (/100 to /999)',
    'Low-Numbered (/10 to /99)',
    'Ultra-Low Numbered (/2 to /9)',
    'One-of-One (1/1 / Superfractor / Logoman)',
    'Autograph (Auto / RPA)',
    'Memorabilia / Relic (Patch / Jersey)',
    'Vintage (Pre-1980s)'
  ]
};

const ALL_RARITIES = Array.from(new Set(Object.values(RARITIES_BY_GAME).flat()));

const getRarityBadgeStyle = (rarity) => {
  const r = String(rarity || '').toLowerCase();
  if (
    r.includes('starlight') ||
    r.includes('quarter century') ||
    r.includes('grandmaster') ||
    r.includes('grand master') ||
    r.includes('serialized') ||
    r.includes('hyper') ||
    r.includes('ghost')
  ) {
    return { color: '#facc15', background: 'rgba(250,204,21,0.14)', border: '1px solid rgba(250,204,21,0.45)' };
  }
  if (
    r.includes('secret') ||
    r.includes('ultimate') ||
    r.includes('prismatic') ||
    r.includes('special illustration') ||
    r.includes('mythic') ||
    r.includes('leader') ||
    r.includes('don!!')
  ) {
    return { color: '#e879f9', background: 'rgba(232,121,249,0.14)', border: '1px solid rgba(232,121,249,0.4)' };
  }
  if (r.includes('double') || r.includes('ultra') || r.includes('super') || r.includes('illustration') || r.includes('promo')) {
    return { color: '#00ffcc', background: 'rgba(0,255,204,0.12)', border: '1px solid rgba(0,255,204,0.35)' };
  }
  return { color: '#cbd5e1', background: '#161616', border: '1px solid #2a2a2a' };
};

const getPageNumbers = (current, total) => {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = [1];
  if (current > 3) pages.push('...');
  const start = current >= total - 2 ? Math.max(2, total - 3) : Math.max(2, current - 1);
  const end = current <= 3 ? Math.min(total - 1, 4) : Math.min(total - 1, current + 1);
  for (let i = start; i <= end; i++) pages.push(i);
  if (current < total - 2) pages.push('...');
  pages.push(total);
  return pages;
};

const ORDER_STEPS = [
  { key: 'WAITING_FOR_PAYMENT', label: 'Ticket' },
  { key: 'PAID', label: 'Paid Escrow' },
  { key: 'SHIPPED', label: 'Shipped' },
  { key: 'DELIVERED', label: 'Delivered' },
  { key: 'COMPLETED', label: 'Released' }
];

  export default function TcgMarketplace({ loggedInXrplAddress = '', hasVaultBiometrics = false }) {
  const [section, setSection] = useState('BUY'); // 'BUY' | 'SELL' | 'TRACK' | 'SELLER_CHECK'
  const [selectedGame, setSelectedGame] = useState('ALL');
  const [sharedCard, setSharedCard] = useState(null);
  const [sharedCardLoading, setSharedCardLoading] = useState(() => /^\/tcg\/card\/[a-fA-F0-9]{24}/.test(window.location.pathname));
  const [sharedCardError, setSharedCardError] = useState('');
  const [sharedPhotoIdx, setSharedPhotoIdx] = useState(0);
  const [copiedShareId, setCopiedShareId] = useState(null);

  const handleShareCard = (cardId, e) => {
    if (e) e.stopPropagation();
    const url = `${window.location.origin}/tcg/card/${cardId}?v=${Date.now().toString(36)}`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).catch(() => {});
    }
    setCopiedShareId(cardId);
    setTimeout(() => setCopiedShareId(prev => (prev === cardId ? null : prev)), 2000);
  };

  useEffect(() => {
    const m = window.location.pathname.match(/\/tcg\/card\/([a-fA-F0-9]{24})/);
    if (!m) return;
    setSharedCardLoading(true);
    setSharedCardError('');
    setSharedPhotoIdx(0);
    fetch(`/api/tcg/listings/${m[1]}`)
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok || !data.listing) throw new Error(data.error || 'Card listing not found');
        setSharedCard(data.listing);
      })
      .catch((err) => setSharedCardError(err.message || 'Failed to load card listing'))
      .finally(() => setSharedCardLoading(false));
  }, []);
  const [selectedRarity, setSelectedRarity] = useState('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sortBy, setSortBy] = useState('newest');
  const [gradedOnly, setGradedOnly] = useState(false);
  const [auctionsOnly, setAuctionsOnly] = useState(false);
  const [selectedSport, setSelectedSport] = useState('ALL');
  const [selectedCardType, setSelectedCardType] = useState('ALL');
  const [selectedBrand, setSelectedBrand] = useState('ALL');
  const [hotAuctions, setHotAuctions] = useState([]);
  const [previewAuction, setPreviewAuction] = useState(null);
  const [auctionLeaderboard, setAuctionLeaderboard] = useState([]);
  const [likingCard, setLikingCard] = useState(null);
  const [likePassword, setLikePassword] = useState('');
  const [likeMsg, setLikeMsg] = useState('');
  const [soldOnly, setSoldOnly] = useState(false);
  const [buyerBioUnlocked, setBuyerBioUnlocked] = useState(false);
  const [selectedCards, setSelectedCards] = useState([]);
  const [showCartCheckout, setShowCartCheckout] = useState(false);
  const [bulkMsg, setBulkMsg] = useState('');
  const [trackedOrders, setTrackedOrders] = useState([]);
  const [selectedConfirmIds, setSelectedConfirmIds] = useState([]);
  const [disputeTargetId, setDisputeTargetId] = useState('');
  const [sghUsdPrice, setSghUsdPrice] = useState(null);
  const [shipCountry, setShipCountry] = useState('US');
  const [customsAck, setCustomsAck] = useState(false);

  const INTL_COUNTRIES = [
    { code: 'US', name: 'United States', usdRate: 0 },
    { code: 'CA', name: 'Canada (+$14.99 Flat Intl)', usdRate: 14.99 },
    { code: 'GB', name: 'United Kingdom (+$16.99 Flat Intl)', usdRate: 16.99 },
    { code: 'AU', name: 'Australia (+$16.99 Flat Intl)', usdRate: 16.99 },
    { code: 'JP', name: 'Japan (+$16.99 Flat Intl)', usdRate: 16.99 },
    { code: 'DE', name: 'Germany (+$16.99 Flat Intl)', usdRate: 16.99 },
    { code: 'FR', name: 'France (+$16.99 Flat Intl)', usdRate: 16.99 },
    { code: 'KR', name: 'South Korea (+$16.99 Flat Intl)', usdRate: 16.99 },
    { code: 'NL', name: 'Netherlands (+$16.99 Flat Intl)', usdRate: 16.99 },
    { code: 'SE', name: 'Sweden (+$16.99 Flat Intl)', usdRate: 16.99 },
    { code: 'NZ', name: 'New Zealand (+$16.99 Flat Intl)', usdRate: 16.99 },
    { code: 'SG', name: 'Singapore (+$16.99 Flat Intl)', usdRate: 16.99 },
    { code: 'CH', name: 'Switzerland (+$16.99 Flat Intl)', usdRate: 16.99 },
    { code: 'IE', name: 'Ireland (+$16.99 Flat Intl)', usdRate: 16.99 },
    { code: 'IT', name: 'Italy (+$16.99 Flat Intl)', usdRate: 16.99 },
    { code: 'ES', name: 'Spain (+$16.99 Flat Intl)', usdRate: 16.99 }
  ];

  const getTrackingUrl = (trackingNum, isIntl = false) => {
    const clean = String(trackingNum || '').trim();
    const isUpuS10 = /^[A-Z]{2}\d{9}[A-Z]{2}$/i.test(clean);
    if (isIntl || isUpuS10) {
      return `https://t.17track.net/en#nums=${encodeURIComponent(clean)}`;
    }
    return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(clean)}`;
  };

  const getEstimatedDelivery = (order) => {
    if (!order) return null;
    if (order.status === 'PAID') {
      return { label: 'Est. Ship Window', value: 'Within 2–3 business days', color: '#facc15' };
    }
    if (order.status === 'SHIPPED') {
      const base = new Date(order.shippedAt || order.updatedAt || order.createdAt || Date.now());
      const addBizDays = (start, days) => {
        const d = new Date(start);
        let added = 0;
        while (added < days) {
          d.setDate(d.getDate() + 1);
          const dow = d.getDay();
          if (dow !== 0 && dow !== 6) added++;
        }
        return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      };
      const [minDays, maxDays] = order.isInternational ? [7, 14] : [3, 5];
      return {
        label: order.isInternational ? 'Est. Intl Delivery' : 'Est. Delivery',
        value: `${addBizDays(base, minDays)} – ${addBizDays(base, maxDays)}`,
        color: '#00d4ff'
      };
    }
    return null;
  };

  // RLUSD -> SGH ATM State
  const [atmRlusd, setAtmRlusd] = useState('25');
  const [atmDirection, setAtmDirection] = useState('RLUSD_TO_SGH'); // 'RLUSD_TO_SGH' | 'SGH_TO_RLUSD'
  const [atmReserves, setAtmReserves] = useState(null);
  const [atmDestAddr, setAtmDestAddr] = useState('');
  const [atmTicket, setAtmTicket] = useState(null);
  const [atmOrderStatus, setAtmOrderStatus] = useState(null);
  const [atmErr, setAtmErr] = useState('');
  const [atmLoading, setAtmLoading] = useState(false);

//offers
const [offeringCard, setOfferingCard] = useState(null);
  const [biddingCard, setBiddingCard] = useState(null);
  const [bidAmountSgh, setBidAmountSgh] = useState('');
  const [bidBuyerName, setBidBuyerName] = useState('');
  const [bidShipping, setBidShipping] = useState({ street: '', unit: '', city: '', state: '', zip: '', country: 'US' });
  const [bidMsg, setBidMsg] = useState('');
  const [activeBidTicket, setActiveBidTicket] = useState(null);
  const [bidHistory, setBidHistory] = useState([]);
  const [auctionTick, setAuctionTick] = useState(Date.now());
  const [cardSlideIdx, setCardSlideIdx] = useState({});
  const [editImageUrls, setEditImageUrls] = useState([]);
  const [editListingType, setEditListingType] = useState('FIXED');
  const [editStartingBid, setEditStartingBid] = useState('');
  const [editMinIncrement, setEditMinIncrement] = useState('');
  const [editBuyItNow, setEditBuyItNow] = useState('');
  const [editAuctionDuration, setEditAuctionDuration] = useState('7D');
  const [editAuctionEndsAt, setEditAuctionEndsAt] = useState('');


  const handleEditImageFile = (e) => {
    const files = Array.from(e.target.files || []).slice(0, 3);
    if (!files.length) return;
    for (const file of files) {
      const reader = new FileReader();
      reader.onload = (event) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const MAX_WIDTH = 700;
          const scale = Math.min(1, MAX_WIDTH / img.width);
          canvas.width = img.width * scale;
          canvas.height = img.height * scale;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const compressedBase64 = canvas.toDataURL('image/jpeg', 0.75);
          setEditImageUrls(prev => [...prev, compressedBase64].slice(0, 3));
        };
        img.src = event.target.result;
      };
      reader.readAsDataURL(file);
    }
    e.target.value = '';
  };
  const [swipeStartX, setSwipeStartX] = useState(null);
  const getCardPhotos = (c) => {
    const arr = Array.isArray(c?.imageUrls) && c.imageUrls.length > 0 ? c.imageUrls : (c?.imageUrl ? [c.imageUrl] : []);
    return arr.filter(Boolean).slice(0, 3);
  };
  const stepCardPhoto = (cardId, total, delta) => {
    if (total <= 1) return;
    setCardSlideIdx(prev => ({
      ...prev,
      [cardId]: (((prev[cardId] || 0) + delta) % total + total) % total
    }));
  };

  useEffect(() => {
    const t = setInterval(() => setAuctionTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!activeBidTicket || activeBidTicket.status !== 'WAITING_FOR_DEPOSIT') return;
    const poll = setInterval(async () => {
      try {
        const res = await axios.get(`/api/tcg/auctions/bid/${activeBidTicket.memo}`);
        if (res.data?.bid && res.data.bid.status !== 'WAITING_FOR_DEPOSIT') {
          setActiveBidTicket(prev => ({ ...prev, ...res.data.bid }));
        }
      } catch {}
    }, 5000);
    return () => clearInterval(poll);
  }, [activeBidTicket]);

  const formatAuctionCountdown = (endsAt) => {
    if (!endsAt) return '';
    const diff = new Date(endsAt).getTime() - auctionTick;
    if (diff <= 0) return 'ENDED';
    const d = Math.floor(diff / 86400000);
    const h = Math.floor((diff % 86400000) / 3600000);
    const m = Math.floor((diff % 3600000) / 60000);
    const s = Math.floor((diff % 60000) / 1000);
    return d > 0 ? `${d}d ${h}h ${m}m` : `${h}h ${m}m ${s}s`;
  };

  const openBidModal = async (card) => {
    const cur = Number(card.currentBidSgh || 0);
    const start = Number(card.startingBidSgh || card.priceSgh || 0);
    const inc = Number(card.minBidIncrementSgh || 1);
    const minBid = cur > 0 ? Number((cur + inc).toFixed(6)) : start;
    setBiddingCard(card);
    setBidAmountSgh(String(minBid));
    setBidMsg('');
    setActiveBidTicket(null);
    setBidHistory([]);
    try {
      const res = await axios.get(`/api/tcg/auctions/${card._id}/bids`);
      if (res.data?.success) setBidHistory(res.data.bids || []);
    } catch {}
  };

  const loadAuctionWidgets = async () => {
    try {
      const [hotRes, lbRes] = await Promise.all([
        axios.get('/api/tcg/auctions/hot'),
        axios.get('/api/tcg/auctions/leaderboard')
      ]);
      if (hotRes.data?.success) setHotAuctions(hotRes.data.auctions || []);
      if (lbRes.data?.success) setAuctionLeaderboard(lbRes.data.leaderboard || []);
    } catch {}
  };

  useEffect(() => {
    if (section === 'BUY') loadAuctionWidgets();
  }, [section]);

  useEffect(() => {
    loadListings();
  }, [auctionsOnly, selectedSport, selectedCardType, selectedBrand]);

  const handleLikeSubmit = async (e, { useBio = false } = {}) => {
    if (e) e.preventDefault();
    if (!likingCard) return;
    setLikeMsg('');
    try {
      let bioKey;
      if (useBio) {
        bioKey = await getTcgBiometricKey('buyer', 'tcg_likes', { allowRegister: true });
      }
      const res = await axios.post(`/api/tcg/listings/${likingCard._id}/like`, {
        bioKey: bioKey || undefined,
        likePassword: likePassword || undefined
      });
      if (res.data?.success) {
        setListings(prev => prev.map(c => c._id === likingCard._id ? { ...c, likesCount: res.data.likesCount } : c));
        setLikingCard(null);
        setLikePassword('');
        loadAuctionWidgets();
      }
    } catch (err) {
      setLikeMsg(`❌ ${err.response?.data?.error || err.message || 'Verification failed.'}`);
    }
  };

  const handleBidSubmit = async (e) => {
    e.preventDefault();
    if (!biddingCard) return;
    setBidMsg('');
    try {
      const res = await axios.post('/api/tcg/auctions/bid', {
        listingId: biddingCard._id,
        bidCardSgh: bidAmountSgh,
        buyerName: bidBuyerName,
        shippingParts: bidShipping
      });
      if (res.data?.success) {
        setActiveBidTicket(res.data.ticket);
      }
    } catch (err) {
      setBidMsg(`❌ ${err.response?.data?.error || err.message || 'Bid failed.'}`);
    }
  };
  const [offerAmountSgh, setOfferAmountSgh] = useState('');
  const [activeOfferTicket, setActiveOfferTicket] = useState(null);
  const [offerTicketStatus, setOfferTicketStatus] = useState('');
  const [buyerOffers, setBuyerOffers] = useState([]);
  const [escrowCreditSgh, setEscrowCreditSgh] = useState(0);
  const [escrowCreditRlusd, setEscrowCreditRlusd] = useState(0);
  const [offerActionMsg, setOfferActionMsg] = useState('');
  const [sellerOfferMsg, setSellerOfferMsg] = useState('');


  // Server-side Pagination State
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalItems, setTotalItems] = useState(0);
  const [jumpPage, setJumpPage] = useState('');

  const [listings, setListings] = useState([]);
  const [loading, setLoading] = useState(false);
  const [payCurrency, setPayCurrency] = useState('SGH'); // 'SGH' | 'RLUSD'
  const RLUSD_MARKUP_PCT = 5;
 
  
  // Auth
  const [bioSupported, setBioSupported] = useState(false);
  const [useBioForSell, setUseBioForSell] = useState(true);
  const [linkBioAtCheckout, setLinkBioAtCheckout] = useState(true);
  const [sellerBioKey, setSellerBioKey] = useState('');
  const [bioBindMsg, setBioBindMsg] = useState('');
  const [sellerLinkMsg, setSellerLinkMsg] = useState('');
  

  // Card Image Zoom Modal
  const [zoomCard, setZoomCard] = useState(null);

  // Copy feedback for Payment Ticket
  const [copiedField, setCopiedField] = useState('');

  // Buy Modal & Ticket State
  const [buyingCard, setBuyingCard] = useState(null);
  const [buyerName, setBuyerName] = useState('');
  const [shipStreet, setShipStreet] = useState('');
const [shipUnit, setShipUnit] = useState('');
const [shipCity, setShipCity] = useState('');
const [shipState, setShipState] = useState('CA');
const [shipZip, setShipZip] = useState('');
  const [activeTicket, setActiveTicket] = useState(null);
  const [ticketStatus, setTicketStatus] = useState('');

  // Seller Edit/Cancel Modal State
  const [managingCard, setManagingCard] = useState(null);
  useEffect(() => {
    if (!managingCard) return;
    const photos = Array.isArray(managingCard.imageUrls) && managingCard.imageUrls.length > 0
      ? managingCard.imageUrls
      : (managingCard.imageUrl ? [managingCard.imageUrl] : []);
    setEditImageUrls(photos.filter(Boolean).slice(0, 3));
    setEditListingType(managingCard.listingType === 'AUCTION' ? 'AUCTION' : 'FIXED');
    setEditStartingBid(String(managingCard.startingBidSgh || managingCard.priceSgh || ''));
    setEditMinIncrement(String(managingCard.minBidIncrementSgh || ''));
    setEditBuyItNow(String(managingCard.buyItNowSgh || ''));
    setEditAuctionDuration('7D');
    setEditAuctionEndsAt('');
  }, [managingCard]);
  const [managePassword, setManagePassword] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editShipping, setEditShipping] = useState('');
  const [editRarity, setEditRarity] = useState('');
  const [editCondition, setEditCondition] = useState('');
  const [editConditionNotes, setEditConditionNotes] = useState('');
  const [editGrade, setEditGrade] = useState('');
  const [editPricingMode, setEditPricingMode] = useState('FIXED_SGH');
  const [editPriceUsd, setEditPriceUsd] = useState('');
  const [editShippingUsd, setEditShippingUsd] = useState('0');
  const [manageMsg, setManageMsg] = useState('');

  // Buyer Order Tracker & Escrow Confirmation/Dispute State
  const [trackMemo, setTrackMemo] = useState('');
  const [trackedOrder, setTrackedOrder] = useState(null);
  const [trackError, setTrackError] = useState('');
  const [buyerActionCode, setBuyerActionCode] = useState('');
  const [showDisputeBox, setShowDisputeBox] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');
  const [buyerActionMsg, setBuyerActionMsg] = useState('');

    // Buyer Star Rating on Delivery Confirmation
  const [buyerStars, setBuyerStars] = useState(5);
  const [buyerReviewNote, setBuyerReviewNote] = useState('');

  // Flag / Report Listing Modal State
  const [reportingCard, setReportingCard] = useState(null);
  const [reportReason, setReportReason] = useState('Counterfeit / Fake');
  const [reportDetails, setReportDetails] = useState('');
  const [reportStatusMsg, setReportStatusMsg] = useState('');


  // Seller Check / Paid Orders Portal State
  const [sellerAddr, setSellerAddr] = useState('');
  const [sellerPass, setSellerPass] = useState('');
  const [sellerResult, setSellerResult] = useState(null);
  const [sellerErr, setSellerErr] = useState('');
  const [trackingInputs, setTrackingInputs] = useState({});
  const [trackingMsg, setTrackingMsg] = useState('');

  // Sell Form State
  const [visitorCountry, setVisitorCountry] = useState('US');
  useEffect(() => {
    fetch('/api/tcg/geo')
      .then(r => r.json())
      .then(d => { if (d?.country) setVisitorCountry(d.country); })
      .catch(() => {});
  }, []);
  const getPreviewShipSgh = (item) => {
    const dom = Number(item?.shippingCostSgh || item?.shippingSgh || 0);
    const origin = String(item?.sellerCountry || "US").toUpperCase();
    if (!item?.allowInternational || visitorCountry === origin) return dom;
    const p = Number(sghUsdPrice || 0);
    if ((visitorCountry === "CA" && origin === "US") || (visitorCountry === "US" && origin === "CA")) {
      if (Number(item?.shippingCaSgh || 0) > 0) return Number(item.shippingCaSgh);
      return p > 0 ? Math.ceil(14.99 / p) : dom;
    }
    if (Number(item?.shippingIntlSgh || 0) > 0) return Number(item.shippingIntlSgh);
    return p > 0 ? Math.ceil(16.99 / p) : dom;
  };
  const [showSellUsd, setShowSellUsd] = useState(false);
  const [sellForm, setSellForm] = useState({
    game: 'Yu-Gi-Oh!',
    rarity: '',
    cardName: '',
    imageUrl: '',
    imageUrls: [],
    description: '',
    condition: '',
    conditionNotes: '',
    grade: 'Ungraded',
    pricingMode: 'FIXED_SGH',
    priceUsd: '',
    shippingCostUsd: '0',
    shippingCostSgh: '0',
    allowInternational: false,
    sellerCountry: "US",
    priceSgh: '',
    sellerPayoutAddress: '',
    sellerContact: '',
    listingPassword: '',
    expirationOption: '1M',
    sportCategory: 'Baseball (MLB)',
    cardType: 'Base',
    brand: 'Topps'
  });
  const [sellMsg, setSellMsg] = useState('');

  const availableFilterRarities = selectedGame === 'ALL'
    ? ALL_RARITIES
    : (RARITIES_BY_GAME[selectedGame] || []);

  const sellGameRarities = RARITIES_BY_GAME[sellForm.game] || [];

  // Debounce search input (350ms) and reset to page 1
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadListings = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        game: selectedGame,
        page: String(page),
        limit: String(PAGE_SIZE),
        sort: sortBy,
        gradedOnly: String(gradedOnly),
        auctionsOnly: String(auctionsOnly),
        ...(selectedGame === 'Topps / Sports' && selectedSport !== 'ALL' ? { sportCategory: selectedSport } : {}),
        ...(selectedGame === 'Topps / Sports' && selectedCardType !== 'ALL' ? { cardType: selectedCardType } : {}),
        ...(selectedGame === 'Topps / Sports' && selectedBrand !== 'ALL' ? { brand: selectedBrand } : {}),
        soldOnly: String(soldOnly)
      });
      if (selectedRarity && selectedRarity !== 'ALL') params.set('rarity', selectedRarity);
      if (debouncedSearch) params.set('search', debouncedSearch);

      const res = await axios.get(`/api/tcg/listings?${params.toString()}`);
      if (res.data?.success) {
        setListings(res.data.listings || []);
        const p = res.data.pagination;
        if (p) {
          setTotalPages(p.totalPages || 1);
          setTotalItems(p.totalItems || 0);
        } else {
          setTotalPages(1);
          setTotalItems((res.data.listings || []).length);
        }
      }
    } catch (err) {
      console.error('Failed to load TCG listings:', err.message);
    } finally {
      setLoading(false);
    }
  }, [selectedGame, selectedRarity, page, sortBy, gradedOnly, soldOnly, debouncedSearch]);

  // Poll offer ticket until FUNDED
  useEffect(() => {
    if (!activeOfferTicket?.memo || offerTicketStatus === 'FUNDED') return;
    const interval = setInterval(async () => {
      try {
        const res = await axios.get(`/api/tcg/offers/${activeOfferTicket.memo}`);
        if (res.data?.offer?.status === 'FUNDED') {
          setOfferTicketStatus('FUNDED');
          clearInterval(interval);
        }
      } catch {}
    }, 3000);
    return () => clearInterval(interval);
  }, [activeOfferTicket?.memo, offerTicketStatus]);


  useEffect(() => {
    isBiometricsAvailable().then(avail => {
      setBioSupported(avail);
      if (avail) setUseBioForSell(true);
    });
  }, []);

  useEffect(() => {
    let active = true;
    const fetchSghPrice = async () => {
      try {
        const res = await axios.get('/api/tcg/sgh-price');
        if (active && res.data?.success && Number(res.data.usdPerSgh) > 0) {
          setSghUsdPrice(Number(res.data.usdPerSgh));
        }
      } catch {}
    };
    fetchSghPrice();
    const timer = setInterval(fetchSghPrice, 60000);
    return () => { active = false; clearInterval(timer); };
  }, []);

  const formatUsd = (sghAmount) => {
    if (!sghUsdPrice) return '';
    const usd = Number(sghAmount || 0) * sghUsdPrice;
    if (!Number.isFinite(usd) || usd <= 0) return '';
    if (usd < 0.01) return ` ($${usd.toFixed(4)})`;
    return ` ($${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`;
  };

  useEffect(() => {
    if (hasVaultBiometrics) setUseBioForSell(true);
  }, [hasVaultBiometrics]);


// Auto-fill XRPL address for logged-in SeagullWallet users
useEffect(() => {
  if (loggedInXrplAddress) {
    setSellerAddr(prev => prev || loggedInXrplAddress);
    setAtmDestAddr(prev => prev || loggedInXrplAddress);
    setSellForm(prev => (prev.sellerPayoutAddress ? prev : { ...prev, sellerPayoutAddress: loggedInXrplAddress }));
  }
}, [loggedInXrplAddress]);

  useEffect(() => {
    if (section === 'BUY') loadListings();
  }, [section, loadListings]);

  // Poll order status while payment ticket is open
  useEffect(() => {
    if (!activeTicket?.memo || ticketStatus === 'PAID') return;
    const interval = setInterval(async () => {
      try {
        const res = await axios.get(`/api/tcg/order/${activeTicket.memo}`);
        if (res.data?.order?.status === 'PAID') {
          setTicketStatus('PAID');
          clearInterval(interval);
          loadListings();
        }
      } catch {}
    }, 3000);
    return () => clearInterval(interval);
  }, [activeTicket?.memo, ticketStatus, loadListings]);

    // Poll RLUSD ATM order status
  useEffect(() => {
    if (!atmTicket?.memo) return;
    if (atmOrderStatus?.status === 'COMPLETED' || atmOrderStatus?.status === 'FAILED') return;
    const interval = setInterval(async () => {
      try {
        const res = await axios.get(`/api/tcg/atm/order/${encodeURIComponent(atmTicket.memo)}`);
        if (res.data?.success && res.data.order) {
          setAtmOrderStatus(res.data.order);
        }
      } catch {}
    }, 3000);
    return () => clearInterval(interval);
  }, [atmTicket?.memo, atmOrderStatus?.status]);

  useEffect(() => {
    if (section !== 'ATM') return;
    let active = true;
    const loadReserves = async () => {
      try {
        const res = await axios.get('/api/tcg/atm/reserves');
        if (active && res.data?.success) setAtmReserves(res.data);
      } catch {}
    };
    loadReserves();
    const t = setInterval(loadReserves, 30000);
    return () => { active = false; clearInterval(t); };
  }, [section]);

  const handleAtmCreate = async (e) => {
    e.preventDefault();
    setAtmErr('');
    setAtmLoading(true);
    try {
      const res = await axios.post('/api/tcg/atm/create', {
        direction: atmDirection,
        amount: Number(atmRlusd),
        rlusdAmount: Number(atmRlusd),
        destinationAddress: atmDestAddr.trim()
      });
      if (res.data?.success) {
        setAtmTicket(res.data.ticket);
        setAtmOrderStatus({ status: 'WAITING_FOR_PAYMENT' });
      }
    } catch (err) {
      setAtmErr(err.response?.data?.error || 'Failed to create ATM swap ticket.');
    } finally {
      setAtmLoading(false);
    }
  };

  const goToPage = (targetPage) => {
    const clamped = Math.max(1, Math.min(totalPages, targetPage));
    setPage(clamped);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleJumpSubmit = (e) => {
    e.preventDefault();
    const num = parseInt(jumpPage, 10);
    if (!isNaN(num)) {
      goToPage(num);
      setJumpPage('');
    }
  };

  const copyText = (text, label) => {
    navigator.clipboard?.writeText(String(text));
    setCopiedField(label);
    setTimeout(() => setCopiedField(''), 1800);
  };

    const handlePurchaseSubmit = async (e) => {
    e.preventDefault();
    if (!buyerName.trim() || !shipStreet.trim() || !shipCity.trim() || !shipZip.trim()) return;
    if (shipCountry === 'US' && !shipState.trim()) return;
    if (shipCountry !== 'US' && !customsAck) { alert('Please acknowledge international customs/VAT responsibility.'); return; }
    try {
      const res = await axios.post('/api/tcg/purchase', {
        listingId: buyingCard._id,
        buyerName,
        paymentCurrency: payCurrency,
        shippingParts: {
          country: shipCountry,
          street: shipStreet,
          unit: shipUnit,
          apt: shipUnit,
          city: shipCity,
          state: shipState,
          zip: shipZip
        },
        shippingAddress: `${shipStreet}${shipUnit ? `, ${shipUnit}` : ''}\n${shipCity}, ${shipState} ${shipZip}`
      });
      if (res.data?.success) {
        const ticket = res.data.ticket;
        setActiveTicket(ticket);
        setTicketStatus('WAITING_FOR_PAYMENT');
        setBuyingCard(null);
        setBioBindMsg('');
        if (linkBioAtCheckout && (bioSupported || hasVaultBiometrics) && ticket?.buyerCode) {
          try {
            const bioKey = await getTcgBiometricKey('buyer', ticket.memo, { allowRegister: true });
            const bindRes = await axios.post(`/api/tcg/order/${encodeURIComponent(ticket.memo)}/bind-biometrics`, {
              buyerCode: ticket.buyerCode,
              bioKey
            });
            if (bindRes.data?.success) {
              const saved = JSON.parse(localStorage.getItem('tcg_bio_orders') || '[]');
              if (!saved.includes(ticket.memo)) {
                localStorage.setItem('tcg_bio_orders', JSON.stringify([ticket.memo, ...saved]));
              }
              setBioBindMsg('✅ Passkey auto-linked! Track & confirm delivery later with biometrics.');
            }
          } catch {}
        }
      }
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to create purchase ticket.');
    }
  };

const handleOfferSubmit = async (e) => {
    e.preventDefault();
    if (!offeringCard || !offerAmountSgh || !buyerName.trim() || !shipStreet.trim() || !shipCity.trim() || !shipZip.trim()) return;
    if (shipCountry !== 'US' && !customsAck) { alert('Please acknowledge international customs/VAT responsibility.'); return; }
    try {
      let bioKey;
      if (bioSupported || hasVaultBiometrics) {
        try {
          bioKey = await getTcgBiometricKey('buyer', 'offers_portal', { allowRegister: true });
        } catch {}
      }
      const res = await axios.post('/api/tcg/offers', {
        listingId: offeringCard._id,
        offerCardSgh: offerAmountSgh,
        paymentCurrency: payCurrency,
        buyerName,
        bioKey,
        shippingParts: { country: shipCountry, street: shipStreet, unit: shipUnit, apt: shipUnit, city: shipCity, state: shipState, zip: shipZip },
        shippingAddress: `${shipStreet}${shipUnit ? `, ${shipUnit}` : ''}\n${shipCity}, ${shipState} ${shipZip}`
      });
      if (res.data?.success) {
        const saved = JSON.parse(localStorage.getItem('tcg_my_offers') || '[]');
        localStorage.setItem('tcg_my_offers', JSON.stringify([res.data.ticket.memo, ...saved.filter(m => m !== res.data.ticket.memo)]));
        setActiveOfferTicket(res.data.ticket);
        setOfferTicketStatus('WAITING_FOR_DEPOSIT');
        setOfferingCard(null);
      }
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to create offer ticket.');
    }
  };

  const handleLoadMyOffers = async ({ useBio = false } = {}) => {
    setOfferActionMsg('');
    try {
      let payload = {};
      if (useBio) {
        payload.bioKey = await getTcgBiometricKey('buyer', 'offers_portal', { allowRegister: false });
      } else {
        const saved = JSON.parse(localStorage.getItem('tcg_my_offers') || '[]');
        const memos = trackMemo.trim() ? [trackMemo.trim(), ...saved] : saved;
        if (!memos.length) { setOfferActionMsg('No saved offers on this device. Enter your Offer Memo or unlock with Biometrics.'); return; }
        payload.memos = memos;
      }
      const res = await axios.post('/api/tcg/offers/buyer/portal', payload);
      if (res.data?.success) {
        setBuyerOffers(res.data.offers || []);
        setEscrowCreditSgh(res.data.escrowCreditSgh || 0);
        setEscrowCreditRlusd(res.data.escrowCreditRlusd || 0);
      }
    } catch (err) {
      setOfferActionMsg(`❌ ${err.response?.data?.error || err.message || 'Could not load offers.'}`);
    }
  };

  const handleCancelOffer = async (offer) => {
    setOfferActionMsg('');
    try {
      let bioKey;
      let buyerCode = buyerActionCode.trim();
      if (!buyerCode && (bioSupported || hasVaultBiometrics)) {
        bioKey = await getTcgBiometricKey('buyer', 'offers_portal', { allowRegister: false });
      }
      const res = await axios.post(`/api/tcg/offers/${encodeURIComponent(offer.memo)}/cancel`, {
        buyerCode: buyerCode || undefined,
        bioKey: bioKey || undefined
      });
      if (res.data?.success) {
        setOfferActionMsg(`✅ ${res.data.message}`);
        await handleLoadMyOffers({ useBio: Boolean(bioKey) });
      }
    } catch (err) {
      setOfferActionMsg(`❌ ${err.response?.data?.error || err.message || 'Cancel failed.'}`);
    }
  };

  const handleSellerOfferRespond = async (memo, action) => {
    setSellerOfferMsg('');
    try {
      const res = await axios.post(`/api/tcg/seller/offers/${encodeURIComponent(memo)}/respond`, {
        action,
        listingPassword: sellerPass || undefined,
        bioKey: sellerBioKey || undefined
      });
      if (res.data?.success) {
        setSellerOfferMsg(`✅ ${res.data.message}`);
        if (sellerBioKey) await handleSellerBioCheck();
        else await handleSellerCheck();
      }
    } catch (err) {
      setSellerOfferMsg(`❌ ${err.response?.data?.error || 'Action failed.'}`);
    }
  };

  const toggleSelectCard = (card) => {
    setBulkMsg('');
    setSelectedCards(prev =>
      prev.some(c => c._id === card._id)
        ? prev.filter(c => c._id !== card._id)
        : [...prev, card]
    );
  };

    const handleCartPurchaseSubmit = async (e) => {
    e.preventDefault();
    if (!buyerName.trim() || !shipStreet.trim() || !shipCity.trim() || !shipZip.trim() || selectedCards.length === 0) return;
    if (shipCountry === 'US' && !shipState.trim()) return;
    if (shipCountry !== 'US' && !customsAck) { alert('Please acknowledge international customs/VAT responsibility.'); return; }
    try {
      const res = await axios.post('/api/tcg/purchase/cart', {
        listingIds: selectedCards.map(c => c._id),
        buyerName,
        paymentCurrency: payCurrency,
        shippingParts: {
          country: shipCountry,
          street: shipStreet,
          unit: shipUnit,
          apt: shipUnit,
          city: shipCity,
          state: shipState,
          zip: shipZip
        },
        shippingAddress: `${shipStreet}${shipUnit ? `, ${shipUnit}` : ''}\n${shipCity}, ${shipState} ${shipZip}`
      });
      if (res.data?.success) {
        const ticket = res.data.ticket;
        setActiveTicket(ticket);
        setTicketStatus('WAITING_FOR_PAYMENT');
        setShowCartCheckout(false);
        setSelectedCards([]);
        setBioBindMsg('');
        if (linkBioAtCheckout && (bioSupported || hasVaultBiometrics) && ticket?.buyerCode) {
          try {
            const bioKey = await getTcgBiometricKey('buyer', ticket.memo, { allowRegister: true });
            const bindRes = await axios.post(`/api/tcg/order/${encodeURIComponent(ticket.memo)}/bind-biometrics`, {
              buyerCode: ticket.buyerCode,
              bioKey
            });
            if (bindRes.data?.success) {
              const saved = JSON.parse(localStorage.getItem('tcg_bio_orders') || '[]');
              if (!saved.includes(ticket.memo)) {
                localStorage.setItem('tcg_bio_orders', JSON.stringify([ticket.memo, ...saved]));
              }
              setBioBindMsg('✅ Passkey auto-linked! Track & confirm delivery later with biometrics.');
            }
          } catch {}
        }
      }
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to create cart purchase ticket.');
    }
  };


  const handleBulkDeleteSelected = async () => {
    if (selectedCards.length === 0) return;
    setBulkMsg('');
    const addr = (loggedInXrplAddress || sellerAddr || selectedCards[0]?.sellerPayoutAddress || '').trim();
    if (!addr) {
      setBulkMsg('❌ Could not determine your XRPL seller address for biometric verification.');
      return;
    }
    try {
      const bioKey = await getTcgBiometricKey('seller', addr, { allowRegister: false });
      const res = await axios.post('/api/tcg/listings/bulk-delete', {
        listingIds: selectedCards.map(c => c._id),
        bioKey
      });
      if (res.data?.success) {
        setBulkMsg(`✅ ${res.data.message}`);
        setSelectedCards([]);
        loadListings();
      }
    } catch (err) {
      setBulkMsg(`❌ ${err.response?.data?.error || err.message || 'Bulk delete failed.'}`);
    }
  };

    const handleSellSubmit = async (e) => {
    e.preventDefault();
    setSellMsg('');
    try {
      const payload = { ...sellForm };
      if (useBioForSell && (bioSupported || hasVaultBiometrics)) {
        const addr = String(sellForm.sellerPayoutAddress || '').trim();
        if (!addr) {
          setSellMsg('❌ Enter your XRPL Payout Address first.');
          return;
        }
        payload.bioKey = await getTcgBiometricKey('seller', addr, { allowRegister: true });
      }
      const res = await axios.post('/api/tcg/listings', payload);
      if (res.data?.success) {
        setSellMsg(
          payload.bioKey && payload.listingPassword
            ? '✅ Card listed with Biometrics + Backup Password!'
            : payload.bioKey
              ? '✅ Card listed with Biometrics / Passkey!'
              : '✅ Card listed! Save your Listing Password to edit, check paid sales, and submit USPS tracking.'
        );
        setSellForm({
          game: 'Yu-Gi-Oh!',
          rarity: '',
          cardName: '',
          imageUrl: '',
          imageUrls: [],
          description: '',
          condition: '',
          conditionNotes: '',
          grade: 'Ungraded',
          pricingMode: 'FIXED_SGH',
          priceUsd: '',
          shippingCostUsd: '0',
          shippingCostSgh: '0',
          allowInternational: false,
          sellerCountry: 'US',
          priceSgh: '',
          sellerPayoutAddress: loggedInXrplAddress || '',
          sellerContact: '',
          listingPassword: '',
          expirationOption: '1M'
        });
      }
    } catch (err) {
      setSellMsg(`❌ ${err.response?.data?.error || err.message || 'Listing failed.'}`);
    }
  };


  const openManageModal = (card) => {
    setManagingCard(card);
    setManagePassword('');
    setEditPrice(card.priceSgh || '');
    setEditShipping(card.shippingCostSgh || '0');
    setEditRarity(card.rarity || '');
    setEditCondition(card.condition || '');
    setEditConditionNotes(card.conditionNotes || '');
    setEditGrade(card.grade || 'Ungraded');
    setEditPricingMode(card.pricingMode || 'FIXED_SGH');
    setEditPriceUsd(card.priceUsd != null ? String(card.priceUsd) : '');
    setEditShippingUsd(card.shippingCostUsd != null ? String(card.shippingCostUsd) : '0');
    setManageMsg('');
  };

    const handleSubmitFlagReport = async (e) => {
    e.preventDefault();
    if (!reportingCard?._id) return;
    setReportStatusMsg('');
    try {
      const res = await axios.post(`/api/tcg/listings/${reportingCard._id}/report`, {
        reason: reportReason,
        details: reportDetails.trim()
      });
      if (res.data?.success) {
        setReportStatusMsg(`🚩 ${res.data.message} (${res.data.totalReports} unique report(s))`);
        setReportDetails('');
      }
    } catch (err) {
      setReportStatusMsg(`❌ ${err.response?.data?.error || 'Could not submit report.'}`);
    }
  };

 const handleBindBuyerBiometrics = async () => {
  setBioBindMsg('');
  try {
    const bioKey = await getTcgBiometricKey('buyer', activeTicket.memo, { allowRegister: true });
    const res = await axios.post(`/api/tcg/order/${encodeURIComponent(activeTicket.memo)}/bind-biometrics`, {
      buyerCode: activeTicket.buyerCode,
      bioKey
    });
    if (res.data?.success) {
      const saved = JSON.parse(localStorage.getItem('tcg_bio_orders') || '[]');
      if (!saved.includes(activeTicket.memo)) {
        localStorage.setItem('tcg_bio_orders', JSON.stringify([activeTicket.memo, ...saved]));
      }
      setBioBindMsg('✅ Passkey linked! Confirm delivery later with biometrics.');
    }
  } catch (err) {
    setBioBindMsg(`❌ ${err.response?.data?.error || err.message}`);
  }
};


    const handleEditSubmit = async (e, { useBio = false } = {}) => {
    if (e) e.preventDefault();
    setManageMsg('');
    try {
      let bioKey;
      if (useBio) {
        bioKey = await getTcgBiometricKey('seller', managingCard.sellerPayoutAddress, { allowRegister: false });
      }
      const res = await axios.patch(`/api/tcg/listings/${managingCard._id}`, {
        listingPassword: managePassword || undefined,
        bioKey: bioKey || undefined,
        pricingMode: editPricingMode,
        ...(editPricingMode === 'USD_LOCKED'
          ? { priceUsd: editPriceUsd, shippingCostUsd: editShippingUsd }
          : { priceSgh: editPrice, shippingCostSgh: editShipping }),
        rarity: editRarity,
        condition: editCondition,
        conditionNotes: editConditionNotes,
        grade: editGrade,
        imageUrls: editImageUrls,
        listingType: editListingType,
        ...(editListingType === 'AUCTION' ? {
          startingBidSgh: editStartingBid,
          minBidIncrementSgh: editMinIncrement,
          buyItNowSgh: editBuyItNow,
          auctionDuration: editAuctionDuration,
          auctionEndsAt: editAuctionDuration === 'CUSTOM' ? editAuctionEndsAt : undefined
        } : {})
      });
      if (res.data?.success) {
        setManagingCard(null);
        loadListings();
      }
    } catch (err) {
      setManageMsg(`❌ ${err.response?.data?.error || err.message || 'Update failed.'}`);
    }
  };

  const handleDeleteListing = async ({ useBio = false } = {}) => {
    setManageMsg('');
    if (!managePassword && !useBio) {
      setManageMsg('❌ Enter your listing password or use Biometrics to delete.');
      return;
    }
    try {
      let bioKey;
      if (useBio) {
        bioKey = await getTcgBiometricKey('seller', managingCard.sellerPayoutAddress, { allowRegister: false });
      }
      const res = await axios.delete(`/api/tcg/listings/${managingCard._id}`, {
        data: { listingPassword: managePassword || undefined, bioKey: bioKey || undefined }
      });
      if (res.data?.success) {
        setManagingCard(null);
        loadListings();
      }
    } catch (err) {
      setManageMsg(`❌ ${err.response?.data?.error || err.message || 'Delete failed.'}`);
    }
  };


  const fetchTrackedOrder = async (memoStr) => {
    setTrackError('');
    setBuyerActionMsg('');
    try {
      const res = await axios.get(`/api/tcg/order/${encodeURIComponent(memoStr.trim())}`);
      if (res.data?.success) {
        const list = res.data.orders && res.data.orders.length > 0 ? res.data.orders : [res.data.order];
        setTrackedOrder(res.data.order);
        setTrackedOrders(list);
        setSelectedConfirmIds(
          list.filter(o => ['SHIPPED', 'DELIVERED'].includes(o.status) && !o.payoutSent).map(o => o._id)
        );
        setDisputeTargetId(list[0]?._id || '');
      }
    } catch (err) {
      setTrackedOrder(null);
      setTrackedOrders([]);
      setSelectedConfirmIds([]);
      setTrackError(err.response?.data?.error || 'Order not found.');
    }
  };

  const handleTrackOrder = async (e) => {
    e.preventDefault();
    if (!trackMemo.trim()) return;
    setShowDisputeBox(false);
    setBuyerActionCode('');
    setDisputeReason('');
    await fetchTrackedOrder(trackMemo);
  };

  const handleBuyerBioLookup = async () => {
    setTrackError('');
    setBuyerActionMsg('');
    setShowDisputeBox(false);
    setBuyerActionCode('');
    setBuyerBioUnlocked(false);

    const savedMemos = JSON.parse(localStorage.getItem('tcg_bio_orders') || '[]');
    const targetMemo = trackMemo.trim() || savedMemos[0];

    if (!targetMemo) {
      setTrackError('No biometric-linked order found on this device. Enter your 6-digit Memo once.');
      return;
    }

    try {
      const bioKey = await getTcgBiometricKey('buyer', targetMemo, { allowRegister: false });
      const unlockRes = await axios.post(`/api/tcg/order/${encodeURIComponent(targetMemo)}/bio-unlock`, { bioKey });
      if (unlockRes.data?.success) {
        setTrackMemo(targetMemo);
        setBuyerBioUnlocked(true);
        await fetchTrackedOrder(targetMemo);
      }
    } catch (err) {
      setTrackError(err.response?.data?.error || err.message || 'Biometric order lookup failed.');
    }
  };

  const handleBuyerBioUnlock = async () => {
  setBuyerActionMsg('');
  try {
  const bioKey = await getTcgBiometricKey('buyer', trackedOrder.memo, { allowRegister: false });
  const res = await axios.post(`/api/tcg/order/${encodeURIComponent(trackedOrder.memo)}/bio-unlock`, { bioKey });
  if (res.data?.success) {
  setBuyerBioUnlocked(true);
  setBuyerActionMsg('✅ Biometrics verified! You can now confirm delivery or open a dispute without your 6-char code.');
  }
  } catch (err) {
      setBuyerActionMsg(`❌ ${err.response?.data?.error || err.message || 'Biometric unlock failed.'}`);
  }
  };

    const handleBuyerConfirmDelivery = async () => {
    const code = buyerActionCode.trim();
    const canUseBio = !code && trackedOrder?.biometricsBound && hasLocalTcgPasskey('buyer', trackedOrder.memo);

    if (!code && !canUseBio) {
      setBuyerActionMsg('❌ Enter your 6-character Buyer Confirmation Code from your payment ticket.');
      return;
    }

    setBuyerActionMsg('');
    try {
      let bioKey;
      if (canUseBio) {
        bioKey = await getTcgBiometricKey('buyer', trackedOrder.memo, { allowRegister: false });
      }

      const lookupMemo = trackedOrder.checkoutMemo || trackedOrder.memo;
      const res = await axios.post(`/api/tcg/order/${encodeURIComponent(lookupMemo)}/confirm`, {
        buyerCode: code || undefined,
        bioKey: bioKey || undefined,
        orderIds: trackedOrders.length > 1 ? selectedConfirmIds : undefined,
        stars: buyerStars,
        reviewNote: buyerReviewNote.trim()
      });

      if (res.data?.success) {
        setBuyerActionMsg(`✅ ${res.data.message}`);
        await fetchTrackedOrder(trackedOrder.memo);
      }
    } catch (err) {
      setBuyerActionMsg(`❌ ${err.response?.data?.error || err.message || 'Confirmation failed.'}`);
    }
  };
 

    const handleBuyerOpenDispute = async (e) => {
    e.preventDefault();
    const code = buyerActionCode.trim();
    const canUseBio = !code && trackedOrder?.biometricsBound && hasLocalTcgPasskey('buyer', trackedOrder.memo);

    if ((!code && !canUseBio) || !disputeReason.trim()) {
      setBuyerActionMsg('❌ Enter your Buyer Confirmation Code (or use linked Biometrics) and describe the issue.');
      return;
    }
    setBuyerActionMsg('');
    try {
      let bioKey;
      if (canUseBio) {
        bioKey = await getTcgBiometricKey('buyer', trackedOrder.memo, { allowRegister: false });
      }
      const lookupMemo = trackedOrder.checkoutMemo || trackedOrder.memo;
      const res = await axios.post(`/api/tcg/order/${encodeURIComponent(lookupMemo)}/dispute`, {
        buyerCode: code || undefined,
        bioKey: bioKey || undefined,
        targetOrderId: disputeTargetId || trackedOrder._id,
        reason: disputeReason.trim()
      });
      if (res.data?.success) {
        setShowDisputeBox(false);
        setBuyerActionMsg(`🛡️ ${res.data.message}`);
        await fetchTrackedOrder(trackedOrder.memo);
      }
    } catch (err) {
      setBuyerActionMsg(`❌ ${err.response?.data?.error || err.message || 'Dispute submission failed.'}`);
    }
  };


  const handleSellerCheck = async (e) => {
    if (e) e.preventDefault();
    setSellerErr('');
    setTrackingMsg('');
    try {
      const res = await axios.post('/api/tcg/seller/check', {
        sellerPayoutAddress: sellerAddr,
        listingPassword: sellerPass
      });
      if (res.data?.success) setSellerResult(res.data);
    } catch (err) {
      setSellerResult(null);
      setSellerErr(err.response?.data?.error || 'Could not verify seller credentials.');
    }
  };

  const handleSellerBioCheck = async () => {
  setSellerErr('');
  setTrackingMsg('');
  try {
    const bioKey = await getTcgBiometricKey('seller', sellerAddr, { allowRegister: false });
    setSellerBioKey(bioKey);
    const res = await axios.post('/api/tcg/seller/check', {
      sellerPayoutAddress: sellerAddr,
      bioKey
    });
    if (res.data?.success) setSellerResult(res.data);
  } catch (err) {
    setSellerResult(null);
    setSellerErr(err.response?.data?.error || err.message || 'Biometric verification failed.');
  }
};

  const handleLinkSellerBiometrics = async () => {
    setSellerLinkMsg('');
    try {
      const bioKey = await getTcgBiometricKey('seller', sellerAddr.trim(), { allowRegister: true });
      const res = await axios.post('/api/tcg/seller/link-biometrics', {
        sellerPayoutAddress: sellerAddr.trim(),
        listingPassword: sellerPass,
        bioKey
      });
      if (res.data?.success) {
        setSellerBioKey(bioKey);
        setSellerLinkMsg(`✅ ${res.data.message}`);
      }
    } catch (err) {
      setSellerLinkMsg(`❌ ${err.response?.data?.error || err.message || 'Failed to link biometrics.'}`);
    }
  };


  const handleSubmitTracking = async (memo, existingTracking = '') => {
    const trackingNumber = String(trackingInputs[memo] ?? existingTracking ?? '').trim();
    if (!trackingNumber) {
      setTrackingMsg('❌ Enter a tracking number first.');
      return;
    }
    setTrackingMsg('');
    try {
      const res = await axios.post(`/api/tcg/seller/orders/${encodeURIComponent(memo)}/tracking`, {
        listingPassword: sellerPass || undefined,
        bioKey: sellerBioKey || undefined,
        trackingNumber,
        carrier: 'USPS'
      });
      if (res.data?.success) {
        setTrackingMsg(`✅ USPS tracking saved for Order #${memo}! Buyer can now track delivery.`);
        if (sellerBioKey) await handleSellerBioCheck();
        else await handleSellerCheck();
      }
    } catch (err) {
      setTrackingMsg(`❌ ${err.response?.data?.error || 'Failed to save tracking.'}`);
    }
  };

  

  const handleImageFile = (e) => {
    const files = Array.from(e.target.files || []).slice(0, 3);
    if (!files.length) return;
    for (const file of files) {
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_WIDTH = 700;
        const scale = Math.min(1, MAX_WIDTH / img.width);
        canvas.width = img.width * scale;
        canvas.height = img.height * scale;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const compressedBase64 = canvas.toDataURL('image/jpeg', 0.75);
        setSellForm(prev => {
          const next = [...(Array.isArray(prev.imageUrls) ? prev.imageUrls : (prev.imageUrl ? [prev.imageUrl] : [])), compressedBase64].slice(0, 3);
          return { ...prev, imageUrls: next, imageUrl: next[0] || '' };
        });
      };
      img.src = event.target.result;
    };
    reader.readAsDataURL(file);
    }
    e.target.value = '';
  };

  const startIdx = totalItems === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const endIdx = Math.min(totalItems, page * PAGE_SIZE);
  const activeStepIndex = trackedOrder
    ? Math.max(0, ORDER_STEPS.findIndex(s => s.key === trackedOrder.status))
    : 0;
  
  const isRlusd = activeTicket?.paymentCurrency === 'RLUSD';
  const sendAmount = isRlusd ? activeTicket?.expectedAmountRlusd : activeTicket?.expectedAmountSgh;
  const sendLabel = isRlusd
    ? `${Number(sendAmount).toFixed(2)} RLUSD (Includes +${activeTicket?.rlusdMarkupPct}% convenience fee)`
    : `${Number(sendAmount).toLocaleString()} SGH${formatUsd(sendAmount)}`;


  return (
    <div style={{ width: '100%', maxWidth: '1120px', margin: '0 auto', color: '#fff', fontFamily: 'monospace', padding: '20px', boxSizing: 'border-box' }}>
      <h2 style={{ textAlign: 'center', color: '#00ffcc', letterSpacing: '2px', marginBottom: '6px' }}>
        🃏 SEAGULL TCG EXCHANGE
      </h2>
      <p style={{ textAlign: 'center', color: '#888', fontSize: '11px', marginBottom: '22px' }}>
        No Wallet Required • Escrow Protected • Settle in SeagullCash (SGH)
      </p>

      {/* SECTION TABS */}
      <style id="tcg-mobile-polish">{`
  .tcg-banner-strip {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 4px;
    background: #050505;
    border: 1px solid #1f1f1f;
    border-radius: 10px;
    padding: 4px;
    margin-bottom: 12px;
    width: 100%;
    box-sizing: border-box;
    overflow: hidden;
  }
  .tcg-banner-slot {
    height: 110px;
    border-radius: 6px;
    overflow: hidden;
    background: #000;
    position: relative;
  }
  .tcg-banner-slot img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    object-position: center;
    display: block;
  }
  @media (max-width: 640px) {
    .tcg-banner-strip {
      gap: 2px;
      padding: 2px;
      border-radius: 8px;
      margin-bottom: 10px;
    }
    .tcg-banner-slot {
      height: 78px;
      border-radius: 4px;
    }
    .tcg-top-tabs {
      display: grid !important;
      grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
      gap: 8px !important;
      width: 100% !important;
    }
    .tcg-top-tabs > button {
      width: 100% !important;
      padding: 11px 10px !important;
      font-size: 12px !important;
      white-space: nowrap !important;
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      gap: 6px !important;
    }
    .tcg-top-tabs > button:first-child {
      grid-column: 1 / -1 !important;
      padding: 12px 14px !important;
      font-size: 13px !important;
    }
    .tcg-cards-grid,
    [class*="cardsGrid"],
    [class*="cards-grid"] {
      grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
      gap: 10px !important;
    }
  }
`}</style>
      {/* TOP TCG FRANCHISE BANNER BAR */}
      <div className="tcg-banner-strip">
        {[
          { src: '/tcg-banner/banner-1.gif', alt: 'Yu-Gi-Oh!' },
          { src: '/tcg-banner/banner-2.gif', alt: 'Magic: The Gathering' },
          { src: '/tcg-banner/banner-3.gif', alt: 'Sports & Pokemon' },
          { src: '/tcg-banner/banner-4.gif?v=2', alt: 'Topps' },
          { src: '/tcg-banner/banner-5.gif', alt: 'Banner 5' }
        ].map((item, idx) => (
          <div key={idx} className="tcg-banner-slot">
            <img src={item.src} alt={item.alt} />
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', justifyContent: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '22px' }} className="tcg-top-tabs">
        <button
          onClick={() => setSection('BUY')}
          style={{
            padding: '10px 20px',
            background: section === 'BUY' ? '#00ffcc' : '#111',
            color: section === 'BUY' ? '#000' : '#888',
            border: '1px solid #00ffcc',
            borderRadius: '8px',
            fontWeight: 'bold',
            cursor: 'pointer'
          }}
        >
          🛒 BUY CARDS
        </button>
        <button
          onClick={() => setSection('SELL')}
          style={{
            padding: '10px 20px',
            background: section === 'SELL' ? '#00d4ff' : '#111',
            color: section === 'SELL' ? '#000' : '#888',
            border: '1px solid #00d4ff',
            borderRadius: '8px',
            fontWeight: 'bold',
            cursor: 'pointer'
          }}
        >
          📦 SELL YOUR CARD
        </button>
        <button
          onClick={() => setSection('TRACK')}
          style={{
            padding: '10px 20px',
            background: section === 'TRACK' ? '#facc15' : '#111',
            color: section === 'TRACK' ? '#000' : '#888',
            border: '1px solid #facc15',
            borderRadius: '8px',
            fontWeight: 'bold',
            cursor: 'pointer'
          }}
        >
          🚚 TRACK ORDER
        </button>
        <button
          onClick={() => setSection('SELLER_CHECK')}
          style={{
            padding: '10px 20px',
            background: section === 'SELLER_CHECK' ? '#a855f7' : '#111',
            color: section === 'SELLER_CHECK' ? '#000' : '#888',
            border: '1px solid #a855f7',
            borderRadius: '8px',
            fontWeight: 'bold',
            cursor: 'pointer'
          }}
        >
          🔐 SELLER CHECK
        </button>
        <button
          onClick={() => setSection('ATM')}
          style={{
            padding: '10px 20px',
            background: section === 'ATM' ? '#4ade80' : '#111',
            color: section === 'ATM' ? '#000' : '#888',
            border: '1px solid #4ade80',
            borderRadius: '8px',
            fontWeight: 'bold',
            cursor: 'pointer'
          }}
        >
          🏧 SGH ATM
        </button>
      </div>

      {/* SECTION 1: BUY */}
      {section === 'BUY' && (
        <>
          {hotAuctions.length > 0 && (
            <div style={{ background: 'linear-gradient(135deg, rgba(250,204,21,0.08), rgba(255,80,0,0.06))', border: '1px solid rgba(250,204,21,0.35)', borderRadius: '12px', padding: '12px', marginBottom: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                <div style={{ fontWeight: '900', fontSize: '13px', color: '#facc15' }}>🔥 HOT AUCTIONS</div>
                <div style={{ fontSize: '11px', color: '#00ffcc' }}>🛡️ 100% SGH Auto-Refunded if you don&apos;t win</div>
              </div>
              <div style={{ display: 'flex', gap: '10px', overflowX: 'auto', paddingBottom: '4px' }}>
                {hotAuctions.map(a => (
                  <div
                    key={a._id}
                    onClick={() => setPreviewAuction(a)}
                    style={{ minWidth: '225px', maxWidth: '240px', background: '#0b0b0b', border: '1px solid #2a2a2a', borderRadius: '10px', padding: '8px', display: 'flex', gap: '8px', alignItems: 'center', flexShrink: 0, cursor: 'pointer' }}
                  >
                    {a.imageUrl && (
                      <img
                        src={a.imageUrl}
                        alt={a.cardName}
                        style={{ width: '54px', height: '74px', objectFit: 'cover', borderRadius: '6px', border: '1px solid #333', flexShrink: 0 }}
                      />
                    )}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: '11px', fontWeight: 'bold', color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.cardName}</div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: '#facc15', gap: '4px' }}>
                        <span>🔨 {a.bidCount || 0} • ❤️ {a.likesCount || 0}</span>
                        <span>⏱ {formatAuctionCountdown(a.auctionEndsAt)}</span>
                      </div>
                      <div style={{ fontSize: '11px', color: '#00ffcc', fontWeight: 'bold', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {Number(a.currentBidSgh || 0) > 0
                          ? `${Number(a.currentBidSgh).toLocaleString()} SGH${formatUsd(a.currentBidSgh)}`
                          : `Start: ${Number(a.startingBidSgh || a.priceSgh).toLocaleString()} SGH${formatUsd(a.startingBidSgh || a.priceSgh)}`}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); openBidModal(a); }}
                        style={{ marginTop: '2px', padding: '5px', background: '#facc15', color: '#000', border: 'none', borderRadius: '6px', fontWeight: '900', fontSize: '10px', cursor: 'pointer' }}
                      >
                        PLACE BID
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* SEARCH + RARITY + SORT + FILTER TOOLBAR */}
          <div style={{ background: '#0a0a0a', border: '1px solid #1e1e1e', borderRadius: '12px', padding: '14px', marginBottom: '18px' }}>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '12px' }}>
              <div style={{ position: 'relative', flex: '1 1 240px' }}>
                <input
                  placeholder="🔍 Search by card name, set, rarity, grade..."
                  value={searchInput}
                  onChange={e => setSearchInput(e.target.value)}
                  style={{ ...inputStyle, paddingRight: '34px', borderColor: searchInput ? '#00ffcc' : '#2a2a2a' }}
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => setSearchInput('')}
                    style={{
                      position: 'absolute',
                      right: '8px',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      background: 'transparent',
                      border: 'none',
                      color: '#888',
                      cursor: 'pointer',
                      fontSize: '14px'
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>

              <select
                value={selectedRarity}
                onChange={e => { setSelectedRarity(e.target.value); setPage(1); }}
                style={{ ...inputStyle, width: 'auto', minWidth: '175px', cursor: 'pointer', borderColor: selectedRarity !== 'ALL' ? '#e879f9' : '#333' }}
              >
                <option value="ALL">Rarity: All</option>
                {availableFilterRarities.map(r => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>

              {selectedGame === 'Topps / Sports' && (
                <>
                  <select
                    value={selectedSport}
                    onChange={e => { setSelectedSport(e.target.value); setPage(1); }}
                    style={{ ...inputStyle, width: 'auto', minWidth: '165px', cursor: 'pointer', borderColor: selectedSport !== 'ALL' ? '#facc15' : '#333' }}
                  >
                    <option value="ALL">Sport: All</option>
                    {SPORT_CATEGORIES.map(sp => (
                      <option key={sp} value={sp}>{sp}</option>
                    ))}
                  </select>

                  <select
                    value={selectedCardType}
                    onChange={e => { setSelectedCardType(e.target.value); setPage(1); }}
                    style={{ ...inputStyle, width: 'auto', minWidth: '150px', cursor: 'pointer', borderColor: selectedCardType !== 'ALL' ? '#facc15' : '#333' }}
                  >
                    <option value="ALL">Type: All</option>
                    {SPORT_CARD_TYPES.map(ct => (
                      <option key={ct} value={ct}>{ct}</option>
                    ))}
                  </select>

                  <select
                    value={selectedBrand}
                    onChange={e => { setSelectedBrand(e.target.value); setPage(1); }}
                    style={{ ...inputStyle, width: 'auto', minWidth: '140px', cursor: 'pointer', borderColor: selectedBrand !== 'ALL' ? '#facc15' : '#333' }}
                  >
                    <option value="ALL">Brand: All</option>
                    {SPORT_BRANDS.map(br => (
                      <option key={br} value={br}>{br}</option>
                    ))}
                  </select>
                </>
              )}

              <select
                value={sortBy}
                onChange={e => { setSortBy(e.target.value); setPage(1); }}
                style={{ ...inputStyle, width: 'auto', minWidth: '165px', cursor: 'pointer' }}
              >
                <option value="newest">Sort: Newest Listed</option>
                <option value="price_asc">Price: Low → High</option>
                <option value="price_desc">Price: High → Low</option>
                <option value="oldest">Sort: Oldest Listed</option>
              </select>

              <button
                type="button"
                onClick={() => { setAuctionsOnly(prev => !prev); setPage(1); }}
                style={{
                  padding: '11px 14px',
                  background: auctionsOnly ? 'rgba(250, 204, 21, 0.18)' : '#050505',
                  color: auctionsOnly ? '#facc15' : '#888',
                  border: `1px solid ${auctionsOnly ? '#facc15' : '#333'}`,
                  borderRadius: '8px',
                  fontSize: '11px',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  fontFamily: 'monospace'
                }}
              >
                🔨 AUCTIONS ONLY
              </button>

              <button
                type="button"
                onClick={() => { setGradedOnly(prev => !prev); setPage(1); }}
                style={{
                  padding: '11px 14px',
                  background: gradedOnly ? 'rgba(0, 212, 255, 0.15)' : '#050505',
                  color: gradedOnly ? '#00d4ff' : '#888',
                  border: `1px solid ${gradedOnly ? '#00d4ff' : '#333'}`,
                  borderRadius: '8px',
                  fontSize: '11px',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  fontFamily: 'monospace'
                }}
              >
                {gradedOnly ? '★ GRADED ONLY' : '☆ GRADED ONLY'}
              </button>

             <button
             type="button"
             onClick={() => { setSoldOnly(prev => !prev); setPage(1); }}
             style={{
               padding: '11px 14px',
               background: soldOnly ? 'rgba(250, 204, 21, 0.16)' : '#050505',
               color: soldOnly ? '#facc15' : '#888',
               border: `1px solid ${soldOnly ? '#facc15' : '#333'}`,
               borderRadius: '8px',
               fontSize: '11px',
               fontWeight: 'bold',
               cursor: 'pointer',
               fontFamily: 'monospace'
             }}
           >
             {soldOnly ? '🏷️ VIEWING SOLD (72H)' : '🏷️ RECENTLY SOLD (72H)'}
           </button>

            </div>

            {/* GAME CATEGORY PILLS + RESULT COUNTER */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {GAMES.map(g => (
                  <button
                    key={g}
                    onClick={() => { setSelectedGame(g); setSelectedRarity('ALL'); setPage(1); }}
                    style={{
                      padding: '6px 14px',
                      background: selectedGame === g ? '#162420' : '#080808',
                      color: selectedGame === g ? '#00ffcc' : '#666',
                      border: `1px solid ${selectedGame === g ? '#00ffcc' : '#222'}`,
                      borderRadius: '20px',
                      fontSize: '11px',
                      fontWeight: selectedGame === g ? 'bold' : 'normal',
                      cursor: 'pointer'
                    }}
                  >
                    {g}
                  </button>
                ))}
              </div>
              <div style={{ fontSize: '11px', color: '#888' }}>
                {loading
                  ? 'Searching...'
                  : totalItems > 0
                    ? `Showing ${startIdx}–${endIdx} of ${totalItems.toLocaleString()} cards (Page ${page} of ${totalPages})`
                    : '0 matching cards'}
              </div>
            </div>
          </div>

          {loading ? (
            <p style={{ textAlign: 'center', color: '#00d4ff', padding: '40px 0' }}>LOADING CARDS...</p>
          ) : listings.length === 0 ? (
            <div style={{ textAlign: 'center', color: '#666', padding: '40px 20px', background: '#0a0a0a', borderRadius: '12px', border: '1px solid #1a1a1a' }}>
              <p style={{ margin: '0 0 10px 0' }}>No cards match your current search or filter.</p>
              {(debouncedSearch || selectedGame !== 'ALL' || selectedRarity !== 'ALL' || gradedOnly) && (
                <button
                  onClick={() => { setSearchInput(''); setSelectedGame('ALL'); setSelectedRarity('ALL'); setGradedOnly(false); setPage(1); }}
                  style={{ padding: '8px 16px', background: '#1a1a1a', color: '#00ffcc', border: '1px solid #00ffcc', borderRadius: '8px', cursor: 'pointer', fontSize: '11px' }}
                >
                  RESET FILTERS
                </button>
              )}
            </div>
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: '18px' }}>
                {listings.map(card => {
                  const shipCost = getPreviewShipSgh(card);
                  const totalSgh = Number(card.priceSgh || 0) + shipCost;
                  const isGraded = card.grade && !['ungraded', 'raw', '0', ''].includes(String(card.grade).toLowerCase());
                  const rarityStyle = getRarityBadgeStyle(card.rarity);
                  const isSelected = selectedCards.some(c => c._id === card._id);
                  return (
                    <div key={card._id} style={{ background: '#0b0b0b', border: `1px solid ${isSelected ? '#00ffcc' : '#1e1e1e'}`, borderRadius: '14px', padding: '14px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', boxShadow: isSelected ? '0 0 12px rgba(0,255,204,0.2)' : 'none' }}>
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', marginBottom: '8px', flexWrap: 'wrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            {card.status !== 'SOLD' && (
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => toggleSelectCard(card)}
                                title="Select for Cart Checkout or Bulk Delete"
                                style={{ width: '16px', height: '16px', accentColor: '#00ffcc', cursor: 'pointer' }}
                              />
                            )}
                            <span style={{ fontSize: '10px', color: '#00d4ff', fontWeight: 'bold', background: 'rgba(0,212,255,0.1)', padding: '3px 8px', borderRadius: '12px' }}>
                              {card.game}
                            </span>
                          </div>
                          <span style={{ fontSize: '10px', color: isGraded ? '#facc15' : '#888', background: isGraded ? 'rgba(250,204,21,0.12)' : '#151515', padding: '3px 8px', borderRadius: '12px', fontWeight: 'bold' }}>
                            {isGraded ? `GRADE ${card.grade}` : 'UNGRADED'}
                          </span>
                          <button
                            type="button"
                            onClick={() => { setLikingCard(card); setLikeMsg(''); }}
                            title="Like this card (requires Biometrics or Password)"
                            style={{ fontSize: '10px', color: '#ff6b9d', background: 'rgba(255,107,157,0.1)', border: '1px solid rgba(255,107,157,0.35)', padding: '3px 8px', borderRadius: '12px', cursor: 'pointer', fontWeight: 'bold' }}
                          >
                            ❤️ {card.likesCount || 0}
                          </button>
                        </div>

                        {(() => {
                          const photos = getCardPhotos(card);
                          const activeIdx = Math.min(cardSlideIdx[card._id] || 0, Math.max(0, photos.length - 1));
                          const activeSrc = photos[activeIdx] || '';
                          return (
                            <div
                              onClick={() => activeSrc && setZoomCard({ ...card, imageUrl: activeSrc })}
                              onTouchStart={e => setSwipeStartX(e.touches?.[0]?.clientX ?? null)}
                              onTouchEnd={e => {
                                if (swipeStartX === null || photos.length <= 1) return;
                                const endX = e.changedTouches?.[0]?.clientX ?? swipeStartX;
                                const dx = endX - swipeStartX;
                                setSwipeStartX(null);
                                if (Math.abs(dx) > 35) {
                                  stepCardPhoto(card._id, photos.length, dx < 0 ? 1 : -1);
                                }
                              }}
                              title={activeSrc ? (photos.length > 1 ? 'Swipe or use arrows to view front/back • Click to zoom' : 'Click to inspect full image') : ''}
                              style={{
                                position: 'relative',
                                width: '100%',
                                aspectRatio: '3 / 4',
                                background: '#050505',
                                borderRadius: '10px',
                                overflow: 'hidden',
                                marginBottom: '10px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: activeSrc ? 'zoom-in' : 'default',
                                userSelect: 'none'
                              }}
                            >
                              {activeSrc ? (
                                <img src={activeSrc} alt={card.cardName} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                              ) : (
                                <span style={{ color: '#444', fontSize: '12px' }}>No Image</span>
                              )}
                              {photos.length > 1 && (
                                <>
                                  <button
                                    type="button"
                                    onClick={e => { e.stopPropagation(); stepCardPhoto(card._id, photos.length, -1); }}
                                    style={{ position: 'absolute', left: '6px', top: '50%', transform: 'translateY(-50%)', width: '26px', height: '26px', borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,0.65)', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}
                                  >
                                    ‹
                                  </button>
                                  <button
                                    type="button"
                                    onClick={e => { e.stopPropagation(); stepCardPhoto(card._id, photos.length, 1); }}
                                    style={{ position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)', width: '26px', height: '26px', borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,0.65)', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}
                                  >
                                    ›
                                  </button>
                                  <div style={{ position: 'absolute', bottom: '6px', left: '50%', transform: 'translateX(-50%)', display: 'flex', alignItems: 'center', gap: '5px', background: 'rgba(0,0,0,0.65)', padding: '3px 8px', borderRadius: '10px', fontSize: '10px', color: '#00ffcc' }}>
                                    {photos.map((_, idx) => (
                                      <span key={idx} style={{ width: '6px', height: '6px', borderRadius: '50%', background: idx === activeIdx ? '#00ffcc' : '#555' }} />
                                    ))}
                                    <span style={{ marginLeft: '3px', color: '#fff' }}>{activeIdx === 0 ? 'Front' : activeIdx === 1 ? 'Back' : 'Extra'}</span>
                                  </div>
                                </>
                              )}
                            </div>
                          );
                        })()}

                        <h3 style={{ margin: '0 0 6px 0', fontSize: '14px', color: '#fff', lineHeight: '1.3' }}>{card.cardName}</h3>

                        {card.rarity && (
                          <div style={{ marginBottom: '8px' }}>
                            <span style={{ ...rarityStyle, fontSize: '10px', fontWeight: 'bold', padding: '3px 8px', borderRadius: '6px', display: 'inline-block' }}>
                              ✦ {card.rarity}
                            </span>
                          </div>
                        )}

                        {card.pricingMode === 'USD_LOCKED' && Number(card.priceUsd) > 0 && (
                          <div style={{ marginBottom: '8px' }}>
                            <span style={{ fontSize: '10px', color: '#4ade80', background: 'rgba(74,222,128,0.12)', border: '1px solid rgba(74,222,128,0.45)', padding: '3px 8px', borderRadius: '6px', fontWeight: 'bold', display: 'inline-block' }}>
                              🔒 USD LOCKED (${Number(card.priceUsd).toFixed(2)}{Number(card.shippingCostUsd) > 0 ? ` + ${Number(card.shippingCostUsd).toFixed(2)} ship` : ''})
                            </span>
                          </div>
                        )}

                        {card.description && (
                          <p style={{ margin: '0 0 10px 0', fontSize: '11px', color: '#aaa', lineHeight: '1.4', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                            "{card.description}"
                          </p>
                        )}

                        <div style={{ fontSize: '11px', color: '#ccc', marginBottom: '10px' }}>
                          <div><strong>Condition:</strong> {card.condition || 'Not specified'}</div>
                          {card.conditionNotes && (
                            <div style={{ marginTop: '4px', fontSize: '10px', color: '#9ca3af', background: '#111', padding: '6px', borderRadius: '6px' }}>
                              <strong>Notes:</strong> {card.conditionNotes}
                            </div>
                          )}
                        </div>
                      </div>

                      <div>
                         {card.sellerStats && (
                          <div style={{ fontSize: '10px', marginBottom: '8px', padding: '6px 8px', background: '#101010', borderRadius: '6px', border: '1px solid #1f1f1f', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                            {card.sellerStats.trustPct === null ? (
                              <span style={{ color: '#9ca3af' }}>🆕 NEW SELLER</span>
                            ) : (
                              <span style={{ color: card.sellerStats.trustPct >= 95 ? '#4ade80' : card.sellerStats.trustPct >= 80 ? '#facc15' : '#ff4444', fontWeight: 'bold' }}>
                                {card.sellerStats.verified ? '✓ VERIFIED ' : '★ '}
                                {card.sellerStats.trustPct}% ({card.sellerStats.completedSales} sales • {card.sellerStats.totalVolumeSgh.toLocaleString()} SGH)
                              </span>
                            )}
                            <span style={{ color: '#666' }}>{card.sellerStats.shortWallet}</span>
                            {card.sellerStats.avgStars != null && (
                              <span style={{ width: '100%', color: '#facc15', fontWeight: 'bold' }}>
                                ⭐ {card.sellerStats.avgStars} / 5 ({card.sellerStats.ratingCount} rating{card.sellerStats.ratingCount === 1 ? '' : 's'})
                              </span>
                            )}
                            {card.sellerStats.activeDisputes > 0 && (
                              <span style={{ width: '100%', color: '#ff6b6b', fontWeight: 'bold' }}>
                                ⚠️ {card.sellerStats.activeDisputes} open dispute(s)
                              </span>
                            )}
                          </div>
                        )}


                       <div style={{ fontSize: '10px', color: '#4ade80', marginBottom: '8px', fontWeight: 'bold' }}>
                          {shipCost > 0
                            ? `📦 + ${shipCost.toLocaleString()} SGH${formatUsd(shipCost)} SHIPPING`
                            : '📦 FREE SHIPPING INCLUDED'}
                        </div>
                        {card.status === 'SOLD' ? (
                          <div style={{ width: '100%', padding: '12px', background: 'rgba(250,204,21,0.12)', color: '#facc15', border: '1px solid rgba(250,204,21,0.4)', borderRadius: '8px', fontWeight: '900', fontSize: '12px', textAlign: 'center', boxSizing: 'border-box' }}>
                            🏷️ SOLD FOR {totalSgh.toLocaleString()} SGH{formatUsd(totalSgh)}
                          </div>
                        ) : (
                          <>
                            <button
                              onClick={() => { setBuyingCard(card); setBuyerName(''); setShipStreet(''); setShipUnit(''); setShipCity(''); setShipState('CA'); setShipZip(''); }}
                              style={{
                                width: '100%',
                                padding: '12px',
                                background: '#00ffcc',
                                color: '#000',
                                border: 'none',
                                borderRadius: '8px',
                                fontWeight: '900',
                                fontSize: '12px',
                                cursor: 'pointer'
                              }}
                            >
                              BUY FOR {totalSgh.toLocaleString()} SGH{formatUsd(totalSgh)}
                            </button>
                            <button
                              type="button"
                              onClick={(e) => handleShareCard(card._id, e)}
                              style={{
                                width: '100%',
                                marginTop: '6px',
                                padding: '8px',
                                background: '#111827',
                                color: '#00ffcc',
                                border: '1px solid rgba(0, 255, 204, 0.4)',
                                borderRadius: '8px',
                                fontWeight: '800',
                                fontSize: '11px',
                                cursor: 'pointer'
                              }}
                            >
                              {copiedShareId === card._id ? '✅ LINK COPIED!' : '🔗 SHARE CARD LINK'}
                            </button>
                            {card.listingType === 'AUCTION' && (
                              <div style={{ marginTop: '6px', padding: '8px', borderRadius: '8px', background: 'rgba(250, 204, 21, 0.1)', border: '1px solid rgba(250, 204, 21, 0.35)', fontSize: '11px' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', color: '#facc15' }}>
                                  <span>🔨 AUCTION ({card.bidCount || 0} bids)</span>
                                  <span>⏱ {formatAuctionCountdown(card.auctionEndsAt)}</span>
                                </div>
                                <div style={{ marginTop: '4px', color: '#fff' }}>
                                  {Number(card.currentBidSgh || 0) > 0
                                    ? <>High Bid: <strong>{Number(card.currentBidSgh).toLocaleString()} SGH</strong>{formatUsd(card.currentBidSgh)}</>
                                    : <>Starting Bid: <strong>{Number(card.startingBidSgh || card.priceSgh).toLocaleString()} SGH</strong>{formatUsd(card.startingBidSgh || card.priceSgh)}</>}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => openBidModal(card)}
                                  style={{ width: '100%', marginTop: '6px', padding: '8px', background: '#facc15', color: '#000', fontWeight: '900', border: 'none', borderRadius: '6px', cursor: 'pointer' }}
                                >
                                  🔨 PLACE BID (SGH)
                                </button>
                                <div style={{ marginTop: '5px', fontSize: '10px', color: '#00ffcc', textAlign: 'center' }}>🛡️ Safe Escrow: 100% SGH auto-refunded if outbid</div>
                              </div>
                            )}

                           <button
  type="button"
  onClick={() => {
    setOfferingCard(card);
    setOfferAmountSgh(String(Math.floor(Number(card.priceSgh || 0) * 0.85)));
    setBuyerName(''); setShipStreet(''); setShipUnit(''); setShipCity(''); setShipState('CA'); setShipZip('');
  }}
  style={{
    width: '100%',
    marginTop: '6px',
    padding: '9px',
    background: 'rgba(250, 204, 21, 0.12)',
    color: '#facc15',
    border: '1px solid #facc15',
    borderRadius: '8px',
    fontWeight: '900',
    fontSize: '11px',
    cursor: 'pointer'
  }}
>
  🤝 MAKE ESCROW OFFER
</button>
   

                            <button
                              onClick={() => openManageModal(card)}
                              style={{
                                width: '100%',
                                marginTop: '6px',
                                padding: '6px',
                                background: 'transparent',
                                color: '#666',
                                border: 'none',
                                fontSize: '10px',
                                cursor: 'pointer'
                              }}
                            >
                              Seller? Edit / Cancel Listing
                            </button>
                            <button
                              type="button"
                              onClick={() => { setReportingCard(card); setReportReason('Counterfeit / Fake'); setReportDetails(''); setReportStatusMsg(''); }}
                              style={{
                                width: '100%',
                                marginTop: '2px',
                                padding: '5px',
                                background: 'transparent',
                                color: '#6b7280',
                                border: 'none',
                                fontSize: '10px',
                                cursor: 'pointer'
                              }}
                            >
                              🚩 Flag Listing
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
    

              {/* PAGINATION CONTROLS (SCALES TO 100+ PAGES) */}
              {totalPages > 1 && (
                <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginTop: '28px', padding: '14px', background: '#0a0a0a', border: '1px solid #1e1e1e', borderRadius: '12px' }}>
                  <button
                    disabled={page === 1}
                    onClick={() => goToPage(page - 1)}
                    style={pageBtnStyle(false, page === 1)}
                  >
                    ‹ Prev
                  </button>

                  {getPageNumbers(page, totalPages).map((item, idx) =>
                    item === '...' ? (
                      <span key={`dots-${idx}`} style={{ color: '#555', padding: '0 4px', fontSize: '12px' }}>...</span>
                    ) : (
                      <button
                        key={item}
                        onClick={() => goToPage(item)}
                        style={pageBtnStyle(item === page, false)}
                      >
                        {item}
                      </button>
                    )
                  )}

                  <button
                    disabled={page === totalPages}
                    onClick={() => goToPage(page + 1)}
                    style={pageBtnStyle(false, page === totalPages)}
                  >
                    Next ›
                  </button>

                  {totalPages > 5 && (
                    <form onSubmit={handleJumpSubmit} style={{ display: 'flex', alignItems: 'center', gap: '6px', marginLeft: '8px' }}>
                      <input
                        type="number"
                        min="1"
                        max={totalPages}
                        placeholder={`1–${totalPages}`}
                        value={jumpPage}
                        onChange={e => setJumpPage(e.target.value)}
                        style={{ ...inputStyle, width: '74px', padding: '6px 8px', textAlign: 'center', fontSize: '11px' }}
                      />
                      <button
                        type="submit"
                        style={{ padding: '7px 10px', background: '#1a1a1a', color: '#00d4ff', border: '1px solid #333', borderRadius: '6px', fontSize: '11px', cursor: 'pointer', fontFamily: 'monospace' }}
                      >
                        GO
                      </button>
                    </form>
                  )}
                </div>
              )}
            </>
          )}
        
          {/* BOTTOM AUCTION LEADERBOARD */}
          {auctionLeaderboard.length > 0 && (
            <div style={{ marginTop: '24px', background: '#0a0a0a', border: '1px solid rgba(250, 204, 21, 0.3)', borderRadius: '12px', padding: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '6px' }}>
                <h3 style={{ margin: 0, fontSize: '14px', color: '#facc15' }}>🏆 LIVE AUCTION LEADERBOARD</h3>
                <span style={{ fontSize: '11px', color: '#888' }}>See who&apos;s in the lead • Bids auto-refund if outbid</span>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px', fontFamily: 'monospace' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid #222', color: '#888', textAlign: 'left' }}>
                      <th style={{ padding: '6px' }}>Card</th>
                      <th style={{ padding: '6px' }}>Current Leader</th>
                      <th style={{ padding: '6px' }}>Top Bid</th>
                      <th style={{ padding: '6px' }}>Bids / Likes</th>
                      <th style={{ padding: '6px' }}>Ends In</th>
                      <th style={{ padding: '6px' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auctionLeaderboard.map(row => (
                      <tr key={row._id} style={{ borderBottom: '1px solid #161616' }}>
                        <td style={{ padding: '7px 6px', color: '#fff', fontWeight: 'bold' }}>{row.cardName}</td>
                        <td style={{ padding: '7px 6px', color: row.leader === 'No bids yet' ? '#666' : '#22c55e' }}>
                          <div>{row.leader}</div>
                          {row.leaderAddress && (
                            <div style={{ fontSize: '10px', color: '#00d4ff', wordBreak: 'break-all' }}>{row.leaderAddress}</div>
                          )}
                        </td>
                        <td style={{ padding: '7px 6px', color: '#00ffcc' }}>
                          {Number(row.currentBidSgh || 0) > 0
                            ? `${Number(row.currentBidSgh).toLocaleString()} SGH${formatUsd(row.currentBidSgh)}`
                            : `Start: ${Number(row.startingBidSgh || 0).toLocaleString()} SGH${formatUsd(row.startingBidSgh || 0)}`}
                        </td>
                        <td style={{ padding: '7px 6px', color: '#facc15' }}>🔨 {row.bidCount} • ❤️ {row.likesCount}</td>
                        <td style={{ padding: '7px 6px', color: '#aaa' }}>{formatAuctionCountdown(row.auctionEndsAt)}</td>
                        <td style={{ padding: '7px 6px' }}>
                          <button
                            type="button"
                            onClick={() => openBidModal(row)}
                            style={{ padding: '4px 10px', background: '#facc15', color: '#000', border: 'none', borderRadius: '5px', fontWeight: '900', fontSize: '10px', cursor: 'pointer' }}
                          >
                            BID
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* SECTION 2: SELL */}
      {section === 'SELL' && (
        <form onSubmit={handleSellSubmit} style={{ maxWidth: '460px', margin: '0 auto', background: '#0b0b0b', border: '1px solid #222', padding: '24px', borderRadius: '14px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <h3 style={{ margin: 0, color: '#00d4ff' }}>LIST A CARD FOR SEAGULLCASH</h3>

          <div style={{ display: 'flex', gap: '10px' }}>
            <select
              value={sellForm.game}
              onChange={e => setSellForm({ ...sellForm, game: e.target.value, rarity: '' })}
              style={{ ...inputStyle, flex: 1 }}
            >
              <option value="Yu-Gi-Oh!">Yu-Gi-Oh!</option>
              <option value="Pokemon">Pokemon</option>
              <option value="One Piece">One Piece</option>
              <option value="Magic">Magic</option>
              <option value="Topps / Sports">Topps / Sports</option>
            </select>

            <select
              value={sellForm.rarity}
              onChange={e => setSellForm({ ...sellForm, rarity: e.target.value })}
              required
              style={{ ...inputStyle, flex: 1, borderColor: sellForm.rarity ? '#e879f9' : '#333' }}
            >
              <option value="">Select Rarity...</option>
              {sellGameRarities.map(r => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          </div>

          {sellForm.game === 'Topps / Sports' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px', background: '#070707', border: '1px solid #262626', borderRadius: '10px' }}>
              <div style={{ fontSize: '11px', color: '#facc15', fontWeight: 'bold' }}>⚾ TOPPS / SPORTS DETAILS</div>
              <select
                value={sellForm.sportCategory}
                onChange={e => setSellForm({ ...sellForm, sportCategory: e.target.value })}
                style={inputStyle}
              >
                {SPORT_CATEGORIES.map(sp => (
                  <option key={sp} value={sp}>{sp}</option>
                ))}
              </select>
              <div style={{ display: 'flex', gap: '8px' }}>
                <select
                  value={sellForm.cardType}
                  onChange={e => setSellForm({ ...sellForm, cardType: e.target.value })}
                  style={{ ...inputStyle, flex: 1 }}
                >
                  {SPORT_CARD_TYPES.map(ct => (
                    <option key={ct} value={ct}>Type: {ct}</option>
                  ))}
                </select>
                <select
                  value={sellForm.brand}
                  onChange={e => setSellForm({ ...sellForm, brand: e.target.value })}
                  style={{ ...inputStyle, flex: 1 }}
                >
                  {SPORT_BRANDS.map(br => (
                    <option key={br} value={br}>Brand: {br}</option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <input placeholder="Card Name (e.g. Blue-Eyes White Dragon)" value={sellForm.cardName} onChange={e => setSellForm({ ...sellForm, cardName: e.target.value })} required style={inputStyle} />
          <input placeholder="Image URL (or upload below)" value={sellForm.imageUrl} onChange={e => setSellForm({ ...sellForm, imageUrl: e.target.value })} style={inputStyle} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <label style={{ fontSize: '11px', color: '#aaa' }}>Upload up to 3 Photos (Front, Back, Close-up):</label>
            <input type="file" accept="image/*" multiple onChange={handleImageFile} style={{ fontSize: '11px', color: '#888' }} />
            {(sellForm.imageUrls?.length > 0) && (
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {sellForm.imageUrls.map((src, idx) => (
                  <div key={idx} style={{ position: 'relative', width: '64px', height: '84px', borderRadius: '6px', overflow: 'hidden', border: '1px solid #333' }}>
                    <img src={src} alt={`Photo ${idx + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    <span style={{ position: 'absolute', bottom: 0, left: 0, right: 0, background: 'rgba(0,0,0,0.7)', color: '#00ffcc', fontSize: '9px', textAlign: 'center', padding: '1px 0' }}>
                      {idx === 0 ? 'Front' : idx === 1 ? 'Back' : 'Extra'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSellForm(prev => {
                        const next = (prev.imageUrls || []).filter((_, i) => i !== idx);
                        return { ...prev, imageUrls: next, imageUrl: next[0] || '' };
                      })}
                      style={{ position: 'absolute', top: '2px', right: '2px', width: '18px', height: '18px', borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,0.8)', color: '#ff6b6b', fontSize: '11px', cursor: 'pointer', lineHeight: 1 }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <textarea placeholder="Card Description / Set Code / Edition..." value={sellForm.description} onChange={e => setSellForm({ ...sellForm, description: e.target.value })} style={{ ...inputStyle, minHeight: '65px' }} />

          <div style={{ display: 'flex', gap: '10px' }}>
            <input placeholder="Condition (e.g. Near Mint, LP)" value={sellForm.condition} onChange={e => setSellForm({ ...sellForm, condition: e.target.value })} style={{ ...inputStyle, flex: 1 }} />
            <input placeholder="Grade (Ungraded, 0, or 1-10)" value={sellForm.grade} onChange={e => setSellForm({ ...sellForm, grade: e.target.value })} style={{ ...inputStyle, flex: 1 }} />
          </div>

          <textarea
            placeholder="Condition Explanation (scratches, whitening, centering, foil bleed, etc.)..."
            value={sellForm.conditionNotes}
            onChange={e => setSellForm({ ...sellForm, conditionNotes: e.target.value })}
            style={{ ...inputStyle, minHeight: '60px' }}
          />

          <div style={{ background: 'rgba(250, 204, 21, 0.08)', border: '1px solid rgba(250, 204, 21, 0.35)', borderRadius: '8px', padding: '10px', fontSize: '11px', color: '#facc15', lineHeight: '1.4' }}>
            ⚠️ <strong>ESCROW &amp; SHIPPING NOTICE:</strong> Buyers pay into Seagull Treasury escrow. When your card sells, use <strong>SELLER CHECK</strong> with your Listing Password to view the shipping address and submit USPS tracking. Payout releases once the buyer confirms delivery (or 48 hours after USPS confirms delivery).
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <button
              type="button"
              onClick={() => setSellForm(prev => {
                const p = Number(sghUsdPrice || 0);
                return {
                  ...prev,
                  pricingMode: 'FIXED_SGH',
                  ...(p > 0 && Number(prev.priceUsd) > 0 ? { priceSgh: String(Math.ceil(Number(prev.priceUsd) / p)) } : {}),
                  ...(p > 0 && Number(prev.shippingCostUsd) > 0 ? { shippingCostSgh: String(Math.ceil(Number(prev.shippingCostUsd) / p)) } : {})
                };
              })}
              style={{
                padding: '9px', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', fontSize: '11px',
                background: sellForm.pricingMode !== 'USD_LOCKED' ? '#00d4ff' : '#111',
                color: sellForm.pricingMode !== 'USD_LOCKED' ? '#000' : '#888',
                border: '1px solid #00d4ff'
              }}
            >
              🦅 Fixed SGH Price
            </button>
            <button
              type="button"
              onClick={() => setSellForm(prev => {
                const p = Number(sghUsdPrice || 0);
                return {
                  ...prev,
                  pricingMode: 'USD_LOCKED',
                  ...(p > 0 && Number(prev.priceSgh) > 0 ? { priceUsd: (Number(prev.priceSgh) * p).toFixed(2) } : {}),
                  ...(p > 0 && Number(prev.shippingCostSgh) > 0 ? { shippingCostUsd: (Number(prev.shippingCostSgh) * p).toFixed(2) } : {})
                };
              })}
              style={{
                padding: '9px', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', fontSize: '11px',
                background: sellForm.pricingMode === 'USD_LOCKED' ? '#4ade80' : '#111',
                color: sellForm.pricingMode === 'USD_LOCKED' ? '#000' : '#888',
                border: '1px solid #4ade80'
              }}
            >
              🔒 Lock USD Value
            </button>
          </div>
          {sellForm.pricingMode === 'USD_LOCKED' ? (
            <>
              <div style={{ fontSize: '10px', color: '#4ade80', background: 'rgba(74,222,128,0.08)', border: '1px solid rgba(74,222,128,0.3)', borderRadius: '6px', padding: '7px 9px' }}>
                🔒 <strong>Volatility Lock Active:</strong> Your USD price stays fixed while the SGH amount auto-adjusts live with the XRPL oracle.
              </div>
              <div style={{ display: 'flex', gap: '10px' }}>
                <input type="number" step="0.01" min="0.01" placeholder="Card Price (USD $)" value={sellForm.priceUsd} onChange={e => setSellForm({ ...sellForm, priceUsd: e.target.value })} required style={{ ...inputStyle, flex: 1, borderColor: '#4ade80' }} />
                <input type="number" step="0.01" min="0" placeholder="US Shipping (USD $)" value={sellForm.shippingCostUsd} onChange={e => setSellForm({ ...sellForm, shippingCostUsd: e.target.value })} style={{ ...inputStyle, flex: 1, borderColor: '#4ade80' }} />
              </div>
              {sghUsdPrice && Number(sellForm.priceUsd) > 0 && (
                <div style={{ fontSize: '11px', color: '#00ffcc', marginTop: '-4px' }}>
                  ⚡ Live SGH Equivalent: <strong>{Math.ceil(Number(sellForm.priceUsd) / sghUsdPrice).toLocaleString()} SGH</strong>
                  {Number(sellForm.shippingCostUsd) > 0 ? ` + ${Math.ceil(Number(sellForm.shippingCostUsd) / sghUsdPrice).toLocaleString()} SGH ship` : ' (Free US Shipping)'}
                </div>
              )}
            </>
          ) : (
            <div style={{ display: 'flex', gap: '10px' }}>
              <input type="number" step="any" min="0.000001" placeholder="Card Price (SGH)" value={sellForm.priceSgh} onChange={e => setSellForm({ ...sellForm, priceSgh: e.target.value })} required style={{ ...inputStyle, flex: 1 }} />
              <input type="number" step="any" min="0" placeholder="US Shipping (SGH)" value={sellForm.shippingCostSgh} onChange={e => setSellForm({ ...sellForm, shippingCostSgh: e.target.value })} style={{ ...inputStyle, flex: 1 }} />
            </div>
          )}
          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px', color: '#00d4ff', marginTop: '4px', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={Boolean(sellForm.allowInternational)}
              onChange={e => setSellForm({ ...sellForm, allowInternational: e.target.checked })}
            />
            🌍 Allow International Shipping (Auto flat-rate: $14.99 CA / $16.99 Intl)
          </label>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginTop: "6px" }}>
            {[
              { label: "✉️ $1.50 (1–5 cards)", usd: 1.50 },
              { label: "📦 $4.99 (Tracked ≤100)", usd: 4.99 },
              { label: "📦 $9.99 (Bulk 100+)", usd: 9.99 }
            ].map(tier => (
              <button
                key={tier.usd}
                type="button"
                onClick={() => {
                  const p = Number(sghUsdPrice || 0);
                  if (!p) return alert("Live SGH price loading — try again in a second.");
                  setSellForm(prev => ({
                    ...prev,
                    ...(prev.pricingMode === 'USD_LOCKED'
                      ? { shippingCostUsd: tier.usd.toFixed(2) }
                      : { shippingCostSgh: String(Math.ceil(tier.usd / p)) }),
                    ...(prev.allowInternational ? {
                      shippingCaSgh: String(Math.ceil(14.99 / p)),
                      shippingIntlSgh: String(Math.ceil(16.99 / p))
                    } : {})
                  }));
                }}
                style={{ padding: "5px 9px", background: "rgba(0,212,255,0.12)", color: "#00d4ff", border: "1px solid #00d4ff", borderRadius: "6px", fontSize: "11px", fontWeight: "bold", cursor: "pointer" }}
              >
                {tier.label}
              </button>
            ))}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "4px", marginTop: "6px" }}>
            <label style={{ fontSize: "12px", color: "#94a3b8", fontWeight: "bold" }}>
              📍 Ships From (Country of Origin)
            </label>
            <select
              value={sellForm.sellerCountry || "US"}
              onChange={(e) => setSellForm(prev => ({ ...prev, sellerCountry: e.target.value }))}
              style={{ padding: "8px 10px", background: "#0f172a", color: "#fff", border: "1px solid #334155", borderRadius: "6px", fontSize: "13px" }}
            >
              <option value="US">🇺🇸 United States (US)</option>
              <option value="CA">🇨🇦 Canada (CA)</option>
              <option value="GB">🇬🇧 United Kingdom (GB)</option>
              <option value="JP">🇯🇵 Japan (JP)</option>
              <option value="DE">🇩🇪 Germany (DE)</option>
              <option value="FR">🇫🇷 France (FR)</option>
              <option value="AU">🇦🇺 Australia (AU)</option>
              <option value="CH">🇨🇭 Switzerland (CH)</option>
              <option value="NL">🇳🇱 Netherlands (NL)</option>
              <option value="MX">🇲🇽 Mexico (MX)</option>
            </select>
          </div>
          {sellForm.allowInternational && (
            <div style={{ background: "#0b0b0b", border: "1px solid #1f2937", borderRadius: "8px", padding: "10px", marginTop: "6px", display: "flex", flexDirection: "column", gap: "8px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <span style={{ fontSize: "11px", color: "#00d4ff", fontWeight: "bold" }}>Optional: Lock CA / Intl SGH Rates (blank = auto-calc at checkout)</span>
                <button
                  type="button"
                  onClick={() => {
                    const p = Number(sghUsdPrice || 0);
                    if (!p) return alert("Live SGH price loading — try again in a second.");
                    setSellForm(prev => ({
                      ...prev,
                      shippingCostSgh: String(Math.ceil(4.99 / p)),
                      shippingCaSgh: String(Math.ceil(14.99 / p)),
                      shippingIntlSgh: String(Math.ceil(16.99 / p))
                    }));
                  }}
                  style={{ padding: "5px 10px", background: "rgba(0,212,255,0.15)", color: "#00d4ff", border: "1px solid #00d4ff", borderRadius: "6px", fontSize: "11px", fontWeight: "bold", cursor: "pointer" }}
                >
                  ⚡ Autofill All Live Rates ($4.99 US / $14.99 CA / $16.99 Intl)
                </button>
              </div>
              <div style={{ display: "flex", gap: "8px" }}>
                <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "4px" }}>
                  <label style={{ fontSize: "11px", color: "#aaa" }}>CA Shipping (SGH)</label>
                  <input
                    type="number"
                    placeholder="Auto ($14.99)"
                    value={sellForm.shippingCaSgh || ""}
                    onChange={e => setSellForm({ ...sellForm, shippingCaSgh: e.target.value })}
                    style={inputStyle}
                  />
                </div>
                <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "4px" }}>
                  <label style={{ fontSize: "11px", color: "#aaa" }}>Intl Shipping (SGH)</label>
                  <input
                    type="number"
                    placeholder="Auto ($16.99)"
                    value={sellForm.shippingIntlSgh || ""}
                    onChange={e => setSellForm({ ...sellForm, shippingIntlSgh: e.target.value })}
                    style={inputStyle}
                  />
                </div>
              </div>
            </div>
          )}
          {sghUsdPrice && (() => {
            const isLocked = sellForm.pricingMode === 'USD_LOCKED';
            const cardUsd = isLocked ? Number(sellForm.priceUsd || 0) : Number(sellForm.priceSgh || 0) * sghUsdPrice;
            const shipUsd = isLocked ? Number(sellForm.shippingCostUsd || 0) : Number(sellForm.shippingCostSgh || 0) * sghUsdPrice;
            const totalUsd = cardUsd + shipUsd;
            const cardSgh = isLocked ? (cardUsd > 0 ? Math.ceil(cardUsd / sghUsdPrice) : 0) : Number(sellForm.priceSgh || 0);
            const shipSgh = isLocked ? (shipUsd > 0 ? Math.ceil(shipUsd / sghUsdPrice) : 0) : Number(sellForm.shippingCostSgh || 0);
            const totalSgh = cardSgh + shipSgh;
            if (totalSgh <= 0 && totalUsd <= 0) return null;
            return (
              <div style={{ fontSize: '11px', color: '#4ade80', marginTop: '-4px', background: 'rgba(74,222,128,0.06)', border: '1px solid rgba(74,222,128,0.25)', borderRadius: '6px', padding: '8px 10px' }}>
                <div>
                  🪙 <strong>US Total:</strong> {totalSgh.toLocaleString()} SGH{' '}
                  {shipSgh > 0 ? `(Includes ${shipSgh.toLocaleString()} SGH US Shipping)` : '(Free US Shipping)'}
                </div>
                {(isLocked || showSellUsd) && (
                  <div style={{ color: '#00ffcc', marginTop: '4px' }}>
                    {isLocked ? '🔒 Locked RLUSD/USD:' : '💵 Est. RLUSD/USD:'}{' '}
                    Card <strong>${cardUsd.toFixed(2)}</strong>
                    {shipUsd > 0 ? ` + Ship ${shipUsd.toFixed(2)}` : ''} •{' '}
                    Total <strong>${totalUsd.toFixed(2)}</strong>
                  </div>
                )}
                {!isLocked && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px', color: '#aaa', fontSize: '11px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={showSellUsd} onChange={e => setShowSellUsd(e.target.checked)} />
                    Show RLUSD / USD estimate
                  </label>
                )}
              </div>
            );
          })()}

          <input placeholder="Your XRPL Payout Address (r...)" value={sellForm.sellerPayoutAddress} onChange={e => setSellForm({ ...sellForm, sellerPayoutAddress: e.target.value })} required style={inputStyle} />
          <input placeholder="Your Email / X Handle (for shipping contact)" value={sellForm.sellerContact} onChange={e => setSellForm({ ...sellForm, sellerContact: e.target.value })} required style={inputStyle} />
                    
           <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px', borderRadius: '8px', background: 'rgba(250, 204, 21, 0.06)', border: '1px solid rgba(250, 204, 21, 0.25)' }}>
            <label style={{ fontSize: '11px', color: '#facc15', fontWeight: 'bold' }}>Listing Format:</label>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                onClick={() => setSellForm(prev => ({ ...prev, listingType: 'FIXED' }))}
                style={{ flex: 1, padding: '8px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontWeight: 'bold', background: sellForm.listingType !== 'AUCTION' ? '#00ffcc' : '#222', color: sellForm.listingType !== 'AUCTION' ? '#000' : '#aaa' }}
              >
                Buy Now / Fixed
              </button>
              <button
                type="button"
                onClick={() => setSellForm(prev => ({ ...prev, listingType: 'AUCTION', pricingMode: 'FIXED_SGH', auctionDuration: prev.auctionDuration || '7D' }))}
                style={{ flex: 1, padding: '8px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontWeight: 'bold', background: sellForm.listingType === 'AUCTION' ? '#facc15' : '#222', color: sellForm.listingType === 'AUCTION' ? '#000' : '#aaa' }}
              >
                🔨 SGH Auction
              </button>
            </div>
            {sellForm.listingType === 'AUCTION' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '6px' }}>
                <input type="number" step="any" placeholder="Starting Bid (SGH)" value={sellForm.startingBidSgh || ''} onChange={e => setSellForm({ ...sellForm, startingBidSgh: e.target.value, priceSgh: e.target.value })} required style={inputStyle} />
                <input type="number" step="any" placeholder="Min Bid Increment (SGH, optional — default 5%)" value={sellForm.minBidIncrementSgh || ''} onChange={e => setSellForm({ ...sellForm, minBidIncrementSgh: e.target.value })} style={inputStyle} />
                <input type="number" step="any" placeholder="Optional Buy It Now Price (SGH)" value={sellForm.buyItNowSgh || ''} onChange={e => setSellForm({ ...sellForm, buyItNowSgh: e.target.value })} style={inputStyle} />
                {(Number(sellForm.startingBidSgh) > 0 || Number(sellForm.buyItNowSgh) > 0) && (
                  <div style={{ fontSize: '11px', color: '#00ffcc', background: 'rgba(0, 255, 204, 0.08)', border: '1px solid rgba(0, 255, 204, 0.25)', padding: '7px 9px', borderRadius: '6px' }}>
                    {/* Auction RLUSD/USD Preview */}
                    {Number(sellForm.startingBidSgh) > 0 && (
                      <div>💵 Starting Bid: <strong>{Number(sellForm.startingBidSgh).toLocaleString()} SGH</strong>{formatUsd(sellForm.startingBidSgh) || ' (Est. RLUSD/USD loading...)'}</div>
                    )}
                    {Number(sellForm.minBidIncrementSgh) > 0 && (
                      <div>📈 Min Increment: <strong>{Number(sellForm.minBidIncrementSgh).toLocaleString()} SGH</strong>{formatUsd(sellForm.minBidIncrementSgh)}</div>
                    )}
                    {Number(sellForm.buyItNowSgh) > 0 && (
                      <div>⚡ Buy It Now: <strong>{Number(sellForm.buyItNowSgh).toLocaleString()} SGH</strong>{formatUsd(sellForm.buyItNowSgh)}</div>
                    )}
                  </div>
                )}
                <label style={{ fontSize: '11px', color: '#aaa' }}>Auction Duration (2-min anti-snipe enabled):</label>
                <select value={sellForm.auctionDuration || '7D'} onChange={e => setSellForm({ ...sellForm, auctionDuration: e.target.value, auctionEndsAt: e.target.value === 'CUSTOM' ? (sellForm.auctionEndsAt || '') : '' })} style={inputStyle}>
                  <option value="24H">24 Hours</option>
                  <option value="3D">3 Days</option>
                  <option value="7D">7 Days (1 Week)</option>
                  <option value="14D">14 Days</option>
                  <option value="30D">30 Days (1 Month)</option>
                  <option value="CUSTOM">Custom End Date & Time</option>
                </select>
                {sellForm.auctionDuration === 'CUSTOM' && (
                  <input type="datetime-local" value={sellForm.auctionEndsAt || ''} onChange={e => setSellForm({ ...sellForm, auctionEndsAt: e.target.value })} required style={inputStyle} />
                )}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <label style={{ fontSize: '11px', color: '#aaa' }}>Listing Duration:</label>
            <select
              value={sellForm.expirationOption}
              onChange={e => {
                const val = e.target.value;
                setSellForm({ ...sellForm, expirationOption: val });
                if (val === 'NEVER' && (bioSupported || hasVaultBiometrics)) {
                  setUseBioForSell(true);
                }
              }}
              style={{ ...inputStyle, borderColor: sellForm.expirationOption === 'NEVER' ? '#00ffcc' : '#333' }}
            >
              <option value="1W">1 Week (7 Days)</option>
              <option value="1M">1 Month (30 Days)</option>
              <option value="6M">6 Months (180 Days)</option>
              <option value="1Y">1 Year (365 Days)</option>
              {(bioSupported || hasVaultBiometrics) && (
                <option value="NEVER">Never Expire (Requires Biometrics)</option>
              )}
            </select>
          </div>

          {(bioSupported || hasVaultBiometrics) && (
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px', color: '#00ffcc', background: 'rgba(0,255,204,0.08)', border: '1px solid rgba(0,255,204,0.3)', padding: '10px', borderRadius: '8px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={useBioForSell}
                onChange={e => {
                  const checked = e.target.checked;
                  setUseBioForSell(checked);
                  if (!checked && sellForm.expirationOption === 'NEVER') {
                    setSellForm(prev => ({ ...prev, expirationOption: '1M' }));
                  }
                }}
              />
              <span>
                🪪 <strong>Enable Biometrics / Passkey</strong> (Opt-in — you can also set a backup password below)
              </span>
            </label>
          )}

          <input
            type="password"
            minLength={6}
            placeholder={
              useBioForSell && (bioSupported || hasVaultBiometrics)
                ? 'Optional Backup Password (Min 6 chars — recommended)'
                : 'Create Listing Password (Min 6 chars — Edit / Sales / Tracking)'
            }
            value={sellForm.listingPassword}
            onChange={e => setSellForm({ ...sellForm, listingPassword: e.target.value })}
            required={!(useBioForSell && (bioSupported || hasVaultBiometrics))}
            style={{ ...inputStyle, borderColor: '#00d4ff' }}
          />


          <button type="submit" style={{ padding: '14px', background: '#00d4ff', color: '#000', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>
            SUBMIT LISTING
          </button>
          {sellMsg && <p style={{ fontSize: '12px', textAlign: 'center', color: sellMsg.includes('✅') ? '#00ffcc' : '#ff4444' }}>{sellMsg}</p>}
        </form>
      )}

      {/* SECTION 3: TRACK ORDER (WITH BUYER CONFIRMATION & DISPUTE ESCROW CONTROLS) */}
      {section === 'TRACK' && (
        <div style={{ maxWidth: '540px', margin: '0 auto', background: '#0b0b0b', border: '1px solid #222', padding: '24px', borderRadius: '14px' }}>
          <h3 style={{ marginTop: 0, color: '#facc15' }}>🚚 TRACK/OFFERS</h3>
                    <div style={{ fontSize: '11px', color: '#aaa', marginBottom: '6px' }}>
            Enter your <strong>6-digit transaction memo</strong> from checkout to check status, or unlock directly with Biometrics:
          </div>

          <form onSubmit={handleTrackOrder} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
            <input
              placeholder="6-Digit Memo (e.g. 931487)"
              value={trackMemo}
              onChange={e => setTrackMemo(e.target.value)}
              required
              style={{ ...inputStyle, flex: '1 1 180px' }}
            />
            <button
              type="submit"
              style={{ flex: '1 1 110px', padding: '11px 18px', background: '#facc15', color: '#000', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer' }}
            >
              LOOKUP MEMO
            </button>
          </form>

          {(bioSupported || hasVaultBiometrics) && (() => {
            const savedMemos = JSON.parse(localStorage.getItem('tcg_bio_orders') || '[]');
            return (
              <div style={{ marginBottom: '16px' }}>
                <button
                  type="button"
                  onClick={handleBuyerBioLookup}
                  style={{
                    width: '100%',
                    padding: '11px',
                    background: 'rgba(0, 255, 204, 0.12)',
                    color: '#00ffcc',
                    border: '1px solid #00ffcc',
                    borderRadius: '8px',
                    fontWeight: '900',
                    fontSize: '11px',
                    cursor: 'pointer'
                  }}
                >
                  🪪 UNLOCK MY ORDER WITH BIOMETRICS
                </button>
                {savedMemos.length > 1 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px', alignItems: 'center' }}>
                    <span style={{ fontSize: '10px', color: '#888' }}>Saved Orders:</span>
                    {savedMemos.slice(0, 8).map(m => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => { setTrackMemo(m); fetchTrackedOrder(m); }}
                        style={{
                          padding: '4px 8px',
                          background: trackMemo === m ? '#00ffcc' : '#141414',
                          color: trackMemo === m ? '#000' : '#00ffcc',
                          border: '1px solid #00ffcc',
                          borderRadius: '6px',
                          fontSize: '10px',
                          fontWeight: 'bold',
                          cursor: 'pointer'
                        }}
                      >
                        #{m}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}


          {trackError && <p style={{ color: '#ff4444', fontSize: '12px' }}>❌ {trackError}</p>}

          {trackedOrder && (
            <div style={{ background: '#050505', border: `1px solid ${trackedOrder.status === 'DISPUTED' ? '#ff4444' : trackedOrder.status === 'REFUNDED' ? '#facc15' : '#222'}`, borderRadius: '10px', padding: '16px', fontSize: '12px', lineHeight: '1.6' }}>
              {trackedOrder.status === 'DISPUTED' ? (
                <div style={{ background: 'rgba(255,68,68,0.12)', border: '1px solid #ff4444', borderRadius: '8px', padding: '10px', marginBottom: '14px', color: '#ff6b6b', fontSize: '11px' }}>
                  🛡️ <strong>ESCROW FROZEN (DISPUTE OPEN):</strong> Funds are locked in Seagull Treasury while admin reviews this order.
                  {trackedOrder.disputeReason && <div style={{ marginTop: '4px', color: '#fca5a5' }}>Reason: "{trackedOrder.disputeReason}"</div>}
                </div>
              ) : trackedOrder.status === 'REFUNDED' ? (
                <div style={{ background: 'rgba(250,204,21,0.12)', border: '1px solid #facc15', borderRadius: '8px', padding: '10px', marginBottom: '14px', color: '#facc15', fontSize: '11px' }}>
                  ↩️ <strong>ORDER REFUNDED:</strong> Escrow dispute resolved in buyer's favor.
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '6px', marginBottom: '16px' }}>
                  {ORDER_STEPS.map((step, i) => {
                    const done = i <= activeStepIndex;
                    return (
                      <div key={step.key} style={{ textAlign: 'center' }}>
                        <div style={{ height: '5px', borderRadius: '4px', background: done ? '#00ffcc' : '#222', marginBottom: '6px' }} />
                        <div style={{ fontSize: '9px', color: done ? '#00ffcc' : '#555', fontWeight: done ? 'bold' : 'normal' }}>
                          {step.label}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div><strong>Order Memo:</strong> <span style={{ color: '#facc15' }}>{trackedOrder.memo}</span></div>
              <div>
                <strong>Card:</strong> {trackedOrder.cardName}
                {trackedOrder.rarity ? ` (${trackedOrder.rarity})` : ''}
              </div>
              <div><strong>Total:</strong> {Number(trackedOrder.expectedAmountSgh).toLocaleString()} SeagullCash</div>
              <div>
                <strong>Status:</strong>{' '}
                <span style={{ color: trackedOrder.status === 'DISPUTED' ? '#ff4444' : trackedOrder.status === 'REFUNDED' ? '#facc15' : '#00ffcc', fontWeight: 'bold' }}>
                  {trackedOrder.status}
                </span>
              </div>
              <div><strong>Carrier:</strong> {trackedOrder.carrier || 'USPS'}</div>
              {(() => {
                const eta = getEstimatedDelivery(trackedOrder);
                return eta ? (
                  <div>
                    <strong>{eta.label}:</strong>{' '}
                    <span style={{ color: eta.color, fontWeight: 'bold' }}>{eta.value}</span>
                  </div>
                ) : null;
              })()}
              <div style={{ marginTop: '6px' }}>
                <strong>Tracking Number:</strong>{' '}
                {trackedOrder.trackingNumber ? (
                  <a
                    href={getTrackingUrl(trackedOrder.trackingNumber, trackedOrder.isInternational)}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: '#00d4ff', textDecoration: 'underline', fontWeight: 'bold' }}
                  >
                    {trackedOrder.trackingNumber} (Track Package →)
                  </a>
                ) : (
                  <span style={{ color: '#888' }}>Pending shipment</span>
                )}
              </div>
              {(trackedOrder.trackingStatus || trackedOrder.trackingSummary) && (
                <div style={{ marginTop: '8px', padding: '8px 10px', borderRadius: '6px', background: 'rgba(0, 212, 255, 0.08)', border: '1px solid rgba(0, 212, 255, 0.25)', fontSize: '0.88em' }}>
                  <div>
                    <strong>Live Carrier Status:</strong>{' '}
                    <span style={{ color: trackedOrder.trackingStatus === 'DELIVERED' ? '#22c55e' : '#00d4ff', fontWeight: 'bold' }}>
                      {String(trackedOrder.trackingStatus || 'IN_TRANSIT').replace(/_/g, ' ')}
                    </span>
                  </div>
                  {trackedOrder.trackingSummary && (
                    <div style={{ marginTop: '3px', opacity: 0.9 }}>{trackedOrder.trackingSummary}</div>
                  )}
                  {trackedOrder.estimatedDelivery && trackedOrder.trackingStatus !== 'DELIVERED' && (
                    <div style={{ marginTop: '3px', opacity: 0.8 }}>
                      <strong>ETA:</strong> {new Date(trackedOrder.estimatedDelivery).toLocaleDateString()}
                    </div>
                  )}
                </div>
              )}

              {(trackedOrder.status === 'COMPLETED' || trackedOrder.payoutSent || trackedOrder.payoutFailed) && (
                <div style={{ marginTop: '8px' }}>
                  <strong>Escrow Payout:</strong>{' '}
                  {trackedOrder.payoutSent && trackedOrder.payoutTxHash && trackedOrder.payoutTxHash !== 'HOUSE_LISTING_TREASURY' ? (
                    <a
                      href={`https://xrpscan.com/tx/${trackedOrder.payoutTxHash}`}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: '#4ade80', textDecoration: 'underline', fontWeight: 'bold' }}
                    >
                      ✅ Released on XRPL (View TX →)
                    </a>
                  ) : trackedOrder.payoutSent ? (
                    <span style={{ color: '#4ade80', fontWeight: 'bold' }}>✅ Settled (Treasury)</span>
                  ) : trackedOrder.payoutFailed ? (
                    <span style={{ color: '#ff4444' }}>⚠️ Payout failed ({trackedOrder.payoutError})</span>
                  ) : (
                    <span style={{ color: '#facc15' }}>⏳ Sending SeagullCash on XRPL...</span>
                  )}
                </div>
              )}

              {trackedOrder.status === 'DELIVERED' && trackedOrder.escrowReleaseAt && (
                <div style={{ marginTop: '10px', padding: '8px', background: 'rgba(250,204,21,0.08)', border: '1px solid rgba(250,204,21,0.3)', borderRadius: '6px', fontSize: '11px', color: '#facc15' }}>
                  ⏱️ <strong>48-Hour Inspection Window:</strong> Escrow auto-releases after{' '}
                  {new Date(trackedOrder.escrowReleaseAt).toLocaleString()} if no dispute is filed.
                </div>
              )}

              {trackedOrders.length > 1 && (
                <div style={{ marginTop: '14px', paddingTop: '12px', borderTop: '1px solid #222' }}>
                  <div style={{ fontSize: '11px', color: '#facc15', fontWeight: 'bold', marginBottom: '8px' }}>
                    📦 CART PACKAGES ({trackedOrders.length} Sellers — Check off received packages to release funds):
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {trackedOrders.map(pkg => {
                      const canConfirmPkg = ['SHIPPED', 'DELIVERED'].includes(pkg.status) && !pkg.payoutSent;
                      const checked = selectedConfirmIds.includes(pkg._id);
                      return (
                        <div key={pkg._id} style={{ background: '#0b0b0b', border: `1px solid ${checked ? '#4ade80' : '#222'}`, borderRadius: '8px', padding: '10px', fontSize: '11px' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: canConfirmPkg ? 'pointer' : 'default' }}>
                              {canConfirmPkg && (
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setSelectedConfirmIds(prev =>
                                      prev.includes(pkg._id) ? prev.filter(id => id !== pkg._id) : [...prev, pkg._id]
                                    )
                                  }
                                  style={{ width: '15px', height: '15px', accentColor: '#4ade80' }}
                                />
                              )}
                              <strong style={{ color: '#fff' }}>#{pkg.memo}: {pkg.cardName}</strong>
                            </label>
                            <span style={{ color: pkg.status === 'COMPLETED' ? '#4ade80' : pkg.status === 'DISPUTED' ? '#ff4444' : '#00ffcc', fontWeight: 'bold' }}>
                              {pkg.status} ({Number(pkg.expectedAmountSgh).toLocaleString()} SGH)
                            </span>
                          </div>
                          {pkg.items && pkg.items.length > 1 && (
                            <div style={{ marginTop: '4px', color: '#aaa', fontSize: '10px' }}>
                              Cards: {pkg.items.map(it => it.cardName).join(', ')}
                            </div>
                          )}
                          <div style={{ marginTop: '4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <div>
                              {pkg.trackingNumber ? (
                                <a
                                  href={getTrackingUrl(pkg.trackingNumber, pkg.isInternational)}
                                  target="_blank"
                                  rel="noreferrer"
                                  style={{ color: '#00d4ff', textDecoration: 'underline' }}
                                >
                                  Track: {pkg.trackingNumber} →
                                </a>
                              ) : (
                                <span style={{ color: '#777' }}>Tracking pending</span>
                              )}
                            </div>
                            {['PAID', 'SHIPPED', 'DELIVERED'].includes(pkg.status) && !pkg.payoutSent && (
                              <button
                                type="button"
                                onClick={() => { setDisputeTargetId(pkg._id); setShowDisputeBox(true); }}
                                style={{ padding: '4px 8px', background: '#2a1215', color: '#ff6b6b', border: '1px solid #ff4444', borderRadius: '5px', fontSize: '10px', cursor: 'pointer' }}
                              >
                                ⚠️ Dispute This Package
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* BUYER ESCROW ACTION BOX (CONFIRM DELIVERY OR OPEN DISPUTE) */}
              {trackedOrders.some(o => ['PAID', 'SHIPPED', 'DELIVERED'].includes(o.status) && !o.payoutSent) && (
                <div style={{ marginTop: '14px', paddingTop: '14px', borderTop: '1px solid #222' }}>
                  <div style={{ fontSize: '11px', color: '#aaa', marginBottom: '8px' }}>
                    <strong>Buyer Escrow Controls</strong>{!buyerBioUnlocked && ' (requires your 6-character Buyer Code or Biometrics):'}
                  </div>
                  
                     {trackedOrder.biometricsBound && hasLocalTcgPasskey('buyer', trackedOrder.memo) && (
                 <div style={{ fontSize: '11px', color: '#00ffcc', background: 'rgba(0,255,204,0.08)', border: '1px solid rgba(0,255,204,0.3)', borderRadius: '6px', padding: '8px', marginBottom: '8px' }}>
                   {buyerBioUnlocked ? (
                     <span>✅ <strong>Biometrics Unlocked:</strong> Ready to confirm delivery or dispute below (6-char code optional).</span>
                   ) : (
                     <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                       <span>🪪 <strong>Passkey Linked:</strong> Unlock with biometrics or use your 6-char code.</span>
                       <button
                         type="button"
                         onClick={handleBuyerBioUnlock}
                         style={{ padding: '6px 10px', background: '#00ffcc', color: '#000', border: 'none', borderRadius: '6px', fontWeight: '900', fontSize: '10px', cursor: 'pointer' }}
                       >
                         🪪 UNLOCK ORDER
                       </button>
                     </div>
                   )}
                 </div>
               )}

                  {!buyerBioUnlocked && (
<input
                    placeholder="Enter Buyer Confirmation Code (e.g. A4F91C)"
                    value={buyerActionCode}
                    onChange={e => setBuyerActionCode(e.target.value.toUpperCase())}
                    style={{ ...inputStyle, marginBottom: '8px', borderColor: '#00ffcc' }}
                  />
)}

                                  {['SHIPPED', 'DELIVERED'].includes(trackedOrder.status) && (
                    <div style={{ background: '#0b0b0b', border: '1px solid #222', borderRadius: '8px', padding: '10px', marginBottom: '10px' }}>
                      <div style={{ fontSize: '11px', color: '#facc15', fontWeight: 'bold', marginBottom: '6px' }}>
                        Rate Seller (1–5 Stars):
                      </div>
                      <div style={{ display: 'flex', gap: '6px', marginBottom: '8px' }}>
                        {[1, 2, 3, 4, 5].map(n => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setBuyerStars(n)}
                            style={{
                              flex: 1,
                              padding: '7px 4px',
                              background: buyerStars >= n ? 'rgba(250,204,21,0.18)' : '#141414',
                              color: buyerStars >= n ? '#facc15' : '#666',
                              border: `1px solid ${buyerStars >= n ? '#facc15' : '#2a2a2a'}`,
                              borderRadius: '6px',
                              fontWeight: 'bold',
                              fontSize: '12px',
                              cursor: 'pointer'
                            }}
                          >
                            {n}★
                          </button>
                        ))}
                      </div>
                      <input
                        placeholder="Optional short note (fast shipping, accurate condition...)"
                        value={buyerReviewNote}
                        onChange={e => setBuyerReviewNote(e.target.value)}
                        maxLength={240}
                        style={{ ...inputStyle, fontSize: '11px', padding: '8px 10px' }}
                      />
                    </div>
                  )}


                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {['SHIPPED', 'DELIVERED'].includes(trackedOrder.status) && (
                      <button
                        type="button"
                        onClick={handleBuyerConfirmDelivery}
                        style={{ flex: 1, padding: '10px', background: '#4ade80', color: '#000', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '11px' }}
                      >
                        ✅ CONFIRM RECEIVED &amp; RELEASE FUNDS
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowDisputeBox(prev => !prev)}
                      style={{ padding: '10px 14px', background: '#2a1215', color: '#ff6b6b', border: '1px solid #ff4444', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '11px' }}
                    >
                      ⚠️ {showDisputeBox ? 'CANCEL DISPUTE' : 'OPEN DISPUTE'}
                    </button>
                  </div>

                  {showDisputeBox && (
                    <form onSubmit={handleBuyerOpenDispute} style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <textarea
                        placeholder="Describe the issue (wrong card, counterfeit, severe damage, never arrived)..."
                        value={disputeReason}
                        onChange={e => setDisputeReason(e.target.value)}
                        required
                        style={{ ...inputStyle, minHeight: '65px', borderColor: '#ff4444' }}
                      />
                      <button
                        type="submit"
                        style={{ padding: '10px', background: '#ff4444', color: '#fff', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '11px' }}
                      >
                        🛡️ FREEZE ESCROW &amp; SUBMIT DISPUTE
                      </button>
                    </form>
                  )}

                  {buyerActionMsg && (
                    <p style={{ margin: '10px 0 0 0', fontSize: '11px', color: buyerActionMsg.includes('❌') ? '#ff4444' : '#4ade80' }}>
                      {buyerActionMsg}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
           {/* BUYER ESCROW OFFERS & CREDIT BALANCE */}
<div style={{ marginTop: '20px', paddingTop: '16px', borderTop: '1px solid #222' }}>
  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
    <h4 style={{ margin: 0, color: '#00ffcc' }}>🤝 MY ESCROW OFFERS</h4>
    <div style={{ display: 'flex', gap: '6px' }}>
      {(bioSupported || hasVaultBiometrics) && (
        <button type="button" onClick={() => handleLoadMyOffers({ useBio: true })} style={{ padding: '6px 10px', background: 'rgba(0,255,204,0.12)', color: '#00ffcc', border: '1px solid #00ffcc', borderRadius: '6px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer' }}>
          🪪 UNLOCK OFFERS
        </button>
      )}
      <button type="button" onClick={() => handleLoadMyOffers({ useBio: false })} style={{ padding: '6px 10px', background: '#1a1a1a', color: '#facc15', border: '1px solid #333', borderRadius: '6px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer' }}>
        REFRESH
      </button>
    </div>
  </div>

  {(escrowCreditSgh > 0 || escrowCreditRlusd > 0) && (
    <div style={{ background: 'rgba(0,255,204,0.08)', border: '1px solid #00ffcc', borderRadius: '8px', padding: '10px 12px', marginBottom: '12px', fontSize: '12px' }}>
      <div style={{ color: '#00ffcc', fontWeight: 'bold' }}>🔒 SAFE IN ESCROW CREDIT:</div>
      {escrowCreditSgh > 0 && <div style={{ color: '#fff', fontSize: '14px', fontWeight: '900' }}>{escrowCreditSgh.toLocaleString()} SeagullCash{formatUsd(escrowCreditSgh)}</div>}
      {escrowCreditRlusd > 0 && <div style={{ color: '#4ade80', fontSize: '14px', fontWeight: '900' }}>${escrowCreditRlusd.toFixed(2)} RLUSD</div>}
      <div style={{ fontSize: '10px', color: '#aaa', marginTop: '2px' }}>Cancel anytime or if seller rejects → 100% auto-returns to your XRPL wallet.</div>
    </div>
  )}

  {offerActionMsg && <p style={{ fontSize: '11px', color: offerActionMsg.includes('❌') ? '#ff4444' : '#4ade80' }}>{offerActionMsg}</p>}

  {buyerOffers.map(off => (
    <div key={off._id} style={{ background: '#050505', border: '1px solid #222', borderRadius: '8px', padding: '10px', marginBottom: '8px', fontSize: '11px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', marginBottom: '4px' }}>
        <span style={{ color: '#fff' }}>#{off.memo} — {off.cardName}</span>
        <span style={{ color: off.status === 'FUNDED' ? '#00ffcc' : off.status === 'ACCEPTED' ? '#4ade80' : '#facc15' }}>{off.status}</span>
      </div>
      <div style={{ color: '#aaa' }}>
        Offer: {Number(off.offerCardSgh).toLocaleString()} SGH + {Number(off.shippingCostSgh).toLocaleString()} SGH ship
        {off.paymentCurrency === 'RLUSD' ? ` ($${Number(off.expectedAmountRlusd).toFixed(2)} RLUSD)` : ''}
      </div>
      {off.refundSent && off.refundTxHash && (
        <div style={{ marginTop: '4px' }}>
          <a href={`https://xrpscan.com/tx/${off.refundTxHash}`} target="_blank" rel="noreferrer" style={{ color: '#4ade80', textDecoration: 'underline' }}>
            ✅ 100% Refunded on XRPL →
          </a>
        </div>
      )}
      {['WAITING_FOR_DEPOSIT', 'FUNDED'].includes(off.status) && (
        <button
          type="button"
          onClick={() => handleCancelOffer(off)}
          style={{ marginTop: '8px', padding: '6px 10px', background: '#2a1215', color: '#ff6b6b', border: '1px solid #ff4444', borderRadius: '6px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer' }}
        >
          ✕ CANCEL OFFER &amp; REFUND
        </button>
      )}
    </div>
  ))}
</div>

        </div>
      )}

      {/* SECTION 4: SELLER CHECK / PAID ORDERS PORTAL */}
      {section === 'SELLER_CHECK' && (
        <div style={{ maxWidth: '560px', margin: '0 auto', background: '#0b0b0b', border: '1px solid #222', padding: '24px', borderRadius: '14px' }}>
          <h3 style={{ marginTop: 0, color: '#a855f7' }}>🔐 SELLER SALES &amp; PAYOUT CHECK</h3>
          <p style={{ fontSize: '11px', color: '#888', marginTop: 0, lineHeight: '1.5' }}>
            Enter your XRPL Payout Address and Listing Password to verify paid escrow orders, unlock buyer shipping addresses, and submit USPS tracking numbers.
          </p>

          <form onSubmit={handleSellerCheck} style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
            <input
              placeholder="Your XRPL Payout Address (r...)"
              value={sellerAddr}
              onChange={e => setSellerAddr(e.target.value)}
              required
              style={inputStyle}
            />
            <input
              type="password"
              placeholder="Your Listing Password"
              value={sellerPass}
              onChange={e => setSellerPass(e.target.value)}
              required
              style={{ ...inputStyle, borderColor: '#a855f7' }}
            />
            <button type="submit" style={{ padding: '12px', background: '#a855f7', color: '#000', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>
              CHECK MY LISTINGS &amp; SALES
            </button>
             {(bioSupported || hasVaultBiometrics) && (
              <button
                type="button"
                onClick={handleSellerBioCheck}
                style={{
                  padding: '12px',
                  background: 'rgba(0, 255, 204, 0.12)',
                  color: '#00ffcc',
                  border: '1px solid #00ffcc',
                  borderRadius: '8px',
                  fontWeight: '900',
                  cursor: 'pointer'
                }}
              >
                🪪 UNLOCK WITH BIOMETRICS / PASSKEY
              </button>
            )}

          </form>

          {sellerErr && <p style={{ color: '#ff4444', fontSize: '12px' }}>❌ {sellerErr}</p>}
          {trackingMsg && <p style={{ color: trackingMsg.includes('✅') ? '#4ade80' : '#ff4444', fontSize: '12px' }}>{trackingMsg}</p>}



          {sellerResult && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ fontSize: '12px', color: '#4ade80', fontWeight: 'bold' }}>
                ✅ Verified: {sellerResult.paidOrders.length} Paid Order(s) • {sellerResult.activeListings.length} Active Listing(s)
              </div>
    
              {(bioSupported || hasVaultBiometrics) && sellerPass && !sellerBioKey && (
                <div style={{ background: '#050505', border: '1px solid rgba(0,255,204,0.35)', borderRadius: '8px', padding: '10px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <button
                    type="button"
                    onClick={handleLinkSellerBiometrics}
                    style={{ padding: '9px', background: 'rgba(0,255,204,0.14)', color: '#00ffcc', border: '1px solid #00ffcc', borderRadius: '6px', fontWeight: 'bold', fontSize: '11px', cursor: 'pointer' }}
                  >
                    🪪 LINK BIOMETRICS / PASSKEY TO THESE LISTINGS
                  </button>
                  {sellerLinkMsg && (
                    <div style={{ fontSize: '11px', color: sellerLinkMsg.includes('✅') ? '#4ade80' : '#ff4444' }}>
                      {sellerLinkMsg}
                    </div>
                  )}
                </div>
              )}


             {sellerResult.incomingOffers?.length > 0 && (
  <div style={{ background: '#050505', border: '1px solid #facc15', borderRadius: '10px', padding: '12px' }}>
    <div style={{ color: '#facc15', fontWeight: 'bold', fontSize: '12px', marginBottom: '8px' }}>
      🤝 INCOMING FUNDED OFFERS ({sellerResult.incomingOffers.length})
    </div>
    {sellerOfferMsg && <p style={{ fontSize: '11px', color: sellerOfferMsg.includes('❌') ? '#ff4444' : '#4ade80' }}>{sellerOfferMsg}</p>}
    {sellerResult.incomingOffers.map(off => (
      <div key={off._id} style={{ background: '#0b0b0b', border: '1px solid #222', borderRadius: '8px', padding: '10px', marginBottom: '8px', fontSize: '11px' }}>
        <div style={{ fontWeight: 'bold', color: '#fff' }}>{off.cardName} (Offer #{off.memo})</div>
        <div style={{ color: '#00ffcc', margin: '4px 0' }}>
          Offered: <strong>{Number(off.offerCardSgh).toLocaleString()} SGH</strong>{formatUsd(off.offerCardSgh)} + {Number(off.shippingCostSgh).toLocaleString()} SGH ship
          <span style={{ color: '#888' }}> (Listed: {Number(off.listPriceSgh).toLocaleString()} SGH)</span>
        </div>
        <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
          <button type="button" onClick={() => handleSellerOfferRespond(off.memo, 'ACCEPT')} style={{ flex: 1, padding: '8px', background: '#4ade80', color: '#000', fontWeight: '900', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '11px' }}>
            ✅ ACCEPT OFFER
          </button>
          <button type="button" onClick={() => handleSellerOfferRespond(off.memo, 'REJECT')} style={{ flex: 1, padding: '8px', background: '#2a1215', color: '#ff6b6b', border: '1px solid #ff4444', borderRadius: '6px', fontWeight: 'bold', cursor: 'pointer', fontSize: '11px' }}>
            ✕ REJECT
          </button>
        </div>
      </div>
    ))}
  </div>
)}



              {sellerResult.paidOrders.length === 0 ? (
                <div style={{ background: '#050505', border: '1px solid #222', borderRadius: '10px', padding: '14px', fontSize: '12px', color: '#aaa' }}>
                  No paid sales yet for this password. Your active listing(s) are live on the marketplace.
                </div>
              ) : (
                sellerResult.paidOrders.map(order => {
                  const payoutLabel = order.payoutSent
                    ? '✅ Released to your XRPL wallet'
                    : order.status === 'REFUNDED'
                      ? '↩️ Refunded to Buyer (Dispute Closed)'
                      : order.status === 'DISPUTED'
                        ? '🛡️ Frozen — Buyer Dispute Under Review'
                        : order.payoutFailed
                          ? `⚠️ Payout Failed (${order.payoutError || 'Check SeagullCash trustline'})`
                          : order.status === 'COMPLETED'
                            ? '🟢 Buyer Confirmed — Sending on XRPL...'
                            : order.status === 'DELIVERED'
                              ? '⏱️ Delivered — 7-Day Buyer Inspection Window'
                              : '⏳ Locked in Escrow Until Delivery';

                  return (
                    <div key={order._id} style={{ background: '#050505', border: `1px solid ${order.status === 'DISPUTED' ? '#ff4444' : order.status === 'REFUNDED' ? '#facc15' : '#00ffcc'}`, borderRadius: '10px', padding: '14px', fontSize: '12px', lineHeight: '1.6' }}>
                      <div style={{ color: order.status === 'DISPUTED' ? '#ff6b6b' : order.status === 'REFUNDED' ? '#facc15' : '#4ade80', fontWeight: 'bold', marginBottom: '6px' }}>
                        💰 Order #{order.memo} — {order.status}
                      </div>
                      <div>
                        <strong>Card:</strong> {order.cardName}
                        {order.rarity ? ` (${order.rarity})` : ''}
                      </div>
                      {order.items && order.items.length > 1 && (
                        <div style={{ marginTop: '4px', padding: '6px 8px', background: '#111', borderRadius: '6px', fontSize: '11px', color: '#00ffcc' }}>
                          <strong>Cards in this package ({order.items.length}):</strong>
                          <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                            {order.items.map((it, idx) => (
                              <li key={idx}>{it.cardName}{it.rarity ? ` (${it.rarity})` : ''} — {Number(it.cardPriceSgh).toLocaleString()} SGH</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      <div><strong>Escrow Amount:</strong> {Number(order.paidAmountSgh || order.expectedAmountSgh).toLocaleString()} SeagullCash</div>
                      <div><strong>Payout Status:</strong> {payoutLabel}</div>
                      {order.payoutSent && order.payoutTxHash && order.payoutTxHash !== 'HOUSE_LISTING_TREASURY' && (
                        <div>
                          <strong>Payout TX:</strong>{' '}
                          <a
                            href={`https://xrpscan.com/tx/${order.payoutTxHash}`}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: '#4ade80', textDecoration: 'underline', fontWeight: 'bold' }}
                          >
                            View on XRPSCAN →
                          </a>
                        </div>
                      )}

                      {order.status === 'DISPUTED' && order.disputeReason && (
                        <div style={{ marginTop: '6px', padding: '8px', background: 'rgba(255,68,68,0.1)', borderRadius: '6px', color: '#fca5a5', fontSize: '11px' }}>
                          <strong>Buyer Dispute Note:</strong> "{order.disputeReason}"
                        </div>
                      )}

                      <div style={{ marginTop: '8px', padding: '10px', background: '#111', borderRadius: '8px', border: '1px solid #222' }}>
                        <div style={{ color: '#facc15', fontWeight: 'bold', fontSize: '11px' }}>📦 SHIP TO BUYER:</div>
                        <div>{order.buyerName}</div>
                        <div style={{ whiteSpace: 'pre-wrap', color: '#ddd' }}>{order.shippingAddress}</div>
                      </div>

                      {['PAID', 'SHIPPED'].includes(order.status) ? (
                        <div style={{ marginTop: '10px' }}>
                          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                            <input
                              placeholder={order.trackingNumber || 'e.g. 9400111899562537891234'}
                              value={trackingInputs[order.memo] ?? order.trackingNumber ?? ''}
                              onChange={e => setTrackingInputs(prev => ({ ...prev, [order.memo]: e.target.value }))}
                              style={{ ...inputStyle, flex: '1 1 200px' }}
                            />
                            <button
                              type="button"
                              onClick={() => handleSubmitTracking(order.memo, order.trackingNumber)}
                              style={{ flex: '1 1 120px', padding: '11px 14px', background: '#00d4ff', color: '#000', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '11px' }}
                            >
                              {order.trackingNumber ? 'UPDATE TRACKING' : 'MARK SHIPPED'}
                            </button>
                          </div>
                          {order.trackingNumber ? (
                            <div style={{ fontSize: '11px', color: '#4ade80', marginTop: '6px' }}>
                              ✅ Tracking saved:{' '}
                              <a
                                href={getTrackingUrl(order.trackingNumber, order.isInternational)}
                                target="_blank"
                                rel="noreferrer"
                                style={{ color: '#00d4ff', textDecoration: 'underline', fontWeight: 'bold' }}
                              >
                                {order.trackingNumber} (Track →)
                              </a>
                            </div>
                          ) : (
                            <div style={{ fontSize: '10px', color: '#00d4ff', marginTop: '5px' }}>
                              📮 Enter your USPS tracking number above to mark this order as shipped.
                            </div>
                          )}
                        </div>
                      ) : order.trackingNumber ? (
                        <div style={{ marginTop: '8px', fontSize: '11px', color: '#aaa' }}>
                          <strong>USPS Tracking:</strong>{' '}
                          <a
                            href={getTrackingUrl(order.trackingNumber, order.isInternational)}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: '#00d4ff', textDecoration: 'underline' }}
                          >
                            {order.trackingNumber}
                          </a>
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      {/* SECTION 5: SEAGULLCASH (SGH) DIRECT-TREASURY ATM */}
      {section === 'ATM' && (
        <div style={{ maxWidth: '520px', margin: '0 auto', background: '#0b0b0b', border: '1px solid #222', padding: '24px', borderRadius: '14px' }}>
          <h3 style={{ marginTop: 0, color: '#4ade80' }}>🏧 SEAGULLCASH (SGH) DIRECT ATM</h3>
          <p style={{ fontSize: '11px', color: '#aaa', marginTop: 0, lineHeight: '1.5' }}>
            Direct treasury dispenser—<strong>0% chart / AMM price impact</strong>. Dispenses straight from live treasury reserves (<strong>3% ATM fee</strong>). No login required.
          </p>

          {/* LIVE TREASURY RESERVES */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '14px' }}>
            <div style={{ background: '#050505', border: '1px solid #1f2937', borderRadius: '8px', padding: '8px 10px', fontSize: '11px' }}>
              <div style={{ color: '#888', fontSize: '10px' }}>ATM SGH RESERVE</div>
              <div style={{ color: '#00ffcc', fontWeight: 'bold' }}>
                {atmReserves ? Math.floor(atmReserves.sghBalance || 0).toLocaleString() : '...'} SGH
              </div>
            </div>
            <div style={{ background: '#050505', border: '1px solid #1f2937', borderRadius: '8px', padding: '8px 10px', fontSize: '11px' }}>
              <div style={{ color: '#888', fontSize: '10px' }}>ATM RLUSD RESERVE</div>
              <div style={{ color: '#4ade80', fontWeight: 'bold' }}>
                ${atmReserves ? (Number(atmReserves.rlusdBalance || 0) > 0 && Number(atmReserves.rlusdBalance || 0) < 0.01 ? Number(atmReserves.rlusdBalance).toFixed(6) : Number(atmReserves.rlusdBalance || 0).toFixed(2)) : '...'} RLUSD
              </div>
            </div>
          </div>

          {!atmTicket ? (() => {
            const spot = atmReserves?.usdPerSgh || sghUsdPrice || 0;
            const sghRes = Number(atmReserves?.sghBalance ?? 0);
            const rlusdRes = Number(atmReserves?.rlusdBalance ?? 0);
            const isBuy = atmDirection === 'RLUSD_TO_SGH';
            const amt = Number(atmRlusd || 0);
            const estPayout = (amt > 0 && spot > 0)
              ? (isBuy ? Math.floor((amt * 0.97) / spot) : Number((amt * 0.97 * spot).toFixed(4)))
              : 0;
            const maxRlusdIn = (spot > 0 && sghRes > 0) ? Math.min(10000, Math.floor((sghRes * spot) / 0.97)) : 0;
            const maxSghIn = (spot > 0 && rlusdRes >= 1) ? Math.floor((rlusdRes / spot) / 0.97) : 0;
            const rlusdFmt = rlusdRes > 0 && rlusdRes < 0.01 ? rlusdRes.toFixed(6) : rlusdRes.toFixed(2);

            let limitErr = '';
            if (!atmReserves) {
              limitErr = 'Loading live on-chain treasury reserves...';
            } else if (isBuy) {
              if (sghRes <= 0) limitErr = 'ATM SGH treasury is currently empty (0 SGH on-chain).';
              else if (estPayout > sghRes) limitErr = `Over on-chain ATM limit! Treasury holds ${Math.floor(sghRes).toLocaleString()} SGH (max ~$${maxRlusdIn.toLocaleString()} RLUSD).`;
              else if (amt > 10000) limitErr = 'Single ATM ticket max is $10,000 RLUSD.';
            } else {
              if (rlusdRes < 1) limitErr = `Cash-outs paused: On-chain ATM RLUSD reserve is $${rlusdFmt} RLUSD (minimum $1.00 required).`;
              else if (estPayout > rlusdRes) limitErr = `Over on-chain ATM limit! Treasury holds $${rlusdFmt} RLUSD (max ~${maxSghIn.toLocaleString()} SGH).`;
            }
            const isBlocked = Boolean(limitErr) || amt <= 0;

            return (
            <form onSubmit={(e) => { if (isBlocked) { e.preventDefault(); setAtmErr(limitErr || 'Enter a valid amount.'); return; } handleAtmCreate(e); }} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => { setAtmDirection('RLUSD_TO_SGH'); setAtmRlusd('25'); setAtmErr(''); }}
                  style={{
                    padding: '10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '12px', cursor: 'pointer',
                    background: isBuy ? '#4ade80' : '#111',
                    color: isBuy ? '#000' : '#aaa',
                    border: '1px solid #333'
                  }}
                >
                  💵 BUY SGH (RLUSD → SGH)
                </button>
                <button
                  type="button"
                  onClick={() => { setAtmDirection('SGH_TO_RLUSD'); setAtmRlusd('100000'); setAtmErr(''); }}
                  style={{
                    padding: '10px', borderRadius: '8px', fontWeight: 'bold', fontSize: '12px', cursor: 'pointer',
                    background: !isBuy ? '#38bdf8' : '#111',
                    color: !isBuy ? '#000' : '#aaa',
                    border: '1px solid #333'
                  }}
                >
                  💸 CASH OUT (SGH → RLUSD)
                </button>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                  <label style={{ fontSize: '11px', color: '#aaa' }}>
                    {isBuy ? 'Amount to Deposit (RLUSD):' : 'Amount to Cash Out (SGH):'}
                  </label>
                  {atmReserves && (isBuy ? maxRlusdIn > 0 : maxSghIn > 0) && (
                    <button
                      type="button"
                      onClick={() => setAtmRlusd(String(isBuy ? maxRlusdIn : maxSghIn))}
                      style={{ background: '#1f2937', color: '#4ade80', border: '1px solid #374151', borderRadius: '4px', padding: '2px 6px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer' }}
                    >
                      MAX: {isBuy ? `$${maxRlusdIn.toLocaleString()}` : `${maxSghIn.toLocaleString()} SGH`}
                    </button>
                  )}
                </div>
                <input
                  type="number"
                  step="any"
                  min="1"
                  placeholder={isBuy ? 'e.g. 25' : 'e.g. 100000'}
                  value={atmRlusd}
                  onChange={e => { setAtmRlusd(e.target.value); setAtmErr(''); }}
                  required
                  style={{ ...inputStyle, borderColor: limitErr ? '#ef4444' : (isBuy ? '#4ade80' : '#38bdf8') }}
                />
              </div>

              {amt > 0 && spot > 0 && (
                <div style={{ background: '#050505', border: '1px solid #1f2937', borderRadius: '8px', padding: '10px', fontSize: '11px', lineHeight: '1.6' }}>
                  <div><strong>ATM Fee (3%):</strong> {isBuy ? `$${(amt * 0.03).toFixed(2)} RLUSD` : `${Math.floor(amt * 0.03).toLocaleString()} SGH`}</div>
                  <div><strong>Execution:</strong> Direct Treasury Payout (0% Chart Impact)</div>
                  <div style={{ color: limitErr ? '#ef4444' : (isBuy ? '#00ffcc' : '#38bdf8'), fontWeight: 'bold', marginTop: '4px' }}>
                    You Receive: {isBuy ? `${estPayout.toLocaleString()} SGH` : `$${estPayout.toFixed(4)} RLUSD`}
                  </div>
                </div>
              )}

              <div>
                <label style={{ fontSize: '11px', color: '#aaa', display: 'block', marginBottom: '4px' }}>
                  {isBuy
                    ? 'Your XRPL Receiving Address (must have SGH trustline):'
                    : 'Your XRPL Receiving Address (must have RLUSD trustline):'}
                </label>
                <input
                  placeholder="r..."
                  value={atmDestAddr}
                  onChange={e => setAtmDestAddr(e.target.value)}
                  required
                  style={inputStyle}
                />
              </div>

              {limitErr && (
                <div style={{ background: '#2a0a0a', border: '1px solid #ef4444', color: '#fca5a5', borderRadius: '8px', padding: '10px', fontSize: '11px', fontWeight: 'bold' }}>
                  ⛔ {limitErr}
                </div>
              )}
              {atmErr && !limitErr && <p style={{ color: '#ff4444', fontSize: '11px', margin: 0 }}>❌ {atmErr}</p>}

              <button
                type="submit"
                disabled={atmLoading || isBlocked}
                style={{
                  padding: '13px',
                  background: isBlocked ? '#333' : (isBuy ? '#4ade80' : '#38bdf8'),
                  color: isBlocked ? '#888' : '#000',
                  fontWeight: '900', border: 'none', borderRadius: '8px',
                  cursor: (atmLoading || isBlocked) ? 'not-allowed' : 'pointer'
                }}
              >
                {atmLoading ? 'CHECKING RESERVES & TRUSTLINE...' : isBlocked ? 'OVER TREASURY LIMIT' : (isBuy ? 'GET BUY SGH TICKET' : 'GET CASH OUT TICKET')}
              </button>
            </form>
            );
          })() : (
            <div style={{ background: '#050505', border: '1px solid #222', borderRadius: '10px', padding: '14px', fontSize: '12px', wordBreak: 'normal', overflowWrap: 'break-word' }}>
              <div style={{ marginBottom: '10px', fontWeight: 'bold', color: atmOrderStatus?.status === 'COMPLETED' ? '#4ade80' : atmOrderStatus?.status === 'FAILED' ? '#ff4444' : '#facc15' }}>
                {atmOrderStatus?.status === 'COMPLETED'
                  ? `🎉 ATM COMPLETE! ${atmTicket.payoutCurrency === 'RLUSD' ? 'RLUSD' : 'SGH'} SENT DIRECTLY TO YOUR WALLET`
                  : (atmOrderStatus?.status === 'DISPENSING' || atmOrderStatus?.status === 'SWAPPING')
                  ? '⚡ DEPOSIT RECEIVED — DISPENSING FROM TREASURY...'
                  : atmOrderStatus?.status === 'FAILED'
                  ? `❌ ATM FAILED: ${atmOrderStatus.error || 'Unknown error'}`
                  : `⏳ WAITING FOR YOUR ${atmTicket.expectedInCurrency === 'SEAGULLCASH' ? 'SGH' : 'RLUSD'} DEPOSIT...`}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <div>
                  <strong>Send Exactly:</strong>{' '}
                  <span style={{ color: '#4ade80' }}>
                    {atmTicket.expectedInAmount ?? atmTicket.expectedRlusd} {atmTicket.expectedInCurrency === 'SEAGULLCASH' ? 'SGH' : 'RLUSD'}
                  </span>
                </div>
                <button type="button" onClick={() => copyText(atmTicket.expectedInAmount ?? atmTicket.expectedRlusd, 'atm_amt')} style={copyBtnStyle}>
                  {copiedField === 'atm_amt' ? '✓' : 'COPY'}
                </button>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                <div style={{ minWidth: 0, flex: 1 }}><strong>To XRPL Address:</strong><br /><code style={{ wordBreak: 'break-all' }}>{atmTicket.depositAddress}</code></div>
                <button type="button" onClick={() => copyText(atmTicket.depositAddress, 'atm_addr')} style={copyBtnStyle}>
                  {copiedField === 'atm_addr' ? '✓' : 'COPY'}
                </button>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                <div><strong>Destination Tag / Memo:</strong><br /><code style={{ color: '#facc15', fontSize: '16px' }}>{atmTicket.memo}</code></div>
                <button type="button" onClick={() => copyText(atmTicket.memo, 'atm_memo')} style={copyBtnStyle}>
                  {copiedField === 'atm_memo' ? '✓' : 'COPY'}
                </button>
              </div>

              {atmOrderStatus?.status === 'WAITING_FOR_PAYMENT' && (() => {
                const transakKey = import.meta.env.VITE_TRANSAK_API_KEY;
                const moonpayKey = import.meta.env.VITE_MOONPAY_API_KEY;
                const hasOnRamp = Boolean(transakKey || moonpayKey);
                return (
                  <div style={{ margin: '12px 0', paddingTop: '10px', borderTop: '1px solid #222' }}>
                    <button
                      type="button"
                      disabled={!hasOnRamp}
                      onClick={() => {
                        if (!hasOnRamp) return;
                        let url = '';
                        if (transakKey) {
                          const params = new URLSearchParams({
                            apiKey: transakKey,
                            cryptoCurrencyCode: 'RLUSD',
                            network: 'xrpl',
                            fiatCurrency: 'USD',
                            fiatAmount: String(atmTicket.expectedRlusd),
                            walletAddress: atmTicket.depositAddress,
                            walletAddressTag: String(atmTicket.memo),
                            disableWalletAddressForm: 'true'
                          });
                          url = `https://global.transak.com/?${params.toString()}`;
                        } else if (moonpayKey) {
                          const params = new URLSearchParams({
                            apiKey: moonpayKey,
                            currencyCode: 'rlusd_xrp',
                            baseCurrencyCode: 'usd',
                            baseCurrencyAmount: String(atmTicket.expectedRlusd),
                            walletAddress: atmTicket.depositAddress,
                            walletAddressTag: String(atmTicket.memo),
                            lockAmount: 'true'
                          });
                          url = `https://buy.moonpay.com/?${params.toString()}`;
                        }
                        if (url) window.open(url, '_blank', 'noopener,noreferrer');
                      }}
                      style={{
                        width: '100%',
                        padding: '12px',
                        background: hasOnRamp ? 'linear-gradient(90deg, #00d4ff, #4ade80)' : '#1a1a1a',
                        color: hasOnRamp ? '#000' : '#666',
                        fontWeight: '900',
                        border: hasOnRamp ? 'none' : '1px solid #2a2a2a',
                        borderRadius: '8px',
                        cursor: hasOnRamp ? 'pointer' : 'not-allowed',
                        fontSize: '12px',
                        opacity: hasOnRamp ? 1 : 0.7
                      }}
                    >
                      {hasOnRamp
                        ? `💳 PAY $${atmTicket.expectedRlusd} WITH DEBIT CARD / APPLE PAY`
                        : '💳 DEBIT CARD / APPLE PAY (COMING SOON)'}
                    </button>
                    <div style={{ fontSize: '10px', color: '#888', marginTop: '5px', textAlign: 'center' }}>
                      {hasOnRamp
                        ? 'Powered by licensed fiat-to-RLUSD on-ramp • Auto-delivers SGH on arrival'
                        : 'Direct RLUSD wallet deposits are live now • Card on-ramp activating soon'}
                    </div>
                  </div>
                );
              })()}

              <div style={{ fontSize: '11px', color: '#aaa', borderTop: '1px solid #222', paddingTop: '8px' }}>
                <div><strong>Delivering SGH To:</strong> {atmTicket.destinationAddress}</div>
                <div><strong>Est. Output:</strong> ~{Number(atmTicket.estSgh || 0).toLocaleString()} SGH</div>
                {atmOrderStatus?.deliveredSgh > 0 && (
                  <div style={{ color: '#00ffcc', fontWeight: 'bold', marginTop: '4px' }}>
                    Delivered: {Number(atmOrderStatus.deliveredSgh).toLocaleString()} SGH
                  </div>
                )}
                {atmOrderStatus?.payoutTxHash && (
                  <div style={{ marginTop: '6px' }}>
                    <a
                      href={`https://xrpscan.com/tx/${atmOrderStatus.payoutTxHash}`}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: '#4ade80', textDecoration: 'underline', fontWeight: 'bold' }}
                    >
                      View Live AMM Swap on XRPSCAN →
                    </a>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => { setAtmTicket(null); setAtmOrderStatus(null); setAtmErr(''); }}
                style={{ width: '100%', marginTop: '12px', padding: '10px', background: '#222', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer' }}
              >
                NEW SWAP
              </button>
            </div>
          )}
        </div>
      )}

      {/* CARD IMAGE LIGHTBOX MODAL */}
      {zoomCard && (
        <div onClick={() => setZoomCard(null)} style={modalOverlay}>
          <div onClick={e => e.stopPropagation()} style={{ maxWidth: '460px', width: '100%', background: '#0b0b0b', border: '1px solid #00ffcc', borderRadius: '14px', padding: '14px' }}>
            <img src={zoomCard.imageUrl} alt={zoomCard.cardName} style={{ width: '100%', maxHeight: '72vh', objectFit: 'contain', borderRadius: '8px', display: 'block' }} />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '10px', gap: '10px' }}>
              <div style={{ fontSize: '12px', color: '#fff', fontWeight: 'bold' }}>
                {zoomCard.cardName}{zoomCard.rarity ? ` — ${zoomCard.rarity}` : ''}
              </div>
              <button onClick={() => setZoomCard(null)} style={{ padding: '6px 14px', background: '#222', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '11px' }}>
                CLOSE
              </button>
            </div>
          </div>
        </div>
      )}

            {/* BUYER SHIPPING ADDRESS MODAL */}
      {buyingCard && (
        <div style={modalOverlay}>
          <form onSubmit={handlePurchaseSubmit} style={modalBox}>
            <h3 style={{ marginTop: 0, color: '#00ffcc' }}>SHIPPING DETAILS</h3>
            <p style={{ fontSize: '12px', color: '#aaa' }}>
              Purchasing: <strong style={{ color: '#fff' }}>{buyingCard.cardName}</strong>
              {buyingCard.rarity && <> ({buyingCard.rarity})</>}<br />
              Total: <strong style={{ color: '#00ffcc' }}>{(Number(buyingCard.priceSgh || 0) + getPreviewShipSgh(buyingCard)).toLocaleString()} SGH{formatUsd(Number(buyingCard.priceSgh || 0) + getPreviewShipSgh(buyingCard))}</strong>
            </p>
             <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
  <button
    type="button"
    onClick={() => setPayCurrency('SGH')}
    style={{
      flex: 1, padding: '10px', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', fontSize: '11px',
      background: payCurrency === 'SGH' ? '#00ffcc' : '#111',
      color: payCurrency === 'SGH' ? '#000' : '#888',
      border: '1px solid #00ffcc'
    }}
  >
    🦅 SGH (Best Price)
  </button>
  <button
    type="button"
    onClick={() => setPayCurrency('RLUSD')}
    style={{
      flex: 1, padding: '10px', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', fontSize: '11px',
      background: payCurrency === 'RLUSD' ? '#4ade80' : '#111',
      color: payCurrency === 'RLUSD' ? '#000' : '#888',
      border: '1px solid #4ade80'
    }}
  >
    💵 RLUSD (+{RLUSD_MARKUP_PCT}% Fee)
  </button>
</div>

            <input placeholder="Full Name (e.g. John Doe)" value={buyerName} onChange={e => setBuyerName(e.target.value)} required style={inputStyle} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '10px' }}>
              <select
                value={buyingCard.allowInternational ? shipCountry : 'US'}
                onChange={e => { setShipCountry(e.target.value); setCustomsAck(false); }}
                disabled={!buyingCard.allowInternational}
                style={{ ...inputStyle, borderColor: shipCountry !== 'US' ? '#00d4ff' : '#333' }}
              >
                {(buyingCard.allowInternational ? INTL_COUNTRIES : [INTL_COUNTRIES[0]]).map(c => (
                  <option key={c.code} value={c.code}>{c.name}</option>
                ))}
              </select>
              {!buyingCard.allowInternational && (
                <div style={{ fontSize: '10px', color: '#888' }}>🇺🇸 Seller ships within the United States only.</div>
              )}
              <input
                placeholder="Street Address"
                value={shipStreet}
                onChange={e => setShipStreet(e.target.value)}
                required
                style={inputStyle}
              />
              <input
                placeholder="Apt / Suite / Unit (Optional)"
                value={shipUnit}
                onChange={e => setShipUnit(e.target.value)}
                style={inputStyle}
              />
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <input
                  placeholder="City"
                  value={shipCity}
                  onChange={e => setShipCity(e.target.value)}
                  required
                  style={{ ...inputStyle, flex: '2 1 130px' }}
                />
                <input
                  placeholder={shipCountry === 'US' ? 'State' : 'Province/Region'}
                  maxLength={shipCountry === 'US' ? 2 : 40}
                  value={shipState}
                  onChange={e => setShipState(shipCountry === 'US' ? e.target.value.toUpperCase() : e.target.value)}
                  required={shipCountry === 'US'}
                  style={{ ...inputStyle, flex: '1 1 85px', textTransform: shipCountry === 'US' ? 'uppercase' : 'none' }}
                />
                <input
                  placeholder={shipCountry === 'US' ? 'ZIP' : 'Postal Code'}
                  maxLength={16}
                  value={shipZip}
                  onChange={e => setShipZip(e.target.value)}
                  required
                  style={{ ...inputStyle, flex: '1 1 95px' }}
                />
              </div>
              {shipCountry !== 'US' && (
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '10px', color: '#facc15', marginTop: '4px', cursor: 'pointer', lineHeight: '1.4' }}>
                  <input type="checkbox" checked={customsAck} onChange={e => setCustomsAck(e.target.checked)} required />
                  I understand international shipping is auto-converted at checkout and I am responsible for any local customs duties or VAT.
                </label>
              )}
            </div>
            {(bioSupported || hasVaultBiometrics) && (
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '11px', color: '#00ffcc', background: 'rgba(0,255,204,0.08)', border: '1px solid rgba(0,255,204,0.3)', padding: '9px', borderRadius: '8px', marginTop: '12px', cursor: 'pointer', lineHeight: '1.4' }}>
                <input type="checkbox" checked={linkBioAtCheckout} onChange={e => setLinkBioAtCheckout(e.target.checked)} style={{ marginTop: '2px' }} />
                <span>🪪 <strong>Auto-Link Biometrics / Passkey</strong> (Recommended — track &amp; confirm delivery without needing your 6-char code)</span>
              </label>
            )}
            <div style={{ display: 'flex', gap: '10px', marginTop: '16px' }}>
              <button type="button" onClick={() => setBuyingCard(null)} style={{ flex: 1, padding: '12px', background: '#222', color: '#aaa', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>CANCEL</button>
              <button type="submit" style={{ flex: 1, padding: '12px', background: '#00ffcc', color: '#000', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>PURCHASE</button>
            </div>
          </form>
        </div>
      )}

     {/* SHARED CARD DIRECT LINK MODAL */}
      {(/^\/tcg\/card\/[a-fA-F0-9]{24}/.test(window.location.pathname)) && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9989,
            background: '#050505',
            overflowY: 'auto',
            padding: '20px 14px 48px',
            color: '#fff'
          }}
        >
          <div style={{ maxWidth: '520px', margin: '0 auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <button
                type="button"
                onClick={() => { window.location.href = '/tcg'; }}
                style={{
                  padding: '8px 12px',
                  background: '#111827',
                  color: '#00ffcc',
                  border: '1px solid rgba(0,255,204,0.4)',
                  borderRadius: '8px',
                  fontWeight: '900',
                  fontSize: '11px',
                  cursor: 'pointer'
                }}
              >
                ← RETURN TO MARKETPLACE
              </button>
              <span style={{ color: '#00ffcc', fontSize: '11px', fontWeight: '900', letterSpacing: '1px' }}>
                🃏 SEAGULL TCG
              </span>
            </div>

            {sharedCardLoading ? (
              <div style={{ textAlign: 'center', padding: '80px 20px', color: '#00ffcc', fontFamily: 'monospace' }}>
                Loading card...
              </div>
            ) : (sharedCardError || !sharedCard) ? (
              <div style={{ textAlign: 'center', padding: '60px 20px', background: '#0b0f14', borderRadius: '14px', border: '1px solid #333' }}>
                <div style={{ color: '#f87171', marginBottom: '16px' }}>{sharedCardError || 'Card listing not found.'}</div>
                <button
                  type="button"
                  onClick={() => { window.location.href = '/tcg'; }}
                  style={{ padding: '10px 18px', background: '#00ffcc', color: '#000', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: 'pointer' }}
                >
                  BROWSE MARKETPLACE
                </button>
              </div>
            ) : (() => {
              const card = sharedCard;
              const photos = Array.isArray(card.imageUrls) && card.imageUrls.length > 0
                ? card.imageUrls.filter(Boolean)
                : (card.imageUrl ? [card.imageUrl] : []);
              const activeIdx = Math.min(sharedPhotoIdx, Math.max(0, photos.length - 1));
              const shipCost = Number(card.shippingCostSgh || 0);
              const totalSgh = Number(card.priceSgh || 0) + shipCost;

              return (
                <div style={{ background: '#0b0f14', border: '1px solid rgba(0,255,204,0.35)', borderRadius: '16px', padding: '18px', boxShadow: '0 0 30px rgba(0,255,204,0.12)' }}>
                  {/* Photo Viewer (Front / Back / Multi-photo) */}
                  {photos.length > 0 && (
                    <div style={{ marginBottom: '14px' }}>
                      <div style={{ position: 'relative', background: '#000', borderRadius: '10px', overflow: 'hidden', textAlign: 'center' }}>
                        <img
                          src={photos[activeIdx]}
                          alt={card.cardName || 'TCG Card'}
                          style={{ width: '100%', maxHeight: '420px', objectFit: 'contain', display: 'block', margin: '0 auto' }}
                        />
                        {photos.length > 1 && (
                          <>
                            <button
                              type="button"
                              onClick={() => setSharedPhotoIdx((activeIdx - 1 + photos.length) % photos.length)}
                              style={{ position: 'absolute', left: '8px', top: '50%', transform: 'translateY(-50%)', background: 'rgba(0,0,0,0.75)', color: '#00ffcc', border: '1px solid #00ffcc', borderRadius: '50%', width: '34px', height: '34px', fontWeight: '900', cursor: 'pointer' }}
                            >
                              ‹
                            </button>
                            <button
                              type="button"
                              onClick={() => setSharedPhotoIdx((activeIdx + 1) % photos.length)}
                              style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', background: 'rgba(0,0,0,0.75)', color: '#00ffcc', border: '1px solid #00ffcc', borderRadius: '50%', width: '34px', height: '34px', fontWeight: '900', cursor: 'pointer' }}
                            >
                              ›
                            </button>
                            <div style={{ position: 'absolute', bottom: '8px', right: '8px', background: 'rgba(0,0,0,0.8)', color: '#fff', fontSize: '10px', fontWeight: '800', padding: '3px 8px', borderRadius: '999px', border: '1px solid rgba(255,255,255,0.2)' }}>
                              {activeIdx === 0 ? 'FRONT' : activeIdx === 1 ? 'BACK' : `PHOTO ${activeIdx + 1}`} ({activeIdx + 1}/{photos.length})
                            </div>
                          </>
                        )}
                      </div>

                      {photos.length > 1 && (
                        <div style={{ display: 'flex', gap: '8px', marginTop: '8px', overflowX: 'auto', paddingBottom: '4px' }}>
                          {photos.map((src, i) => (
                            <button
                              key={i}
                              type="button"
                              onClick={() => setSharedPhotoIdx(i)}
                              style={{
                                padding: '2px',
                                borderRadius: '6px',
                                border: i === activeIdx ? '2px solid #00ffcc' : '1px solid #333',
                                background: '#000',
                                cursor: 'pointer',
                                flexShrink: 0
                              }}
                            >
                              <img src={src} alt={`View ${i + 1}`} style={{ width: '54px', height: '54px', objectFit: 'cover', borderRadius: '4px', display: 'block' }} />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <h1 style={{ margin: '0 0 8px 0', fontSize: '20px', color: '#fff' }}>
                    {card.cardName || card.title}
                  </h1>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '12px', fontSize: '11px', color: '#94a3b8' }}>
                    {card.game && <span style={{ background: '#1e293b', padding: '4px 8px', borderRadius: '6px' }}>{card.game}</span>}
                    {card.rarity && <span style={{ background: '#1e293b', padding: '4px 8px', borderRadius: '6px' }}>{card.rarity}</span>}
                    {card.condition && <span style={{ background: '#1e293b', padding: '4px 8px', borderRadius: '6px' }}>{card.condition}</span>}
                    {card.grade && <span style={{ background: '#1e293b', padding: '4px 8px', borderRadius: '6px', color: '#facc15' }}>{card.grade}</span>}
                    {card.status && <span style={{ background: '#1e293b', padding: '4px 8px', borderRadius: '6px', color: card.status === 'AVAILABLE' ? '#00ffcc' : '#facc15' }}>{card.status}</span>}
                  </div>

                  {card.description && (
                    <p style={{ fontSize: '13px', color: '#cbd5e1', lineHeight: 1.5, margin: '0 0 10px 0' }}>{card.description}</p>
                  )}
                  {card.conditionNotes && (
                    <div style={{ fontSize: '11px', color: '#94a3b8', marginBottom: '12px' }}>Notes: {card.conditionNotes}</div>
                  )}

                  <div style={{ fontSize: '11px', color: '#4ade80', marginBottom: '10px', fontWeight: 'bold' }}>
                    {shipCost > 0
                      ? `📦 + ${shipCost.toLocaleString()} SGH${formatUsd(shipCost)} SHIPPING`
                      : '📦 FREE SHIPPING INCLUDED'}
                  </div>

                  {card.status === 'SOLD' ? (
                    <div style={{ width: '100%', padding: '12px', background: 'rgba(250,204,21,0.12)', color: '#facc15', border: '1px solid rgba(250,204,21,0.4)', borderRadius: '8px', fontWeight: '900', fontSize: '13px', textAlign: 'center', boxSizing: 'border-box' }}>
                      🏷️ SOLD FOR {totalSgh.toLocaleString()} SGH{formatUsd(totalSgh)}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => { setBuyingCard(card); setBuyerName(''); setShipStreet(''); setShipUnit(''); setShipCity(''); setShipState('CA'); setShipZip(''); }}
                        style={{ width: '100%', padding: '13px', background: '#00ffcc', color: '#000', border: 'none', borderRadius: '8px', fontWeight: '900', fontSize: '13px', cursor: 'pointer' }}
                      >
                        BUY FOR {totalSgh.toLocaleString()} SGH{formatUsd(totalSgh)}
                      </button>

                      {card.listingType === 'AUCTION' && (
                        <div style={{ padding: '10px', borderRadius: '8px', background: 'rgba(250, 204, 21, 0.1)', border: '1px solid rgba(250, 204, 21, 0.35)', fontSize: '12px' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', color: '#facc15' }}>
                            <span>🔨 AUCTION ({card.bidCount || 0} bids)</span>
                            <span>⏱ {formatAuctionCountdown(card.auctionEndsAt)}</span>
                          </div>
                          <div style={{ marginTop: '4px', color: '#fff' }}>
                            {Number(card.currentBidSgh || 0) > 0
                              ? <>High Bid: <strong>{Number(card.currentBidSgh).toLocaleString()} SGH</strong>{formatUsd(card.currentBidSgh)}</>
                              : <>Starting Bid: <strong>{Number(card.startingBidSgh || card.priceSgh).toLocaleString()} SGH</strong>{formatUsd(card.startingBidSgh || card.priceSgh)}</>}
                          </div>
                          <button
                            type="button"
                            onClick={() => openBidModal(card)}
                            style={{ width: '100%', marginTop: '8px', padding: '10px', background: '#facc15', color: '#000', fontWeight: '900', border: 'none', borderRadius: '6px', cursor: 'pointer' }}
                          >
                            🔨 PLACE BID (SGH)
                          </button>
                          <div style={{ marginTop: '5px', fontSize: '10px', color: '#00ffcc', textAlign: 'center' }}>🛡️ Safe Escrow: 100% SGH auto-refunded if outbid</div>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setOfferingCard(card);
                          setOfferAmountSgh(String(Math.floor(Number(card.priceSgh || 0) * 0.85)));
                          setBuyerName(''); setShipStreet(''); setShipUnit(''); setShipCity(''); setShipState('CA'); setShipZip('');
                        }}
                        style={{ width: '100%', padding: '11px', background: 'rgba(250, 204, 21, 0.12)', color: '#facc15', border: '1px solid #facc15', borderRadius: '8px', fontWeight: '900', fontSize: '12px', cursor: 'pointer' }}
                      >
                        🤝 MAKE ESCROW OFFER
                      </button>

                      <button
                        type="button"
                        onClick={(e) => handleShareCard(card._id, e)}
                        style={{ width: '100%', padding: '10px', background: '#111827', color: '#00ffcc', border: '1px solid rgba(0,255,204,0.4)', borderRadius: '8px', fontWeight: '800', fontSize: '12px', cursor: 'pointer' }}
                      >
                        {copiedShareId === card._id ? '✅ LINK COPIED!' : '🔗 COPY SHARE LINK'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* HOT AUCTION QUICK PREVIEW MODAL */}
      {previewAuction && (
        <div style={modalOverlay} onClick={() => setPreviewAuction(null)}>
          <div style={{ ...modalBox, maxWidth: '400px' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
              <h3 style={{ margin: 0, color: '#facc15', fontSize: '15px' }}>🔥 {previewAuction.cardName}</h3>
              <button type="button" onClick={() => setPreviewAuction(null)} style={{ background: 'transparent', border: 'none', color: '#aaa', fontSize: '18px', cursor: 'pointer' }}>✕</button>
            </div>
            {previewAuction.imageUrl && (
              <div style={{ width: '100%', maxHeight: '300px', background: '#050505', borderRadius: '10px', overflow: 'hidden', marginBottom: '10px', border: '1px solid #222', display: 'flex', justifyContent: 'center' }}>
                <img src={previewAuction.imageUrl} alt={previewAuction.cardName} style={{ maxWidth: '100%', maxHeight: '300px', objectFit: 'contain' }} />
              </div>
            )}
            <div style={{ fontSize: '12px', color: '#ccc', display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '12px' }}>
              <div><strong>Game / Category:</strong> {previewAuction.game} {previewAuction.rarity ? `• ${previewAuction.rarity}` : ''}</div>
              <div><strong>Condition:</strong> {previewAuction.condition || 'N/A'} {previewAuction.grade ? `• Grade ${previewAuction.grade}` : ''}</div>
              <div style={{ color: '#facc15' }}><strong>Bids:</strong> 🔨 {previewAuction.bidCount || 0} • ❤️ {previewAuction.likesCount || 0} • ⏱ {formatAuctionCountdown(previewAuction.auctionEndsAt)}</div>
              <div style={{ color: '#00ffcc', fontWeight: 'bold', fontSize: '13px' }}>
                {Number(previewAuction.currentBidSgh || 0) > 0
                  ? `Current High Bid: ${Number(previewAuction.currentBidSgh).toLocaleString()} SGH${formatUsd(previewAuction.currentBidSgh)}`
                  : `Starting Bid: ${Number(previewAuction.startingBidSgh || previewAuction.priceSgh).toLocaleString()} SGH${formatUsd(previewAuction.startingBidSgh || previewAuction.priceSgh)}`}
              </div>
              <div style={{ fontSize: '11px', color: '#00ffcc' }}>🛡️ 100% SGH Auto-Refunded on-chain if you don&apos;t win</div>
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button type="button" onClick={() => setPreviewAuction(null)} style={{ flex: 1, padding: '10px', background: '#222', color: '#aaa', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold' }}>CLOSE</button>
              <button
                type="button"
                onClick={() => { const target = previewAuction; setPreviewAuction(null); openBidModal(target); }}
                style={{ flex: 2, padding: '10px', background: '#facc15', color: '#000', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '900' }}
              >
                🔨 PLACE BID (SGH)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* VERIFY TO LIKE MODAL */}
      {likingCard && (
        <div style={modalOverlay}>
          <form onSubmit={handleLikeSubmit} style={modalBox}>
            <h3 style={{ marginTop: 0, color: '#ff6b9d' }}>❤️ LIKE CARD (ANTI-BOT CHECK)</h3>
            <p style={{ fontSize: '11px', color: '#aaa', marginTop: 0 }}>
              Card: <strong style={{ color: '#fff' }}>{likingCard.cardName}</strong>
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {(bioSupported || hasVaultBiometrics) && (
                <button
                  type="button"
                  onClick={() => handleLikeSubmit(null, { useBio: true })}
                  style={{ padding: '10px', background: '#00ffcc', color: '#000', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer' }}
                >
                  🔐 LIKE WITH BIOMETRICS / PASSKEY
                </button>
              )}
              <input
                type="password"
                placeholder="Or enter a Like Password (4+ chars)"
                value={likePassword}
                onChange={e => setLikePassword(e.target.value)}
                style={inputStyle}
              />
              {likeMsg && <div style={{ fontSize: '11px', color: '#ff6b6b' }}>{likeMsg}</div>}
              <div style={{ display: 'flex', gap: '8px', marginTop: '4px' }}>
                <button type="button" onClick={() => setLikingCard(null)} style={{ flex: 1, padding: '10px', background: '#222', color: '#aaa', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>CANCEL</button>
                <button type="submit" style={{ flex: 1, padding: '10px', background: '#ff6b9d', color: '#000', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>TOGGLE LIKE</button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* PLACE AUCTION BID MODAL */}
      {biddingCard && (
        <div style={modalOverlay}>
          <div style={modalBox}>
            <h3 style={{ marginTop: 0, color: '#facc15' }}>🔨 PLACE SGH AUCTION BID</h3>
            <p style={{ fontSize: '11px', color: '#aaa', marginTop: 0 }}>
              Card: <strong style={{ color: '#fff' }}>{biddingCard.cardName}</strong> • Ends in <strong style={{ color: '#facc15' }}>{formatAuctionCountdown(biddingCard.auctionEndsAt)}</strong>
            </p>
            {!activeBidTicket ? (
              <form onSubmit={handleBidSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ fontSize: '11px', color: '#00ffcc', background: 'rgba(0,255,204,0.08)', padding: '8px', borderRadius: '6px' }}>
                  Pre-funded escrow bid in SGH. If outbid, 100% of your SGH is automatically refunded to your wallet.
                </div>
                <input type="number" step="any" placeholder="Your Bid Amount (SGH)" value={bidAmountSgh} onChange={e => setBidAmountSgh(e.target.value)} required style={inputStyle} />
                {Number(bidAmountSgh) > 0 && (
                  <div style={{ fontSize: '11px', color: '#00ffcc' }}>
                    {/* Bid RLUSD/USD Preview */}
                    💵 Est. Value: <strong>{Number(bidAmountSgh).toLocaleString()} SGH</strong>{formatUsd(bidAmountSgh)}
                  </div>
                )}
                <input placeholder="Full Name (for shipping if you win)" value={bidBuyerName} onChange={e => setBidBuyerName(e.target.value)} required style={inputStyle} />
                <input placeholder="Street Address" value={bidShipping.street} onChange={e => setBidShipping({ ...bidShipping, street: e.target.value })} required style={inputStyle} />
                <div style={{ display: 'flex', gap: '6px' }}>
                  <input placeholder="City" value={bidShipping.city} onChange={e => setBidShipping({ ...bidShipping, city: e.target.value })} required style={{ ...inputStyle, flex: 2 }} />
                  <input placeholder="State (e.g. CA)" value={bidShipping.state} onChange={e => setBidShipping({ ...bidShipping, state: e.target.value })} required style={{ ...inputStyle, flex: 1 }} />
                  <input placeholder="ZIP" value={bidShipping.zip} onChange={e => setBidShipping({ ...bidShipping, zip: e.target.value })} required style={{ ...inputStyle, flex: 1 }} />
                </div>
                {bidMsg && <div style={{ fontSize: '12px', color: '#ff6b6b' }}>{bidMsg}</div>}
                {bidHistory.length > 0 && (
                  <div style={{ fontSize: '11px', color: '#aaa', maxHeight: '90px', overflowY: 'auto', borderTop: '1px solid #333', paddingTop: '6px' }}>
                    <strong>Recent Bids:</strong>
                    {bidHistory.map((b, i) => (
                      <div key={i} style={{ display: 'flex', justifyContent: 'space-between', color: b.status === 'LEADING' ? '#22c55e' : '#888' }}>
                        <span>{b.bidder} ({b.status})</span>
                        <span>{Number(b.bidCardSgh).toLocaleString()} SGH</span>
                      </div>
                    ))}
                  </div>
                )}
                <div style={{ display: 'flex', gap: '10px', marginTop: '8px' }}>
                  <button type="button" onClick={() => setBiddingCard(null)} style={{ flex: 1, padding: '10px', background: '#222', color: '#aaa', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>CANCEL</button>
                  <button type="submit" style={{ flex: 1, padding: '10px', background: '#facc15', color: '#000', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>LOCK BID TICKET</button>
                </div>
              </form>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '12px' }}>
                <div style={{ padding: '10px', borderRadius: '8px', background: activeBidTicket.status === 'LEADING' ? 'rgba(34,197,94,0.15)' : 'rgba(250,204,21,0.1)', border: '1px solid #facc15' }}>
                  <div><strong>Status:</strong> {activeBidTicket.status}</div>
                  <div><strong>Send Exact SGH:</strong> {Number(activeBidTicket.expectedAmountSgh).toLocaleString()} SGH (includes shipping)</div>
                  <div><strong>To Treasury:</strong> <code style={{ wordBreak: 'break-all' }}>{activeBidTicket.depositAddress}</code></div>
                  <div><strong>Destination Tag / Memo:</strong> <strong style={{ color: '#00ffcc', fontSize: '15px' }}>{activeBidTicket.memo}</strong></div>
                  <div style={{ color: '#00ffcc', fontSize: '11px', marginTop: '4px' }}>🛡️ <strong>Safe Bid Guarantee:</strong> If someone outbids you or you don&apos;t win, 100% of your SGH is automatically refunded on-chain to your wallet.</div>
                  <div><strong>Save Buyer Code:</strong> <strong style={{ color: '#facc15' }}>{activeBidTicket.buyerCode}</strong></div>
                </div>
                <button type="button" onClick={() => setBiddingCard(null)} style={{ padding: '10px', background: '#222', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>CLOSE</button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MAKE OFFER MODAL */}
{offeringCard && (
  <div style={modalOverlay}>
    <form onSubmit={handleOfferSubmit} style={modalBox}>
      <h3 style={{ marginTop: 0, color: '#facc15' }}>🤝 MAKE ESCROW OFFER</h3>
      <p style={{ fontSize: '11px', color: '#aaa', marginTop: 0 }}>
        Card: <strong style={{ color: '#fff' }}>{offeringCard.cardName}</strong> (Listed: {Number(offeringCard.priceSgh).toLocaleString()} SGH)
      </p>
      <input
        type="number"
        step="any"
        min="1"
        placeholder="Your Offer for Card (SGH)"
        value={offerAmountSgh}
        onChange={e => setOfferAmountSgh(e.target.value)}
        required
        style={{ ...inputStyle, borderColor: '#facc15', marginBottom: '10px' }}
      />
      <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
        <button type="button" onClick={() => setPayCurrency('SGH')} style={{ flex: 1, padding: '9px', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', fontSize: '11px', background: payCurrency === 'SGH' ? '#00ffcc' : '#111', color: payCurrency === 'SGH' ? '#000' : '#888', border: '1px solid #00ffcc' }}>
          🦅 SGH (0% Fee)
        </button>
        <button type="button" onClick={() => setPayCurrency('RLUSD')} style={{ flex: 1, padding: '9px', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', fontSize: '11px', background: payCurrency === 'RLUSD' ? '#4ade80' : '#111', color: payCurrency === 'RLUSD' ? '#000' : '#888', border: '1px solid #4ade80' }}>
          💵 RLUSD (+5% Escrow Fee*)
        </button>
      </div>
      <div style={{ fontSize: '10px', color: '#888', marginBottom: '10px' }}>
        *If you cancel or the seller rejects, 100% of your {payCurrency === 'RLUSD' ? 'RLUSD (including the 5% fee)' : 'SGH'} auto-refunds to your wallet.
      </div>
      <input placeholder="Full Name" value={buyerName} onChange={e => setBuyerName(e.target.value)} required style={inputStyle} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '8px' }}>
        <input placeholder="Street Address" value={shipStreet} onChange={e => setShipStreet(e.target.value)} required style={inputStyle} />
        <div style={{ display: 'flex', gap: '8px' }}>
          <input placeholder="City" value={shipCity} onChange={e => setShipCity(e.target.value)} required style={{ ...inputStyle, flex: 2 }} />
          <input placeholder="State" maxLength={2} value={shipState} onChange={e => setShipState(e.target.value.toUpperCase())} required style={{ ...inputStyle, flex: 1 }} />
          <input placeholder="ZIP" value={shipZip} onChange={e => setShipZip(e.target.value)} required style={{ ...inputStyle, flex: 1 }} />
        </div>
      </div>
      <div style={{ display: 'flex', gap: '10px', marginTop: '14px' }}>
        <button type="button" onClick={() => setOfferingCard(null)} style={{ flex: 1, padding: '11px', background: '#222', color: '#aaa', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>CANCEL</button>
        <button type="submit" style={{ flex: 1, padding: '11px', background: '#facc15', color: '#000', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>CREATE OFFER</button>
      </div>
    </form>
  </div>
)}

{/* OFFER DEPOSIT TICKET MODAL */}
{activeOfferTicket && (
  <div style={modalOverlay}>
    <div style={modalBox}>
      <h3 style={{ marginTop: 0, color: offerTicketStatus === 'FUNDED' ? '#4ade80' : '#facc15' }}>
        {offerTicketStatus === 'FUNDED' ? '🔒 OFFER FUNDED IN ESCROW!' : '⏳ FUND YOUR ESCROW OFFER'}
      </h3>
      <div style={{ background: '#050505', border: '1px solid #222', padding: '12px', borderRadius: '8px', fontSize: '12px' }}>
        <div><strong>Send Exactly:</strong> <span style={{ color: '#00ffcc' }}>
          {activeOfferTicket.paymentCurrency === 'RLUSD'
            ? `${Number(activeOfferTicket.expectedAmountRlusd).toFixed(2)} RLUSD`
            : `${Number(activeOfferTicket.expectedAmountSgh).toLocaleString()} SGH`}
        </span></div>
        <div style={{ marginTop: '6px' }}><strong>To Address:</strong><br /><code style={{ wordBreak: 'break-all' }}>{activeOfferTicket.depositAddress}</code></div>
        <div style={{ marginTop: '6px' }}><strong>Memo / Tag:</strong> <code style={{ color: '#facc15', fontSize: '16px' }}>{activeOfferTicket.memo}</code></div>
        <div style={{ marginTop: '6px' }}><strong>Backup Buyer Code:</strong> <code style={{ color: '#e879f9', fontSize: '15px' }}>{activeOfferTicket.buyerCode}</code></div>
      </div>
      <p style={{ fontSize: '11px', color: '#aaa', marginTop: '10px' }}>
        {offerTicketStatus === 'FUNDED'
          ? 'Your offer is live for the seller! View or cancel anytime in TRACK / OFFERS.'
          : 'Waiting for XRPL deposit... Once received, your offer goes live immediately.'}
      </p>
      <button onClick={() => setActiveOfferTicket(null)} style={{ width: '100%', padding: '10px', background: '#222', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>CLOSE</button>
    </div>
  </div>
)}



      {/* SELLER EDIT / CANCEL MODAL */}
      {managingCard && (
        <div style={modalOverlay}>
          <form onSubmit={handleEditSubmit} style={modalBox}>
            <h3 style={{ marginTop: 0, color: '#00d4ff' }}>MANAGE LISTING</h3>
            <p style={{ fontSize: '12px', color: '#aaa', marginTop: 0 }}>{managingCard.cardName}</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <input type="password" placeholder="Enter Listing Password (or use Biometrics below)" value={managePassword} onChange={e => setManagePassword(e.target.value)} style={{ ...inputStyle, borderColor: '#00d4ff' }} />
              {/* EDIT PHOTOS (UP TO 3) */}
              <div style={{ padding: '10px', borderRadius: '8px', background: 'rgba(0, 212, 255, 0.06)', border: '1px solid rgba(0, 212, 255, 0.25)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ fontSize: '11px', fontWeight: 'bold', color: '#00d4ff' }}>
                  📸 Card Photos ({editImageUrls.length}/3)
                </div>
                {editImageUrls.length < 2 && (
                  <div style={{ fontSize: '11px', color: '#facc15', background: 'rgba(250, 204, 21, 0.1)', border: '1px solid rgba(250, 204, 21, 0.3)', padding: '6px 8px', borderRadius: '6px' }}>
                    💡 <strong>Add Back Photo:</strong> Showing both front &amp; back builds buyer trust and helps your card sell faster!
                  </div>
                )}
                {editImageUrls.length > 0 && (
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {editImageUrls.map((src, idx) => (
                      <div key={idx} style={{ position: 'relative', width: '58px', height: '76px', borderRadius: '6px', overflow: 'hidden', border: '1px solid #333' }}>
                        <img src={src} alt={`Photo ${idx + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        <span style={{ position: 'absolute', bottom: 0, left: 0, right: 0, background: 'rgba(0,0,0,0.75)', color: '#00ffcc', fontSize: '9px', textAlign: 'center', padding: '1px 0' }}>
                          {idx === 0 ? 'Front' : idx === 1 ? 'Back' : 'Extra'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setEditImageUrls(prev => prev.filter((_, i) => i !== idx))}
                          style={{ position: 'absolute', top: '2px', right: '2px', width: '18px', height: '18px', borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,0.8)', color: '#ff6b6b', fontSize: '11px', cursor: 'pointer', lineHeight: 1 }}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {editImageUrls.length < 3 && (
                  <input type="file" accept="image/*" multiple onChange={handleEditImageFile} style={{ fontSize: '11px', color: '#aaa' }} />
                )}
              </div>

              {/* SWITCH BETWEEN FIXED & SGH AUCTION */}
              <div style={{ padding: '10px', borderRadius: '8px', background: 'rgba(250, 204, 21, 0.06)', border: '1px solid rgba(250, 204, 21, 0.25)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ fontSize: '11px', fontWeight: 'bold', color: '#facc15' }}>Listing Format:</div>
                {managingCard.listingType === 'AUCTION' && Number(managingCard.bidCount || 0) > 0 ? (
                  <div style={{ fontSize: '11px', color: '#aaa' }}>
                    🔒 Auction has <strong>{managingCard.bidCount}</strong> active bid(s) — format &amp; timer are locked. You can still add photos or update condition notes.
                  </div>
                ) : (
                  <>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => setEditListingType('FIXED')}
                        style={{ flex: 1, padding: '7px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontWeight: 'bold', fontSize: '11px', background: editListingType !== 'AUCTION' ? '#00ffcc' : '#222', color: editListingType !== 'AUCTION' ? '#000' : '#aaa' }}
                      >
                        Buy Now / Fixed
                      </button>
                      <button
                        type="button"
                        onClick={() => { setEditListingType('AUCTION'); setEditPricingMode('FIXED_SGH'); }}
                        style={{ flex: 1, padding: '7px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontWeight: 'bold', fontSize: '11px', background: editListingType === 'AUCTION' ? '#facc15' : '#222', color: editListingType === 'AUCTION' ? '#000' : '#aaa' }}
                      >
                        🔨 Switch to Auction
                      </button>
                    </div>
                    {editListingType === 'AUCTION' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                        <input type="number" step="any" placeholder="Starting Bid (SGH)" value={editStartingBid} onChange={e => { setEditStartingBid(e.target.value); setEditPrice(e.target.value); }} style={inputStyle} />
                        <input type="number" step="any" placeholder="Min Bid Increment (SGH, optional)" value={editMinIncrement} onChange={e => setEditMinIncrement(e.target.value)} style={inputStyle} />
                        <input type="number" step="any" placeholder="Optional Buy It Now Price (SGH)" value={editBuyItNow} onChange={e => setEditBuyItNow(e.target.value)} style={inputStyle} />
                        {(Number(editStartingBid) > 0 || Number(editBuyItNow) > 0) && (
                          <div style={{ fontSize: '11px', color: '#00ffcc' }}>
                            {Number(editStartingBid) > 0 && <div>💵 Starting Bid: <strong>{Number(editStartingBid).toLocaleString()} SGH</strong>{formatUsd(editStartingBid)}</div>}
                            {Number(editBuyItNow) > 0 && <div>⚡ Buy It Now: <strong>{Number(editBuyItNow).toLocaleString()} SGH</strong>{formatUsd(editBuyItNow)}</div>}
                          </div>
                        )}
                        <select value={editAuctionDuration} onChange={e => setEditAuctionDuration(e.target.value)} style={inputStyle}>
                          <option value="24H">24 Hours</option>
                          <option value="3D">3 Days</option>
                          <option value="7D">7 Days (1 Week)</option>
                          <option value="14D">14 Days</option>
                          <option value="30D">30 Days (1 Month)</option>
                          <option value="CUSTOM">Custom End Date &amp; Time</option>
                        </select>
                        {editAuctionDuration === 'CUSTOM' && (
                          <input type="datetime-local" value={editAuctionEndsAt} onChange={e => setEditAuctionEndsAt(e.target.value)} style={inputStyle} />
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => setEditPricingMode('FIXED_SGH')}
                  style={{
                    padding: '8px', borderRadius: '6px', cursor: 'pointer', fontWeight: 'bold', fontSize: '10px',
                    background: editPricingMode !== 'USD_LOCKED' ? '#00d4ff' : '#111',
                    color: editPricingMode !== 'USD_LOCKED' ? '#000' : '#888',
                    border: '1px solid #00d4ff'
                  }}
                >
                  🦅 Fixed SGH
                </button>
                <button
                  type="button"
                  onClick={() => setEditPricingMode('USD_LOCKED')}
                  style={{
                    padding: '8px', borderRadius: '6px', cursor: 'pointer', fontWeight: 'bold', fontSize: '10px',
                    background: editPricingMode === 'USD_LOCKED' ? '#4ade80' : '#111',
                    color: editPricingMode === 'USD_LOCKED' ? '#000' : '#888',
                    border: '1px solid #4ade80'
                  }}
                >
                  🔒 Lock USD
                </button>
              </div>
              {editPricingMode === 'USD_LOCKED' ? (
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input type="number" step="0.01" min="0.01" placeholder="Card Price (USD $)" value={editPriceUsd} onChange={e => setEditPriceUsd(e.target.value)} style={{ ...inputStyle, flex: 1, borderColor: '#4ade80' }} />
                  <input type="number" step="0.01" min="0" placeholder="Shipping (USD $)" value={editShippingUsd} onChange={e => setEditShippingUsd(e.target.value)} style={{ ...inputStyle, flex: 1, borderColor: '#4ade80' }} />
                </div>
              ) : (
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input type="number" step="any" min="0.000001" placeholder="Card Price (SGH)" value={editPrice} onChange={e => setEditPrice(e.target.value)} style={{ ...inputStyle, flex: 1 }} />
                  <input type="number" step="any" min="0" placeholder="Shipping (SGH)" value={editShipping} onChange={e => setEditShipping(e.target.value)} style={{ ...inputStyle, flex: 1 }} />
                </div>
              )}
              {sghUsdPrice && (() => {
                const isLocked = editPricingMode === 'USD_LOCKED';
                const cUsd = isLocked ? Number(editPriceUsd || 0) : Number(editPrice || 0) * sghUsdPrice;
                const sUsd = isLocked ? Number(editShippingUsd || 0) : Number(editShipping || 0) * sghUsdPrice;
                const cSgh = isLocked ? (cUsd > 0 ? Math.ceil(cUsd / sghUsdPrice) : 0) : Number(editPrice || 0);
                const sSgh = isLocked ? (sUsd > 0 ? Math.ceil(sUsd / sghUsdPrice) : 0) : Number(editShipping || 0);
                if (cSgh <= 0 && sSgh <= 0 && cUsd <= 0 && sUsd <= 0) return null;
                return (
                  <div style={{ fontSize: '11px', color: '#4ade80', marginTop: '-4px' }}>
                    {isLocked
                      ? `🔒 Locked: ${(cUsd + sUsd).toFixed(2)} USD • Live: ${(cSgh + sSgh).toLocaleString()} SGH`
                      : `💵 Est. USD: Card (${cUsd.toFixed(2)})${sUsd > 0 ? ` + Ship (${sUsd.toFixed(2)})` : ''} • Total (${(cUsd + sUsd).toFixed(2)})`}
                  </div>
                );
              })()}
              <select
                value={editRarity}
                onChange={e => setEditRarity(e.target.value)}
                style={inputStyle}
              >
                <option value="">Select Rarity...</option>
                {(RARITIES_BY_GAME[managingCard.game] || ALL_RARITIES).map(r => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input placeholder="Condition" value={editCondition} onChange={e => setEditCondition(e.target.value)} style={{ ...inputStyle, flex: 1 }} />
                <input placeholder="Grade" value={editGrade} onChange={e => setEditGrade(e.target.value)} style={{ ...inputStyle, flex: 1 }} />
              </div>
              <textarea placeholder="Condition Notes..." value={editConditionNotes} onChange={e => setEditConditionNotes(e.target.value)} style={{ ...inputStyle, minHeight: '55px' }} />
            </div>

            {manageMsg && <p style={{ fontSize: '11px', color: '#ff4444', margin: '10px 0 0 0' }}>{manageMsg}</p>}

            <div style={{ display: 'flex', gap: '8px', marginTop: '14px' }}>
              <button type="submit" style={{ flex: 1, padding: '10px', background: '#00d4ff', color: '#000', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>SAVE</button>
              <button type="button" onClick={handleDeleteListing} style={{ flex: 1, padding: '10px', background: '#ff4444', color: '#fff', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>DELETE</button>
            </div>

            {/* PUT THIS RIGHT HERE: */}
            {(bioSupported || hasVaultBiometrics) && (
              <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={() => handleEditSubmit(null, { useBio: true })}
                  style={{ flex: 1, padding: '9px', background: 'rgba(0,255,204,0.12)', color: '#00ffcc', border: '1px solid #00ffcc', borderRadius: '8px', fontWeight: 'bold', fontSize: '10px', cursor: 'pointer' }}
                >
                  🪪 BIO SAVE
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteListing({ useBio: true })}
                  style={{ flex: 1, padding: '9px', background: 'rgba(255,68,68,0.12)', color: '#ff6b6b', border: '1px solid #ff4444', borderRadius: '8px', fontWeight: 'bold', fontSize: '10px', cursor: 'pointer' }}
                >
                  🪪 BIO DELETE
                </button>
              </div>
            )}

            <button type="button" onClick={() => setManagingCard(null)} style={{ width: '100%', marginTop: '8px', padding: '8px', background: '#222', color: '#aaa', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>CLOSE</button>
          </form>
        </div>
      )}

           {/* FLAG / REPORT LISTING MODAL */}
      {reportingCard && (
        <div onClick={() => setReportingCard(null)} style={modalOverlay}>
          <form onSubmit={handleSubmitFlagReport} onClick={e => e.stopPropagation()} style={modalBox}>
            <h3 style={{ marginTop: 0, color: '#ff6b6b' }}>🚩 FLAG LISTING FOR REVIEW</h3>
            <p style={{ fontSize: '12px', color: '#aaa', marginTop: 0 }}>
              Card: <strong style={{ color: '#fff' }}>{reportingCard.cardName}</strong> ({reportingCard.game})
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <select
                value={reportReason}
                onChange={e => setReportReason(e.target.value)}
                style={inputStyle}
              >
                <option value="Counterfeit / Fake">Counterfeit / Fake</option>
                <option value="Wrong Rarity or Grade">Wrong Rarity or Grade</option>
                <option value="Stolen / Misleading Image">Stolen / Misleading Image</option>
                <option value="Scam / Suspicious">Scam / Suspicious</option>
                <option value="Other">Other</option>
              </select>
              <textarea
                placeholder="Optional details for admin review..."
                value={reportDetails}
                onChange={e => setReportDetails(e.target.value)}
                maxLength={300}
                style={{ ...inputStyle, minHeight: '65px' }}
              />
            </div>
            {reportStatusMsg && (
              <p style={{ fontSize: '11px', color: reportStatusMsg.includes('❌') ? '#ff4444' : '#4ade80', margin: '10px 0 0 0' }}>
                {reportStatusMsg}
              </p>
            )}
            <div style={{ display: 'flex', gap: '8px', marginTop: '14px' }}>
              <button type="button" onClick={() => setReportingCard(null)} style={{ flex: 1, padding: '10px', background: '#222', color: '#aaa', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>
                CANCEL
              </button>
              <button type="submit" style={{ flex: 1, padding: '10px', background: '#ff4444', color: '#fff', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>
                SEND FLAG
              </button>
            </div>
          </form>
        </div>
      )}


      {/* FLOATING MULTI-SELECT BAR (CART CHECKOUT & BIOMETRIC BULK DELETE) */}
      {section === 'BUY' && (selectedCards.length > 0 || bulkMsg) && (
        <div style={{ position: 'fixed', bottom: '16px', left: '50%', transform: 'translateX(-50%)', zIndex: 9990, width: 'calc(100% - 28px)', maxWidth: '640px', background: '#0d0d0d', border: '1px solid #00ffcc', borderRadius: '12px', padding: '12px 14px', boxShadow: '0 8px 30px rgba(0,0,0,0.85)' }}>
          {bulkMsg && (
            <div style={{ fontSize: '11px', marginBottom: selectedCards.length > 0 ? '8px' : 0, color: bulkMsg.includes('✅') ? '#4ade80' : '#ff4444' }}>
              {bulkMsg}
            </div>
          )}
          {selectedCards.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
              <div style={{ fontSize: '12px', color: '#fff' }}>
                <strong>{selectedCards.length}</strong> selected •{' '}
                <span style={{ color: '#00ffcc' }}>
                  {selectedCards.reduce((sum, c) => sum + Number(c.priceSgh || 0), 0).toLocaleString()} SGH{formatUsd(selectedCards.reduce((sum, c) => sum + Number(c.priceSgh || 0), 0))} (+ ship)
                </span>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => { setShowCartCheckout(true); setBuyerName(''); setShipStreet(''); setShipUnit(''); setShipCity(''); setShipState('CA'); setShipZip(''); }}
                  style={{ padding: '8px 14px', background: '#00ffcc', color: '#000', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '11px' }}
                >
                  🛒 CART CHECKOUT ({selectedCards.length})
                </button>
                {(bioSupported || hasVaultBiometrics) && (
                  <button
                    type="button"
                    onClick={handleBulkDeleteSelected}
                    style={{ padding: '8px 12px', background: 'rgba(255,68,68,0.16)', color: '#ff6b6b', border: '1px solid #ff4444', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '11px' }}
                  >
                    🪪 DELETE MINE
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => { setSelectedCards([]); setBulkMsg(''); }}
                  style={{ padding: '8px 10px', background: '#222', color: '#aaa', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '11px' }}
                >
                  CLEAR
                </button>
              </div>
            </div>
          )}
        </div>
      )}

            {/* CART CHECKOUT MODAL */}
      {showCartCheckout && (
        <div style={modalOverlay}>
          <form onSubmit={handleCartPurchaseSubmit} style={modalBox}>
            <h3 style={{ marginTop: 0, color: '#00ffcc' }}>🛒 CART CHECKOUT ({selectedCards.length} CARDS)</h3>
            <div style={{ maxHeight: '140px', overflowY: 'auto', background: '#050505', border: '1px solid #222', borderRadius: '8px', padding: '8px', marginBottom: '12px', fontSize: '11px' }}>
              {selectedCards.map(c => (
                <div key={c._id} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', borderBottom: '1px solid #151515' }}>
                  <span>{c.cardName}</span>
                  <span style={{ color: '#00ffcc' }}>{Number(c.priceSgh || 0).toLocaleString()} SGH{formatUsd(c.priceSgh)}</span>
                </div>
              ))}
            </div>
            <div style={{ fontSize: '11px', color: '#aaa', marginBottom: '10px' }}>
              1 XRPL escrow payment covers all cards. Shipping is combined per seller, and each seller gets paid independently as packages arrive.
            </div>
            <input placeholder="Full Name (e.g. John Doe)" value={buyerName} onChange={e => setBuyerName(e.target.value)} required style={inputStyle} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '10px' }}>
              <input
                placeholder="Street Address (e.g. 2128 Alameda Ave)"
                value={shipStreet}
                onChange={e => setShipStreet(e.target.value)}
                required
                style={inputStyle}
              />
              <input
                placeholder="Apt / Suite / Unit (Optional)"
                value={shipUnit}
                onChange={e => setShipUnit(e.target.value)}
                style={inputStyle}
              />
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <input
                  placeholder="City"
                  value={shipCity}
                  onChange={e => setShipCity(e.target.value)}
                  required
                  style={{ ...inputStyle, flex: '2 1 130px' }}
                />
                <input
                  placeholder="State (CA)"
                  maxLength={2}
                  value={shipState}
                  onChange={e => setShipState(e.target.value.toUpperCase())}
                  required
                  style={{ ...inputStyle, flex: '1 1 65px', textTransform: 'uppercase' }}
                />
                <input
                  placeholder="ZIP (92801)"
                  maxLength={10}
                  value={shipZip}
                  onChange={e => setShipZip(e.target.value)}
                  required
                  style={{ ...inputStyle, flex: '1 1 95px' }}
                />
              </div>
            </div>
            {(bioSupported || hasVaultBiometrics) && (
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '11px', color: '#00ffcc', background: 'rgba(0,255,204,0.08)', border: '1px solid rgba(0,255,204,0.3)', padding: '9px', borderRadius: '8px', marginTop: '12px', cursor: 'pointer', lineHeight: '1.4' }}>
                <input type="checkbox" checked={linkBioAtCheckout} onChange={e => setLinkBioAtCheckout(e.target.checked)} style={{ marginTop: '2px' }} />
                <span>🪪 <strong>Auto-Link Biometrics / Passkey</strong> (Recommended — track &amp; confirm delivery without needing your 6-char code)</span>
              </label>
            )}
            <div style={{ display: 'flex', gap: '10px', marginTop: '16px' }}>
              <button type="button" onClick={() => setShowCartCheckout(false)} style={{ flex: 1, padding: '12px', background: '#222', color: '#aaa', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>CANCEL</button>
              <button type="submit" style={{ flex: 1, padding: '12px', background: '#00ffcc', color: '#000', fontWeight: '900', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>CREATE 1-TX TICKET</button>
            </div>
          </form>
        </div>
      )}


      {/* PAYMENT TICKET MODAL */}
      {activeTicket && (
        <div style={modalOverlay}>
          <div style={modalBox}>
            <h3 style={{ marginTop: 0, color: ticketStatus === 'PAID' ? '#4ade80' : '#facc15' }}>
              {ticketStatus === 'PAID' ? '🎉 PAYMENT VERIFIED!' : isRlusd ? '⏳ RLUSD PAYMENT TICKET' : '⏳ SEAGULLCASH PAYMENT TICKET'}
            </h3>
            <p style={{ fontSize: '12px', color: '#ccc' }}>
              <strong>Card:</strong> {activeTicket.cardName}<br />
              <strong>Ship To:</strong> {activeTicket.buyerName}, {activeTicket.shippingAddress}
            </p>
            <div style={{ background: '#050505', border: '1px solid #222', padding: '12px', borderRadius: '8px', fontSize: '12px', wordBreak: 'normal', overflowWrap: 'break-word' }}>
              {activeTicket.quoteExpiresAt && (
                <div style={{ background: 'rgba(250,204,21,0.1)', border: '1px solid rgba(250,204,21,0.4)', borderRadius: '6px', padding: '6px 8px', marginBottom: '8px', fontSize: '10px', color: '#facc15' }}>
                  ⏱️ <strong>20-Minute Price Lock:</strong> Send payment before {new Date(activeTicket.quoteExpiresAt).toLocaleTimeString()} to lock this rate.
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
               <div><strong>Send Exactly:</strong> <span style={{ color: isRlusd ? '#4ade80' : '#00ffcc' }}>{sendLabel}</span></div>
                <button type="button" onClick={() => copyText(sendAmount, 'amt')} style={copyBtnStyle}>

                  {copiedField === 'amt' ? '✓' : 'COPY'}
                </button>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                <div><strong>To XRPL Address:</strong><br /><code style={{ wordBreak: 'normal', overflowWrap: 'break-word' }}>{activeTicket.depositAddress}</code></div>
                <button type="button" onClick={() => copyText(activeTicket.depositAddress, 'addr')} style={copyBtnStyle}>
                  {copiedField === 'addr' ? '✓' : 'COPY'}
                </button>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                <div><strong>Memo / Destination Tag:</strong><br /><code style={{ color: '#facc15', fontSize: '16px' }}>{activeTicket.memo}</code></div>
                <button type="button" onClick={() => copyText(activeTicket.memo, 'memo')} style={copyBtnStyle}>
                  {copiedField === 'memo' ? '✓' : 'COPY'}
                </button>
              </div>

              {activeTicket.buyerCode && (
                <div style={{ borderTop: '1px solid #222', paddingTop: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <strong style={{ color: '#e879f9' }}>Secret Buyer Code (SAVE THIS):</strong><br />
                    <code style={{ color: '#e879f9', fontSize: '16px', letterSpacing: '1px' }}>{activeTicket.buyerCode}</code>
                    <div style={{ fontSize: '10px', color: '#888' }}>Required to confirm delivery or open a dispute.</div>
                  </div>
                  <button type="button" onClick={() => copyText(activeTicket.buyerCode, 'bcode')} style={copyBtnStyle}>
                    {copiedField === 'bcode' ? '✓' : 'COPY'}
                  </button>
                </div>
              )}

             {activeTicket.buyerCode && (bioSupported || hasVaultBiometrics) && (
                <div style={{ borderTop: '1px solid #222', paddingTop: '10px', marginTop: '10px' }}>
                  <button
                    type="button"
                    onClick={handleBindBuyerBiometrics}
                    style={{ width: '100%', padding: '9px', background: 'rgba(0,255,204,0.12)', color: '#00ffcc', border: '1px solid #00ffcc', borderRadius: '6px', fontWeight: 'bold', fontSize: '11px', cursor: 'pointer' }}
                  >
                    🪪 LINK BIOMETRICS / PASSKEY TO THIS ORDER
                  </button>
                  <div style={{ fontSize: '10px', color: '#888', marginTop: '4px' }}>
                    Optional — confirm delivery or dispute with Face ID / Fingerprint later (your 6-char code still works as backup).
                  </div>
                  {bioBindMsg && (
                    <div style={{ fontSize: '11px', marginTop: '6px', color: bioBindMsg.includes('✅') ? '#4ade80' : '#ff4444' }}>
                      {bioBindMsg}
                    </div>
                  )}
                </div>
              )}
            </div>

           

            {ticketStatus === 'PAID' ? (
              <p style={{ color: '#4ade80', fontSize: '12px', marginTop: '12px' }}>
                Order confirmed on-chain! Save Memo <strong>{activeTicket.memo}</strong> and Secret Code <strong>{activeTicket.buyerCode}</strong> for TRACK ORDER.
              </p>
            ) : (
              <p style={{ color: '#888', fontSize: '11px', marginTop: '12px' }}>
                Listening on XRPL ledger for your {isRlusd ? 'RLUSD' : 'SeagullCash'} deposit... Save both Memo {activeTicket.memo} and your Secret Buyer Code before closing.
              </p>
            )}
            <button onClick={() => setActiveTicket(null)} style={{ width: '100%', marginTop: '14px', padding: '10px', background: '#222', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>
              CLOSE
            </button>
          </div>
        </div>
      )}

      {/* LEGAL & COMPLIANCE FOOTER */}
      <footer style={{ marginTop: '36px', paddingTop: '16px', borderTop: '1px solid #1a1a1a', textAlign: 'center', fontSize: '11px', color: '#6b7280', lineHeight: '1.8' }}>
        <div style={{ display: 'flex', justifyContent: 'center', gap: '16px', flexWrap: 'wrap', marginBottom: '6px' }}>
          <a href="/terms.html" target="_blank" rel="noreferrer" style={{ color: '#9ca3af', textDecoration: 'underline' }}>
            Terms of Service
          </a>
          <span style={{ color: '#333' }}>•</span>
          <a href="/privacy.html" target="_blank" rel="noreferrer" style={{ color: '#9ca3af', textDecoration: 'underline' }}>
            Privacy Policy
          </a>
          <span style={{ color: '#333' }}>•</span>
          <a href="mailto:admin@seagull-xlm.xyz" style={{ color: '#9ca3af', textDecoration: 'underline' }}>
            Contact Support
          </a>
        </div>
        <div style={{ fontSize: '10px', color: '#555' }}>
          © {new Date().getFullYear()} Bored Seagull Club • Seagull TCG Exchange • Settled on the XRP Ledger
        </div>
      </footer>
    </div>
  );
}

const inputStyle = { width: '100%', padding: '11px 12px', background: '#050505', color: '#fff', border: '1px solid #333', borderRadius: '8px', fontFamily: 'monospace', fontSize: '12px', boxSizing: 'border-box', outline: 'none' };
const modalOverlay = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', zIndex: 9999, padding: '16px', overflowY: 'auto', WebkitOverflowScrolling: 'touch' };
const modalBox = { background: '#0d0d0d', border: '1px solid #00ffcc', borderRadius: '14px', padding: '20px', width: '100%', maxWidth: '420px', maxHeight: 'calc(100dvh - 32px)', overflowY: 'auto', margin: 'auto 0', boxSizing: 'border-box' };
const copyBtnStyle = { padding: '4px 8px', background: '#1a1a1a', color: '#00d4ff', border: '1px solid #333', borderRadius: '5px', fontSize: '10px', cursor: 'pointer', fontFamily: 'monospace', flexShrink: 0 };
const pageBtnStyle = (active, disabled) => ({
  padding: '6px 12px',
  background: active ? '#00ffcc' : '#111',
  color: disabled ? '#444' : active ? '#000' : '#ccc',
  border: `1px solid ${active ? '#00ffcc' : '#2a2a2a'}`,
  borderRadius: '6px',
  fontSize: '12px',
  fontWeight: active ? 'bold' : 'normal',
  cursor: disabled ? 'not-allowed' : 'pointer',
  fontFamily: 'monospace'
});
