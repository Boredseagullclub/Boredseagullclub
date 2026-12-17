const { sendTcgDiscordAlert } = require('../utils/discordTcgAlerts');
const { fetchUspsTracking, parseShip24Tracking } = require('../services/uspsTracker');
const express = require('express');
const router = express.Router();

async function sendTcgAlert(message) {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: message })
    });
  } catch {}
}


// 🛡️ Brute-force rate limiter for 6-char buyer/seller code & auth endpoints
const tcgRateBuckets = new Map();
const SENSITIVE_TCG_PATH = /(confirm|dispute|seller|biometrics|tracking|cancel|manage|offer)/i;

function tcgCodeRateLimit(maxAttempts = 8, windowMs = 15 * 60 * 1000) {
  return (req, res, next) => {
    if (!['POST', 'PUT', 'DELETE'].includes(req.method) || !SENSITIVE_TCG_PATH.test(req.path)) {
      return next();
    }
    const ip = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
      .toString().split(',')[0].trim();
    const key = `${ip}:${req.path}`;
    const now = Date.now();
    let entry = tcgRateBuckets.get(key);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
    }
    entry.count += 1;
    tcgRateBuckets.set(key, entry);

    if (tcgRateBuckets.size > 2000) {
      for (const [k, v] of tcgRateBuckets.entries()) {
        if (now > v.resetAt) tcgRateBuckets.delete(k);
      }
    }

    if (entry.count > maxAttempts) {
      const retryMin = Math.ceil((entry.resetAt - now) / 60000);
      return res.status(429).json({
        success: false,
        error: `Too many attempts. Try again in ${retryMin} minute(s).`
      });
    }
    next();
  };
}
router.use(tcgCodeRateLimit(8, 15 * 60 * 1000));

const mongoose = require('mongoose');
const crypto = require('crypto');

const MINT_TREASURY_ADDRESS = 'rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf';
const TCG_DEPOSIT_ADDRESS = (process.env.XRPL_DEPOSIT_ADDRESS || 'rVKvTekTiqygS9qB27MPmsoDLyuD8PksF').trim();
const XRPL_ADDR_REGEX = /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/;
const ALLOWED_GAMES = new Set(['Yu-Gi-Oh!', 'Pokemon', 'One Piece', 'Magic', 'Topps / Sports']);
const MAX_IMAGE_CHARS = 800 * 1024; // ~600 KB binary image as base64
const ENC_PREFIX = 'enc:v1:';
const RLUSD_CHECKOUT_MARKUP_PCT = 5; // 15% premium for paying in RLUSD instead of SGH


const REPORT_REASONS = new Set([
  'Counterfeit / Fake',
  'Wrong Rarity or Grade',
  'Stolen / Misleading Image',
  'Scam / Suspicious',
  'Other'
]);

const escHtml = (str) =>
  String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function getClientIpHash(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = fwd || req.ip || req.socket?.remoteAddress || 'unknown';
  return crypto.createHash('sha256').update(ip).digest('hex').slice(0, 24);
}

async function notifyAdminFlag({ listing, reason, details, totalReports }) {
  const cardName = escHtml(listing.cardName);
  const game = escHtml(listing.game);
  const seller = escHtml(listing.sellerPayoutAddress);
  const cleanReason = escHtml(reason);
  const cleanDetails = details ? escHtml(details) : 'None provided';

  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgChatId = (process.env.TCG_ADMIN_TELEGRAM_CHAT_ID || process.env.TELEGRAM_CHAT_ID || '').trim();
  if (tgToken && tgChatId) {
    const tgText =
      `🚩 <b>TCG LISTING FLAGGED FOR REVIEW</b>\n\n` +
      `<b>Card:</b> ${cardName} (${game})\n` +
      `<b>Listing ID:</b> <code>${listing._id}</code>\n` +
      `<b>Seller:</b> <code>${seller}</code>\n` +
      `<b>Reason:</b> ${cleanReason}\n` +
      `<b>Details:</b> ${cleanDetails}\n` +
      `<b>Unique Reports:</b> ${totalReports}`;

    fetch(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: tgChatId,
        text: tgText,
        parse_mode: 'HTML',
        disable_web_page_preview: true
      })
    }).catch(() => {});
  }

  const discordUrl = process.env.TCG_DISCORD_WEBHOOK?.trim();
  if (discordUrl) {
    fetch(discordUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content:
          `🚩 **TCG LISTING FLAGGED FOR REVIEW**\n` +
          `**Card:** ${listing.cardName} (${listing.game})\n` +
          `**Listing ID:** \`${listing._id}\`\n` +
          `**Seller:** \`${listing.sellerPayoutAddress}\`\n` +
          `**Reason:** ${reason}\n` +
          `**Details:** ${details || 'None provided'}\n` +
          `**Unique Reports:** ${totalReports}`
      })
    }).catch(() => {});
  }
}


const getDb = () => mongoose.connection.db;

// --- 1. IN-MEMORY SLIDING-WINDOW RATE LIMITER (Zero external deps) ---
function createRateLimiter({ windowMs, max, message }) {
  const hits = new Map();
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of hits.entries()) {
      if (now > entry.resetAt) hits.delete(ip);
    }
  }, Math.min(windowMs, 60 * 1000));
  if (cleanup.unref) cleanup.unref();

  return (req, res, next) => {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const ip = fwd || req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();

    if (hits.size > 10000) hits.clear(); // Prevent memory exhaustion from spoofed IPs

    let entry = hits.get(ip);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(ip, entry);
    }

    entry.count += 1;
    if (entry.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        success: false,
        error: message || `Too many requests. Try again in ${retryAfterSec}s.`
      });
    }
    next();
  };
}

const readLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 120,
  message: 'Too many requests. Please slow down.'
});

const writeLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many listing/purchase submissions. Try again in a few minutes.'
});

const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Too many verification attempts. Try again in 15 minutes.'
});

// --- 2. ASYNC SCRYPT PASSWORD HASHING (Non-blocking, 100% compatible with existing hashes) ---
function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(String(password), salt, 64, (err, derived) => {
      if (err) return reject(err);
      resolve(`${salt}:${derived.toString('hex')}`);
    });
  });
}

function verifyPassword(password, stored) {
  return new Promise((resolve) => {
    if (!stored || typeof stored !== 'string' || !stored.includes(':')) {
      return resolve(false);
    }
    const [salt, key] = stored.split(':');
    if (!salt || !key) return resolve(false);
    let keyBuf;
    try {
      keyBuf = Buffer.from(key, 'hex');
    } catch {
      return resolve(false);
    }
    crypto.scrypt(String(password), salt, 64, (err, derived) => {
      if (err || keyBuf.length !== derived.length) return resolve(false);
      resolve(crypto.timingSafeEqual(keyBuf, derived));
    });
  });
}

async function verifyAuthSecret({ password, bioKey }, doc, { pwdField = 'passwordHash', bioField = 'bioKeyHash' } = {}) {
  if (bioKey && typeof bioKey === 'string' && bioKey.length >= 32 && doc[bioField]) {
    if (await verifyPassword(bioKey, doc[bioField])) return true;
  }
  if (password && typeof password === 'string' && doc[pwdField]) {
    if (await verifyPassword(password, doc[pwdField])) return true;
  }
  return false;
}


// --- 3. AES-256-GCM ENCRYPTION AT REST FOR BUYER/SELLER PII ---
let warnedMissingEncKey = false;

function getEncryptionKey() {
  const raw = process.env.TCG_ENCRYPTION_KEY?.trim();
  if (!raw || raw.length < 16) {
    if (!warnedMissingEncKey) {
      warnedMissingEncKey = true;
      console.warn('[TCG-SECURITY] ⚠️ TCG_ENCRYPTION_KEY not set in .env (min 16 chars). PII stored unencrypted until set.');
    }
    return null;
  }
  return crypto.createHash('sha256').update(raw).digest();
}

function encryptPII(value) {
  const str = String(value || '').trim();
  if (!str) return '';
  const key = getEncryptionKey();
  if (!key) return str;

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptPII(value) {
  const str = String(value || '');
  if (!str.startsWith(ENC_PREFIX)) return str; // Backward compatible with existing plaintext orders
  const key = getEncryptionKey();
  if (!key) return '[Encrypted — Set TCG_ENCRYPTION_KEY]';

  try {
    const parts = str.slice(ENC_PREFIX.length).split(':');
    if (parts.length !== 3) return str;
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final()
    ]);
    return decrypted.toString('utf8');
  } catch {
    return '[Decryption Failed]';
  }
}

function decryptOrderPII(order) {
  if (!order) return order;
  return {
    ...order,
    buyerName: decryptPII(order.buyerName),
    shippingAddress: decryptPII(order.shippingAddress),
    sellerContact: decryptPII(order.sellerContact)
  };
}

// --- 4. INPUT VALIDATION & ADMIN AUTH HELPERS ---
function parseStrictAmount(raw, { allowZero = false } = {}) {
  const cleaned = String(raw ?? '').replace(/,/g, '').trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return null;
  if (allowZero ? num < 0 : num <= 0) return null;
  if (num > 1_000_000_000_000) return null;
  return Number(num.toFixed(6));
}

function validateImageUrl(raw) {
  const str = String(raw || '').trim();
  if (!str) return { ok: true, value: '' };
  if (str.length > MAX_IMAGE_CHARS) {
    return { ok: false, error: 'Image is too large (max ~600 KB). Please upload a smaller image.' };
  }
  const isHttp = /^https?:\/\/.+/i.test(str);
  const isSafeBase64 = /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(str);
  if (!isHttp && !isSafeBase64) {
    return { ok: false, error: 'Image must be an https:// URL or a standard JPEG/PNG/WebP upload.' };
  }
  return { ok: true, value: str };
}

const US_STATES = new Set([
  'AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD',
  'MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC',
  'SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','DC','PR'
]);

// Verified countries with door-to-door local government postal delivery scans (UPU S10)
const INTL_SHIPPING_COUNTRIES = {
  US: { name: 'United States', usdRate: 0 },
  CA: { name: 'Canada', usdRate: 14.99 },
  GB: { name: 'United Kingdom', usdRate: 16.99 },
  AU: { name: 'Australia', usdRate: 16.99 },
  JP: { name: 'Japan', usdRate: 16.99 },
  DE: { name: 'Germany', usdRate: 16.99 },
  FR: { name: 'France', usdRate: 16.99 },
  KR: { name: 'South Korea', usdRate: 16.99 },
  NL: { name: 'Netherlands', usdRate: 16.99 },
  SE: { name: 'Sweden', usdRate: 16.99 },
  NZ: { name: 'New Zealand', usdRate: 16.99 },
  SG: { name: 'Singapore', usdRate: 16.99 },
  CH: { name: 'Switzerland', usdRate: 16.99 },
  IE: { name: 'Ireland', usdRate: 16.99 },
  IT: { name: 'Italy', usdRate: 16.99 },
  ES: { name: 'Spain', usdRate: 16.99 }
};

function validateShippingAddress(parts, fallbackRaw) {
  const country = String(parts?.country || 'US').trim().toUpperCase();
  const countryCfg = INTL_SHIPPING_COUNTRIES[country];
  if (!countryCfg) {
    return { ok: false, error: 'Shipping to that country is not currently supported.' };
  }
  if (country === 'US') {
    const usRes = validateUsAddress(parts, fallbackRaw);
    return usRes.ok ? { ...usRes, country: 'US', isInternational: false } : usRes;
  }
  const street = String(parts?.street || '').trim().slice(0, 140);
  const apt = String(parts?.apt || '').trim().slice(0, 60);
  const city = String(parts?.city || '').trim().slice(0, 80);
  const region = String(parts?.state || '').trim().slice(0, 60);
  const postal = String(parts?.zip || '').trim().slice(0, 24);

  if (street.length < 4 || city.length < 2 || postal.length < 3) {
    return { ok: false, error: 'International address requires Street, City, and Postal Code.' };
  }
  const line1 = apt ? `${street}, ${apt}` : street;
  const line2 = region ? `${city}, ${region} ${postal}` : `${city} ${postal}`;
  return {
    ok: true,
    country,
    isInternational: true,
    formatted: `${line1}, ${line2}, ${countryCfg.name}`
  };
}

async function getIntlShippingSgh(countryCode) {
  const cfg = INTL_SHIPPING_COUNTRIES[countryCode];
  if (!cfg || !cfg.usdRate) return 0;
  let usdPerSgh = sghPriceCache.usdPerSgh;
  if (!usdPerSgh || Date.now() - sghPriceCache.updatedAt > 60000) {
    const [dexData, xrpUsd] = await Promise.all([fetchSghPerXrpOnChain(), fetchXrpUsdSpot()]);
    if (dexData && xrpUsd) {
      usdPerSgh = dexData.xrpPerSgh * xrpUsd;
      sghPriceCache = { usdPerSgh, xrpPerSgh: dexData.xrpPerSgh, xrpUsd, source: dexData.source, updatedAt: Date.now() }; global.__sghUsdPerSgh = sghPriceCache.usdPerSgh;
    }
  }
  if (!usdPerSgh || usdPerSgh <= 0) return null;
  return Math.ceil(cfg.usdRate / usdPerSgh);
}

async function getLiveUsdPerSgh() {
  let usdPerSgh = sghPriceCache.usdPerSgh;
  if (!usdPerSgh || Date.now() - sghPriceCache.updatedAt > 60000) {
    const [dexData, xrpUsd] = await Promise.all([fetchSghPerXrpOnChain(), fetchXrpUsdSpot()]);
    if (dexData && xrpUsd) {
      usdPerSgh = dexData.xrpPerSgh * xrpUsd;
      sghPriceCache = { usdPerSgh, xrpPerSgh: dexData.xrpPerSgh, xrpUsd, source: dexData.source, updatedAt: Date.now() }; global.__sghUsdPerSgh = sghPriceCache.usdPerSgh;
    }
  }
  return usdPerSgh && usdPerSgh > 0 ? usdPerSgh : null;
}

async function calcRlusdCheckoutTotal(totalSgh) {
  const usdPerSgh = await getLiveUsdPerSgh();
  if (!usdPerSgh) return null;
  const baseUsd = Number(totalSgh) * usdPerSgh;
  const markedUp = baseUsd * (1 + RLUSD_CHECKOUT_MARKUP_PCT / 100);
  return Number(Math.max(0.01, markedUp).toFixed(2));
}

function resolveListingPricing(listing, usdPerSgh) {
  if (listing?.pricingMode === 'USD_LOCKED' && Number(listing.priceUsd) > 0 && usdPerSgh > 0) {
    const liveCardSgh = Math.ceil(Number(listing.priceUsd) / usdPerSgh);
    const liveShipSgh = Number(listing.shippingCostUsd) > 0
      ? Math.ceil(Number(listing.shippingCostUsd) / usdPerSgh)
      : (parseStrictAmount(listing.shippingCostSgh || '0', { allowZero: true }) ?? 0);
    return {
      priceSgh: String(liveCardSgh),
      shippingCostSgh: String(liveShipSgh),
      usdPerSgh
    };
  }
  return {
    priceSgh: String(listing?.priceSgh || '0'),
    shippingCostSgh: String(listing?.shippingCostSgh || '0'),
    usdPerSgh: usdPerSgh || null
  };
}


function validateUsAddress(parts, fallbackRaw) {
  if (parts && typeof parts === 'object') {
    const street = String(parts.street || '').trim().slice(0, 120);
    const unit = String(parts.unit || '').trim().slice(0, 40);
    const city = String(parts.city || '').trim().slice(0, 80);
    const state = String(parts.state || '').trim().toUpperCase();
    const zip = String(parts.zip || '').trim();

    if (street.length < 5 || !/^\d+\s+\S+/.test(street)) {
      return { ok: false, error: 'Enter a valid street address (must start with a house/building number).' };
    }
    if (city.length < 2 || !/^[A-Za-z\s.'-]+$/.test(city)) {
      return { ok: false, error: 'Enter a valid city name.' };
    }
    if (!US_STATES.has(state)) {
      return { ok: false, error: 'Select a valid 2-letter US state.' };
    }
    if (!/^\d{5}(-\d{4})?$/.test(zip)) {
      return { ok: false, error: 'Enter a valid 5-digit US ZIP code (e.g. 92801).' };
    }

    const line1 = unit ? `${street}, ${unit}` : street;
    return { ok: true, formatted: `${line1}\n${city}, ${state} ${zip}` };
  }

  // Fallback if legacy client sends a single string
  const raw = String(fallbackRaw || '').trim().slice(0, 400);
  if (raw.length < 12 || !/\d{5}/.test(raw)) {
    return { ok: false, error: 'Complete US shipping address with 5-digit ZIP code is required.' };
  }
  return { ok: true, formatted: raw };
}


function requireAdmin(req, res, next) {
  const expected = process.env.TCG_ADMIN_PASSCODE?.trim();
  if (!expected || expected.length < 16) {
    return res.status(503).json({
      success: false,
      error: 'TCG_ADMIN_PASSCODE is not securely configured in .env (min 16 characters).'
    });
  }
  const provided = String(req.headers['x-admin-key'] || '');
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  if (!crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ success: false, error: 'Unauthorized admin key.' });
  }
  next();
}

// --- 5. SELLER TRUST SCORE AGGREGATION ---
async function getSellerStatsMap(addresses) {
  const uniqueAddrs = Array.from(new Set(addresses.filter(Boolean)));
  const statsMap = new Map();
  if (uniqueAddrs.length === 0) return statsMap;

    const [orderRows, ratingRows] = await Promise.all([
    getDb()
      .collection('tcg_orders')
      .aggregate([
        {
          $match: {
            sellerPayoutAddress: { $in: uniqueAddrs },
            status: { $in: ['COMPLETED', 'DISPUTED', 'REFUNDED'] }
          }
        },
        {
          $group: {
            _id: '$sellerPayoutAddress',
            completedSales: {
              $sum: { $cond: [{ $eq: ['$status', 'COMPLETED'] }, 1, 0] }
            },
            refundedDisputes: {
              $sum: { $cond: [{ $eq: ['$status', 'REFUNDED'] }, 1, 0] }
            },
            activeDisputes: {
              $sum: { $cond: [{ $eq: ['$status', 'DISPUTED'] }, 1, 0] }
            },
            totalVolumeSgh: {
              $sum: {
                $cond: [
                  { $eq: ['$status', 'COMPLETED'] },
                  {
                    $convert: {
                      input: { $ifNull: ['$paidAmountSgh', '$expectedAmountSgh'] },
                      to: 'double',
                      onError: 0,
                      onNull: 0
                    }
                  },
                  0
                ]
              }
            }
          }
        }
      ])
      .toArray(),
    getDb()
      .collection('tcg_orders')
      .aggregate([
        {
          $match: {
            sellerPayoutAddress: { $in: uniqueAddrs },
            sellerRating: { $gte: 1, $lte: 5 }
          }
        },
        {
          $group: {
            _id: '$sellerPayoutAddress',
            avgStars: { $avg: '$sellerRating' },
            ratingCount: { $sum: 1 }
          }
        }
      ])
      .toArray()
  ]);

  const ratingsBySeller = new Map();
  for (const r of ratingRows) {
    ratingsBySeller.set(r._id, {
      avgStars: Math.round(r.avgStars * 10) / 10,
      ratingCount: r.ratingCount
    });
  }

  for (const row of orderRows) {
    const resolved = row.completedSales + row.refundedDisputes;
    const trustPct = resolved > 0 ? Math.round((row.completedSales / resolved) * 100) : null;
    const totalVolumeSgh = Math.round(row.totalVolumeSgh * 100) / 100;
    const rStats = ratingsBySeller.get(row._id) || { avgStars: null, ratingCount: 0 };
    const verified =
      row.completedSales >= 5 &&
      trustPct !== null &&
      trustPct >= 95 &&
      row.activeDisputes === 0 &&
      totalVolumeSgh >= 500 &&
      (rStats.ratingCount === 0 || rStats.avgStars >= 4.5);

    statsMap.set(row._id, {
      completedSales: row.completedSales,
      refundedDisputes: row.refundedDisputes,
      activeDisputes: row.activeDisputes,
      totalVolumeSgh,
      trustPct,
      avgStars: rStats.avgStars,
      ratingCount: rStats.ratingCount,
      verified
    });
  }

  return statsMap;
 }

// ============================================================================
// ROUTES
// ============================================================================

// 1. GET ACTIVE LISTINGS (Server-Side Search, Filter, Sort, Pagination + Seller Trust Stats)

router.get('/listings/:id/image', readLimiter, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).end();
    }
    const item = await mongoose.connection.db
      .collection('tcg_listings')
      .findOne(
        { _id: new mongoose.Types.ObjectId(req.params.id) },
        { projection: { imageUrl: 1, imageUrls: 1 } }
      );
    const raw = (item && Array.isArray(item.imageUrls) && item.imageUrls[0]) || (item && item.imageUrl);
    if (!raw) return res.status(404).end();

    if (/^https?:\/\//i.test(raw)) {
      return res.redirect(302, raw);
    }

    const match = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!match) return res.status(404).end();

    const buf = Buffer.from(match[2], 'base64');
    res.setHeader('Content-Type', match[1]);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    return res.send(buf);
  } catch (err) {
    console.error('GET /listings/:id/image error:', err);
    return res.status(500).end();
  }
});

router.get('/listings/:id', readLimiter, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid listing ID' });
    }
    const item = await mongoose.connection.db
      .collection('tcg_listings')
      .findOne(
        { _id: new mongoose.Types.ObjectId(req.params.id) },
        { projection: { sellerPassword: 0, sellerPasswordHash: 0, passwordHash: 0, editPassword: 0 } }
      );
    if (!item) return res.status(404).json({ error: 'Listing not found' });
    res.json({ listing: item });
  } catch (err) {
    console.error('GET /listings/:id error:', err);
    res.status(500).json({ error: 'Failed to load listing' });
  }
});

router.get('/listings', readLimiter, async (req, res) => {
  try {
    const { game, rarity, search, sort = 'newest', gradedOnly, soldOnly } = req.query;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(48, Math.max(1, parseInt(req.query.limit, 10) || 12));

    const now = new Date();
    const isSoldView = soldOnly === 'true';
    const seventyTwoHoursAgo = new Date(now.getTime() - 72 * 60 * 60 * 1000);

    const match = isSoldView
      ? {
          status: 'SOLD',
          $or: [
            { soldAt: { $gte: seventyTwoHoursAgo } },
            { soldAt: { $exists: false }, updatedAt: { $gte: seventyTwoHoursAgo } }
          ]
        }
      : {
          status: 'AVAILABLE',
          $and: [{ $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: now } }] }]
        };


    if (game && game !== 'ALL') match.game = String(game);
    if (rarity && rarity !== 'ALL') match.rarity = String(rarity);
    if (req.query.sportCategory && req.query.sportCategory !== 'ALL') match.sportCategory = String(req.query.sportCategory);
    if (req.query.cardType && req.query.cardType !== 'ALL') match.cardType = String(req.query.cardType);
    if (req.query.brand && req.query.brand !== 'ALL') match.brand = String(req.query.brand);
    if (req.query.auctionsOnly === 'true') match.listingType = 'AUCTION';
    if (gradedOnly === 'true') {
      match.grade = { $nin: ['', '0', 'Ungraded', 'ungraded', 'Raw', 'raw', null] };
    }

    if (search && String(search).trim()) {
      const safeRegex = String(search).trim().slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(safeRegex, 'i');
      match.$or = [
        { cardName: regex },
        { rarity: regex },
        { description: regex },
        { condition: regex },
        { grade: regex },
        { game: regex }
      ];
    }

    const col = getDb().collection('tcg_listings');
    const totalItems = await col.countDocuments(match);
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const safePage = Math.min(page, totalPages);
    const skip = (safePage - 1) * limit;

    let listings;
    if (sort === 'price_asc' || sort === 'price_desc') {
      const sortDir = sort === 'price_asc' ? 1 : -1;
      listings = await col.aggregate(
        [
          { $match: match },
          {
            $addFields: {
              _sortTotal: {
                $add: [
                  { $convert: { input: '$priceSgh', to: 'double', onError: 0, onNull: 0 } },
                  { $convert: { input: '$shippingCostSgh', to: 'double', onError: 0, onNull: 0 } }
                ]
              }
            }
          },
          { $sort: { _sortTotal: sortDir, createdAt: -1 } },
          { $skip: skip },
          { $limit: limit },
          { $project: { passwordHash: 0, sellerContact: 0, bioKeyHash: 0, _sortTotal: 0 } }
        ],
        { allowDiskUse: true }
      ).toArray();
    } else {
      const sortObj = sort === 'oldest' ? { createdAt: 1 } : { createdAt: -1 };
      listings = await col
        .find(match, { projection: { passwordHash: 0, bioKeyHash: 0, sellerContact: 0 } })
        .sort(sortObj)
        .skip(skip)
        .limit(limit)
        .toArray();
    }

    // Attach Seller Trust Stats + live USD_LOCKED SGH conversion
    const [statsMap, liveUsdPerSgh] = await Promise.all([
      getSellerStatsMap(listings.map(l => l.sellerPayoutAddress)),
      getLiveUsdPerSgh()
    ]);
    const enriched = listings.map(l => {
      const addr = String(l.sellerPayoutAddress || '');
      const shortWallet = addr.length > 10 ? `${addr.slice(0, 5)}...${addr.slice(-4)}` : addr;
      const stats = statsMap.get(addr) || {
        completedSales: 0,
        refundedDisputes: 0,
        activeDisputes: 0,
        totalVolumeSgh: 0,
        trustPct: null,
        avgStars: null,
        ratingCount: 0,
        verified: false
      };
      const resolved = resolveListingPricing(l, liveUsdPerSgh);
      return {
        ...l,
        priceSgh: resolved.priceSgh,
        shippingCostSgh: resolved.shippingCostSgh,
        pricingMode: l.pricingMode || 'FIXED_SGH',
        liveUsdPerSgh: resolved.usdPerSgh,
        sellerStats: { ...stats, shortWallet }
      };
    });

    res.json({
      success: true,
      listings: enriched,
      pagination: {
        page: safePage,
        limit,
        totalItems,
        totalPages
      }
    });
  } catch (err) {
    console.error('[TCG GET LISTINGS ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to load listings.' });
  }
});

// 2. CREATE A NEW LISTING (Validated + Async Scrypt + Encrypted Seller Contact)
router.post('/listings', writeLimiter, async (req, res) => {
  try {
    const {
      game,
      rarity,
      cardName,
      imageUrl,
      description,
      condition,
      conditionNotes,
      grade,
      shippingCostSgh,
      priceSgh,
      sellerPayoutAddress,
      sellerContact,
      listingPassword,
      bioKey
    } = req.body;

    if (!ALLOWED_GAMES.has(String(game))) {
      return res.status(400).json({ success: false, error: 'Invalid TCG game category.' });
    }

    const cleanName = String(cardName || '').trim().slice(0, 120);
    if (cleanName.length < 2) {
      return res.status(400).json({ success: false, error: 'Card Name is required (min 2 characters).' });
    }

    const hasPwd = Boolean(listingPassword && String(listingPassword).length >= 6);
    const hasBio = Boolean(bioKey && typeof bioKey === 'string' && bioKey.length >= 32);

    if (!hasPwd && !hasBio) {
      return res.status(400).json({
        success: false,
        error: 'Provide a Listing Password (min 6 chars) or sign with Biometrics.'
      });
    }

    const listingType = String(req.body.listingType || 'FIXED').toUpperCase() === 'AUCTION' ? 'AUCTION' : 'FIXED';
    let startingBidSgh = null;
    let minBidIncrementSgh = null;
    let buyItNowSgh = null;
    let auctionEndsAt = null;
    if (listingType === 'AUCTION') {
      startingBidSgh = parseStrictAmount(req.body.startingBidSgh ?? priceSgh, { allowZero: false });
      if (startingBidSgh === null) {
        return res.status(400).json({ success: false, error: 'Starting Bid (SGH) must be a valid positive number.' });
      }
      const rawInc = req.body.minBidIncrementSgh;
      minBidIncrementSgh = (rawInc !== undefined && String(rawInc).trim() !== '')
        ? parseStrictAmount(rawInc, { allowZero: false })
        : Math.max(1, Math.ceil(startingBidSgh * 0.05));
      if (minBidIncrementSgh === null) {
        return res.status(400).json({ success: false, error: 'Minimum Bid Increment must be a positive number.' });
      }
      if (req.body.buyItNowSgh !== undefined && String(req.body.buyItNowSgh).trim() !== '') {
        buyItNowSgh = parseStrictAmount(req.body.buyItNowSgh, { allowZero: false });
        if (buyItNowSgh === null || buyItNowSgh <= startingBidSgh) {
          return res.status(400).json({ success: false, error: 'Buy It Now price must be higher than the Starting Bid.' });
        }
      }
      if (req.body.auctionEndsAt) {
        const customEnd = new Date(req.body.auctionEndsAt);
        const diffMs = customEnd.getTime() - Date.now();
        if (Number.isNaN(customEnd.getTime()) || diffMs < 60 * 60 * 1000 || diffMs > 60 * 24 * 60 * 60 * 1000) {
          return res.status(400).json({ success: false, error: 'Auction end time must be between 1 hour and 60 days from now.' });
        }
        auctionEndsAt = customEnd;
      } else {
        const PRESET_HOURS = { '24H': 24, '3D': 72, '7D': 168, '14D': 336, '30D': 720 };
        const presetKey = String(req.body.auctionDuration || '7D').toUpperCase();
        const hrs = PRESET_HOURS[presetKey] || Math.min(1440, Math.max(1, parseInt(req.body.auctionDurationHours, 10) || 168));
        auctionEndsAt = new Date(Date.now() + hrs * 60 * 60 * 1000);
      }
    }

    const pricingMode = String(req.body.pricingMode || 'FIXED_SGH').toUpperCase() === 'USD_LOCKED'
      ? 'USD_LOCKED'
      : 'FIXED_SGH';

    let parsedPrice = null;
    let parsedShipping = 0;
    let parsedPriceUsd = null;
    let parsedShippingUsd = null;

    if (pricingMode === 'USD_LOCKED') {
      parsedPriceUsd = parseStrictAmount(req.body.priceUsd, { allowZero: false });
      if (parsedPriceUsd === null) {
        return res.status(400).json({ success: false, error: 'USD Price must be a valid positive number for Volatility Lock.' });
      }
      parsedShippingUsd = parseStrictAmount(
        req.body.shippingCostUsd === '' || req.body.shippingCostUsd === undefined ? '0' : req.body.shippingCostUsd,
        { allowZero: true }
      );
      if (parsedShippingUsd === null) {
        return res.status(400).json({ success: false, error: 'USD Shipping Cost must be 0 or a positive number.' });
      }
      const liveRate = await getLiveUsdPerSgh();
      if (!liveRate) {
        return res.status(503).json({ success: false, error: 'Live SGH price unavailable to initialize USD-locked listing.' });
      }
      parsedPrice = Math.ceil(parsedPriceUsd / liveRate);
      parsedShipping = parsedShippingUsd > 0 ? Math.ceil(parsedShippingUsd / liveRate) : 0;
    } else {
      parsedPrice = parseStrictAmount(priceSgh, { allowZero: false });
      if (parsedPrice === null) {
        return res.status(400).json({ success: false, error: 'Card Price must be a valid positive number.' });
      }
      parsedShipping = parseStrictAmount(shippingCostSgh === '' || shippingCostSgh === undefined ? '0' : shippingCostSgh, { allowZero: true });
      if (parsedShipping === null) {
        return res.status(400).json({ success: false, error: 'Shipping Cost must be 0 or a positive number.' });
      }
    }

    const cleanPayout = String(sellerPayoutAddress || MINT_TREASURY_ADDRESS).trim();
    if (!XRPL_ADDR_REGEX.test(cleanPayout)) {
      return res.status(400).json({ success: false, error: 'Invalid XRPL Payout Address (must start with r...).' });
    }

    const imgCheck = validateImageUrl(imageUrl);
    if (!imgCheck.ok) {
      return res.status(400).json({ success: false, error: imgCheck.error });
    }
    const rawImageList = Array.isArray(req.body.imageUrls) ? req.body.imageUrls.slice(0, 3) : [];
    const validImageUrls = [];
    for (const rawImg of rawImageList) {
      if (!String(rawImg || '').trim()) continue;
      const chk = validateImageUrl(rawImg);
      if (!chk.ok) return res.status(400).json({ success: false, error: chk.error });
      if (chk.value) validImageUrls.push(chk.value);
    }
    if (validImageUrls.length === 0 && imgCheck.value) {
      validImageUrls.push(imgCheck.value);
    }

      const cleanGrade = String(grade || '').trim().slice(0, 30);
    const expOption = String(req.body.expirationOption || '1M').toUpperCase();
    const EXP_DAYS_MAP = { '1W': 7, '1M': 30, '6M': 180, '1Y': 365 };

    if (expOption === 'NEVER' && !hasBio) {
      return res.status(400).json({
        success: false,
        error: 'Never-expiring listings require Biometrics / Passkey opt-in so you cannot get locked out.'
      });
    }

    const days = EXP_DAYS_MAP[expOption] || Math.min(365, Math.max(7, parseInt(req.body.durationDays, 10) || 30));
    const expiresAt = expOption === 'NEVER' ? null : new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    const doc = {
      game: String(game),
      rarity: String(rarity || '').trim().slice(0, 60),
      cardName: cleanName,
      imageUrl: validImageUrls[0] || imgCheck.value,
      imageUrls: validImageUrls,
      description: String(description || '').trim().slice(0, 800),
      condition: String(condition || 'Ungraded').trim().slice(0, 60),
      conditionNotes: String(conditionNotes || '').trim().slice(0, 500),
      grade: !cleanGrade || cleanGrade === '0' ? 'Ungraded' : cleanGrade,
      pricingMode,
      priceUsd: parsedPriceUsd !== null ? Number(parsedPriceUsd.toFixed(2)) : null,
      shippingCostUsd: parsedShippingUsd !== null ? Number(parsedShippingUsd.toFixed(2)) : null,
      shippingCostSgh: String(parsedShipping),
      allowInternational: Boolean(req.body?.allowInternational),
      sellerCountry: String(req.body?.sellerCountry || "US").toUpperCase().slice(0, 2),
      shippingCaSgh: req.body?.shippingCaSgh ? String(Number(req.body.shippingCaSgh)) : "",
      shippingIntlSgh: req.body?.shippingIntlSgh ? String(Number(req.body.shippingIntlSgh)) : "",
      priceSgh: String(parsedPrice),
      sellerPayoutAddress: cleanPayout,
      sellerContact: encryptPII(String(sellerContact || 'House Listing').trim().slice(0, 120)),
      passwordHash: hasPwd ? await hashPassword(listingPassword) : '',
      bioKeyHash: hasBio ? await hashPassword(bioKey) : '',
      listingType,
      ...(listingType === 'AUCTION' ? {
        priceSgh: String(buyItNowSgh || startingBidSgh),
        startingBidSgh: String(startingBidSgh),
        minBidIncrementSgh: String(minBidIncrementSgh),
        buyItNowSgh: buyItNowSgh ? String(buyItNowSgh) : '',
        currentBidSgh: '0',
        bidCount: 0,
        highestBidderWallet: '',
        highestBidMemo: '',
        auctionEndsAt
      } : {}),
      status: 'AVAILABLE',
      expirationOption: listingType === 'AUCTION' ? 'AUCTION' : expOption,
      createdAt: new Date(),
      expiresAt: listingType === 'AUCTION' ? auctionEndsAt : expiresAt
    };

    if (String(game) === 'Topps / Sports') {
      doc.sportCategory = String(req.body.sportCategory || 'Baseball (MLB)').trim().slice(0, 60);
      doc.cardType = String(req.body.cardType || 'Base').trim().slice(0, 60);
      doc.brand = String(req.body.brand || 'Topps').trim().slice(0, 60);
    }
    const result = await getDb().collection('tcg_listings').insertOne(doc);
    const { passwordHash, bioKeyHash, sellerContact: _hidden, ...safeDoc } = doc;
    res.json({ success: true, listing: { ...safeDoc, _id: result.insertedId } });
  } catch (err) {
    console.error('[TCG CREATE LISTING ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to create listing.' });
  }
});

// 3. SELLER: EDIT LISTING (Rate-Limited + Password Protected + Strict Price Validation)
router.patch('/listings/:id', authLimiter, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, error: 'Invalid listing ID.' });
    }

    const { listingPassword, bioKey, priceSgh, shippingCostSgh, rarity, condition, conditionNotes, grade, description } = req.body;
if (!listingPassword && !bioKey) {
  return res.status(400).json({ success: false, error: 'Listing password or biometric passkey is required.' });
}

        const listing = await getDb().collection('tcg_listings').findOne({
      _id: new mongoose.Types.ObjectId(req.params.id),
      status: { $in: ['AVAILABLE', 'EXPIRED'] }
    });


    if (!listing || !(await verifyAuthSecret({ password: listingPassword, bioKey }, listing))) {
  return res.status(403).json({ success: false, error: 'Invalid password/biometric passkey or listing unavailable.' });
}

    const updates = { updatedAt: new Date() };
    if (req.body.pricingMode !== undefined) {
      updates.pricingMode = String(req.body.pricingMode).toUpperCase() === 'USD_LOCKED' ? 'USD_LOCKED' : 'FIXED_SGH';
    }
    const nextMode = updates.pricingMode || listing.pricingMode || 'FIXED_SGH';
    if (nextMode === 'USD_LOCKED' && (req.body.priceUsd !== undefined || req.body.shippingCostUsd !== undefined)) {
      const liveRate = await getLiveUsdPerSgh();
      if (!liveRate) {
        return res.status(503).json({ success: false, error: 'Live SGH price unavailable to update USD-locked listing.' });
      }
      if (req.body.priceUsd !== undefined && String(req.body.priceUsd).trim() !== '') {
        const pUsd = parseStrictAmount(req.body.priceUsd, { allowZero: false });
        if (pUsd === null) return res.status(400).json({ success: false, error: 'USD Price must be a valid positive number.' });
        updates.priceUsd = Number(pUsd.toFixed(2));
        updates.priceSgh = String(Math.ceil(pUsd / liveRate));
      }
      if (req.body.shippingCostUsd !== undefined) {
        const sUsd = parseStrictAmount(req.body.shippingCostUsd === '' ? '0' : req.body.shippingCostUsd, { allowZero: true });
        if (sUsd === null) return res.status(400).json({ success: false, error: 'USD Shipping Cost must be 0 or a positive number.' });
        updates.shippingCostUsd = Number(sUsd.toFixed(2));
        updates.shippingCostSgh = sUsd > 0 ? String(Math.ceil(sUsd / liveRate)) : '0';
      }
    }
    if (priceSgh !== undefined && String(priceSgh).trim() !== '') {
      const parsedPrice = parseStrictAmount(priceSgh, { allowZero: false });
      if (parsedPrice === null) {
        return res.status(400).json({ success: false, error: 'Card Price must be a valid positive number.' });
      }
      updates.priceSgh = String(parsedPrice);
    }
    if (shippingCostSgh !== undefined) {
      const parsedShipping = parseStrictAmount(shippingCostSgh === '' ? '0' : shippingCostSgh, { allowZero: true });
      if (parsedShipping === null) {
        return res.status(400).json({ success: false, error: 'Shipping Cost must be 0 or a positive number.' });
      }
      updates.shippingCostSgh = String(parsedShipping);
    }
    if (req.body?.allowInternational !== undefined) {
      updates.allowInternational = Boolean(req.body.allowInternational);
    }
    if (req.body?.shippingCaSgh !== undefined) {
      updates.shippingCaSgh = req.body.shippingCaSgh !== "" ? String(Number(req.body.shippingCaSgh)) : "";
    }
    if (req.body?.shippingIntlSgh !== undefined) {
      updates.shippingIntlSgh = req.body.shippingIntlSgh !== "" ? String(Number(req.body.shippingIntlSgh)) : "";
    }
    if (rarity !== undefined) updates.rarity = String(rarity).trim().slice(0, 60);
    if (condition !== undefined) updates.condition = String(condition).trim().slice(0, 60);
    if (conditionNotes !== undefined) updates.conditionNotes = String(conditionNotes).trim().slice(0, 500);
    if (grade !== undefined) {
      const g = String(grade).trim().slice(0, 30);
      updates.grade = !g || g === '0' ? 'Ungraded' : g;
    }
    if (description !== undefined) updates.description = String(description).trim().slice(0, 800);
    if (Array.isArray(req.body.imageUrls)) {
      const validImgs = [];
      for (const rawImg of req.body.imageUrls.slice(0, 3)) {
        if (!String(rawImg || '').trim()) continue;
        const chk = validateImageUrl(rawImg);
        if (!chk.ok) return res.status(400).json({ success: false, error: chk.error });
        if (chk.value) validImgs.push(chk.value);
      }
      updates.imageUrls = validImgs;
      updates.imageUrl = validImgs[0] || '';
    }

    const hasActiveBids = listing.listingType === 'AUCTION' && Number(listing.bidCount || 0) > 0;
    if (req.body.listingType !== undefined) {
      const reqType = String(req.body.listingType).toUpperCase() === 'AUCTION' ? 'AUCTION' : 'FIXED';
      if (hasActiveBids) {
        if (reqType !== 'AUCTION') {
          return res.status(400).json({ success: false, error: 'Cannot change auction format or terms once bids have been placed.' });
        }
      } else if (reqType === 'AUCTION') {
        const startBid = parseStrictAmount(req.body.startingBidSgh ?? req.body.priceSgh ?? listing.startingBidSgh ?? listing.priceSgh, { allowZero: false });
        if (startBid === null) {
          return res.status(400).json({ success: false, error: 'Starting Bid (SGH) must be a valid positive number.' });
        }
        const rawInc = req.body.minBidIncrementSgh;
        const minInc = (rawInc !== undefined && String(rawInc).trim() !== '')
          ? parseStrictAmount(rawInc, { allowZero: false })
          : Math.max(1, Math.ceil(startBid * 0.05));
        if (minInc === null) {
          return res.status(400).json({ success: false, error: 'Minimum Bid Increment must be a positive number.' });
        }
        let binPrice = null;
        if (req.body.buyItNowSgh !== undefined && String(req.body.buyItNowSgh).trim() !== '') {
          binPrice = parseStrictAmount(req.body.buyItNowSgh, { allowZero: false });
          if (binPrice === null || binPrice <= startBid) {
            return res.status(400).json({ success: false, error: 'Buy It Now price must be higher than the Starting Bid.' });
          }
        }
        let nextEndsAt = listing.auctionEndsAt ? new Date(listing.auctionEndsAt) : null;
        if (req.body.auctionEndsAt) {
          const customEnd = new Date(req.body.auctionEndsAt);
          const diffMs = customEnd.getTime() - Date.now();
          if (Number.isNaN(customEnd.getTime()) || diffMs < 60 * 60 * 1000 || diffMs > 60 * 24 * 60 * 60 * 1000) {
            return res.status(400).json({ success: false, error: 'Auction end time must be between 1 hour and 60 days from now.' });
          }
          nextEndsAt = customEnd;
        } else if (req.body.auctionDuration || !nextEndsAt || nextEndsAt.getTime() <= Date.now()) {
          const PRESET_HOURS = { '24H': 24, '3D': 72, '7D': 168, '14D': 336, '30D': 720 };
          const presetKey = String(req.body.auctionDuration || '7D').toUpperCase();
          const hrs = PRESET_HOURS[presetKey] || 168;
          nextEndsAt = new Date(Date.now() + hrs * 60 * 60 * 1000);
        }
        updates.listingType = 'AUCTION';
        updates.pricingMode = 'FIXED_SGH';
        updates.priceSgh = String(binPrice || startBid);
        updates.startingBidSgh = String(startBid);
        updates.minBidIncrementSgh = String(minInc);
        updates.buyItNowSgh = binPrice ? String(binPrice) : '';
        updates.currentBidSgh = listing.currentBidSgh || '0';
        updates.bidCount = listing.bidCount || 0;
        updates.auctionEndsAt = nextEndsAt;
        updates.expiresAt = nextEndsAt;
        updates.status = 'AVAILABLE';
      } else {
        updates.listingType = 'FIXED';
        updates.auctionEndsAt = null;
        updates.buyItNowSgh = '';
      }
    }

   if (req.body.renewDays) {
      const days = Math.min(60, Math.max(7, parseInt(req.body.renewDays, 10) || 30));
      updates.expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
      updates.status = 'AVAILABLE';
    }

    await getDb().collection('tcg_listings').updateOne({ _id: listing._id }, { $set: updates });
    res.json({ success: true, message: 'Listing updated.' });
  } catch (err) {
    console.error('[TCG EDIT LISTING ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to update listing.' });
  }
});


// 4. SELLER: CANCEL / DELETE LISTING (Rate-Limited + Password or Biometrics)
router.delete('/listings/:id', authLimiter, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, error: 'Invalid listing ID.' });
    }

    const { listingPassword, bioKey } = req.body;
    if (!listingPassword && !bioKey) {
      return res.status(400).json({ success: false, error: 'Listing password or biometric passkey is required.' });
    }

    const listing = await getDb().collection('tcg_listings').findOne({
      _id: new mongoose.Types.ObjectId(req.params.id),
      status: { $in: ['AVAILABLE', 'EXPIRED'] }
    });

    if (!listing || !(await verifyAuthSecret({ password: listingPassword, bioKey }, listing))) {
      return res.status(403).json({ success: false, error: 'Invalid password/biometric passkey or listing unavailable.' });
    }

    await getDb().collection('tcg_listings').deleteOne({ _id: listing._id });
    res.json({ success: true, message: 'Listing deleted.' });
  } catch (err) {
    console.error('[TCG DELETE LISTING ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to delete listing.' });
  }
});


// 4B. SELLER: BULK DELETE SELECTED LISTINGS (Biometrics or Password — Skips Non-Owned)
router.post('/listings/bulk-delete', authLimiter, async (req, res) => {
  try {
    const { listingIds, listingPassword, bioKey } = req.body;
    if (!Array.isArray(listingIds) || listingIds.length === 0 || listingIds.length > 50) {
      return res.status(400).json({ success: false, error: 'Select between 1 and 50 listings to delete.' });
    }
    if (!listingPassword && !bioKey) {
      return res.status(400).json({ success: false, error: 'Biometric passkey or listing password is required.' });
    }

    const validIds = Array.from(new Set(listingIds.map(String)))
      .filter(id => mongoose.Types.ObjectId.isValid(id))
      .map(id => new mongoose.Types.ObjectId(id));

    if (validIds.length === 0) {
      return res.status(400).json({ success: false, error: 'No valid listing IDs provided.' });
    }

    const candidates = await getDb().collection('tcg_listings').find({
      _id: { $in: validIds },
      status: { $in: ['AVAILABLE', 'EXPIRED'] }
    }).toArray();

    const ownedIds = [];
    for (const l of candidates) {
      if (await verifyAuthSecret({ password: listingPassword, bioKey }, l)) {
        ownedIds.push(l._id);
      }
    }

    const skippedCount = validIds.length - ownedIds.length;
    if (ownedIds.length === 0) {
      return res.status(403).json({
        success: false,
        error: 'None of the selected listings matched your biometric passkey or password.'
      });
    }

    await getDb().collection('tcg_listings').deleteMany({ _id: { $in: ownedIds } });
    res.json({
      success: true,
      deletedCount: ownedIds.length,
      skippedCount,
      message: skippedCount > 0
        ? `Deleted ${ownedIds.length} of your listing(s) (skipped ${skippedCount} not owned by you).`
        : `Deleted ${ownedIds.length} listing(s).`
    });
  } catch (err) {
    console.error('[TCG BULK DELETE ERROR]:', err);
    res.status(500).json({ success: false, error: 'Bulk delete failed.' });
  }
});

// 5. CREATE PURCHASE TICKET (Encrypts Buyer PII + Generates One-Time Secret Buyer Code)
router.post('/purchase', writeLimiter, async (req, res) => {
  try {
    const { listingId, buyerName, shippingAddress, shippingParts } = req.body;
    if (!mongoose.Types.ObjectId.isValid(listingId)) {
      return res.status(400).json({ success: false, error: 'Invalid listing ID.' });
    }

    const cleanBuyerName = String(buyerName || '').trim().slice(0, 120);
    if (cleanBuyerName.length < 2) {
      return res.status(400).json({ success: false, error: 'Full Name is required.' });
    }

    const addrCheck = validateShippingAddress(shippingParts, shippingAddress);
    if (!addrCheck.ok) {
      return res.status(400).json({ success: false, error: addrCheck.error });
    }
    const cleanAddress = addrCheck.formatted;


    if (cleanBuyerName.length < 2 || cleanAddress.length < 8) {
      return res.status(400).json({ success: false, error: 'Full Name and complete Shipping Address are required.' });
    }


    const listing = await getDb().collection('tcg_listings').findOne({
     _id: new mongoose.Types.ObjectId(listingId),
     status: 'AVAILABLE',
     $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: new Date() } }]
     });


    if (!listing) {
      return res.status(404).json({ success: false, error: 'Card is no longer available.' });
    }
    if (listing.listingType === 'AUCTION' && !(Number(listing.buyItNowSgh) > 0)) {
      return res.status(400).json({ success: false, error: 'This is an auction-only listing. Place a bid or make an offer instead.' });
    }

    let usdPerSghAtQuote = null;
    let rawCardPrice = listing.priceSgh;
    let rawShipCost = listing.shippingCostSgh || '0';
    if (listing.pricingMode === 'USD_LOCKED' && Number(listing.priceUsd) > 0) {
      usdPerSghAtQuote = await getLiveUsdPerSgh();
      if (!usdPerSghAtQuote) {
        return res.status(503).json({ success: false, error: 'Live SGH price unavailable for USD-locked checkout. Try again shortly.' });
      }
      const resolved = resolveListingPricing(listing, usdPerSghAtQuote);
      rawCardPrice = resolved.priceSgh;
      rawShipCost = resolved.shippingCostSgh;
    }
    const cardPrice = parseStrictAmount(rawCardPrice, { allowZero: false });
    let shipCost = parseStrictAmount(rawShipCost, { allowZero: true }) ?? 0;
    if (addrCheck.isInternational) {
      if (!listing.allowInternational) {
        return res.status(400).json({ success: false, error: 'This seller only ships within the United States.' });
      }
      const _buyerCc = String(addrCheck.country || req.body?.country || "US").toUpperCase();
      const _sellerCc = String(listing.sellerCountry || "US").toUpperCase();
      const lockedIntl = _buyerCc === _sellerCc
        ? Number(rawShipCost || 0)
        : ((_buyerCc === "CA" && _sellerCc === "US") || (_buyerCc === "US" && _sellerCc === "CA"))
          ? Number(listing.shippingCaSgh || 0)
          : Number(listing.shippingIntlSgh || 0);
      if (lockedIntl > 0) {
        shipCost = lockedIntl;
      } else {
        const intlSgh = await getIntlShippingSgh(addrCheck.country);
        if (intlSgh === null) {
          return res.status(503).json({ success: false, error: 'Live SGH price unavailable for international shipping calculation. Try again shortly.' });
        }
        shipCost = intlSgh;
      }
    }
    if (cardPrice === null) {
      return res.status(400).json({ success: false, error: 'Listing has an invalid price.' });
    }
    const totalSgh = String(Number((cardPrice + shipCost).toFixed(6)));

   const paymentCurrency = String(req.body?.paymentCurrency || 'SGH').toUpperCase() === 'RLUSD' ? 'RLUSD' : 'SGH';
    let expectedAmountRlusd = null;
    if (paymentCurrency === 'RLUSD') {
      expectedAmountRlusd = await calcRlusdCheckoutTotal(Number(totalSgh));
      if (expectedAmountRlusd === null) {
        return res.status(503).json({ success: false, error: 'Live SGH price unavailable for RLUSD quote. Try again shortly.' });
      }
    }

    // Generate collision-free 6-digit memo
    const ordersCol = getDb().collection('tcg_orders');
    let memo = '';
    for (let i = 0; i < 6; i++) {
      const candidate = String(crypto.randomInt(100000, 1000000));
      const exists = await ordersCol.findOne({ memo: candidate }, { projection: { _id: 1 } });
      if (!exists) {
        memo = candidate;
        break;
      }
    }
    if (!memo) {
      return res.status(500).json({ success: false, error: 'Could not allocate unique order memo. Please retry.' });
    }

    const buyerCode = crypto.randomBytes(3).toString('hex').toUpperCase(); // 6-char secret shown ONCE

    const orderDoc = {
      memo,
      tag: memo,
      listingId: listing._id,
      game: listing.game,
      cardName: listing.cardName,
      rarity: listing.rarity || '',
      imageUrl: listing.imageUrl,
      condition: listing.condition,
      conditionNotes: listing.conditionNotes || '',
      grade: listing.grade,
      cardPriceSgh: String(cardPrice),
      shippingCostSgh: String(shipCost),
      expectedAmountSgh: totalSgh,
      depositAddress: TCG_DEPOSIT_ADDRESS,
      buyerName: encryptPII(cleanBuyerName),
      shippingAddress: encryptPII(cleanAddress),
      buyerCodeHash: await hashPassword(buyerCode),
      sellerPayoutAddress: listing.sellerPayoutAddress,
      sellerContact: listing.sellerContact, // Already encrypted if created with hardened route
      status: 'WAITING_FOR_PAYMENT',
      trackingNumber: '',
      carrier: addrCheck.isInternational ? 'INTL_POST' : 'USPS',
      shippingCountry: addrCheck.country,
      isInternational: addrCheck.isInternational,
      buyerConfirmed: false,
      readyForPayout: false,
      escrowFrozen: false,
      disputeReason: '',
      payoutSent: false,
      inboundTxHash: '',
      pricingMode: listing.pricingMode || 'FIXED_SGH',
      usdPerSghAtQuote,
      quoteExpiresAt: (listing.pricingMode === 'USD_LOCKED' || paymentCurrency === 'RLUSD')
        ? new Date(Date.now() + 20 * 60 * 1000)
        : null,
      paymentCurrency,
      expectedAmountRlusd: expectedAmountRlusd ? String(expectedAmountRlusd) : null,
      rlusdMarkupPct: paymentCurrency === 'RLUSD' ? RLUSD_CHECKOUT_MARKUP_PCT : 0,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    await ordersCol.insertOne(orderDoc);
    const { buyerCodeHash, sellerContact: _sc, ...safeTicket } = orderDoc;
    res.json({
      success: true,
      ticket: {
        ...safeTicket,
        buyerName: cleanBuyerName,
        shippingAddress: cleanAddress,
        buyerCode
      }
    });
  } catch (err) {
    console.error('[TCG PURCHASE ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to create purchase ticket.' });
  }
});

// 5B. CREATE MULTI-ITEM CART PURCHASE TICKET (1 XRPL Payment In -> Independent Per-Seller Sub-Orders)
router.post('/purchase/cart', writeLimiter, async (req, res) => {
  try {
    const { listingIds, buyerName, shippingAddress, shippingParts } = req.body;
    if (!Array.isArray(listingIds) || listingIds.length === 0 || listingIds.length > 25) {
      return res.status(400).json({ success: false, error: 'Cart must contain between 1 and 25 cards.' });
    }

    const cleanBuyerName = String(buyerName || '').trim().slice(0, 120);
    if (cleanBuyerName.length < 2) {
      return res.status(400).json({ success: false, error: 'Full Name is required.' });
    }

    const addrCheck = validateShippingAddress(shippingParts, shippingAddress);
    if (!addrCheck.ok) {
      return res.status(400).json({ success: false, error: addrCheck.error });
    }
    const cleanAddress = addrCheck.formatted;

    if (cleanBuyerName.length < 2 || cleanAddress.length < 8) {
      return res.status(400).json({ success: false, error: 'Full Name and complete Shipping Address are required.' });
    }

    const uniqueIds = Array.from(new Set(listingIds.map(String))).filter(id => mongoose.Types.ObjectId.isValid(id));
    if (uniqueIds.length === 0) {
      return res.status(400).json({ success: false, error: 'Invalid listing IDs in cart.' });
    }

    const objectIds = uniqueIds.map(id => new mongoose.Types.ObjectId(id));
    const listings = await getDb().collection('tcg_listings').find({
      _id: { $in: objectIds },
      status: 'AVAILABLE',
      $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: new Date() } }]
    }).toArray();

    if (listings.length !== uniqueIds.length) {
      return res.status(404).json({
        success: false,
        error: 'One or more cards in your cart are no longer available. Please refresh and try again.'
      });
    }

    const hasUsdLocked = listings.some(l => l.pricingMode === 'USD_LOCKED' && Number(l.priceUsd) > 0);
    const liveCartRate = hasUsdLocked ? await getLiveUsdPerSgh() : null;
    if (hasUsdLocked && !liveCartRate) {
      return res.status(503).json({ success: false, error: 'Live SGH price unavailable for USD-locked items in cart. Try again shortly.' });
    }

    // Group items by seller so each seller ships 1 combined package and gets paid independently
    const bySeller = new Map();
    for (const l of listings) {
      const resolved = resolveListingPricing(l, liveCartRate);
      const cardPrice = parseStrictAmount(resolved.priceSgh, { allowZero: false });
      let shipCost = parseStrictAmount(resolved.shippingCostSgh || '0', { allowZero: true }) ?? 0;
      if (addrCheck.isInternational) {
        if (!l.allowInternational) {
          return res.status(400).json({ success: false, error: `"${l.cardName}" is US-only and cannot be shipped internationally.` });
        }
        const intlSgh = await getIntlShippingSgh(addrCheck.country);
        if (intlSgh === null) {
          return res.status(503).json({ success: false, error: 'Live SGH price unavailable for international shipping calculation. Try again shortly.' });
        }
        shipCost = intlSgh;
      }
      if (cardPrice === null) {
        return res.status(400).json({ success: false, error: `Listing "${l.cardName}" has an invalid price.` });
      }
      const sellerAddr = String(l.sellerPayoutAddress || MINT_TREASURY_ADDRESS).trim();
      if (!bySeller.has(sellerAddr)) {
        bySeller.set(sellerAddr, {
          sellerPayoutAddress: sellerAddr,
          sellerContact: l.sellerContact,
          items: [],
          cardsSubtotal: 0,
          maxShipping: 0
        });
      }
      const grp = bySeller.get(sellerAddr);
      grp.items.push({
        listingId: l._id,
        game: l.game,
        cardName: l.cardName,
        rarity: l.rarity || '',
        imageUrl: l.imageUrl || '',
        condition: l.condition || '',
        conditionNotes: l.conditionNotes || '',
        grade: l.grade || 'Ungraded',
        cardPriceSgh: String(cardPrice),
        shippingCostSgh: String(shipCost)
      });
      grp.cardsSubtotal = Number((grp.cardsSubtotal + cardPrice).toFixed(6));
      if (shipCost > grp.maxShipping) grp.maxShipping = shipCost;
    }

    const sellerGroups = Array.from(bySeller.values());
    let grandTotalNum = 0;
    for (const grp of sellerGroups) {
      grp.sellerTotal = Number((grp.cardsSubtotal + grp.maxShipping).toFixed(6));
      grandTotalNum = Number((grandTotalNum + grp.sellerTotal).toFixed(6));
    }
    const grandTotalSgh = String(grandTotalNum);
    const paymentCurrency = String(req.body?.paymentCurrency || 'SGH').toUpperCase() === 'RLUSD' ? 'RLUSD' : 'SGH';
    let expectedAmountRlusd = null;
    if (paymentCurrency === 'RLUSD') {
      expectedAmountRlusd = await calcRlusdCheckoutTotal(grandTotalNum);
      if (expectedAmountRlusd === null) {
        return res.status(503).json({ success: false, error: 'Live SGH price unavailable for RLUSD cart quote. Try again shortly.' });
      }
    }
    const quoteExpiresAt = (hasUsdLocked || paymentCurrency === 'RLUSD')
      ? new Date(Date.now() + 20 * 60 * 1000)
      : null;

    const ordersCol = getDb().collection('tcg_orders');
    let checkoutMemo = '';
    for (let i = 0; i < 8; i++) {
      const candidate = String(crypto.randomInt(100000, 1000000));
      const exists = await ordersCol.findOne(
        { $or: [{ memo: candidate }, { checkoutMemo: candidate }] },
        { projection: { _id: 1 } }
      );
      if (!exists) {
        checkoutMemo = candidate;
        break;
      }
    }
    if (!checkoutMemo) {
      return res.status(500).json({ success: false, error: 'Could not allocate unique checkout memo. Please retry.' });
    }

    const buyerCode = crypto.randomBytes(3).toString('hex').toUpperCase();
    const buyerCodeHash = await hashPassword(buyerCode);
    const encBuyerName = encryptPII(cleanBuyerName);
    const encShippingAddress = encryptPII(cleanAddress);
    const now = new Date();

    const orderDocs = sellerGroups.map((grp, idx) => {
      const subMemo = sellerGroups.length === 1 ? checkoutMemo : `${checkoutMemo}-${idx + 1}`;
      const first = grp.items[0];
      const summaryName = grp.items.length === 1
        ? first.cardName
        : `${first.cardName} (+${grp.items.length - 1} more)`;
      return {
        memo: subMemo,
        checkoutMemo,
        tag: checkoutMemo,
        isCartOrder: listings.length > 1 || sellerGroups.length > 1,
        cartPackageIndex: idx + 1,
        cartPackageCount: sellerGroups.length,
        cartGrandTotalSgh: grandTotalSgh,
        listingId: first.listingId,
        listingIds: grp.items.map(it => it.listingId),
        items: grp.items,
        game: first.game,
        cardName: summaryName,
        rarity: grp.items.length === 1 ? first.rarity : `${grp.items.length} Cards`,
        imageUrl: first.imageUrl,
        condition: first.condition,
        conditionNotes: first.conditionNotes,
        grade: first.grade,
        cardPriceSgh: String(grp.cardsSubtotal),
        shippingCostSgh: String(grp.maxShipping),
        expectedAmountSgh: String(grp.sellerTotal),
        depositAddress: TCG_DEPOSIT_ADDRESS,
        buyerName: encBuyerName,
        shippingAddress: encShippingAddress,
        buyerCodeHash,
        sellerPayoutAddress: grp.sellerPayoutAddress,
        sellerContact: grp.sellerContact,
        status: 'WAITING_FOR_PAYMENT',
        trackingNumber: '',
        carrier: addrCheck.isInternational ? 'INTL_POST' : 'USPS',
      shippingCountry: addrCheck.country,
      isInternational: addrCheck.isInternational,
        buyerConfirmed: false,
        readyForPayout: false,
        escrowFrozen: false,
        disputeReason: '',
        payoutSent: false,
        inboundTxHash: '',
        paymentCurrency,
        expectedAmountRlusd: expectedAmountRlusd ? String(expectedAmountRlusd) : null,
        rlusdMarkupPct: paymentCurrency === 'RLUSD' ? RLUSD_CHECKOUT_MARKUP_PCT : 0,
        quoteExpiresAt,
        createdAt: now,
        updatedAt: now
      };
    });

    await ordersCol.insertMany(orderDocs);

    res.json({
      success: true,
      ticket: {
        memo: checkoutMemo,
        checkoutMemo,
        isCartOrder: true,
        itemCount: listings.length,
        packageCount: sellerGroups.length,
        cardName: listings.length === 1
          ? listings[0].cardName
          : `${listings.length} Cards (${sellerGroups.length} Seller Package${sellerGroups.length > 1 ? 's' : ''})`,
        expectedAmountSgh: grandTotalSgh,
        paymentCurrency,
        expectedAmountRlusd: expectedAmountRlusd ? String(expectedAmountRlusd) : null,
        rlusdMarkupPct: paymentCurrency === 'RLUSD' ? RLUSD_CHECKOUT_MARKUP_PCT : 0,
        depositAddress: TCG_DEPOSIT_ADDRESS,
        buyerName: cleanBuyerName,
        shippingAddress: cleanAddress,
        buyerCode,
        packages: orderDocs.map(d => ({
          memo: d.memo,
          cardName: d.cardName,
          itemCount: d.items.length,
          expectedAmountSgh: d.expectedAmountSgh,
          shippingCostSgh: d.shippingCostSgh
        }))
      }
    });
  } catch (err) {
    console.error('[TCG CART PURCHASE ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to create cart purchase ticket.' });
  }
});

// 6. POLL / TRACK ORDER BY MEMO (Supports Single Orders & Multi-Package Cart Checkouts)
router.get('/order/:memo', readLimiter, async (req, res) => {
  try {
    const cleanMemo = String(req.params.memo).trim();
    const rawOrders = await getDb().collection('tcg_orders')
      .find(
        { $or: [{ checkoutMemo: cleanMemo }, { memo: cleanMemo }] },
        { projection: { buyerName: 0, shippingAddress: 0, sellerContact: 0, buyerCodeHash: 0 } }
      )
      .sort({ cartPackageIndex: 1, createdAt: 1 })
      .toArray();

    if (!rawOrders.length) return res.status(404).json({ success: false, error: 'Order not found.' });
    const orders = rawOrders.map(({ buyerBioHash, ...o }) => ({
      ...o,
      biometricsBound: Boolean(buyerBioHash)
    }));

    res.json({ success: true, order: orders[0], orders });
  } catch (err) {
    console.error('[TCG GET ORDER ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to look up order.' });
  }
});

// 6B. BUYER: VERIFY BIOMETRICS ON TRACK ORDER (Unlocks Actions Without Typing Code)
router.post('/order/:memo/bio-unlock', authLimiter, async (req, res) => {
  try {
    const { bioKey } = req.body;
    if (!bioKey || typeof bioKey !== 'string' || bioKey.length < 32) {
      return res.status(400).json({ success: false, error: 'Valid biometric passkey is required.' });
    }

    const cleanMemo = String(req.params.memo).trim();
    const order = await getDb().collection('tcg_orders').findOne({
      $or: [{ checkoutMemo: cleanMemo }, { memo: cleanMemo }]
    });
    if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });

    if (!order.buyerBioHash || !(await verifyPassword(bioKey, order.buyerBioHash))) {
      return res.status(403).json({ success: false, error: 'Biometric passkey did not match this order.' });
    }

    res.json({ success: true, message: 'Biometrics verified for this order.' });
  } catch (err) {
    console.error('[TCG BUYER BIO UNLOCK ERROR]:', err);
    res.status(500).json({ success: false, error: 'Biometric verification failed.' });
  }
});

// 7. BUYER: CONFIRM DELIVERY & RELEASE ESCROW (Supports Single Order or Selected Cart Packages)
router.post('/order/:memo/confirm', authLimiter, async (req, res) => {
  try {
    const { buyerCode, bioKey, stars, reviewNote, orderIds } = req.body;
    if (!buyerCode && !bioKey) {
      return res.status(400).json({ success: false, error: 'Buyer Confirmation Code or Biometric Passkey is required.' });
    }

    const parsedStars = stars !== undefined && stars !== null && stars !== '' ? Number(stars) : null;
    if (parsedStars !== null && (!Number.isInteger(parsedStars) || parsedStars < 1 || parsedStars > 5)) {
      return res.status(400).json({ success: false, error: 'Star rating must be between 1 and 5.' });
    }

    const cleanMemo = String(req.params.memo).trim();
    const allOrders = await getDb().collection('tcg_orders').find({
      $or: [{ checkoutMemo: cleanMemo }, { memo: cleanMemo }]
    }).toArray();

    if (!allOrders.length) return res.status(404).json({ success: false, error: 'Order not found.' });

    const ok = await verifyAuthSecret(
      { password: buyerCode ? String(buyerCode).trim().toUpperCase() : '', bioKey },
      allOrders[0],
      { pwdField: 'buyerCodeHash', bioField: 'buyerBioHash' }
    );
    if (!ok) {
      return res.status(403).json({ success: false, error: 'Incorrect Buyer Code or Biometric Passkey.' });
    }

    let targets = allOrders;
    if (Array.isArray(orderIds) && orderIds.length > 0) {
      const idSet = new Set(orderIds.map(String));
      targets = allOrders.filter(o => idSet.has(String(o._id)) || idSet.has(String(o.memo)));
    }

    const eligible = targets.filter(o => ['SHIPPED', 'DELIVERED'].includes(o.status));
    if (eligible.length === 0) {
      return res.status(400).json({ success: false, error: 'No selected packages are currently eligible for confirmation (must be SHIPPED or DELIVERED).' });
    }

    const now = new Date();
    await getDb().collection('tcg_orders').updateMany(
      { _id: { $in: eligible.map(o => o._id) } },
      {
        $set: {
          status: 'COMPLETED',
          buyerConfirmed: true,
          readyForPayout: true,
          escrowFrozen: false,
          confirmedAt: now,
          updatedAt: now,
          ...(parsedStars !== null
            ? {
                sellerRating: parsedStars,
                sellerReview: String(reviewNote || '').trim().slice(0, 240),
                ratedAt: now
              }
            : {})
        }
      }
    );

    res.json({
      success: true,
      confirmedCount: eligible.length,
      message: eligible.length === 1
        ? 'Delivery confirmed! Escrow approved for seller payout.'
        : `Confirmed ${eligible.length} packages! Escrow approved for those sellers.`
    });
  } catch (err) {
    console.error('[TCG BUYER CONFIRM ERROR]:', err);
    res.status(500).json({ success: false, error: 'Confirmation failed.' });
  }
});

// 8. BUYER: OPEN DISPUTE & FREEZE ESCROW (Supports Specific Package in a Cart)
router.post('/order/:memo/dispute', authLimiter, async (req, res) => {
  try {
    const { buyerCode, bioKey, reason, targetOrderId } = req.body;
    if ((!buyerCode && !bioKey) || !reason || String(reason).trim().length < 5) {
      return res.status(400).json({
        success: false,
        error: 'Buyer Confirmation Code (or Biometrics) and a brief explanation of the issue are required.'
      });
    }

    const cleanMemo = String(req.params.memo).trim();
    const allOrders = await getDb().collection('tcg_orders').find({
      $or: [{ checkoutMemo: cleanMemo }, { memo: cleanMemo }]
    }).toArray();

    if (!allOrders.length) return res.status(404).json({ success: false, error: 'Order not found.' });

    const order = targetOrderId
      ? allOrders.find(o => String(o._id) === String(targetOrderId) || String(o.memo) === String(targetOrderId))
      : allOrders[0];

    if (!order) return res.status(404).json({ success: false, error: 'Target package not found in this order.' });

    if (order.payoutSent || order.status === 'COMPLETED') {
      return res.status(400).json({ success: false, error: 'Escrow has already been completed for this package.' });
    }

    if (!['PAID', 'SHIPPED', 'DELIVERED'].includes(order.status)) {
      return res.status(400).json({ success: false, error: `Cannot open dispute while package is ${order.status}.` });
    }

    const ok = await verifyAuthSecret(
      { password: buyerCode ? String(buyerCode).trim().toUpperCase() : '', bioKey },
      order,
      { pwdField: 'buyerCodeHash', bioField: 'buyerBioHash' }
    );
    if (!ok) {
      return res.status(403).json({ success: false, error: 'Incorrect Buyer Code or Biometric Passkey.' });
    }

    await getDb().collection('tcg_orders').updateOne(
      { _id: order._id },
      {
        $set: {
          status: 'DISPUTED',
          escrowFrozen: true,
          readyForPayout: false,
          disputeReason: String(reason).trim().slice(0, 500),
          disputedAt: new Date(),
          updatedAt: new Date()
        }
      }
    );

    sendTcgAlert(`⚠️ **TCG DISPUTE OPENED** | Memo: #${req.params.memo || req.body?.memo || 'unknown'} | Reason: ${req.body?.reason || 'N/A'}`);
    res.json({ success: true, message: `Dispute opened for package #${order.memo}. Escrow funds are frozen pending admin review.` });
  } catch (err) {
    console.error('[TCG BUYER DISPUTE ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to open dispute.' });
  }
});

// 9. SELLER CHECK: VIEW ACTIVE LISTINGS & PAID ORDERS (Rate-Limited + Password or Biometrics)
router.post('/seller/check', authLimiter, async (req, res) => {
  try {
    const { sellerPayoutAddress, listingPassword, bioKey } = req.body;
    if (!sellerPayoutAddress || (!listingPassword && !bioKey)) {
      return res.status(400).json({
        success: false,
        error: 'Your XRPL Payout Address and either a Listing Password or Biometric Passkey are required.'
      });
    }

    const cleanAddr = String(sellerPayoutAddress).trim();
    if (!XRPL_ADDR_REGEX.test(cleanAddr)) {
      return res.status(400).json({ success: false, error: 'Invalid XRPL Payout Address.' });
    }

    const allSellerListings = await getDb()
      .collection('tcg_listings')
      .find({ sellerPayoutAddress: cleanAddr })
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();

    const matchedListings = [];
    for (const l of allSellerListings) {
      if (await verifyAuthSecret({ password: listingPassword, bioKey }, l)) {
        matchedListings.push(l);
      }
    }

    if (matchedListings.length === 0) {
      return res.status(403).json({
        success: false,
        error: 'No listings matched that XRPL payout address and password/biometric passkey.'
      });
    }

    const matchedIds = matchedListings.map(l => l._id);
    const rawPaidOrders = await getDb()
      .collection('tcg_orders')
      .find(
        {
          $or: [{ listingId: { $in: matchedIds } }, { listingIds: { $in: matchedIds } }],
          status: { $in: ['PAID', 'SHIPPED', 'DELIVERED', 'COMPLETED', 'DISPUTED', 'REFUNDED'] }
        },
        { projection: { buyerCodeHash: 0 } }
      )
      .sort({ paidAt: -1, createdAt: -1 })
      .toArray();

    const paidOrders = rawPaidOrders.map(decryptOrderPII);
    const activeListings = matchedListings
      .filter(l => l.status === 'AVAILABLE')
      .map(({ passwordHash, bioKeyHash, sellerContact, ...safe }) => safe);

        const rawIncomingOffers = await getDb()
      .collection('tcg_offers')
      .find(
        { listingId: { $in: matchedIds }, status: 'FUNDED' },
        { projection: { buyerName: 0, shippingAddress: 0, sellerContact: 0, buyerCodeHash: 0, buyerBioHash: 0 } }
      )
      .sort({ createdAt: -1 })
      .toArray();

    res.json({ success: true, activeListings, paidOrders, incomingOffers: rawIncomingOffers });
  } catch (err) {
    console.error('[TCG SELLER CHECK ERROR]:', err);
    res.status(500).json({ success: false, error: 'Seller check failed.' });
  }
});
 

// 10. SELLER: SUBMIT USPS TRACKING NUMBER (Rate-Limited + Verified by Listing Password)
// 10. SELLER: SUBMIT USPS TRACKING NUMBER (Rate-Limited + Verified by Password or Biometrics)
router.post('/seller/orders/:memo/tracking', authLimiter, async (req, res) => {
  try {
    const { listingPassword, bioKey, trackingNumber, carrier = 'USPS' } = req.body;
    const cleanTracking = String(trackingNumber || '').replace(/\s+/g, '').trim().slice(0, 60);

    if ((!listingPassword && !bioKey) || cleanTracking.length < 10 || !/^[A-Za-z0-9-]+$/.test(cleanTracking)) {
      return res.status(400).json({
        success: false,
        error: 'Listing password (or biometric passkey) and a valid alphanumeric tracking number (min 10 chars) are required.'
      });
    }

    const order = await getDb().collection('tcg_orders').findOne({
      memo: String(req.params.memo).trim(),
      status: { $in: ['PAID', 'SHIPPED'] }
    });
    if (!order) {
      return res.status(404).json({ success: false, error: 'Order not found or already delivered/closed.' });
    }

    const listing = await getDb().collection('tcg_listings').findOne({ _id: order.listingId });
    if (!listing || !(await verifyAuthSecret({ password: listingPassword, bioKey }, listing))) {
      return res.status(403).json({ success: false, error: 'Invalid password/biometric passkey or listing unavailable.' });
    }

    await getDb().collection('tcg_orders').updateOne(
      { _id: order._id },
      {
        $set: {
          trackingNumber: cleanTracking,
          carrier: String(carrier).trim().slice(0, 30) || 'USPS',
          status: 'SHIPPED',
          shippedAt: order.shippedAt || new Date(),
          updatedAt: new Date()
        }
      }
    );

    fetchUspsTracking(cleanTracking).catch(e => console.warn('[Ship24 Register]:', e.message));

    res.json({ success: true, message: 'Tracking saved and order marked SHIPPED. Payout unlocks after delivery + buyer inspection.' });
  } catch (err) {
    console.error('[TCG SELLER TRACKING ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to save tracking.' });
  }
});


// 11. ADMIN: GET ALL ORDERS (Decrypts PII for Admin Panel)
router.get('/admin/orders', authLimiter, requireAdmin, async (req, res) => {
  try {
    const rawOrders = await getDb()
      .collection('tcg_orders')
      .find({}, { projection: { buyerCodeHash: 0 } })
      .sort({ createdAt: -1 })
      .toArray();
    res.json({ success: true, orders: rawOrders.map(decryptOrderPII) });
  } catch (err) {
    console.error('[TCG ADMIN ORDERS ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to load admin orders.' });
  }
});

// 12. ADMIN: UPDATE STATUS / TRACKING / PAYOUT / RETRY FAILED PAYOUT / REFUND DISPUTE
router.patch('/admin/orders/:memo', authLimiter, requireAdmin, async (req, res) => {
  try {
    const { status, trackingNumber, carrier, payoutSent, retryPayout } = req.body;
    const now = new Date();
    const updateFields = { updatedAt: now };

    if (status) {
      updateFields.status = String(status);
      if (status === 'DELIVERED') {
        updateFields.deliveredAt = now;
        updateFields.escrowReleaseAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      }
      if (status === 'COMPLETED') {
        updateFields.readyForPayout = true;
        updateFields.escrowFrozen = false;
      }
      if (status === 'REFUNDED') {
        updateFields.readyForPayout = false;
        updateFields.escrowFrozen = true;
        updateFields.refundedAt = now;
      }
    }
    if (retryPayout) {
      updateFields.payoutFailed = false;
      updateFields.payoutProcessing = false;
      updateFields.payoutError = '';
      updateFields.readyForPayout = true;
      updateFields.escrowFrozen = false;
    }
    if (trackingNumber !== undefined) updateFields.trackingNumber = String(trackingNumber).trim().slice(0, 60);
    if (carrier !== undefined) updateFields.carrier = String(carrier).trim().slice(0, 30);
    if (payoutSent !== undefined) {
      updateFields.payoutSent = Boolean(payoutSent);
      if (payoutSent) updateFields.payoutSentAt = now;
    }

    await getDb().collection('tcg_orders').updateOne(
      { memo: String(req.params.memo).trim() },
      { $set: updateFields }
    );
    res.json({ success: true });
  } catch (err) {
    console.error('[TCG ADMIN UPDATE ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to update order.' });
  }
});

// 13. ADMIN: DELETE ANY LISTING
router.delete('/admin/listings/:id', authLimiter, requireAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, error: 'Invalid listing ID.' });
    }
    await getDb().collection('tcg_listings').deleteOne({
      _id: new mongoose.Types.ObjectId(req.params.id)
    });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to delete listing.' });
  }
});

// 14. FLAG A LISTING FOR ADMIN REVIEW (Deduplicated per IP + Notifies Admin)
router.post('/listings/:id/report', writeLimiter, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, error: 'Invalid listing ID.' });
    }

    const { reason, details } = req.body;
    if (!REPORT_REASONS.has(String(reason || '').trim())) {
      return res.status(400).json({ success: false, error: 'Please select a valid flag reason.' });
    }

    const listingId = new mongoose.Types.ObjectId(req.params.id);
    const listing = await getDb().collection('tcg_listings').findOne(
      { _id: listingId, status: { $in: ['AVAILABLE', 'FLAGGED'] } },
      { projection: { passwordHash: 0 } }
    );
    if (!listing) {
      return res.status(404).json({ success: false, error: 'Listing not found.' });
    }

    const reportsCol = getDb().collection('tcg_reports');
    await reportsCol.createIndex({ listingId: 1, ipHash: 1 }, { unique: true, background: true }).catch(() => {});

    const ipHash = getClientIpHash(req);
    const cleanReason = String(reason).trim();
    const cleanDetails = String(details || '').trim().slice(0, 300);

    await reportsCol.updateOne(
      { listingId, ipHash },
      {
        $setOnInsert: {
          listingId,
          sellerPayoutAddress: listing.sellerPayoutAddress,
          ipHash,
          createdAt: new Date()
        },
        $set: {
          reason: cleanReason,
          details: cleanDetails,
          updatedAt: new Date()
        }
      },
      { upsert: true }
    );

    const totalReports = await reportsCol.countDocuments({ listingId });
    const listingUpdates = {
      reportCount: totalReports,
      lastReportedAt: new Date()
    };
    if (totalReports >= 5 && listing.status === 'AVAILABLE') {
      listingUpdates.status = 'FLAGGED';
    }

    await getDb().collection('tcg_listings').updateOne({ _id: listingId }, { $set: listingUpdates });

    notifyAdminFlag({
      listing,
      reason: cleanReason,
      details: cleanDetails,
      totalReports
    }).catch(() => {});

    res.json({ success: true, message: 'Listing flagged for admin review.', totalReports });
  } catch (err) {
    console.error('[TCG FLAG LISTING ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to submit report.' });
  }
});

// 15. ADMIN: VIEW FLAGGED LISTINGS & REPORTS
router.get('/admin/flagged-listings', authLimiter, requireAdmin, async (req, res) => {
  try {
    const flaggedListings = await getDb()
      .collection('tcg_listings')
      .find({ $or: [{ status: 'FLAGGED' }, { reportCount: { $gt: 0 } }] }, { projection: { passwordHash: 0 } })
      .sort({ lastReportedAt: -1, createdAt: -1 })
      .toArray();

    const ids = flaggedListings.map(l => l._id);
    const reports = ids.length
      ? await getDb().collection('tcg_reports').find({ listingId: { $in: ids } }, { projection: { ipHash: 0 } }).sort({ createdAt: -1 }).toArray()
      : [];

    const reportsByListing = new Map();
    for (const r of reports) {
      const key = String(r.listingId);
      if (!reportsByListing.has(key)) reportsByListing.set(key, []);
      reportsByListing.get(key).push(r);
    }

    res.json({
      success: true,
      flaggedListings: flaggedListings.map(l => ({
        ...l,
        reports: reportsByListing.get(String(l._id)) || []
      }))
    });
  } catch (err) {
    console.error('[TCG ADMIN FLAGGED LISTINGS ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to load flagged listings.' });
  }
});

// 16. ADMIN: CLEAR FLAGS & RESTORE LISTING TO AVAILABLE
router.patch('/admin/listings/:id/clear-flag', authLimiter, requireAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, error: 'Invalid listing ID.' });
    }
    const listingId = new mongoose.Types.ObjectId(req.params.id);
    await getDb().collection('tcg_listings').updateOne(
      { _id: listingId },
      { $set: { status: 'AVAILABLE', reportCount: 0, updatedAt: new Date() } }
    );
    await getDb().collection('tcg_reports').deleteMany({ listingId });
    res.json({ success: true, message: 'Flags cleared and listing restored.' });
  } catch (err) {
    console.error('[TCG ADMIN CLEAR FLAG ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to clear flags.' });
  }
});


// 17. BUYER: BIND BIOMETRIC PASSKEY TO AN ORDER OR CART (Verified by 6-char Buyer Code)
router.post('/order/:memo/bind-biometrics', authLimiter, async (req, res) => {
  try {
    const { buyerCode, bioKey } = req.body;
    if (!buyerCode || !bioKey || typeof bioKey !== 'string' || bioKey.length < 32) {
      return res.status(400).json({ success: false, error: 'Buyer Code and valid biometric key are required.' });
    }
    const cleanMemo = String(req.params.memo).trim();
    const orders = await getDb().collection('tcg_orders').find({
      $or: [{ checkoutMemo: cleanMemo }, { memo: cleanMemo }]
    }).toArray();
    if (!orders.length) return res.status(404).json({ success: false, error: 'Order not found.' });

    if (!(await verifyPassword(String(buyerCode).trim().toUpperCase(), orders[0].buyerCodeHash))) {
      return res.status(403).json({ success: false, error: 'Incorrect Buyer Confirmation Code.' });
    }

    const hashedBio = await hashPassword(bioKey);
    await getDb().collection('tcg_orders').updateMany(
      { _id: { $in: orders.map(o => o._id) } },
      { $set: { buyerBioHash: hashedBio, updatedAt: new Date() } }
    );
    res.json({ success: true, message: 'Biometrics linked! You can now confirm delivery with Face ID / Fingerprint.' });
  } catch (err) {
    console.error('[TCG BIND BUYER BIO ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to bind biometrics.' });
  }
});

// 18. SELLER: LINK BIOMETRIC PASSKEY TO EXISTING PASSWORD-PROTECTED LISTINGS
router.post('/seller/link-biometrics', authLimiter, async (req, res) => {
  try {
    const { sellerPayoutAddress, listingPassword, bioKey } = req.body;
    const cleanAddr = String(sellerPayoutAddress || '').trim();
    if (!XRPL_ADDR_REGEX.test(cleanAddr) || !listingPassword || !bioKey || bioKey.length < 32) {
      return res.status(400).json({ success: false, error: 'Valid XRPL address, password, and biometric key required.' });
    }

    const listings = await getDb().collection('tcg_listings').find({ sellerPayoutAddress: cleanAddr }).limit(200).toArray();
    const matchedIds = [];
    for (const l of listings) {
      if (await verifyPassword(listingPassword, l.passwordHash)) matchedIds.push(l._id);
    }
    if (matchedIds.length === 0) {
      return res.status(403).json({ success: false, error: 'No listings matched that address and password.' });
    }

    const bioKeyHash = await hashPassword(bioKey);
    await getDb().collection('tcg_listings').updateMany(
      { _id: { $in: matchedIds } },
      { $set: { bioKeyHash, updatedAt: new Date() } }
    );
    res.json({ success: true, message: `Biometrics linked to ${matchedIds.length} listing(s)!` });
  } catch (err) {
    console.error('[TCG LINK SELLER BIO ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to link biometrics.' });
  }
});



// LIVE SEAGULLCASH (SGH) -> USD PRICE (Direct XRPL AMM/DEX + XRP/USD Spot, 60s Cache)
const SGH_CURRENCY_HEX = '53656167756C6C43617368000000000000000000';
const SGH_ISSUER = 'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK';
let sghPriceCache = { usdPerSgh: null, xrpPerSgh: null, xrpUsd: null, source: '', updatedAt: 0 }; global.__sghUsdPerSgh = sghPriceCache.usdPerSgh;

async function fetchJsonWithTimeout(url, options = {}, ms = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchXrpUsdSpot() {
  try {
    const cb = await fetchJsonWithTimeout('https://api.coinbase.com/v2/prices/XRP-USD/spot');
    const rate = Number(cb?.data?.amount);
    if (rate > 0) return rate;
  } catch {}
  try {
    const cg = await fetchJsonWithTimeout('https://api.coingecko.com/api/v3/simple/price?ids=ripple&vs_currencies=usd');
    const rate = Number(cg?.ripple?.usd);
    if (rate > 0) return rate;
  } catch {}
  return null;
}

async function fetchSghPerXrpOnChain() {
  const rpcNodes = ['https://xrplcluster.com', 'https://s1.ripple.com:51234'];
  for (const rpc of rpcNodes) {
    // 1. Try AMM pool spot price first
    try {
      const ammRes = await fetchJsonWithTimeout(rpc, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'amm_info',
          params: [{
            asset: { currency: 'XRP' },
            asset2: { currency: SGH_CURRENCY_HEX, issuer: SGH_ISSUER }
          }]
        })
      });
      const amm = ammRes?.result?.amm;
      if (amm?.amount && amm?.amount2) {
        let xrpAmt = 0;
        let sghAmt = 0;
        if (typeof amm.amount === 'string') {
          xrpAmt = Number(amm.amount) / 1e6;
          sghAmt = Number(amm.amount2.value);
        } else {
          sghAmt = Number(amm.amount.value);
          xrpAmt = Number(amm.amount2) / 1e6;
        }
        if (xrpAmt > 0 && sghAmt > 0) {
          return { xrpPerSgh: xrpAmt / sghAmt, source: 'XRPL_AMM' };
        }
      }
    } catch {}

    // 2. Fallback to DEX order book best offer
    try {
      const bookRes = await fetchJsonWithTimeout(rpc, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'book_offers',
          params: [{
            taker_gets: { currency: SGH_CURRENCY_HEX, issuer: SGH_ISSUER },
            taker_pays: { currency: 'XRP' },
            limit: 1
          }]
        })
      });
      const offer = bookRes?.result?.offers?.[0];
      if (offer?.TakerPays && offer?.TakerGets?.value) {
        const xrpAmt = Number(offer.TakerPays) / 1e6;
        const sghAmt = Number(offer.TakerGets.value);
        if (xrpAmt > 0 && sghAmt > 0) {
          return { xrpPerSgh: xrpAmt / sghAmt, source: 'XRPL_DEX' };
        }
      }
    } catch {}
  }
  return null;
}

router.get('/sgh-price', async (req, res) => {
  try {
    const now = Date.now();
    if (sghPriceCache.usdPerSgh && now - sghPriceCache.updatedAt < 60000) {
      return res.json({ success: true, cached: true, ...sghPriceCache });
    }

    const [dexData, xrpUsd] = await Promise.all([
      fetchSghPerXrpOnChain(),
      fetchXrpUsdSpot()
    ]);

    if (dexData && xrpUsd) {
      sghPriceCache = {
        usdPerSgh: dexData.xrpPerSgh * xrpUsd,
        xrpPerSgh: dexData.xrpPerSgh,
        xrpUsd,
        source: dexData.source,
        updatedAt: now
      }; global.__sghUsdPerSgh = sghPriceCache.usdPerSgh;
      return res.json({ success: true, cached: false, ...sghPriceCache });
    }

    // Serve last known good price if an upstream RPC hiccups
    if (sghPriceCache.usdPerSgh) {
      return res.json({ success: true, cached: true, stale: true, ...sghPriceCache });
    }

    return res.status(503).json({ success: false, error: 'Live SGH price temporarily unavailable.' });
  } catch (err) {
    console.error('[SGH PRICE ERROR]:', err.message);
    if (sghPriceCache.usdPerSgh) {
      return res.json({ success: true, cached: true, stale: true, ...sghPriceCache });
    }
    return res.status(500).json({ success: false, error: 'Failed to fetch SGH price.' });
  }
});


// ==========================================
// SEAGULLCASH (SGH) ON-CHAIN RLUSD ATM (3% FEE)
// ==========================================
const ATM_FEE_PCT = 3;
const RLUSD_ISSUER = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
const RLUSD_HEX = '524C555344000000000000000000000000000000';

async function hasSghTrustline(xrplAddress) {
  const rpcNodes = ['https://xrplcluster.com', 'https://s1.ripple.com:51234'];
  for (const rpc of rpcNodes) {
    try {
      const data = await fetchJsonWithTimeout(rpc, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'account_lines',
          params: [{ account: xrplAddress, peer: SGH_ISSUER }]
        })
      });
      if (data?.result?.lines) {
        return data.result.lines.some(
          l => l.currency === SGH_CURRENCY_HEX || String(l.currency).toUpperCase() === 'SGH'
        );
      }
    } catch {}
  }
  return false;
}

function getAtmTreasuryAddress() {
  return "rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf";
}

function getAtmTreasuryAddress() {
  return "rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf";
}

async function getTreasuryAtmReserves(fallbackAddress) {
  const targetAddress = getAtmTreasuryAddress() || fallbackAddress;
  const RLUSD_HEX = "524C555344000000000000000000000000000000";
  const sghHexUpper = String(SGH_CURRENCY_HEX || "53656167756C6C43617368000000000000000000").toUpperCase();
  let rlusdBalance = 0;
  let sghBalance = 0;

  for (const rpc of ["https://xrplcluster.com", "https://s1.ripple.com:51234", "https://s2.ripple.com:51234"]) {
    try {
      const [rlusdResp, sghResp] = await Promise.all([
        fetchJsonWithTimeout(rpc, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            method: "account_lines",
            params: [{ account: targetAddress, peer: RLUSD_ISSUER, ledger_index: "validated" }]
          })
        }),
        fetchJsonWithTimeout(rpc, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            method: "account_lines",
            params: [{ account: targetAddress, peer: SGH_ISSUER, ledger_index: "validated" }]
          })
        })
      ]);

      const rLines = rlusdResp?.result?.lines;
      const sLines = sghResp?.result?.lines;
      if (Array.isArray(rLines) && Array.isArray(sLines)) {
        for (const l of rLines) {
          const cur = String(l.currency || "").toUpperCase();
          if (cur === RLUSD_HEX || cur === "RLUSD") {
            rlusdBalance = Math.max(0, Number(l.balance || 0));
          }
        }
        for (const l of sLines) {
          const cur = String(l.currency || "").toUpperCase();
          if (cur === sghHexUpper || cur === "SGH" || cur === "SEAGULLCASH") {
            sghBalance = Math.max(0, Number(l.balance || 0));
          }
        }
        return { ok: true, treasuryAddress: targetAddress, rlusdBalance, sghBalance };
      }
    } catch {}
  }
  return { ok: false, treasuryAddress: targetAddress, rlusdBalance: 0, sghBalance: 0 };
}

async function hasAssetTrustline(address, currencyHex, issuer) {
  for (const rpc of ["https://xrplcluster.com", "https://s1.ripple.com:51234"]) {
    try {
      const resp = await fetchJsonWithTimeout(rpc, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          method: "account_lines",
          params: [{ account: address, peer: issuer, ledger_index: "validated" }]
        })
      });
      const lines = resp?.result?.lines;
      if (Array.isArray(lines)) {
        return lines.some(l => l.currency === currencyHex || l.account === issuer);
      }
    } catch {}
  }
  return false;
}

router.get("/atm/reserves", async (req, res) => {
  try {
    const depositAddress = (process.env.XRPL_DEPOSIT_ADDRESS || "rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf").trim();
    let usdPerSgh = sghPriceCache.usdPerSgh;
    if (!usdPerSgh || Date.now() - sghPriceCache.updatedAt > 60000) {
      const [dexData, xrpUsd] = await Promise.all([fetchSghPerXrpOnChain(), fetchXrpUsdSpot()]);
      if (dexData && xrpUsd) {
        usdPerSgh = dexData.xrpPerSgh * xrpUsd;
        sghPriceCache = { usdPerSgh, xrpPerSgh: dexData.xrpPerSgh, xrpUsd, source: dexData.source, updatedAt: Date.now() }; global.__sghUsdPerSgh = sghPriceCache.usdPerSgh;
      }
    }
    const reserves = await getTreasuryAtmReserves(depositAddress);
    return res.json({
      success: true,
      mode: "DIRECT_TREASURY",
      depositAddress,
      feePct: ATM_FEE_PCT,
      usdPerSgh: usdPerSgh || null,
      treasuryAddress: reserves.treasuryAddress,
      treasuryAddress: reserves.treasuryAddress,
      rlusdBalance: reserves.rlusdBalance,
      sghBalance: reserves.sghBalance
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to fetch ATM reserves." });
  }
});

router.post("/atm/create", async (req, res) => {
  try {
    const mongoose = require("mongoose");
    const direction = String(req.body?.direction || "RLUSD_TO_SGH").toUpperCase();
    const isBuySgh = direction !== "SGH_TO_RLUSD";
    const inputAmount = Number(req.body?.amount ?? req.body?.rlusdAmount);
    const destinationAddress = String(req.body?.destinationAddress || "").trim();

    if (!Number.isFinite(inputAmount) || inputAmount <= 0) {
      return res.status(400).json({ success: false, error: "Enter a valid amount greater than 0." });
    }
    if (!/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(destinationAddress)) {
      return res.status(400).json({ success: false, error: "Enter a valid XRPL destination address (starts with r...)." });
    }

    const RLUSD_HEX = "524C555344000000000000000000000000000000";
    if (isBuySgh) {
      const trustOk = await hasSghTrustline(destinationAddress);
      if (!trustOk) {
        return res.status(400).json({
          success: false,
          error: `Destination wallet does not have a SeagullCash trustline yet (Issuer: ${SGH_ISSUER}). Set the trustline first.`
        });
      }
    } else {
      const trustOk = await hasAssetTrustline(destinationAddress, RLUSD_HEX, RLUSD_ISSUER);
      if (!trustOk) {
        return res.status(400).json({
          success: false,
          error: `Destination wallet does not have an RLUSD trustline yet (Issuer: ${RLUSD_ISSUER}). Set the trustline first.`
        });
      }
    }

    let usdPerSgh = sghPriceCache.usdPerSgh;
    if (!usdPerSgh || Date.now() - sghPriceCache.updatedAt > 60000) {
      const [dexData, xrpUsd] = await Promise.all([fetchSghPerXrpOnChain(), fetchXrpUsdSpot()]);
      if (dexData && xrpUsd) {
        usdPerSgh = dexData.xrpPerSgh * xrpUsd;
        sghPriceCache = { usdPerSgh, xrpPerSgh: dexData.xrpPerSgh, xrpUsd, source: dexData.source, updatedAt: Date.now() }; global.__sghUsdPerSgh = sghPriceCache.usdPerSgh;
      }
    }
    if (!usdPerSgh || usdPerSgh <= 0) {
      return res.status(503).json({ success: false, error: "Live SGH spot price unavailable. Try again shortly." });
    }

    const depositAddress = (process.env.XRPL_DEPOSIT_ADDRESS || "rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf").trim();
    const reserves = await getTreasuryAtmReserves(depositAddress);
    if (!reserves.ok) {
      return res.status(503).json({ success: false, error: "Live treasury reserve check unavailable. Try again shortly." });
    }

    const feeMultiplier = 1 - (ATM_FEE_PCT / 100);
    let payoutAmount = 0;
    let feeAmount = Number((inputAmount * (ATM_FEE_PCT / 100)).toFixed(6));
    let netInput = Number((inputAmount * feeMultiplier).toFixed(6));

    if (isBuySgh) {
      if (inputAmount < 1 || inputAmount > 10000) {
        return res.status(400).json({ success: false, error: "Enter an RLUSD amount between $1 and $10,000." });
      }
      payoutAmount = Math.floor(netInput / usdPerSgh);
      if (payoutAmount <= 0) {
        return res.status(400).json({ success: false, error: "Amount too small to dispense SGH." });
      }
      if (payoutAmount > reserves.sghBalance) {
        const maxRlusd = Math.floor((reserves.sghBalance * usdPerSgh) / feeMultiplier);
        return res.status(400).json({
          success: false,
          error: `ATM SGH reserve is currently ${Math.floor(reserves.sghBalance).toLocaleString()} SGH (max ~${maxRlusd.toLocaleString()} RLUSD).`
        });
      }
    } else {
      payoutAmount = Number((netInput * usdPerSgh).toFixed(4));
      if (payoutAmount < 1) {
        return res.status(400).json({ success: false, error: "Minimum cash-out is $1.00 RLUSD equivalent." });
      }
      if (payoutAmount > reserves.rlusdBalance) {
        return res.status(400).json({
          success: false,
          error: `ATM RLUSD reserve is currently $${reserves.rlusdBalance.toFixed(2)} RLUSD. Enter a smaller SGH amount.`
        });
      }
    }

    const memo = String(Math.floor(700000 + Math.random() * 199999));
    const doc = {
      memo,
      mode: "DIRECT_TREASURY",
      direction: isBuySgh ? "RLUSD_TO_SGH" : "SGH_TO_RLUSD",
      status: "WAITING_FOR_PAYMENT",
      destinationAddress,
      depositAddress,
      expectedInCurrency: isBuySgh ? "RLUSD" : "SEAGULLCASH",
      expectedInAmount: inputAmount,
      payoutCurrency: isBuySgh ? "SEAGULLCASH" : "RLUSD",
      payoutAmount,
      expectedRlusd: isBuySgh ? inputAmount : payoutAmount,
      feePct: ATM_FEE_PCT,
      feeRlusd: isBuySgh ? feeAmount : Number((feeAmount * usdPerSgh).toFixed(4)),
      netRlusd: isBuySgh ? netInput : payoutAmount,
      estSgh: isBuySgh ? payoutAmount : inputAmount,
      usdPerSghAtQuote: usdPerSgh,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 60 * 1000)
    };

    await mongoose.connection.db.collection("tcg_atm_orders").insertOne(doc);

    return res.json({
      success: true,
      ticket: {
        memo,
        mode: "DIRECT_TREASURY",
        direction: doc.direction,
        depositAddress,
        expectedInCurrency: doc.expectedInCurrency,
        expectedInAmount: doc.expectedInAmount,
        payoutCurrency: doc.payoutCurrency,
        payoutAmount: doc.payoutAmount,
        expectedRlusd: doc.expectedRlusd,
        feePct: ATM_FEE_PCT,
        feeRlusd: doc.feeRlusd,
        netRlusd: doc.netRlusd,
        estSgh: doc.estSgh,
        destinationAddress,
        rlusdIssuer: RLUSD_ISSUER,
        sghIssuer: SGH_ISSUER
      }
    });
  } catch (err) {
    console.error("[ATM CREATE ERROR]:", err.message);
    return res.status(500).json({ success: false, error: "Failed to create ATM ticket." });
  }
});

router.get('/atm/order/:memo', async (req, res) => {
  try {
    const mongoose = require('mongoose');
    const memo = String(req.params.memo || '').trim();
    const order = await mongoose.connection.db.collection('tcg_atm_orders').findOne({ memo });
    if (!order) {
      return res.status(404).json({ success: false, error: 'ATM order not found.' });
    }
    return res.json({ success: true, order });
  } catch (err) {
    console.error('[ATM ORDER ERROR]:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to check ATM order.' });
  }
});


router.get("/geo", (req, res) => {
  res.set("Cache-Control", "no-store");
  const raw = String(req.headers["cf-ipcountry"] || "").toUpperCase();
  const country = (!raw || raw === "XX" || raw === "T1" || raw.length !== 2) ? "US" : raw;
  res.json({ success: true, country, rawHeader: raw || null });
});

// ============================================================================
// ESCROW OFFERS (eBay-Style Best Offer — SGH 0% Fee / RLUSD 5% Fee Refunded on Cancel)
// ============================================================================

// 19. BUYER: CREATE AN ESCROW OFFER TICKET
router.post('/offers', writeLimiter, async (req, res) => {
  try {
    const {
      listingId,
      offerCardSgh,
      paymentCurrency: rawCurr,
      buyerName,
      shippingAddress,
      shippingParts,
      bioKey,
      durationHours = 72
    } = req.body;

    if (!mongoose.Types.ObjectId.isValid(listingId)) {
      return res.status(400).json({ success: false, error: 'Invalid listing ID.' });
    }

    const parsedOfferCard = parseStrictAmount(offerCardSgh, { allowZero: false });
    if (parsedOfferCard === null) {
      return res.status(400).json({ success: false, error: 'Offer amount must be a valid positive number.' });
    }

    const cleanBuyerName = String(buyerName || '').trim().slice(0, 120);
    if (cleanBuyerName.length < 2) {
      return res.status(400).json({ success: false, error: 'Full Name is required.' });
    }

    const addrCheck = validateShippingAddress(shippingParts, shippingAddress);
    if (!addrCheck.ok) {
      return res.status(400).json({ success: false, error: addrCheck.error });
    }

    const listing = await getDb().collection('tcg_listings').findOne({
      _id: new mongoose.Types.ObjectId(listingId),
      status: 'AVAILABLE',
      $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: new Date() } }]
    });
    if (!listing) {
      return res.status(404).json({ success: false, error: 'Card is no longer available.' });
    }

    let shipCost = parseStrictAmount(listing.shippingCostSgh || '0', { allowZero: true }) ?? 0;
    if (addrCheck.isInternational) {
      if (!listing.allowInternational) {
        return res.status(400).json({ success: false, error: 'This seller only ships within the United States.' });
      }
      const intlSgh = await getIntlShippingSgh(addrCheck.country);
      if (intlSgh === null) {
        return res.status(503).json({ success: false, error: 'Live SGH price unavailable for international shipping.' });
      }
      shipCost = intlSgh;
    }

    const totalSgh = String(Number((parsedOfferCard + shipCost).toFixed(6)));
    const paymentCurrency = String(rawCurr || 'SGH').toUpperCase() === 'RLUSD' ? 'RLUSD' : 'SGH';
    let expectedAmountRlusd = null;
    if (paymentCurrency === 'RLUSD') {
      expectedAmountRlusd = await calcRlusdCheckoutTotal(Number(totalSgh));
      if (expectedAmountRlusd === null) {
        return res.status(503).json({ success: false, error: 'Live SGH price unavailable for RLUSD quote.' });
      }
    }

    // Generate collision-free 6-digit memo across both orders & offers
    const offersCol = getDb().collection('tcg_offers');
    const ordersCol = getDb().collection('tcg_orders');
    let memo = '';
    for (let i = 0; i < 8; i++) {
      const candidate = String(crypto.randomInt(100000, 699999));
      const [inOrd, inOff] = await Promise.all([
        ordersCol.findOne({ $or: [{ memo: candidate }, { checkoutMemo: candidate }] }, { projection: { _id: 1 } }),
        offersCol.findOne({ memo: candidate }, { projection: { _id: 1 } })
      ]);
      if (!inOrd && !inOff) {
        memo = candidate;
        break;
      }
    }
    if (!memo) {
      return res.status(500).json({ success: false, error: 'Could not allocate unique offer memo. Retry.' });
    }

    const buyerCode = crypto.randomBytes(3).toString('hex').toUpperCase();
    const hasBio = Boolean(bioKey && typeof bioKey === 'string' && bioKey.length >= 32);
    const ttlHours = Math.min(168, Math.max(12, parseInt(durationHours, 10) || 72));
    const now = new Date();

    const offerDoc = {
      memo,
      tag: memo,
      listingId: listing._id,
      game: listing.game,
      cardName: listing.cardName,
      rarity: listing.rarity || '',
      imageUrl: listing.imageUrl || '',
      condition: listing.condition || '',
      conditionNotes: listing.conditionNotes || '',
      grade: listing.grade || 'Ungraded',
      listPriceSgh: String(listing.priceSgh),
      offerCardSgh: String(parsedOfferCard),
      shippingCostSgh: String(shipCost),
      expectedAmountSgh: totalSgh,
      paymentCurrency,
      expectedAmountRlusd: expectedAmountRlusd ? String(expectedAmountRlusd) : null,
      rlusdMarkupPct: paymentCurrency === 'RLUSD' ? RLUSD_CHECKOUT_MARKUP_PCT : 0,
      depositAddress: TCG_DEPOSIT_ADDRESS,
      buyerName: encryptPII(cleanBuyerName),
      shippingAddress: encryptPII(addrCheck.formatted),
      shippingCountry: addrCheck.country,
      isInternational: addrCheck.isInternational,
      buyerCodeHash: await hashPassword(buyerCode),
      buyerBioHash: hasBio ? await hashPassword(bioKey) : '',
      sellerPayoutAddress: listing.sellerPayoutAddress,
      sellerContact: listing.sellerContact,
      status: 'WAITING_FOR_DEPOSIT', // WAITING_FOR_DEPOSIT -> FUNDED -> ACCEPTED | CANCELLED | REJECTED | EXPIRED
      buyerWallet: '',
      paidAmount: '',
      inboundTxHash: '',
      refundPending: false,
      refundSent: false,
      refundTxHash: '',
      expiresAt: new Date(now.getTime() + ttlHours * 60 * 60 * 1000),
      createdAt: now,
      updatedAt: now
    };

    await offersCol.insertOne(offerDoc);
    const { buyerCodeHash, buyerBioHash, sellerContact: _sc, ...safeOffer } = offerDoc;

    res.json({
      success: true,
      ticket: {
        ...safeOffer,
        buyerName: cleanBuyerName,
        shippingAddress: addrCheck.formatted,
        buyerCode,
        biometricsBound: hasBio
      }
    });
  } catch (err) {
    console.error('[TCG CREATE OFFER ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to create offer ticket.' });
  }
});

// 20. BUYER: POLL / LOOKUP SINGLE OFFER BY MEMO
router.get('/offers/:memo', readLimiter, async (req, res) => {
  try {
    const cleanMemo = String(req.params.memo).trim();
    const offer = await getDb().collection('tcg_offers').findOne(
      { memo: cleanMemo },
      { projection: { buyerName: 0, shippingAddress: 0, sellerContact: 0, buyerCodeHash: 0 } }
    );
    if (!offer) return res.status(404).json({ success: false, error: 'Offer not found.' });
    const { buyerBioHash, ...safe } = offer;
    res.json({ success: true, offer: { ...safe, biometricsBound: Boolean(buyerBioHash) } });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to load offer.' });
  }
});

// 21. BUYER: BIND BIOMETRICS TO AN OFFER
router.post('/offers/:memo/bind-biometrics', authLimiter, async (req, res) => {
  try {
    const { buyerCode, bioKey } = req.body;
    if (!buyerCode || !bioKey || bioKey.length < 32) {
      return res.status(400).json({ success: false, error: 'Buyer Code and valid biometric key are required.' });
    }
    const offer = await getDb().collection('tcg_offers').findOne({ memo: String(req.params.memo).trim() });
    if (!offer) return res.status(404).json({ success: false, error: 'Offer not found.' });
    if (!(await verifyPassword(String(buyerCode).trim().toUpperCase(), offer.buyerCodeHash))) {
      return res.status(403).json({ success: false, error: 'Incorrect Buyer Code.' });
    }
    await getDb().collection('tcg_offers').updateOne(
      { _id: offer._id },
      { $set: { buyerBioHash: await hashPassword(bioKey), updatedAt: new Date() } }
    );
    res.json({ success: true, message: 'Biometrics linked to your offer!' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to link biometrics.' });
  }
});

// 22. BUYER: UNLOCK ALL OFFERS & ESCROW CREDIT BALANCE (BY BIOMETRICS OR MEMO LIST)
router.post('/offers/buyer/portal', authLimiter, async (req, res) => {
  try {
    const { bioKey, memos } = req.body;
    const offersCol = getDb().collection('tcg_offers');
    let matched = [];

    if (bioKey && typeof bioKey === 'string' && bioKey.length >= 32) {
      const candidates = await offersCol
        .find({ buyerBioHash: { $exists: true, $ne: '' } })
        .sort({ createdAt: -1 })
        .limit(100)
        .toArray();
      for (const o of candidates) {
        if (await verifyPassword(bioKey, o.buyerBioHash)) matched.push(o);
      }
    } else if (Array.isArray(memos) && memos.length > 0) {
      matched = await offersCol
        .find({ memo: { $in: memos.slice(0, 50).map(m => String(m).trim()) } })
        .sort({ createdAt: -1 })
        .toArray();
    } else {
      return res.status(400).json({ success: false, error: 'Provide Biometrics or an Offer Memo.' });
    }

    let escrowCreditSgh = 0;
    let escrowCreditRlusd = 0;
    const safeOffers = matched.map(({ buyerName, shippingAddress, sellerContact, buyerCodeHash, buyerBioHash, ...o }) => {
      if (o.status === 'FUNDED') {
        if (o.paymentCurrency === 'RLUSD') {
          escrowCreditRlusd += Number(o.paidAmount || o.expectedAmountRlusd || 0);
        } else {
          escrowCreditSgh += Number(o.paidAmount || o.expectedAmountSgh || 0);
        }
      }
      return { ...o, biometricsBound: Boolean(buyerBioHash) };
    });

    res.json({
      success: true,
      escrowCreditSgh: Number(escrowCreditSgh.toFixed(6)),
      escrowCreditRlusd: Number(escrowCreditRlusd.toFixed(2)),
      offers: safeOffers
    });
  } catch (err) {
    console.error('[TCG BUYER OFFERS PORTAL ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to load buyer offers.' });
  }
});

// 23. BUYER: CANCEL OFFER & TRIGGER 100% REFUND (SGH OR RLUSD)
router.post('/offers/:memo/cancel', authLimiter, async (req, res) => {
  try {
    const { buyerCode, bioKey } = req.body;
    if (!buyerCode && !bioKey) {
      return res.status(400).json({ success: false, error: 'Buyer Code or Biometrics required.' });
    }

    const offersCol = getDb().collection('tcg_offers');
    const offer = await offersCol.findOne({ memo: String(req.params.memo).trim() });
    if (!offer) return res.status(404).json({ success: false, error: 'Offer not found.' });

    const ok = await verifyAuthSecret(
      { password: buyerCode ? String(buyerCode).trim().toUpperCase() : '', bioKey },
      offer,
      { pwdField: 'buyerCodeHash', bioField: 'buyerBioHash' }
    );
    if (!ok) return res.status(403).json({ success: false, error: 'Invalid Buyer Code or Biometric Passkey.' });

    if (offer.status === 'WAITING_FOR_DEPOSIT') {
      await offersCol.updateOne(
        { _id: offer._id, status: 'WAITING_FOR_DEPOSIT' },
        { $set: { status: 'CANCELLED', updatedAt: new Date() } }
      );
      return res.json({ success: true, message: 'Unfunded offer cancelled.' });
    }

    const resUpdate = await offersCol.updateOne(
      { _id: offer._id, status: 'FUNDED' },
      {
        $set: {
          status: 'CANCELLED',
          refundPending: true,
          cancelledAt: new Date(),
          updatedAt: new Date()
        }
      }
    );
    if (resUpdate.modifiedCount !== 1) {
      return res.status(400).json({ success: false, error: `Offer cannot be cancelled (current status: ${offer.status}).` });
    }

    res.json({
      success: true,
      message: `Offer cancelled! 100% of your ${offer.paymentCurrency === 'RLUSD' ? 'RLUSD (including the 5% fee)' : 'SeagullCash'} is queued for automatic return to your wallet.`
    });
  } catch (err) {
    console.error('[TCG CANCEL OFFER ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to cancel offer.' });
  }
});

// 24. SELLER: ACCEPT OR REJECT A FUNDED OFFER
router.post('/seller/offers/:memo/respond', authLimiter, async (req, res) => {
  try {
    const { action, listingPassword, bioKey } = req.body; // action: 'ACCEPT' | 'REJECT'
    if (!['ACCEPT', 'REJECT'].includes(action)) {
      return res.status(400).json({ success: false, error: 'Action must be ACCEPT or REJECT.' });
    }
    if (!listingPassword && !bioKey) {
      return res.status(400).json({ success: false, error: 'Listing password or Biometrics required.' });
    }

    const offersCol = getDb().collection('tcg_offers');
    const listingsCol = getDb().collection('tcg_listings');
    const ordersCol = getDb().collection('tcg_orders');

    const offer = await offersCol.findOne({ memo: String(req.params.memo).trim(), status: 'FUNDED' });
    if (!offer) return res.status(404).json({ success: false, error: 'Funded offer not found.' });

    const listing = await listingsCol.findOne({ _id: offer.listingId });
    if (!listing || !(await verifyAuthSecret({ password: listingPassword, bioKey }, listing))) {
      return res.status(403).json({ success: false, error: 'Invalid seller credentials.' });
    }

    const now = new Date();

    if (action === 'REJECT') {
      await offersCol.updateOne(
        { _id: offer._id, status: 'FUNDED' },
        { $set: { status: 'REJECTED', refundPending: true, rejectedAt: now, updatedAt: now } }
      );
      return res.json({ success: true, message: 'Offer rejected. Buyer will receive a 100% refund automatically.' });
    }

    // ACCEPT: Atomically lock listing AVAILABLE -> SOLD to prevent double-sales
    const lockRes = await listingsCol.updateOne(
      { _id: listing._id, status: 'AVAILABLE' },
      { $set: { status: 'SOLD', soldAt: now, updatedAt: now } }
    );
    if (lockRes.modifiedCount !== 1) {
      // Listing already sold elsewhere -> auto-refund this offer
      await offersCol.updateOne(
        { _id: offer._id, status: 'FUNDED' },
        { $set: { status: 'REJECTED', refundPending: true, updatedAt: now } }
      );
      return res.status(409).json({ success: false, error: 'Card was already sold. Offer has been queued for refund.' });
    }

    // Atomically flip offer to ACCEPTED
    const accRes = await offersCol.updateOne(
      { _id: offer._id, status: 'FUNDED' },
      { $set: { status: 'ACCEPTED', acceptedAt: now, updatedAt: now } }
    );
    if (accRes.modifiedCount !== 1) {
      // Buyer cancelled at the exact same millisecond -> unlock listing
      await listingsCol.updateOne({ _id: listing._id }, { $set: { status: 'AVAILABLE' }, $unset: { soldAt: '' } });
      return res.status(409).json({ success: false, error: 'Offer was just cancelled by the buyer.' });
    }

    sendTcgDiscordAlert({ type: 'SALE', listing, amount: offer.offerCardSgh || offer.offerAmount || offer.expectedAmountSgh || listing.priceSgh, currency: offer.paymentCurrency || offer.currency || 'SGH', buyerWallet: offer.buyerWallet || '', txHash: offer.inboundTxHash || '' });

    // Create standard PAID order in tcg_orders (Treasury keeps 5% RLUSD fee if RLUSD, pays seller SGH on delivery)
    const orderDoc = {
      memo: offer.memo,
      tag: offer.memo,
      fromOfferId: offer._id,
      listingId: listing._id,
      game: offer.game,
      cardName: offer.cardName,
      rarity: offer.rarity,
      imageUrl: offer.imageUrl,
      condition: offer.condition,
      conditionNotes: offer.conditionNotes,
      grade: offer.grade,
      cardPriceSgh: offer.offerCardSgh,
      shippingCostSgh: offer.shippingCostSgh,
      expectedAmountSgh: offer.expectedAmountSgh,
      paidAmountSgh: offer.expectedAmountSgh,
      depositAddress: offer.depositAddress,
      buyerName: offer.buyerName, // Already encrypted
      shippingAddress: offer.shippingAddress, // Already encrypted
      buyerCodeHash: offer.buyerCodeHash,
      buyerBioHash: offer.buyerBioHash || '',
      buyerWallet: offer.buyerWallet,
      sellerPayoutAddress: offer.sellerPayoutAddress,
      sellerContact: offer.sellerContact,
      status: 'PAID',
      trackingNumber: '',
      carrier: offer.isInternational ? 'INTL_POST' : 'USPS',
      shippingCountry: offer.shippingCountry,
      isInternational: offer.isInternational,
      buyerConfirmed: false,
      readyForPayout: false,
      escrowFrozen: false,
      disputeReason: '',
      payoutSent: false,
      inboundTxHash: offer.inboundTxHash,
      paymentCurrency: offer.paymentCurrency,
      expectedAmountRlusd: offer.expectedAmountRlusd,
      rlusdMarkupPct: offer.rlusdMarkupPct,
      paidAt: now,
      createdAt: now,
      updatedAt: now
    };
    await ordersCol.insertOne(orderDoc);

    // Auto-refund any leading auction bid on this card
    await getDb().collection('tcg_bids').updateMany(
      { listingId: listing._id, status: 'LEADING' },
      { $set: { status: 'OUTBID', refundPending: true, outbidAt: now, updatedAt: now } }
    );
    // Auto-reject & refund all OTHER funded offers on this same card
    await offersCol.updateMany(
      { listingId: listing._id, _id: { $ne: offer._id }, status: 'FUNDED' },
      { $set: { status: 'REJECTED', refundPending: true, rejectedAt: now, updatedAt: now } }
    );

    res.json({
      success: true,
      message: `Offer accepted! Order #${offer.memo} is now PAID and ready to ship in your Paid Orders list.`
    });
  } catch (err) {
    console.error('[TCG SELLER RESPOND OFFER ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to process offer response.' });
  }
});



// ============================================================================
// SGH AUCTIONS (Pre-Funded Escrow Bids + 2-Min Anti-Snipe + Auto-Refund Outbid)
// ============================================================================

// 25. BUYER: PLACE A PRE-FUNDED SGH AUCTION BID
router.post('/auctions/bid', writeLimiter, async (req, res) => {
  try {
    const { listingId, bidCardSgh, buyerName, shippingAddress, shippingParts, bioKey } = req.body;
    if (!mongoose.Types.ObjectId.isValid(listingId)) {
      return res.status(400).json({ success: false, error: 'Invalid listing ID.' });
    }
    const parsedBid = parseStrictAmount(bidCardSgh, { allowZero: false });
    if (parsedBid === null) {
      return res.status(400).json({ success: false, error: 'Bid amount must be a valid positive SGH number.' });
    }
    const cleanBuyerName = String(buyerName || '').trim().slice(0, 120);
    if (cleanBuyerName.length < 2) {
      return res.status(400).json({ success: false, error: 'Full Name is required.' });
    }
    const addrCheck = validateShippingAddress(shippingParts, shippingAddress);
    if (!addrCheck.ok) {
      return res.status(400).json({ success: false, error: addrCheck.error });
    }

    const now = new Date();
    const listing = await getDb().collection('tcg_listings').findOne({
      _id: new mongoose.Types.ObjectId(listingId),
      listingType: 'AUCTION',
      status: 'AVAILABLE',
      auctionEndsAt: { $gt: now }
    });
    if (!listing) {
      return res.status(404).json({ success: false, error: 'Auction is no longer active.' });
    }

    const curBid = Number(listing.currentBidSgh || 0);
    const startBid = Number(listing.startingBidSgh || listing.priceSgh || 0);
    const minInc = Number(listing.minBidIncrementSgh || 1);
    const minRequiredBid = curBid > 0 ? Number((curBid + minInc).toFixed(6)) : startBid;

    if (parsedBid < minRequiredBid) {
      return res.status(400).json({
        success: false,
        error: `Minimum bid is ${minRequiredBid.toLocaleString()} SGH.`
      });
    }

    let shipCost = parseStrictAmount(listing.shippingCostSgh || '0', { allowZero: true }) ?? 0;
    if (addrCheck.isInternational) {
      if (!listing.allowInternational) {
        return res.status(400).json({ success: false, error: 'This seller only ships within the United States.' });
      }
      const intlSgh = await getIntlShippingSgh(addrCheck.country);
      if (intlSgh === null) {
        return res.status(503).json({ success: false, error: 'Live SGH price unavailable for international shipping.' });
      }
      shipCost = intlSgh;
    }

    const totalSgh = String(Number((parsedBid + shipCost).toFixed(6)));
    const bidsCol = getDb().collection('tcg_bids');
    const offersCol = getDb().collection('tcg_offers');
    const ordersCol = getDb().collection('tcg_orders');

    let memo = '';
    for (let i = 0; i < 8; i++) {
      const candidate = String(crypto.randomInt(100000, 699999));
      const [inOrd, inOff, inBid] = await Promise.all([
        ordersCol.findOne({ $or: [{ memo: candidate }, { checkoutMemo: candidate }] }, { projection: { _id: 1 } }),
        offersCol.findOne({ memo: candidate }, { projection: { _id: 1 } }),
        bidsCol.findOne({ memo: candidate }, { projection: { _id: 1 } })
      ]);
      if (!inOrd && !inOff && !inBid) {
        memo = candidate;
        break;
      }
    }
    if (!memo) {
      return res.status(500).json({ success: false, error: 'Could not allocate unique bid memo. Retry.' });
    }

    const buyerCode = crypto.randomBytes(3).toString('hex').toUpperCase();
    const hasBio = Boolean(bioKey && typeof bioKey === 'string' && bioKey.length >= 32);

    const bidDoc = {
      memo,
      tag: memo,
      listingId: listing._id,
      game: listing.game,
      cardName: listing.cardName,
      rarity: listing.rarity || '',
      imageUrl: listing.imageUrl || '',
      condition: listing.condition || '',
      conditionNotes: listing.conditionNotes || '',
      grade: listing.grade || 'Ungraded',
      bidCardSgh: String(parsedBid),
      shippingCostSgh: String(shipCost),
      expectedAmountSgh: totalSgh,
      paymentCurrency: 'SGH',
      depositAddress: TCG_DEPOSIT_ADDRESS,
      buyerName: encryptPII(cleanBuyerName),
      shippingAddress: encryptPII(addrCheck.formatted),
      shippingCountry: addrCheck.country,
      isInternational: addrCheck.isInternational,
      buyerCodeHash: await hashPassword(buyerCode),
      buyerBioHash: hasBio ? await hashPassword(bioKey) : '',
      sellerPayoutAddress: listing.sellerPayoutAddress,
      sellerContact: listing.sellerContact,
      status: 'WAITING_FOR_DEPOSIT', // WAITING_FOR_DEPOSIT -> LEADING -> WON | OUTBID | LATE | CANCELLED
      buyerWallet: '',
      paidAmount: '',
      inboundTxHash: '',
      refundPending: false,
      refundSent: false,
      refundTxHash: '',
      expiresAt: new Date(now.getTime() + 20 * 60 * 1000),
      createdAt: now,
      updatedAt: now
    };

    await bidsCol.insertOne(bidDoc);
    const { buyerCodeHash, buyerBioHash, sellerContact: _sc, ...safeBid } = bidDoc;

    res.json({
      success: true,
      ticket: {
        ...safeBid,
        buyerName: cleanBuyerName,
        shippingAddress: addrCheck.formatted,
        buyerCode,
        biometricsBound: hasBio
      }
    });
  } catch (err) {
    console.error('[TCG AUCTION BID ERROR]:', err);
    res.status(500).json({ success: false, error: 'Failed to create bid ticket.' });
  }
});

// 26. PUBLIC: GET BID HISTORY FOR AN AUCTION LISTING (Masked Wallets)
router.get('/auctions/:listingId/bids', readLimiter, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.listingId)) {
      return res.status(400).json({ success: false, error: 'Invalid listing ID.' });
    }
    const rows = await getDb().collection('tcg_bids')
      .find(
        { listingId: new mongoose.Types.ObjectId(req.params.listingId), status: { $in: ['LEADING', 'OUTBID', 'WON'] } },
        { projection: { bidCardSgh: 1, buyerWallet: 1, status: 1, fundedAt: 1 } }
      )
      .sort({ fundedAt: -1 })
      .limit(30)
      .toArray();

    const bids = rows.map(b => {
      const w = String(b.buyerWallet || '');
      return {
        bidCardSgh: b.bidCardSgh,
        status: b.status,
        fundedAt: b.fundedAt,
        bidder: w.length > 10 ? `${w.slice(0, 5)}...${w.slice(-4)}` : 'Bidder'
      };
    });
    res.json({ success: true, bids });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to load bid history.' });
  }
});

// 27. BUYER: POLL SINGLE BID STATUS BY MEMO
router.get('/auctions/bid/:memo', readLimiter, async (req, res) => {
  try {
    const bid = await getDb().collection('tcg_bids').findOne(
      { memo: String(req.params.memo).trim() },
      { projection: { buyerName: 0, shippingAddress: 0, sellerContact: 0, buyerCodeHash: 0, buyerBioHash: 0 } }
    );
    if (!bid) return res.status(404).json({ success: false, error: 'Bid not found.' });
    res.json({ success: true, bid });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to load bid.' });
  }
});

// Ship24 Auto-Delivery Webhook
router.post('/webhooks/ship24', async (req, res) => {
  try {
    const secret = process.env.SHIP24_WEBHOOK_SECRET;
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (secret && token !== secret) {
      return res.status(401).json({ error: 'Invalid webhook secret' });
    }

    const trackings = req.body?.trackings || [];
    const ordersCol = getDb().collection('tcg_orders');

    for (const t of trackings) {
      const num = String(t?.tracker?.trackingNumber || '').trim();
      if (!num) continue;
      const parsed = parseShip24Tracking(t);
      const now = new Date();
      const update = {
        trackingStatus: parsed.status,
        trackingSummary: parsed.summary,
        estimatedDelivery: parsed.estimatedDelivery,
        updatedAt: now
      };
      if (parsed.delivered) {
        update.status = 'DELIVERED';
        update.deliveredAt = parsed.deliveredAt || now;
        update.escrowReleaseAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      }
      await ordersCol.updateOne(
        { trackingNumber: num, status: { $in: ['SHIPPED', 'PAID'] }, escrowFrozen: { $ne: true } },
        { $set: update }
      );
      console.log('[Ship24 Webhook]', num, parsed.status, parsed.delivered ? '-> DELIVERED' : '');
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[Ship24 Webhook Error]:', err);
    return res.status(500).json({ error: 'Webhook processing failed' });
  }
});


// HOT AUCTIONS (Ranked by bids + likes, ending soonest)
router.get('/auctions/hot', readLimiter, async (req, res) => {
  try {
    const db = await getDb();
    const now = new Date();
    const items = await db.collection('tcg_listings')
      .find({
        status: 'AVAILABLE',
        listingType: 'AUCTION',
        $or: [{ auctionEndsAt: { $gt: now } }, { auctionEndsAt: { $exists: false } }]
      })
      .toArray();

    items.sort((a, b) => {
      const scoreA = (Number(a.bidCount || 0) * 3) + Number(a.likesCount || 0);
      const scoreB = (Number(b.bidCount || 0) * 3) + Number(b.likesCount || 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
      return new Date(a.auctionEndsAt || 0).getTime() - new Date(b.auctionEndsAt || 0).getTime();
    });

    return res.json({ success: true, auctions: items.slice(0, 6) });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Failed to load hot auctions.' });
  }
});

// AUCTION LEADERBOARD (Active auctions + who is currently in the lead)
router.get('/auctions/leaderboard', readLimiter, async (req, res) => {
  try {
    const db = await getDb();
    const now = new Date();
    const activeAuctions = await db.collection('tcg_listings')
      .find({
        status: 'AVAILABLE',
        listingType: 'AUCTION',
        $or: [{ auctionEndsAt: { $gt: now } }, { auctionEndsAt: { $exists: false } }]
      })
      .sort({ bidCount: -1, likesCount: -1, auctionEndsAt: 1 })
      .limit(15)
      .toArray();

    const listingIds = activeAuctions.map(a => a._id);
    const listingIdKeys = [...listingIds, ...listingIds.map(id => String(id))];
    const leadingBids = listingIds.length
      ? await db.collection('tcg_bids')
          .find({ listingId: { $in: listingIdKeys }, status: 'LEADING' })
          .toArray()
      : [];

    const leadMap = new Map();
    for (const b of leadingBids) {
      const w = String(b.bidderWallet || b.buyerWallet || b.senderAddress || b.xrplAddress || '').trim();
      const shortWallet = w.length > 12 ? `${w.slice(0, 6)}...${w.slice(-5)}` : (w || 'Verified Bidder');
      leadMap.set(String(b.listingId), { leader: shortWallet, leaderAddress: '', bidCardSgh: b.bidCardSgh });
    }

    const board = activeAuctions.map(a => {
      const lead = leadMap.get(String(a._id));
      return {
        _id: a._id,
        cardName: a.cardName,
        game: a.game,
        imageUrl: a.imageUrl,
        bidCount: Number(a.bidCount || 0),
        likesCount: Number(a.likesCount || 0),
        currentBidSgh: a.currentBidSgh || '0',
        startingBidSgh: a.startingBidSgh || a.priceSgh,
        auctionEndsAt: a.auctionEndsAt,
        leader: lead ? lead.leader : 'No bids yet',
        leaderAddress: lead ? lead.leaderAddress : ''
      };
    });

    return res.json({ success: true, leaderboard: board });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Failed to load leaderboard.' });
  }
});

// BIOMETRICS / PASSWORD-GATED CARD LIKE (Anti-bot toggle)
router.post('/listings/:id/like', writeLimiter, async (req, res) => {
  try {
    const crypto = require('crypto');
    const { ObjectId } = require('mongodb');
    const db = await getDb();
    const { id } = req.params;
    if (!ObjectId.isValid(id)) return res.status(400).json({ success: false, error: 'Invalid listing ID.' });

    const bioKey = String(req.body.bioKey || '').trim();
    const likePassword = String(req.body.likePassword || '').trim();
    if (!bioKey && likePassword.length < 4) {
      return res.status(400).json({ success: false, error: 'Verify with Biometrics or a Password (4+ chars) to like.' });
    }

    const voterHash = crypto.createHash('sha256').update(bioKey ? `bio:${bioKey}` : `pw:${likePassword}`).digest('hex');
    const col = db.collection('tcg_listings');
    const listing = await col.findOne({ _id: new ObjectId(id) });
    if (!listing) return res.status(404).json({ success: false, error: 'Listing not found.' });

    const existing = Array.isArray(listing.likedByHashes) ? listing.likedByHashes : [];
    const alreadyLiked = existing.includes(voterHash);
    const nextHashes = alreadyLiked ? existing.filter(h => h !== voterHash) : [...existing, voterHash];

    await col.updateOne(
      { _id: listing._id },
      { $set: { likedByHashes: nextHashes, likesCount: nextHashes.length } }
    );

    return res.json({ success: true, liked: !alreadyLiked, likesCount: nextHashes.length });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Failed to toggle like.' });
  }
});

module.exports = router;
