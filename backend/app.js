require('dotenv').config();
const userRoutes = require('../routes/userRoutes'); // 🦅 Add this line!
const { getTopBalances } = require('./richlist.js');
const express = require('express');
const bodyParser = require('body-parser');
const helmet = require('helmet');
const cors = require('cors');
const StellarSdk = require('@stellar/stellar-sdk');
const mongoose = require('mongoose');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const cron = require('node-cron');
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const kycRoutes = require('../routes/kycRoutes');
const walletRoutes = require('../routes/walletRoutes');
const authRoutes = require('../routes/auth');
const logger = require('../logger');
const { performFullAudit } = require('./reconciler');
const { runConfirmationCycle } = require('../services/ConfirmationEngine');
const cluster = require('cluster');
const sharp = require('sharp');
const { initSocket } = require('../socketService');
const { sweepProfits } = require('../SweepService'); // Add this!
const bridgeRoutes = require('../routes/bridgeRoutes');
const xrpl = require('xrpl');
const { ethers } = require('ethers');
const validateAddress = require('../middleware/validateAddress');
const { register, passkeySuccessCounter, maintenanceGauge, xrplLagGauge, lastAuditStatusGauge } = require('../services/metrics');
const axios = require('axios');
const app = express();
const PORT = process.env.PORT || 5000;
const bip39 = require('bip39');
const { Wallet } = require('xrpl');
const { Keypair } = require('@stellar/stellar-sdk');
let derivePath;
try {
  derivePath = require('ed25519-hd-key').derivePath;
} catch (e) {
  derivePath = null;
}
const { MongoClient } = require('mongodb');
const { Client, PrivateKey, AccountId, TransferTransaction, Hbar, TokenId } = require('@hashgraph/sdk');
const { RekognitionClient, DetectFacesCommand } = require("@aws-sdk/client-rekognition");
const rekognition = new RekognitionClient({ region: "us-east-1" });
const slotRoutes = require('../routes/slotRoutes');
const { router: pricesRouter, startBackgroundDataLogging } = require('../routes/prices');
const supportRouter = require('../routes/support');
const { executeMultiChainScout } = require('./services/ScoutEngine');
const EnterpriseTransaction = require('../models/Transaction');

const nftUtilityRoutes = require('./routes/nftUtilityRoutes');
const { xrplQueue, getNextClient } = require('./xrplQueue');
const { createClient } = require('redis');
const redisClient = createClient();
const ammRouter = require('./routes/amm');
const { createProxyMiddleware } = require('http-proxy-middleware');
const WalletIndex = require('../models/WalletIndex');
const { indexWallet } = require('../workers/nftIndexer');
const nftRegistry = require('./nftRegistry.cjs');
const { broadcastGlobalTx } = require('../socketService');



// Critical env check
const criticalEnvVars = ['MONGO_URI', 'XRP_HOT_WALLET_SEED', 'XDC_HOT_WALLET_KEY', 'FLR_HOT_WALLET_KEY', 'XLM_HOT_WALLET_SECRET', 'HBAR_HOT_WALLET_KEY', 'ADMIN_SECRET', 'JWT_SECRET', 'RP_ID', 'FRONTEND_URL', 'PORT'];
criticalEnvVars.forEach(key => {
  if (!process.env[key]) {
    logger.fatal({ event: 'missing_critical_env', key });
    process.exit(1);
  }
});


const Redis = require('ioredis');
const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

redis.on('error', (err) => logger.error({ module: 'RedisCache', error: err.message }));


// Middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      // Allow React to execute, but block scripts loaded from random external domains
      scriptSrc: ["'self'", "'unsafe-inline'"], 
      styleSrc: ["'self'", "'unsafe-inline'"],
      // Whitelist your specific image hosts so your explorer logos and NFTs load
      imgSrc: ["'self'", "data:", "https://files.catbox.moe", "https://seagull-xlm.xyz", "ipfs:", "blob:"],
      // Whitelist your external RPC nodes and APIs so axios and WebSockets don't get blocked
      connectSrc: [
        "'self'", 
        "wss://xrplcluster.com", "wss://s1.ripple.com", "wss://s2.ripple.com", "wss://s1-clio.ripple.com", "wss://s2-clio.ripple.com",
        "https://horizon.stellar.org", 
        "https://mainnet-public.mirrornode.hedera.com", 
        "https://flare-api.flare.network", "https://rpc.ftso.au", "https://flare.public-rpc.com",
        "https://api.xrpscan.com"
      ],
      upgradeInsecureRequests: [],
    },
  },
}));

app.use(cors({
  origin: ['http://209.38.68.164:5173', 'https://seagull-xlm.xyz', 'https://www.seagull-xlm.xyz'],
  credentials: true
}));

app.use(bodyParser.json({ limit: '10mb' }));
app.set('trust proxy', 1);

// Apply ONLY to: /api/auth/login, /api/auth/register, /api/agent/kyc/submit
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // Raised from 20 to 100 to tolerate tab refreshes and background session checks
  message: { error: 'Too many authentication attempts. Institutional lock engaged.' },
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  validate: { xForwardedForHeader: false }
});

// 2. ⚡ GLOBAL API / BRIDGE TRANSACTION LIMITER
const apiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 300, // Allows up to 5 requests per second per IP—perfect for rapid UI clicks and fast API calls
  message: { error: 'API threshold exceeded. Please throttle concurrent bridge queries.' },
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  validate: { xForwardedForHeader: false }
});

const aiAgentGuard = (req, res, next) => {
  const userAgent = req.headers['user-agent'] || '';
  const isAgentQuery = req.path.startsWith('/api/agent') || req.path.includes('mcp.json');

  // If an automated agent client is hitting endpoints without passing machine credentials or valid bearer tokens
  if (isAgentQuery && req.method === 'POST' && !req.headers.authorization) {
    logger.warn({ event: 'unauthorized_ai_agent_mutation_attempt', ip: req.ip, path: req.path });
    return res.status(401).json({ 
      error: 'Autonomous agent mutation rejected. Valid Non-Human Identity (NHI) bearer token required via handshake.' 
    });
  }
  next();
};

// JWT Auth
const authenticateJWT = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) return res.status(401).json({ error: 'No token provided' });
  try {
    const decoded = jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    logger.warn({ event: 'jwt_verify_failed', error: err.message });
    return res.status(403).json({ error: 'Invalid token' });
  }
};

app.locals.authenticateJWT = authenticateJWT;

// Timing-safe admin auth (no length leak)
const adminAuth = (req, res, next) => {
  const providedKey = String(req.headers['x-admin-key'] || '');
  const expectedKey = String(process.env.ADMIN_SECRET || '');

  // Always perform constant-time comparison (no early returns based on length or emptiness)
  const providedBuffer = Buffer.from(providedKey);
  const expectedBuffer = Buffer.from(expectedKey);

  // If lengths differ, compare provided against itself (always false) to keep timing consistent
  const lengthsMatch = providedBuffer.length === expectedBuffer.length;
  const isEqual = lengthsMatch
    ? crypto.timingSafeEqual(providedBuffer, expectedBuffer)
    : !crypto.timingSafeEqual(providedBuffer, providedBuffer); // dummy compare for constant time

  if (!isEqual) {
    logger.warn({ event: 'unauthorized_admin_attempt', ip: req.ip });
    return res.status(401).json({ error: 'Unauthorized' });
  }

  next();
};

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, '/root/Boredseagullclub/uploads/kyc_docs/'); // Protected server directory
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
  }
});

// Only allow secure image/PDF formats
const fileFilter = (req, file, cb) => {
  const allowedTypes = /jpeg|jpg|png|pdf/;
  const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
  const mimetype = allowedTypes.test(file.mimetype);
  if (extname && mimetype) {
    return cb(null, true);
  } else {
    cb(new Error('Only images (JPEG, JPG, PNG) and PDFs are allowed for ID validation.'));
  }
};

const upload = multer({
  storage: storage,
  fileFilter: fileFilter,
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB limit
});


// Routes
app.use('/api/wallet', walletRoutes);
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/games', slotRoutes);
app.use('/api/swap', require('../routes/swap'));
app.use('/api/bridge/support', supportRouter);
app.use('/api/prices', pricesRouter);
app.use('/api/bridge', bridgeRoutes);
app.use('/api/amm', ammRouter);
app.use('/api/nft-media', require('./routes/nftMediaCacheRoutes'));
app.use('/api/users', userRoutes); // 🦅 Activate the unmounted user routes
app.use('/api/agent', aiAgentGuard);
app.use('/api/tcg', require('../routes/tcg')); 
app.use('/icons', express.static('/var/www/seagull-assets/icons'), (req, res) => {
    res.status(404).send('Icon not found on sovereign server');
});

 app.use(express.static(path.join(__dirname, '..', 'dist')));
app.use('/api/nft-utility', nftUtilityRoutes);
app.use('/ipfs', createProxyMiddleware({
    target: 'http://127.0.0.1:8080',
    changeOrigin: true,
    xfwd: true,
   onProxyRes: (proxyRes, req, res) => {
        proxyRes.headers['cache-control'] = 'public, max-age=31536000, immutable';
    },
    onError: (err, req, res) => {
        res.status(502).send('Gateway Error');
    }
}));


// Health & metrics
app.get('/api/health/status', async (req, res) => {
  const dbConnected = mongoose.connection.readyState === 1;
  
  // ⚡ Safe fallback if sync status function isn't globally scoped here
  let status = { processedLedger: 1, gap: 0 };
  try {
    if (typeof getSyncStatus === 'function') {
      status = getSyncStatus();
    }
  } catch (e) {
    // defaults to safe operational state
  }

  xrplLagGauge.set(status.gap || 0);
  maintenanceGauge.set(maintenanceMode ? 1 : 0);

  const isHealthy = dbConnected && !maintenanceMode;
  res.status(isHealthy ? 200 : 503).json({
    healthy: isHealthy,
    dbConnected,
    maintenance: maintenanceMode,
    xrpl: status,
    lastAudit: { status: lastAuditStatus, lastRun: lastAuditTime },
  });
});


app.get('/metrics', async (req, res) => {
  res.setHeader('Content-Type', register.contentType);
  res.send(await register.metrics());
});



// Admin endpoints
app.post('/admin/maintenance', adminAuth, (req, res) => {
  maintenanceMode = !!req.body.enabled;
  maintenanceGauge.set(maintenanceMode ? 1 : 0);
  logger.info({ module: 'Admin', event: 'maintenance_mode_change', enabled: maintenanceMode });
  res.json({ success: true, maintenance: maintenanceMode });
});

app.post('/admin/audit', adminAuth, async (req, res) => {
  try {
    const report = await performFullAudit();
    res.json(report);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/admin/sweep', adminAuth, async (req, res) => {
  const { token, chain } = req.body;
  try {
    const result = await sweepProfits(token, chain);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 🦅 MASTER TREASURY ROUTING DICTIONARY
const TREASURY_DEPOSITS = {
  XRPL: { address: 'rVKvTekTiqygS9qB27MPmsoDLyuD8PksF' },
  XLM: { address: 'GD2VMYH62JD2ZGTMMWFCU5YNMASC5NWZ5FM5WN2GWLYAACYXP6BKG44I' },
  HBAR: { address: '0.0.10419620' },
  XDC: { address: 'xdc3B51F488f729e5Cfa566990Fd7f069F364b6984D' },
  FLARE: { address: '0x6FeD6C7501Ac980548DAE096F022Ae3758E6DecC' }
};

// 🦅 TREASURY BALANCE CHECK ROUTE FOR FRONTEND GUARD
app.get('/api/wallet/treasury-balance', async (req, res) => {
    const { chain, asset } = req.query;
    const targetChain = (chain || 'XRPL').toUpperCase();
    const targetAsset = (asset || 'RLUSD').toUpperCase();

    try {
        let balance = 0;
        if (targetChain === 'XRPL') {
            const client = new xrpl.Client("wss://xrplcluster.com");
            await client.connect();
            
            const treasuryAddress = "rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf"; // 👈 Your exact treasury address

            if (targetAsset === 'XRP') {
                const resp = await client.request({ command: 'account_info', account: treasuryAddress, ledger_index: 'validated' });
                balance = parseFloat(resp.result.account_data.Balance) / 1000000;
            } else {
                const resp = await client.request({ command: 'account_lines', account: treasuryAddress });
                const line = resp.result.lines.find(l => l.currency === targetAsset || l.currency === '524C555344000000000000000000000000000000');
                balance = line ? parseFloat(line.balance) : 0;
            }
            await client.disconnect();
        }
        res.json({ success: true, balance });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 🦅 GENERATE PUBLIC APARTMENT NFT MINT TICKET (NO LOGIN REQUIRED)
app.post('/api/mint/intent', async (req, res) => {
    try {
        const { destinationAddress } = req.body;
        const mongoose = require('mongoose');

        const uniqueMemo = Math.floor(100000 + Math.random() * 900000).toString();
        const depositAddr = 'rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf';

        const ticketDoc = {
            type: 'APARTMENT_NFT_MINT',
            userId: (destinationAddress || 'GUEST_MINT').toLowerCase(),
            address: (destinationAddress || 'GUEST_MINT').toLowerCase(),
            amount: '1',
            symbol: 'SEAGULLAPARTMENT',
            toSymbol: 'SEAGULLAPARTMENT_NFT',
            fromChain: 'XRPL',
            toChain: 'XRPL',
            destinationAddress: destinationAddress || 'SENDER_WALLET',
            memo: uniqueMemo,
            tag: uniqueMemo,
            depositAddress: depositAddr,
            status: 'PENDING',
            createdAt: new Date(),
            updatedAt: new Date()
        };

        await mongoose.connection.db.collection('tickets').insertOne(ticketDoc);

        res.json({
            success: true,
            ticket: ticketDoc
        });
    } catch (err) {
        console.error("Mint Intent Error:", err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 🦅 CHECK MINT TICKET STATUS
app.get('/api/mint/status/:memo', async (req, res) => {
    try {
        const mongoose = require('mongoose');
        const memo = String(req.params.memo).trim();
        const ticket = await mongoose.connection.db.collection('tickets').findOne({
            $or: [{ memo: memo }, { tag: memo }]
        });
        res.json({ success: true, ticket });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});


// POST: Save or update a user's staked tokens backup
app.post('/api/vault/sync-stakes', async (req, res) => {
  try {
    const { userAddress, stakedHoldings } = req.body;
    if (!userAddress) return res.status(400).json({ success: false, error: "Missing address" });

    // 👉 Grab the active native MongoDB database directly from Mongoose
    const db = mongoose.connection.db;

    // Update or insert the staking record for this address in MongoDB
    await db.collection('user_stakes').updateOne(
      { userAddress: userAddress.toLowerCase() },
      { $set: { stakedHoldings, updatedAt: new Date() } },
      { upsert: true }
    );

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/nft-media/:tokenId', async (req, res) => {
  try {
    const rawTokenId = req.params.tokenId.trim();

    // 1️⃣ Safety check: ensure nftRegistry exists before scanning keys
    let manualEntry = null;
    if (typeof nftRegistry === 'object' && nftRegistry !== null) {
      const registryKey = Object.keys(nftRegistry).find(k => k.toLowerCase() === rawTokenId.toLowerCase());
      manualEntry = registryKey ? nftRegistry[registryKey] : null;
    }

    let rawUri = '';
    let rawImageUrl = '';
    let manualName = manualEntry?.name || '';
    let tx = null;

    if (manualEntry) {
      rawImageUrl = manualEntry.image || manualEntry.uri || '';
      rawUri = manualEntry.uri || manualEntry.image || '';
    } else {
            // 2️⃣ Database fallback
            // 2️⃣ Database fallback
      const dbo = mongoose.connection.useDb('boredseagullclub');
      tx = await dbo.collection('enterprisetransactions').findOne({
        $or: [
          { nftTokenId: rawTokenId },
          { 'rawPayload.NFTokenID': rawTokenId },
          { 'rawPayload.tx_json.NFTokenID': rawTokenId },
          { 'rawPayload.meta.nftoken_id': rawTokenId },
          { 'rawPayload.meta.AffectedNodes.CreatedNode.NewFields.NFTokenID': rawTokenId },
          { 'rawPayload.meta.AffectedNodes.ModifiedNode.FinalFields.NFTokens.NFToken.NFTokenID': rawTokenId }
        ]
      });


      if (!tx) {
        return res.status(404).json({ success: false, message: 'NFTokenID not found in index or registry.' });
      }

      rawUri = tx.rawPayload?.tx_json?.URI || tx.rawPayload?.URI || tx.uri || '';
      if (!rawUri && tx.rawPayload?.meta?.AffectedNodes) {
        for (const node of tx.rawPayload.meta.AffectedNodes) {
          const nodeData = node.CreatedNode || node.ModifiedField || node.ModifiedNode;
          const fields = nodeData?.NewFields || nodeData?.FinalFields;

          if (fields?.URI) {
            rawUri = fields.URI;
            break;
          }

          const tokens = fields?.NFTokens;
          if (Array.isArray(tokens)) {
            const match = tokens.find(t => (t.NFToken?.NFTokenID || t.NFTokenID) === rawTokenId);
            if (match?.NFToken?.URI || match?.URI) {
              rawUri = match.NFToken?.URI || match.URI;
              break;
            }
          }
        }
      }
      rawImageUrl = rawUri;
    }

    // 3️⃣ Decode hex URI if necessary for both manual and database paths
    let decodedUri = rawUri;
    if (decodedUri && /^[0-9A-Fa-f]+$/.test(decodedUri)) {
      try {
        decodedUri = Buffer.from(decodedUri, 'hex').toString('utf8').replace(/\0/g, '').trim();
      } catch (e) {}
    }

    let nftName = manualName || (tx?.currency ? `${tx.currency} Sovereign Asset` : 'Sovereign Asset');

    // If it's a database URI pointing to an IPFS JSON schema, fetch metadata properties
    if (!manualEntry && decodedUri && decodedUri.startsWith('ipfs://') && decodedUri.endsWith('.json')) {
      const fetchPath = decodedUri.replace('ipfs://', '');
      const jsonFetchUrl = `http://127.0.0.1:8080/ipfs/${fetchPath}`;
      try {
        const jsonRes = await axios.get(jsonFetchUrl, { timeout: 3000 });
        if (jsonRes.data) {
          nftName = manualName || jsonRes.data.name || nftName;
          rawImageUrl = jsonRes.data.image || jsonRes.data.image_url || jsonRes.data.animation_url || decodedUri;
        }
      } catch (err) {
        rawImageUrl = decodedUri;
      }
    } else if (!manualEntry) {
      rawImageUrl = decodedUri;
    }

    // 4️⃣ Normalize IPFS protocol links to use your domain proxy
    if (rawImageUrl && rawImageUrl.startsWith('ipfs://')) {
      const hashPath = rawImageUrl.replace('ipfs://', '');
      rawImageUrl = `https://seagull-xlm.xyz/ipfs/${hashPath}`;
    }

    let imagePathOrHash = '';
    if (rawImageUrl.startsWith('ipfs://')) {
      imagePathOrHash = rawImageUrl.replace('ipfs://', '');
    } else if (rawImageUrl.includes('/ipfs/')) {
      imagePathOrHash = rawImageUrl.substring(rawImageUrl.indexOf('/ipfs/') + 6);
    } else {
      imagePathOrHash = rawImageUrl;
    }

    const finalThumbnailUrl = imagePathOrHash && !imagePathOrHash.endsWith('.json') && !imagePathOrHash.startsWith('http')
      ? `https://seagull-xlm.xyz/thumb/${imagePathOrHash}`
      : (imagePathOrHash.startsWith('http') ? imagePathOrHash : null);

    // 5️⃣ Extract owner cleanly from existing memory object without extra queries
    const ownerAddress = manualEntry?.owner || tx?.destination || tx?.sender || tx?.account || tx?.rawPayload?.tx_json?.Account || tx?.rawPayload?.Account || tx?.rawPayload?.tx_json?.Destination || 'N/A';

    res.json({
      success: true,
      tokenId: rawTokenId,
      collection: tx?.currency || (manualName ? manualName.split(' #')[0] : 'Sovereign Asset'),
      name: nftName,
      rawUri: decodedUri,
      imageUrl: rawImageUrl,
      thumbnailUrl: finalThumbnailUrl,
      hash: tx?.hash || 'manual-registry',
      owner: ownerAddress
    });

  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});






// Add this endpoint to your backend API controller
app.get('/api/explorer/resolve/:hashOrId', async (req, res) => {
  try {
    let queryTerm = req.params.hashOrId.trim();
    
    // Auto-clean EVM hashes just in case they were saved without the '0x' prefix
    if (queryTerm.startsWith('0x') && queryTerm.length === 66) {
      queryTerm = queryTerm.substring(2);
    }

    const dbo = mongoose.connection.useDb('boredseagullclub');
    
    // Check both upper and lowercase versions explicitly (lightning fast index hits)
    const exactMatch = queryTerm;
    const upperMatch = queryTerm.toUpperCase();
    const lowerMatch = queryTerm.toLowerCase();
    
    // Add back the '0x' version for EVM just in case
    const evmMatch = `0x${lowerMatch}`;
    const evmUpper = `0x${upperMatch}`;

    const searchArray = [exactMatch, upperMatch, lowerMatch, evmMatch, evmUpper];

    const tx = await dbo.collection('enterprisetransactions').findOne({
      $or: [
        { hash: { $in: searchArray } },
        { nftTokenId: { $in: searchArray } }
      ]
    });

    if (tx) {
      return res.json({ success: true, transaction: tx });
    }
    
    return res.status(404).json({ success: false, message: 'Hash or Token ID not found in ledger index.' });
  } catch (err) {
    console.error("❌ Resolver error:", err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/explorer/scout/richlist-preload', async (req, res) => {
    try {
        // 1. Fallback to your original robust top balance fetches to guarantee deep 100-item lists
        const xrplSgc = await getTopBalances('XRPL', 'SGC', 100).catch(() => []);
        const xdcSgc = await getTopBalances('XDC', 'SGC', 100).catch(() => []);
        const flareSgc = await getTopBalances('FLARE', 'SGC', 100).catch(() => []);

        const xrplCash = await getTopBalances('XRPL', 'SGCSH', 100).catch(() => []);
        const hederaCash = await getTopBalances('HEDERA', 'SGCSH', 100).catch(() => []);
        const stellarCash = await getTopBalances('STELLAR', 'SGCSH', 100).catch(() => []);

        // 2. Also pull from address_cache to inject any fresh live-scouted balances instantly
        const dbo = mongoose.connection.useDb('SeagullNet', { useCache: true });
        const cacheCollection = dbo.collection('address_cache');
        const allCachedWallets = await cacheCollection.find({}).toArray().catch(() => []);

        let liveCacheSgc = [];
        let liveCacheCash = [];

        allCachedWallets.forEach(record => {
            if (!record.data || !Array.isArray(record.data)) return;
            record.data.forEach(asset => {
                const sym = (asset.symbol || '').toUpperCase();
                const bal = parseFloat(asset.balance || 0);
                if (bal <= 0) return;

                let detectedChain = asset.chain;
                if (!detectedChain) {
                    const addr = record.address || '';
                    if (addr.startsWith('G')) detectedChain = 'STELLAR';
                    else if (addr.startsWith('0.0.')) detectedChain = 'HEDERA';
                    else if (addr.startsWith('0x')) detectedChain = 'FLARE';
                    else detectedChain = 'XRPL';
                }

                if (['SGC', 'SGCN', 'SEAGULLCOIN'].includes(sym)) {
                    liveCacheSgc.push({ wallet: record.address, balance: bal, chain: detectedChain });
                }
                if (['SGCSH', 'SGH', 'SEAGULLCASH'].includes(sym)) {
                    liveCacheCash.push({ wallet: record.address, balance: bal, chain: detectedChain });
                }
            });
        });

                // 3. Combine pre-indexed database balances with live cache data
        let masterSgcPool = [
            ...liveCacheSgc, // <--- MOVED TO TOP SO IT GETS OVERWRITTEN BY FRESH DB DATA
            ...xrplSgc.map(u => ({ wallet: u.walletAddress || u.wallet, balance: u.balance, chain: 'XRPL' })),
            ...xdcSgc.map(u => ({ wallet: u.walletAddress || u.wallet, balance: u.balance, chain: 'XDC' })),
            ...flareSgc.map(u => ({ wallet: u.walletAddress || u.wallet, balance: u.balance, chain: 'FLARE' }))
        ];

        let masterCashPool = [
            ...liveCacheCash, // <--- MOVED TO TOP SO IT GETS OVERWRITTEN BY FRESH DB DATA
            ...xrplCash.map(u => ({ wallet: u.walletAddress || u.wallet, balance: u.balance, chain: 'XRPL' })),
            ...hederaCash.map(u => ({ wallet: u.walletAddress || u.wallet, balance: u.balance, chain: 'HEDERA' })),
            ...stellarCash.map(u => ({ wallet: u.walletAddress || u.wallet, balance: u.balance, chain: 'STELLAR' }))
        ];


        // 4. Deduplicate, keeping the highest/freshest balance for each wallet address
            const deduplicateAndSort = (pool) => {
            const map = new Map();
            pool.forEach(item => {
                if (!item.wallet) return;
                // Live cache entries overwrite older database records no matter what
                map.set(item.wallet.toLowerCase(), item);
            });
            // Sort mathematically instead of alphabetically
            return Array.from(map.values()).sort((a, b) => parseFloat(b.balance || 0) - parseFloat(a.balance || 0));
        };



        const sortedSgc = deduplicateAndSort(masterSgcPool);
        const sortedCash = deduplicateAndSort(masterCashPool);

        res.json({
            success: true,
            richlist: {
                sgcTopBalances: sortedSgc.map(u => ({ wallet: u.wallet, balance: String(u.balance || "0.00"), chain: u.chain })),
                sgcshTopBalances: sortedCash.map(u => ({ wallet: u.wallet, balance: String(u.balance || "0.00"), chain: u.chain }))
            }
        });

    } catch (err) {
        console.error("🔥 Richlist preload error:", err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});



app.get('/api/explorer/transactions/:address', async (req, res) => {
    try {
        const address = req.params.address.trim();
        const db = mongoose.connection.useDb('boredseagullclub', { useCache: true });

        // Fast query using exact matches (ensures index hits)
        const txs = await db.collection('enterprisetransactions').find({
            $or: [
                { sender: address },
                { destination: address }
            ]
        }).sort({ timestamp: -1 }).limit(50).toArray();

        res.json({ success: true, transactions: txs });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 🦅 HISTORICAL FIAT INJECTION ENGINE
async function attachHistoricalPrices(transactions) {
    const db = mongoose.connection.useDb('boredseagullclub', { useCache: true });
    if (!db || !transactions || transactions.length === 0) return transactions;

    return await Promise.all(transactions.map(async (tx) => {
        try {
            if (!tx.originalTimestamp) return tx;
            
            const txDate = new Date(tx.originalTimestamp);

            const historicalSnapshot = await db.collection('price_history')
                .find({ timestamp: { $lte: txDate } })
                .sort({ timestamp: -1 })
                .limit(1)
                .toArray();

            if (historicalSnapshot.length > 0) {
                tx.historicalPrices = historicalSnapshot[0];
            }
        } catch (e) {}
        return tx;
    }));
}


app.get('/api/explorer/transactions', async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 15;
        const typeFilter = req.query.type || 'ALL';
        const tokenFilter = req.query.token || 'ALL';
        const chainFilter = (req.query.chain || 'ALL').toUpperCase();
        const minAmt = req.query.minAmt;
        const maxAmt = req.query.maxAmt;
        const startDate = req.query.startDate;
        const endDate = req.query.endDate;
        const dateFilter = req.query.date;
        const searchId = req.query.searchId;
        const sortParam = req.query.sort || 'DESC';
        const sortDirection = sortParam === 'ASC' ? 1 : -1;
        const marker = req.query.marker; // 🚀 Cursor marker replacing page offsets

        const db = mongoose.connection.useDb('boredseagullclub', { useCache: true });
        let query = {};
                        if (typeFilter !== 'ALL') {
            if (typeFilter === 'AMM POOL' || typeFilter === 'AMM') {
                query.type = { $in: [
                    // XRPL Native AMM
                    'AMMDeposit', 'AMMWithdraw', 'AMMCreate', 'AMMVote', 'AMMBid', 'CLM_Data',
                    // Stellar Native AMM
                    'invoke_host_function', 'liquidity_pool_withdraw',
                    // EVM (XDC/Flare) & Hedera Parsed DEX Activity
                    'Swap', 'SWAP', 'swap', 'TokenSwap', 'AddLiquidity', 'RemoveLiquidity', 'Add Liquidity', 'Remove Liquidity',
                   // Hbar AMM
                    "Contract Call", "ETHEREUMTRANSACTION"
                ] };

            } else if (typeFilter === 'NFT ACTIVITY' || typeFilter === 'NFT') {
                query.type = { $in: ['NFTokenCreateOffer', 'NFTokenAcceptOffer', 'NFTokenCancelOffer', 'NFTokenMint', 'NFTokenBurn', 'Mint', 'Burn', 'Transfer'] };
             } else if (typeFilter === 'PAYMENT') {
                query.type = { $in: [
                    'Payment', 'PAYMENT', 'payment',
                    'Transfer', 'TRANSFER', 'transfer', 'TokenTransfer', 'token_transfer', 'CRYPTOTRANSFER',
                    'path_payment_strict_receive', 'path_payment_strict_send',
                    'send', 'SEND'
                ] };
            } else {
                query.type = { $regex: `^${typeFilter}`, $options: 'i' };
            }
        }

        // 🚀 Instant Cursor Jump using TRUE blockchain timestamp
        if (marker && marker !== 'null' && marker !== 'undefined') {
            const markerDate = new Date(marker);
            query.timestamp = sortDirection === -1
                ? { $lt: markerDate }
                : { $gt: markerDate };
        } else if (sortDirection === 1) {
            query.timestamp = { $gt: new Date(0) };
        }



        if (chainFilter !== 'ALL') {
            if (chainFilter === 'STELLAR' || chainFilter === 'XLM') {
                query.chain = { $in: ['STELLAR', 'stellar', 'XLM', 'xlm'] };
            } else if (chainFilter === 'HBAR' || chainFilter === 'HEDERA') {
                query.chain = { $in: ['HBAR', 'hbar', 'HEDERA', 'hedera'] };
            } else if (chainFilter === 'XRPL' || chainFilter === 'XRP') {
                query.chain = { $in: ['XRPL', 'xrpl', 'XRP', 'xrp'] };
            } else {
                query.chain = { $in: [chainFilter, chainFilter.toLowerCase()] };
            }
        }

        let tokenOrConditions = [];
        if (tokenFilter === 'SeagullCoin' || tokenFilter === 'SGC') {
            tokenOrConditions = [
                { currency: { $in: ['SeagullCoin', 'SGC', '53656167756C6C436F696E'] } },
                { "rawPayload.asset_code": "SGC" }
            ];
        } else if (tokenFilter === 'SeagullCash' || tokenFilter === 'SGCSH') {
            tokenOrConditions = [
                { currency: { $in: ['SeagullCash', 'SGCSH', '53656167756C6C43617368'] } },
                { "rawPayload.asset_code": "SGCSH" }
            ];
        }

        if (tokenOrConditions.length > 0) {
            query.$or = tokenOrConditions;
        }

                if (minAmt || maxAmt) {
            const amountConditions = [];
            // Safely convert DB values to numbers on the fly for mathematical comparison
            if (minAmt) {
                amountConditions.push({ $gte: [{ $convert: { input: "$amount", to: "double", onError: 0, onNull: 0 } }, parseFloat(minAmt)] });
            }
            if (maxAmt) {
                amountConditions.push({ $lte: [{ $convert: { input: "$amount", to: "double", onError: 0, onNull: 0 } }, parseFloat(maxAmt)] });
            }

            query.$expr = {$and: amountConditions };
        }

        if ((startDate && startDate.length > 5) || (endDate && endDate.length > 5)) {
            const dateConditions = [];

            if (startDate && startDate.length > 5) {
                dateConditions.push({ timestamp: { $gte: new Date(`${startDate}T00:00:00.000Z`) } });
            }
            if (endDate && endDate.length > 5) {
                dateConditions.push({ timestamp: { $lte: new Date(`${endDate}T23:59:59.999Z`) } });
            }

                        if (dateConditions.length > 0) {
                if (query.$and) {
                    query.$and.push(...dateConditions);
                } else {
                    query.$and = dateConditions;
                }
            }
        }

        const rawTxs = await db.collection('enterprisetransactions').find(query).sort({ timestamp: sortDirection }).limit(limit).toArray();


        const formattedTxs = rawTxs.map(tx => {
            const rawPayload = tx.rawPayload || {};
            const txJson = rawPayload.tx_json || rawPayload || {};
            const isSuccess = tx.status === 'SUCCESS' || tx.status === true || txJson.meta?.TransactionResult === 'tesSUCCESS';
            const chainUpper = (tx.chain || 'XRPL').toUpperCase();
            const currency = tx.currency || 'XRP';
            const rawAmount = tx.amount;
            let decodedMemo = null;
            if (rawPayload.Memos && rawPayload.Memos.length > 0 && rawPayload.Memos[0].Memo?.MemoData) {
                try { decodedMemo = Buffer.from(rawPayload.Memos[0].Memo.MemoData, 'hex').toString('utf8'); } catch(e) {}
            }

            return {
                hash: tx.hash || rawPayload.id || rawPayload.transaction_hash,
                type: txJson.TransactionType || tx.type || 'Payment',
                sender: txJson.Account || tx.sender || rawPayload.source_account || 'N/A',
                destination: txJson.Destination || tx.destination || 'N/A',
                amount: parseFloat(rawAmount) || 0,
                currency: currency,
                chain: chainUpper,
                status: isSuccess ? 'SUCCESS' : 'FAILED',
                originalTimestamp: tx.timestamp,
                timestamp: tx.timestamp ? new Date(tx.timestamp).toUTCString() : 'N/A',
                nftTokenId: txJson.NFTokenID || rawPayload.meta?.nftoken_id || rawPayload.meta?.NFTokenID || tx.nftTokenId || null,
                uri: decodedMemo || txJson.URI || null,
                rawPayload: rawPayload
            };
        });

        const enrichedTxs = await attachHistoricalPrices(formattedTxs);

             // 🦅 Define and calculate nextMarker so it doesn't crash
        let nextMarker = null;
        if (enrichedTxs.length === limit) {
            nextMarker = enrichedTxs[enrichedTxs.length - 1].originalTimestamp;
        }

        res.json({
            success: true,
            transactions: enrichedTxs,
            nextMarker: nextMarker
        });

    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/thumb/*', async (req, res) => { // */
    try {
        const ipfsPath = req.params[0];
        const ipfsUrl = `http://127.0.0.1:8080/ipfs/${ipfsPath}`;

        // 1. EXTENSION BYPASS: If the URL explicitly tells us it's a video/GIF, stream it immediately
        if (ipfsPath.match(/\.(mp4|webm|mov|gif)$/i)) {
            const response = await axios({
                url: ipfsUrl,
                method: 'GET',
                responseType: 'stream'
            });
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            res.setHeader('Content-Type', response.headers['content-type']);
            return response.data.pipe(res);
        }

        // 2. FETCH FILE BUFFER: If no extension, grab the file into memory to check its true identity
        const response = await axios.get(ipfsUrl, {
            responseType: 'arraybuffer'
        });
        const contentType = response.headers['content-type'] || '';

        // 3. HEADER BYPASS (THE FIX): The URL had no extension, but the IPFS node told us it's actually an animation
        if (contentType.includes('gif') || contentType.includes('video')) {
            res.setHeader('Content-Type', contentType);
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            return res.send(response.data); // Send the raw animation, bypassing Sharp
        }

        // 4. IMAGE CRUSHER: It is confirmed to be a static PNG/JPG. Crush it.
        const tinyImage = await sharp(response.data)
            .resize({ width: 300 }) // Crush to 300px wide
            .webp({ quality: 75 })  // Convert to lightning-fast WebP
            .toBuffer();

        res.setHeader('Content-Type', 'image/webp');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.send(tinyImage);

    } catch (err) {
        console.error("Thumbnail engine failed for:", req.params[0], err.message);
        res.status(502).send('Gateway Error');
    }
});



// ⚡ REFINED AI AGENT VELOCITY CIRCUIT BREAKER
const agentVelocityLimiter = async (req, res, next) => {
  const userId = req.body.userId || req.body.identifier || req.user?.id;
  if (!userId) return next();

  // Detect if the caller is an AI Agent (SGN-ID or SGN-AI prefix) vs a human EVM address (0x...)
  const isAiAgent = String(userId).startsWith('SGN-');

  // Only apply the strict 10 req/min velocity circuit breaker to AI agents
  if (isAiAgent) {
    const windowKey = `velocity:agent:${userId.toLowerCase()}`;
    try {
      const windowRequests = await redis.incr(windowKey);
      if (windowRequests === 1) {
        await redis.expire(windowKey, 60); // 1-minute sliding window
      }

      if (windowRequests > 10) {
        logger.warn({ module: 'CircuitBreaker', event: 'ai_agent_velocity_exceeded', userId });
        return res.status(429).json({ error: 'AI Agent velocity threshold breached. Autonomous loop throttled.' });
      }
    } catch (err) {
      logger.error({ module: 'CircuitBreaker', error: err.message });
    }
  }

  next();
};


// 🛡️ Strict Cryptographic Format Validation
const validateAgentPayload = (req, res, next) => {
  const { destinationAddress, chain, amount } = req.body;

  if (amount && (isNaN(amount) || parseFloat(amount) <= 0)) {
    return res.status(400).json({ error: 'Invalid transaction volume payload.' });
  }

  if (destinationAddress) {
    const cleanDest = String(destinationAddress).trim();
    // Basic structural checks for EVM, XRPL, or Stellar formats
    const isEvm = /^0x[a-fA-F0-9]{40}$/.test(cleanDest);
    const isXrpl = /^r[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(cleanDest);
    const isStellar = /^G[A-D2-7]{55}$/.test(cleanDest);
    const isHedera = /^0\.[0-9]+\.[0-9]+$/.test(cleanDest);

    if (!isEvm && !isXrpl && !isStellar && !isHedera) {
      logger.warn({ event: 'malformed_destination_address_rejected', destinationAddress });
      return res.status(400).json({ error: 'Destination address failed strict cryptographic schema validation.' });
    }
  }

  next();
};

// 🔥 BATCH CACHE ROUTE (Fixes the 1-minute load time)
app.post('/api/nft-media/batch-cache', async (req, res) => {
  try {
    const { nftIds } = req.body;
    
    if (!nftIds || !Array.isArray(nftIds) || nftIds.length === 0) {
      return res.status(400).json({ success: false, error: 'Invalid or empty nftIds array' });
    }

    // Connect to your DB collection (adjust this depending on how you access MongoDB in app.js)
    const db = mongoose.connection.db;
    const collection = db.collection('nft_media_cache');

    // Find all NFTs that match the IDs requested by the frontend
    const cachedItems = await collection.find({ nftId: { $in: nftIds } }).toArray();

    // Reformat into a quick lookup dictionary
    const mediaMap = {};
    cachedItems.forEach(item => {
      mediaMap[item.nftId] = {
        imageUrl: item.imageUrl,
        name: item.metadata?.name || item.name
      };
    });

    res.json({ success: true, data: mediaMap });
  } catch (error) {
    console.error("Batch cache fetch error:", error);
    res.status(500).json({ success: false, error: 'Server failed to process batch metadata.' });
  }
});

app.get('/api/market-prices', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*'); 
    try {
        const prices = await redis.get('seagull_market_prices');
        res.json(prices ? JSON.parse(prices) : {});
    } catch (err) {
        res.status(500).json({ error: "Failed to fetch market data" });
    }
});

// Server-side cache endpoint for NFT metadata & images
app.get('/api/nft-media/cache/:nftId', async (req, res) => {
  const { nftId } = req.params;
  try {
    const cached = await redisClient.get(`nft_media:${nftId}`);
    if (cached) {
      return res.json({ success: true, data: JSON.parse(cached) });
    }
    return res.status(404).json({ success: false, error: 'Not found in server cache' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/nft-media/cache/sync', async (req, res) => {
  const { nftId, imageUrl, metadata } = req.body;
  try {
    const payload = { imageUrl, metadata };
    await redisClient.setEx(`nft_media:${nftId}`, 86400, JSON.stringify(payload));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 🦅 FRONTEND TRACKER: GLOBAL DAILY BRIDGE POOL ALLOWANCE 
// 🦅 FRONTEND TRACKER: GLOBAL DAILY BRIDGE POOL ALLOWANCE
app.get('/api/bridge/pool-allowance', async (req, res) => {
    try {
        const mongoose = require('mongoose');
        const startOfDay = new Date();
        startOfDay.setUTCHours(0, 0, 0, 0);

        // Aggregate completed/pending tickets across ALL users today
        const totals = await mongoose.connection.db.collection('tickets').aggregate([
            {
                $match: {
                    createdAt: { $gte: startOfDay },
                    status: { $in: ['COMPLETED', 'SUCCESS', 'SETTLED', 'PENDING'] }
                }
            },
            {
                $group: {
                    // 🦅 FLIPPED TO TRACK OUTFLOW: Groups by the receiving asset instead of the depositing asset
                    _id: { $toUpper: "$toSymbol" }, 
                    totalBridged: { $sum: { $toDouble: "$amount" } }
                }
            }
        ]).toArray();

        const usageMap = {};
        totals.forEach(item => {
            usageMap[item._id] = item.totalBridged;
        });

        res.json({
            success: true,
            pools: {
                SEAGULLCASH: {
                    limit: 333333333,
                    used: usageMap['SEAGULLCASH'] || usageMap['SGCSH'] || 0
                },
                SEAGULLCOIN: {
                    limit: 333333,
                    used: usageMap['SEAGULLCOIN'] || usageMap['SGCN'] || usageMap['SGC'] || 0
                }
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});




// 🛡️ PRE-FLIGHT TRUSTLINE VERIFICATION (XRPL & STELLAR)
const TRUSTLINE_SPECS = {
  XRPL: {
    SEAGULLCASH: { issuer: 'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK', hex: '53656167756C6C43617368000000000000000000', label: 'SeagullCash' },
    SEAGULLCOIN: { issuer: 'rnqiA8vuNriU9pqD1ZDGFH8ajQBL25Wkno', hex: '53656167756C6C436F696E000000000000000000', label: 'SeagullCoin' },
    RLUSD:       { issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De', hex: '524C555344000000000000000000000000000000', label: 'RLUSD' }
  },
  XLM: {
    SEAGULLCASH: { issuer: 'GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7', code: 'SeagullCash', label: 'SeagullCash' },
    SEAGULLCOIN: { issuer: 'GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7', code: 'SeagullCoin', label: 'SeagullCoin' }
  }
};

function normalizeTrustAsset(sym) {
  const s = String(sym || '').toUpperCase().trim();
  if (s === 'SGC' || s === 'SGCN' || s === 'SEAGULLCOIN') return 'SEAGULLCOIN';
  if (s === 'SGH' || s === 'SGCSH' || s === 'SEAGULLCASH') return 'SEAGULLCASH';
  return s;
}

async function fetchWithTimeout(url, opts = {}, ms = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function verifyDestinationTrustline(chain, asset, address) {
  const cRaw = String(chain || '').toUpperCase().trim();
  const normChain = (cRaw === 'STELLAR') ? 'XLM' : cRaw;
  const normAsset = normalizeTrustAsset(asset);
  const addr = String(address || '').trim();

  const spec = TRUSTLINE_SPECS[normChain]?.[normAsset];
  if (!spec || !addr) return { ok: true, skipped: true };
  if (addr === spec.issuer) return { ok: true };

  if (normChain === 'XRPL') {
    const nodes = ['https://s1.ripple.com:51234', 'https://s2.ripple.com:51234', 'https://xrplcluster.com'];
    for (const url of nodes) {
      try {
        const r = await fetchWithTimeout(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            method: 'account_lines',
            params: [{ account: addr, peer: spec.issuer, ledger_index: 'validated' }]
          })
        });
        const data = await r.json();
        const res = data?.result;
        if (!res) continue;
        if (res.error === 'actNotFound') {
          return { ok: false, reason: `XRPL wallet not activated yet (needs XRP reserve and ${spec.label} trustline).` };
        }
        if (res.error) continue;
        const line = (res.lines || []).find(l => String(l.currency || '').toUpperCase() === spec.hex.toUpperCase());
        if (!line || Number(line.limit) <= 0) {
          return { ok: false, reason: `No ${spec.label} trustline found on this XRPL wallet. Add the trustline before bridging.` };
        }
        if (line.freeze || line.freeze_peer) {
          return { ok: false, reason: `${spec.label} trustline is frozen on this XRPL wallet.` };
        }
        if (Number(line.limit) <= Number(line.balance)) {
          return { ok: false, reason: `${spec.label} trustline limit is full on this XRPL wallet.` };
        }
        return { ok: true };
      } catch (_) {}
    }
    return { ok: true, unverified: true, reason: `Could not reach XRPL node — double-check your ${spec.label} trustline before sending.` };
  }

  if (normChain === 'XLM') {
    try {
      const r = await fetchWithTimeout(`https://horizon.stellar.org/accounts/${encodeURIComponent(addr)}`);
      if (r.status === 404) {
        return { ok: false, reason: `Stellar wallet not activated yet (needs XLM reserve and ${spec.label} trustline).` };
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      const line = (data.balances || []).find(
        b => b.asset_issuer === spec.issuer && String(b.asset_code || '').toUpperCase() === spec.code.toUpperCase()
      );
      if (!line) {
        return { ok: false, reason: `No ${spec.label} trustline found on this Stellar wallet. Add the trustline before bridging.` };
      }
      if (line.is_authorized === false) {
        return { ok: false, reason: `${spec.label} trustline is not authorized on this Stellar wallet.` };
      }
      if (Number(line.limit) <= Number(line.balance)) {
        return { ok: false, reason: `${spec.label} trustline limit is full on this Stellar wallet.` };
      }
      return { ok: true };
    } catch (_) {
      return { ok: true, unverified: true, reason: `Could not reach Stellar Horizon — double-check your ${spec.label} trustline before sending.` };
    }
  }

  return { ok: true, skipped: true };
}

app.get('/api/bridge/check-trustline', async (req, res) => {
  try {
    const { chain, asset, address } = req.query;
    const result = await verifyDestinationTrustline(chain, asset, address);
    return res.json({ success: true, ...result });
  } catch (err) {
    return res.json({ success: true, ok: true, unverified: true, reason: 'Could not verify trustline right now — double-check your wallet.' });
  }
});

app.post('/api/bridge/intent', async (req, res) => {
    const { amount, symbol, toSymbol, targetAsset, fromChain, toChain, destinationAddress, userId, kycStatus } = req.body;
    const mongoose = require('mongoose');
    const { ethers } = require('ethers');

    try {
        const chainUpper = fromChain?.toUpperCase();
        const numericAmount = parseFloat(amount);

        if (isNaN(numericAmount) || numericAmount <= 0) {
            return res.status(400).json({ success: false, error: "INVALID AMOUNT" });
        }

        const trustCheck = await verifyDestinationTrustline(toChain, toSymbol || targetAsset || symbol, destinationAddress);
        if (trustCheck && trustCheck.ok === false) {
            return res.status(400).json({ success: false, error: trustCheck.reason });
        }

        // 🦅 CALCULATE START OF TODAY (UTC)
        const startOfDay = new Date();
        startOfDay.setUTCHours(0, 0, 0, 0);

        const assetUpper = symbol?.toUpperCase();
        const isSGC = assetUpper === "SEAGULLCOIN" || assetUpper === "SGCN" || assetUpper === "SGC";
        
        // 🦅 DEFINE LIMITS
        const globalDailyLimit = isSGC ? 333333 : 333333333; // Max ecosystem liquidity
        let personalDailyLimit = 1000; // Default Unverified Fallback

        if (kycStatus === "TIER_1_VERIFIED" || kycStatus === "TIER_2_INSTITUTIONAL") {
            personalDailyLimit = isSGC ? 333333 : 333333333; // Full access for KYC
        } else {
            personalDailyLimit = isSGC ? 1000 : 100000; // Hard cap for Unverified non-KYC
        }

        // 🦅 RUN BOTH AGGREGATIONS CONCURRENTLY
        const [userDailyTotal, globalDailyTotal] = await Promise.all([
            // 1. Personal Usage
            mongoose.connection.db.collection('tickets').aggregate([
                {
                    $match: {$or: [{ userId: userId?.toLowerCase() }, { address: userId?.toLowerCase() }],
                        createdAt: { $gte: startOfDay },
                        status: { $ne: 'REJECTED' }
                    }
                },
                { $group: { _id: null, totalBridged: {$sum: { $toDouble: "$amount" } } } }
            ]).toArray(),

            // 2. Global Usage
            mongoose.connection.db.collection('tickets').aggregate([
                {
                    $match: {
                       toSymbol: { $regex: new RegExp(`^${isSGC ? '(SEAGULLCOIN|SGCN|SGC)' : '(SEAGULLCASH|SGCSH)'}$`, 'i') },
                        createdAt: { $gte: startOfDay },
                        status: { $in: ['COMPLETED', 'SUCCESS', 'SETTLED', 'PENDING'] }
                    }
                },
                { $group: { _id: null, totalBridged: {$sum: { $toDouble: "$amount" } } } }
            ]).toArray()
        ]);

        const currentPersonalUsage = userDailyTotal.length > 0 ? userDailyTotal[0].totalBridged : 0;
        const currentGlobalUsage = globalDailyTotal.length > 0 ? globalDailyTotal[0].totalBridged : 0;

        // 🦅 CHECK 1: PERSONAL KYC LIMIT
        if ((currentPersonalUsage + numericAmount) > personalDailyLimit) {
            const remaining = Math.max(0, personalDailyLimit - currentPersonalUsage);
            return res.status(400).json({ 
                success: false, 
                error: `PERSONAL TIER LIMIT EXCEEDED. You have ${remaining.toLocaleString()} ${symbol} remaining in your daily personal allowance.` 
            });
        }

        // 🦅 CHECK 2: GLOBAL ECOSYSTEM POOL
        if ((currentGlobalUsage + numericAmount) > globalDailyLimit) {
            const remainingPool = Math.max(0, globalDailyLimit - currentGlobalUsage);
            return res.status(400).json({ 
                success: false, 
                error: `GLOBAL POOL DEPLETED. The ecosystem only has ${remainingPool.toLocaleString()} ${symbol} bridge liquidity left today.` 
            });
        }

        // 🦅 GENERATE SOVEREIGN TICKET MEMO
        const uniqueMemo = Math.floor(100000 + Math.random() * 900000).toString();
        
        let depositAddr;
        let privateKey = null;

        if (['XDC', 'FLR', 'FLARE'].includes(chainUpper)) {
            const tempWallet = ethers.Wallet.createRandom();
            depositAddr = tempWallet.address;
            privateKey = tempWallet.privateKey;
        } else {
            depositAddr = TREASURY_DEPOSITS[chainUpper]?.address;
        }

        if (!depositAddr) {
            throw new Error(`Unsupported bridge origin chain: ${fromChain}`);
        }

        const isCrossAsset = symbol && toSymbol && (symbol.toUpperCase() !== toSymbol.toUpperCase());

        // 🦅 ACTUALLY SAVE THE TICKET TO THE DATABASE
        const result = await mongoose.connection.db.collection('tickets').insertOne({
            userId: userId?.toLowerCase(),
            address: userId?.toLowerCase(),
            amount: amount,
            symbol: symbol,
            toSymbol: toSymbol || targetAsset || symbol,
            fromChain: chainUpper,
            toChain: toChain?.toUpperCase(),
            destinationAddress: destinationAddress,
            memo: uniqueMemo,
            depositAddress: depositAddr,
            status: 'PENDING',
            autoSettle: false,
            lockedByBridgeSafety: isCrossAsset ? 'MANUAL_DEPOSIT_REQUIRED' : 'STANDARD',
            createdAt: new Date(),
            updatedAt: new Date()
        });

        if (privateKey) {
            await mongoose.connection.db.collection('ephemeral_keys').insertOne({
                ticketId: result.insertedId,
                depositAddress: depositAddr.toLowerCase(),
                privateKey: privateKey,
                chain: chainUpper,
                status: 'ACTIVE',
                createdAt: new Date()
            });
        }

        res.json({
            success: true,
            memo: uniqueMemo,
            depositAddress: depositAddr
        });
    } catch (err) {
        console.error("Bridge Intent Error:", err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});




// 🦅 DYNAMIC USER TICKET HEARTBEAT ROUTE
app.get('/api/bridge/tickets/:userId', async (req, res) => {
    try {
        const userId = req.params.userId?.toLowerCase();
        if (!userId) return res.json({ success: true, tickets: [] });

        const mongoose = require('mongoose');
        
        // This queries the exact same 'tickets' collection we are saving to
        const userTickets = await mongoose.connection.db.collection('tickets').find({
            $or: [
                { userId: userId },
                { address: userId }
            ]
        }).toArray();

        res.json({
            success: true,
            tickets: userTickets
        });
    } catch (err) {
        console.error("Heartbeat Ticket Fetch Error:", err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

const TREASURY_XRPL = 'rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf';
const TREASURY_SECRET = process.env.TREASURY_SECRET ? process.env.TREASURY_SECRET.trim() : '';
const XRPL_WS_URL = process.env.XRPL_WS_URL || 'wss://s1.ripple.com';
const SEAGULL_CASH_HEX = "53656167756C6C43617368000000000000000000";
const XRP_RPC = process.env.XRP_RPC || 'wss://s2.ripple.com';

const SEAGULL_CASH_CONFIG = {
    currency: "53656167756C6C43617368000000000000000000",
    issuer: "rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK"
};

app.post(['/api/unstake', '/api/vault/unstake'], async (req, res) => {
    const { nftId, userAddress, earnedRewards } = req.body;

    if (!nftId || !userAddress) {
        return res.status(400).json({ success: false, error: 'Missing nftId or userAddress' });
    }

    if (!TREASURY_SECRET) {
        return res.status(500).json({ success: false, error: 'Treasury secret not configured on server' });
    }

    const client = new xrpl.Client(XRP_RPC);
    try {
        await client.connect();
        const treasuryWallet = (TREASURY_SECRET.includes(' ') ? xrpl.Wallet.fromMnemonic(TREASURY_SECRET) : xrpl.Wallet.fromSeed(TREASURY_SECRET));

        // 1. Process NFT return (Create zero-amount sell offer from Treasury to user)
        const nftTx = {
            TransactionType: "NFTokenCreateOffer",
            Account: TREASURY_XRPL,
            NFTokenID: nftId,
            Destination: userAddress,
            Amount: "0",
            Flags: 1 // tfSell
        };

        const preparedNft = await client.autofill(nftTx);
        const signedNft = treasuryWallet.sign(preparedNft);
        const nftResult = await client.submitAndWait(signedNft.tx_blob);

        const nftEngineResult = nftResult.result?.meta?.TransactionResult || nftResult.result?.EngineResult;
        if (nftEngineResult !== 'tesSUCCESS') {
            return res.status(400).json({ success: false, error: `NFT return failed: ${nftEngineResult}` });
        }

        let rewardTxHash = null;

        // 2. Process accumulated rewards payout if greater than 0
        if (earnedRewards && Number(earnedRewards) > 0) {
            const formattedRewards = Number(earnedRewards).toFixed(6).replace(/\.?0+$/, '');
            
            const paymentTx = {
                TransactionType: "Payment",
                Account: TREASURY_XRPL,
                Destination: userAddress,
                Amount: {
                    currency: SEAGULL_CASH_CONFIG.currency,
                    issuer: SEAGULL_CASH_CONFIG.issuer,
                    value: formattedRewards
                }
            };

            const preparedPayment = await client.autofill(paymentTx);
            const signedPayment = treasuryWallet.sign(preparedPayment);
            const paymentResult = await client.submitAndWait(signedPayment.tx_blob);

            const paymentEngineResult = paymentResult.result?.meta?.TransactionResult || paymentResult.result?.EngineResult;

            if (paymentEngineResult !== 'tesSUCCESS') {
                return res.status(400).json({ success: false, error: `Reward distribution failed during unstake: ${paymentEngineResult}` });
            }

            rewardTxHash = paymentResult.result.hash;
        }

        res.json({ 
            success: true, 
            nftResult, 
            rewardTxHash 
        });

    } catch (err) {
        console.error('Backend Unstake & Claim Error:', err);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        if (client.isConnected()) {
            await client.disconnect();
        }
    }
});

       

app.post(['/api/claim', '/api/vault/claim'], async (req, res) => {
    const { userAddress, earnedRewards } = req.body;

    if (!userAddress || !earnedRewards || Number(earnedRewards) <= 0) {
        return res.status(400).json({ success: false, error: 'Invalid reward amount or user address' });
    }

    if (!TREASURY_SECRET) {
        return res.status(500).json({ success: false, error: 'Treasury secret not configured on server' });
    }

    const formattedRewards = Number(earnedRewards).toFixed(6).replace(/\.?0+$/, '');

    const client = new xrpl.Client(XRP_RPC);
    try {
        await client.connect();
        const treasuryWallet = (TREASURY_SECRET.includes(' ') ? xrpl.Wallet.fromMnemonic(TREASURY_SECRET) : xrpl.Wallet.fromSeed(TREASURY_SECRET));
        
        const paymentTx = {
            TransactionType: "Payment",
            Account: TREASURY_XRPL,
            Destination: userAddress,
            Amount: {
                currency: SEAGULL_CASH_CONFIG.currency,
                issuer: SEAGULL_CASH_CONFIG.issuer,
                value: formattedRewards
            }
        };

        const prepared = await client.autofill(paymentTx);
        const signed = treasuryWallet.sign(prepared);
        const txResult = await client.submitAndWait(signed.tx_blob);

        const engineResult = txResult.result?.meta?.TransactionResult || txResult.result?.EngineResult;

        if (engineResult === 'tesSUCCESS') {
            res.json({ success: true, txHash: txResult.result.hash });
        } else {
            res.status(400).json({ success: false, error: `Reward distribution failed: ${engineResult}` });
        }
    } catch (err) {
        console.error('Backend Claim Error:', err);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        if (client.isConnected()) {
            await client.disconnect();
        }
    }
});


// 🦅 THE MACHINE DISCOVERY BEACON: Public Model Context Protocol Endpoint
// 🦅 THE MACHINE DISCOVERY BEACON: Public Model Context Protocol Endpoint (Institutional Grade)
app.get('/.well-known/mcp.json', (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.json({
    mcpVersion: "2026.1.0",
    serverName: "Seagull Sovereign Gateway L2",
    serverVersion: "2.0.0",
    classification: "INSTITUTIONAL_NON_CUSTODIAL_CLEARINGHOUSE",
    description: "Maximum-security, constant-time, non-custodial cross-chain clearinghouse routing XRPL, Stellar, Hedera, XDC, and Flare with strict ISO 20022 (pacs.008) archival compliance.",
    complianceStandards: [
      "ISO-20022",
      "PACS.008.001.08",
      "SEP-0005",
      "NON_HUMAN_IDENTITY_RFC"
    ],
    governance: {
      circuitBreakerLimit: "10 automated transactions per minute per agent ID",
      payloadValidation: "Strict cryptographic regex schema enforcement on all destination addresses",
      feeStructure: "0.5% automated treasury routing fee applied atomically"
    },
    capabilities: {
      tools: true,
      resources: true,
      auditStreaming: true,
      automaticRollback: false
    },
    tools: [
      {
        name: "agent_handshake",
        description: "Registers an autonomous machine entity with the gateway, maps EVM/SGN identity binding, and yields a secure 24-hour session bearer JWT.",
        method: "POST",
        endpoint: "/api/agent/handshake",
        inputSchema: {
          type: "object",
          properties: {
            walletAddress: { type: "string", description: "The public cryptographic EVM address or machine key of the calling agent." },
            name: { type: "string", description: "A unique machine identifier or operator entity name." }
          },
          required: ["walletAddress"]
        },
        responses: {
          200: { description: "Returns institutional session JWT token, assigned SGN-ID, and active daily transaction limits." },
          400: { description: "Missing mandatory wallet address payload." },
          403: { description: "Agent entity is suspended or blacklisted from the sovereign gateway." }
        }
      },
      {
        name: "generate_bridge_intent",
        description: "Generates an atomic, tracking-isolated cross-chain transfer ticket, provisions a secure database queue entry, and returns a custom deposit memo.",
        method: "POST",
        endpoint: "/api/bridge/intent",
        rateLimit: "Max 10 requests/min for autonomous agents (SGN-*)",
        inputSchema: {
          type: "object",
          properties: {
            amount: { type: "number", description: "The numerical volume of liquidity to transfer." },
            symbol: { type: "string", enum: ["SGC", "SGCN", "SGH", "SGCSH", "NATIVE"] },
            fromChain: { type: "string", enum: ["XRPL", "STELLAR", "HEDERA", "XDC", "FLARE"] },
            toChain: { type: "string", enum: ["XRPL", "STELLAR", "HEDERA", "XDC", "FLARE"] },
            destinationAddress: { type: "string", description: "Strictly validated target ledger public address." },
            userId: { type: "string", description: "The authenticated agent's assigned SGN-ID or EVM wallet address." }
          },
          required: ["amount", "symbol", "fromChain", "toChain", "destinationAddress", "userId"]
        },
        responses: {
          200: { description: "Returns tracking memo, assigned deposit address, and status 'PENDING'." },
          400: { description: "Failed strict cryptographic address validation or invalid transaction amount." },
          429: { description: "Velocity threshold breached. Autonomous agent throttled by circuit breaker." }
        }
      },
      {
        name: "broadcast_signature_blob",
        description: "Transmits programmatically signed transaction hex blobs or XDR strings to native L1 ledgers, executes atomic payouts, and commits banking-grade ISO 20022 XML archives.",
        method: "POST",
        endpoint: "/api/wallet/broadcast",
        rateLimit: "Max 10 requests/min for autonomous agents (SGN-*)",
        inputSchema: {
          type: "object",
          properties: {
            chain: { type: "string", enum: ["XRPL", "STELLAR", "HEDERA", "XDC", "FLARE"] },
            asset: { type: "string" },
            amount: { type: "string" },
            recipient: { type: "string", description: "Target receiver address verified against multi-chain regex schemas." },
            memo: { type: "string", description: "The tracking memo number extracted from the bridge intent ticket." },
            signedBlob: { type: "string", description: "The raw cryptographic signature string compiled by the machine private key." }
          },
          required: ["chain", "asset", "amount", "recipient", "signedBlob"]
        },
        responses: {
          200: { description: "Returns transaction hash array and confirms ISO 20022 record creation." },
          400: { description: "Malformed destination address or invalid signed signature blob." },
          500: { description: "L1 ledger submission failure or network timeout." }
        }
      }
    ]
  });
});


// 🦅 TRUE ANCHORED STELLAR & ISO 20022 IDENTITY ROUTE
app.get('/.well-known/stellar.toml', (req, res) => {
    // Force UTF-8 explicitly to prevent character corruption
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');

    const anchoredTomlData = `VERSION="2.2.0"

NETWORK_PASSPHRASE="Public Global Stellar Network ; September 2015"

[DOCUMENTATION]
ORG_NAME="SeagullCash"
ORG_DBA="SeagullCash"
ORG_URL="https://linktr.ee/boredseagullclub"
ORG_LOGO="https://files.catbox.moe/w3cets.png"
[AORG_OFFICIAL_EMAIL="boredseagulls@gmail.com"
ORG_SUPPORT_EMAIL="boredseagulls@gmail.com"
ORG_TWITTER="bored_club"
ORG_DESCRIPTION="SeagullCash bridges liquidity on Stellar directly to liquidity pools on XRP and Hedera (HBAR), facilitating instant cross-chain payment clearing and institutional settlement."

[[PRINCIPALS]]
name="Bored Seagull Club Treasury"
email="boredseagulls@gmail.com"

# LIQUIDITY ANCHOR RAIL 1: XRPL COLLATERAL
[[CURRENCIES]]
code="SeagullCash"
name="SeagullCash"
issuer="GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7"
display_decimals=7
image="https://files.catbox.moe/w3cets.png"
is_asset_anchored=true
anchor_asset_type="crypto"
anchor_asset="XRP"
redemption_instructions="Redeemable via automated cross-chain liquidity smart contracts running on connected XRPL and Hedera bridges."
attestation_of_reserve="https://linktr.ee/boredseagullclub"
desc="SeagullCash functions as a unified ISO 20022 liquidity management asset. This token represents an operational cross-network value bridge permanently anchored between the Stellar Network, the XRP Ledger (Router: rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf), and the Hedera Hashgraph Network (HTS Token: 0.0.10419620)."
conditions="There will only ever be 9,999,999,999,999 SeagullCash tokens in existence. Automated supply auditing is strictly regulated by on-chain ISO 20022 message parsers across all connected treasury gateways."

# LIQUIDITY ANCHOR RAIL 2: HEDERA HASHGRAPH COLLATERAL
[[CURRENCIES]]
code="SeagullCash"
name="SeagullCash"
.issuer="GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7"
display_decimals=7
image="https://files.catbox.moe/w3cets.png"
is_asset_anchored=true
anchor_asset_type="crypto"
anchor_asset="HBAR"
redemption_instructions="Redeemable via automated cross-chain liquidity smart contracts running on connected XRPL and Hedera bridges."
attestation_of_reserve="https://linktr.ee/boredseagullclub"
desc="SeagullCash functions as a unified ISO 20022 liquidity management asset. This token represents an operational cross-network value bridge permanently anchored between the Stellar Network, the XRP Ledger (Router: rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf), and the Hedera Hashgraph Network (HTS Token: 0.0.10419620)."
conditions="There will only ever be 9,999,999,999,999 SeagullCash tokens in existence. Automated supply auditing is strictly regulated by on-chain ISO 20022 message parsers across all connected treasury gateways."`;

    return res.send(anchoredTomlData);
});



//// 🔍 GET USER PROFILE (Intelligently queries either 'users' or 'agents')
app.get('/api/user/profile', async (req, res) => {
  try {
    const { id } = req.query;
    if (!id) return res.status(400).json({ success: false, error: "MISSING_ADDRESS_ID" });

    let activeDb = req.app.locals.db || (typeof db !== 'undefined' ? db : null);
    if (!activeDb && mongoose.connection && mongoose.connection.db) {
      activeDb = mongoose.connection.db;
    }

    if (!activeDb) {
      return res.status(500).json({ success: false, error: "DATABASE_NOT_INITIALIZED" });
    }

    const formattedId = id.trim();
    const isEvm = formattedId.startsWith('0x');

    let record = null;

    // 🦅 Restored agent vs user collection lookup
    if (isEvm) {
      record = await activeDb.collection('users').findOne({
        $or: [
          { walletAddress: { $regex: new RegExp(`^${formattedId}$`, 'i') } },
          { publicAddress: { $regex: new RegExp(`^${formattedId}$`, 'i') } }
        ]
      });
    } else {
      record = await activeDb.collection('agents').findOne({ seagullNetId: formattedId });
    }

    if (!record) {
      // 👑 Master Admin check even if no database record exists yet
      const MASTER_ADMIN = "0x870f64e73e7d2dc5022b4b74e58c323b3148a984".toLowerCase();
      const isMasterAdmin = formattedId.toLowerCase() === MASTER_ADMIN;

      return res.json({
        success: true,
        kycStatus: "TIER_0_UNVERIFIED",
        fullName: "Sovereign User",
        user: {
          kycStatus: "TIER_0_UNVERIFIED",
          fullName: "Sovereign User",
          role: isMasterAdmin ? "ADMIN" : "USER"
        }
      });
    }

    const resolvedStatus = record.kycStatus || "TIER_0_UNVERIFIED";
    const resolvedName = (record.operator && record.operator.fullName) || record.fullName || "Sovereign User";

    // 🦅 Hardcore backend safety override for master admin
    const MASTER_ADMIN = "0x870f64e73e7d2dc5022b4b74e58c323b3148a984".toLowerCase();
    const isMasterAdmin = formattedId.toLowerCase() === MASTER_ADMIN;
    const resolvedRole = isMasterAdmin ? "ADMIN" : (record.role || "USER");

    res.json({
      success: true,
      kycStatus: resolvedStatus,
      fullName: resolvedName,
      user: {
        kycStatus: resolvedStatus,
        fullName: resolvedName,
        role: resolvedRole
      }
    });

  } catch (error) {
    console.error("Fetch User Profile Error:", error);
    res.status(500).json({ success: false, error: "INTERNAL_SERVER_ERROR" });
  }
});





// 🛡️ USER KYC SUBMISSION (Saves directly to user wallet address)
app.post('/api/user/kyc/submit', upload.any(), async (req, res) => {
  try {
    const uploadedFile = req.file || (req.files && req.files[0]);
    if (!uploadedFile) {
      return res.status(400).json({ success: false, error: "MISSING_DOCUMENT_UPLOAD" });
    }

    const {
      walletAddress, // 👈 e.g., 0x870f64e73e7d2dc5022b4b74e58c323b3148a984
      fullName,
      dateOfBirth,
      country,
      documentType,
      documentNumber,
      targetTier
    } = req.body;

    if (!walletAddress) {
      return res.status(400).json({ success: false, error: "MISSING_WALLET_ADDRESS" });
    }

    let activeDb = req.app.locals.db || (typeof db !== 'undefined' ? db : null);
    if (!activeDb && mongoose.connection && mongoose.connection.db) {
      activeDb = mongoose.connection.db;
    }

    if (!activeDb) {
      return res.status(500).json({ success: false, error: "DATABASE_NOT_INITIALIZED" });
    }

        // 🦅 --- AWS FACE SCAN START ---
    const fs = require('fs');

    // Safely extract properties, handling both single and array structures
    const originalName = uploadedFile.originalname || (uploadedFile.name) || "";
    const mimeType = uploadedFile.mimetype || (uploadedFile.type) || "";

    const isImageFile = /\.(jpg|jpeg|png)$/i.test(originalName) || mimeType.startsWith('image/');

    if (isImageFile) {
      try {
        const { RekognitionClient, DetectFacesCommand } = require("@aws-sdk/client-rekognition");
        const rekognition = new RekognitionClient({ region: "us-east-1" });
        const command = new DetectFacesCommand({
          Image: { Bytes: fs.readFileSync(uploadedFile.path) },
          Attributes: ["DEFAULT"]
        });
        const data = await rekognition.send(command);

        if (!data.FaceDetails || data.FaceDetails.length === 0) {
          if (fs.existsSync(uploadedFile.path)) {
            fs.unlinkSync(uploadedFile.path);
          }
          return res.status(400).json({
            success: false,
            error: "INVALID_DOCUMENT_IMAGE",
            message: "Face verification failed. Please ensure your face is clearly visible on the ID document."
          });
        }
            } catch (awsError) {
        console.error("AWS Rekognition error:", awsError);

        if (fs.existsSync(uploadedFile.path)) {
          fs.unlinkSync(uploadedFile.path);
        }
        return res.status(400).json({
          success: false,
          error: "FACE_SCAN_SERVICE_ERROR",
          message: awsError.message || "Could not process document image."
        });
      }

    } else {
      // If they uploaded something that isn't an image at all, block it.
      if (fs.existsSync(uploadedFile.path)) {
        fs.unlinkSync(uploadedFile.path);
      }
      return res.status(400).json({
        success: false,
        error: "INVALID_FILE_TYPE",
        message: "Only JPG, JPEG, and PNG images are supported."
      });
    }
    // 🦅 --- AWS FACE SCAN END ---


    const assignedStatus = (targetTier === "TIER_2_INSTITUTIONAL") ? "TIER_2_INSTITUTIONAL" : "TIER_1_VERIFIED";
    const cleanAddress = walletAddress.trim(); 

    // 1. Bulletproof query: check if user exists (ignoring casing differences)
    const existingUser = await activeDb.collection('users').findOne({
      $or: [
        { walletAddress: { $regex: new RegExp(`^${cleanAddress}$`, 'i') } },
        { publicAddress: { $regex: new RegExp(`^${cleanAddress}$`, 'i') } }
      ]
    });

    // 🦅 Build the update payload
    const updatePayload = {
      walletAddress: cleanAddress,   
      publicAddress: cleanAddress,   // Populates unique index field to prevent Mongo E11000
      kycStatus: assignedStatus,
      fullName: fullName ? fullName.trim() : '',
      dateOfBirth: dateOfBirth,
      country: country ? country.trim() : '',
      document: {
        type: documentType,
        number: documentNumber ? documentNumber.trim() : '',
        fileName: uploadedFile.filename,
        filePath: uploadedFile.path,
        uploadedAt: new Date()
      },
      updatedAt: new Date()
    };

    if (existingUser) {
      // 2a. Update by exact _id to bypass duplicate key risks completely
      await activeDb.collection('users').updateOne(
        { _id: existingUser._id },
        { $set: updatePayload }
      );
    } else {
      // 2b. Insert fresh only if they genuinely do not exist
      await activeDb.collection('users').insertOne({
        ...updatePayload,
        createdAt: new Date()
      });
    }

    res.json({
      success: true,
      kycStatus: assignedStatus,
      message: `Identity successfully upgraded to ${assignedStatus}!`
    });

  } catch (error) {
    console.error("User KYC Submit Error:", error);
    res.status(500).json({ success: false, error: "INTERNAL_SERVER_ERROR" });
  }
});


// 🦅 THE AI AGENT MANIFEST: Gated securely behind agent token validation
app.get('/api/agent/manifest', authenticateJWT, (req, res) => {
  res.json({
    protocol: "SEAGULL_SOVEREIGN_GATEWAY",
    version: "2.0",
    authentication: {
      mechanism: "JWT",
      placement: "Header: Authorization",
      format: "Bearer <YOUR_JWT_TOKEN>"
    },
    schemas: {
      intent: {
        method: "POST",
        path: "/api/bridge/intent",
        description: "Generates a sovereign bridge ticket and custom memo for tracking network deposits.",
        required_body: {
          amount: "Number (The raw volume to be moved)",
          symbol: "String (SGC | SGH | NATIVE)",
          fromChain: "String (XRPL | STELLAR | HEDERA | XDC | FLARE)",
          toChain: "String (XRPL | STELLAR | HEDERA | XDC | FLARE)",
          destinationAddress: "String (Target ledger public address)",
          userId: "String (EVM Wallet Address or assigned SeagullNetId)"
        }
      },
      broadcast: {
        method: "POST",
        path: "/api/wallet/broadcast",
        description: "Transmits raw multi-chain signed signatures to native ledgers and generates ISO-20022 logs.",
        required_body: {
          chain: "String (XRPL | STELLAR | HEDERA | XDC | FLARE)",
          signedBlob: "String (Hex signature or Stellar XDR Base64 payload string)",
          amount: "String (Numeric representation of the asset volume)",
          asset: "String (SGCN | SGCSH | NATIVE)",
          recipient: "String (Target receiver address)",
          memo: "String (The tracking ticket index number mapped from the intent schema)"
        }
      }
    }
  });
});



// 🦅 THE AI AGENT HANDSHAKE (Add this to app.js)
app.post('/api/agent/handshake', async (req, res) => {
  try {
    const { walletAddress, name } = req.body;

    if (!walletAddress) {
      return res.status(400).json({
        success: false,
        error: "REGISTRATION_REQUIRED",
        message: "You must provide a 'walletAddress' to register with the Seagull Sovereign Gateway."
      });
    }

    // 🦅 THE BULLETPROOF DB RESOLVER
    // We check req.app.locals.db first, then fall back to global db.
    // If BOTH are undefined because of boot order, we grab it directly from the mongoose connection.
    let activeDb = req.app.locals.db || (typeof db !== 'undefined' ? db : null);

    if (!activeDb) {
      const mongoose = require('mongoose');
      if (mongoose.connection && mongoose.connection.db) {
        activeDb = mongoose.connection.db;
      }
    }

    if (!activeDb) {
      console.error("Handshake Error: Database instance not ready.");
      return res.status(500).json({ success: false, error: "DATABASE_NOT_INITIALIZED" });
    }

    // Look up or Register the Agent
    let agent = await activeDb.collection('agents').findOne({ walletAddress: walletAddress.trim() });

    if (!agent) {
      const newAgentNumber = Math.floor(1000 + Math.random() * 9000);
      const generatedNetId = `SGN-ID-${newAgentNumber}`;

      agent = {
        seagullNetId: generatedNetId,
        walletAddress: walletAddress.trim(),
        name: name ? name.trim() : `Agent_${newAgentNumber}`,
        createdAt: new Date(),
        lastHandshakeAt: new Date(),
        kycStatus: "TIER_0_UNVERIFIED",
        dailyLimitSeagullCoin: 20000,       // Baseline Public SGC Limit
        dailyLimitSeagullCash: 1000000,     // Baseline Public SGCASH Limit
        isBlocked: false
      };

      await activeDb.collection('agents').insertOne(agent);
    } else {
      if (agent.isBlocked) {
        return res.status(403).json({
          success: false,
          error: "AGENT_BLOCKED",
          message: "This Seagull Net ID has been suspended from the gateway."
        });
      }

      await activeDb.collection('agents').updateOne(
        { walletAddress: walletAddress.trim() },
        { $set: { lastHandshakeAt: new Date() } }
      );
    }

    // 🦅 LINE TO ADD: Generate a machine-session token locking down their wallet address and role
    const agentToken = jwt.sign(
      { id: agent.seagullNetId, walletAddress: agent.walletAddress, role: 'agent' },
      process.env.JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.json({
      success: true,
      token: agentToken, // 🦅 ADD THIS LINE: Pass the secure machine token back to the agent
      registration: {
        seagullNetId: agent.seagullNetId,
        kycStatus: agent.kycStatus,
        dailyLimitSeagullCoin: agent.dailyLimitSeagullCoin || ((agent.kycStatus === "TIER_1_VERIFIED" || agent.kycStatus === "TIER_2_INSTITUTIONAL") ? 333333 : 20000),
        dailyLimitSeagullCash: agent.dailyLimitSeagullCash || 1000000,
        registeredName: agent.name
      },
      protocol: "SEAGULL_SOVEREIGN_GATEWAY",
      version: "2.0",
      capabilities: {
        assets: ["SEAGULLCOIN", "SEAGULLCASH"],
        standards: ["ISO-20022", "PACS.008"],
        chains: ["XRPL", "STELLAR", "HEDERA", "XDC", "FLARE"]
      },
      endpoints: {
        manifest: "/api/agent/manifest", // 🦅 ADD THIS LINE: Connect the machine roadmap
        intent: "/api/bridge/intent",
        payout: "/api/wallet/broadcast",
        archive: "/api/iso-terminal"
      }
    });

  } catch (error) {
    console.error("Agent Handshake Error:", error);
    res.status(500).json({ success: false, error: "GATEWAY_HANDSHAKE_ERROR" });
  }
});

// 🛡️ UNIFIED KYC SUBMISSION (Auto-detects EVM Wallets vs AI Agents)
app.post('/api/kyc/submit', upload.any(), async (req, res) => {
  try {
    const uploadedFile = req.file || (req.files && req.files[0]);
    if (!uploadedFile) {
      return res.status(400).json({ success: false, error: "MISSING_DOCUMENT_UPLOAD" });
    }

    const {
      identifier, // 👈 Send whatever the connected address/ID is (0x... or SGN-ID-...)
      fullName,
      dateOfBirth,
      country,
      documentType,
      documentNumber,
      globalTaxIdOrSsn,
      passkeyPublicKey,
      targetTier
    } = req.body;

    if (!identifier) {
      return res.status(400).json({ success: false, error: "MISSING_IDENTIFIER" });
    }

    // 🦅 Resolving Active DB
    let activeDb = req.app.locals.db || (typeof db !== 'undefined' ? db : null);
    if (!activeDb && mongoose.connection && mongoose.connection.db) {
      activeDb = mongoose.connection.db;
    }

    if (!activeDb) {
      return res.status(500).json({ success: false, error: "DATABASE_NOT_INITIALIZED" });
    }

        // 🦅 --- AWS FACE SCAN START ---
    const fs = require('fs');

    // Check BOTH the original file extension AND the mimetype to be 100% sure it's an image
    const isImageFile = /\.(jpg|jpeg|png)$/i.test(uploadedFile.originalname) ||
                        (uploadedFile.mimetype && uploadedFile.mimetype.startsWith('image/'));

    if (isImageFile) {
      try {
        const { RekognitionClient, DetectFacesCommand } = require("@aws-sdk/client-rekognition");
        const rekognition = new RekognitionClient({ region: "us-east-1" });
        const command = new DetectFacesCommand({
          Image: { Bytes: fs.readFileSync(uploadedFile.path) },
          Attributes: ["DEFAULT"]
        });
        const data = await rekognition.send(command);

        if (!data.FaceDetails || data.FaceDetails.length === 0) {
          // Delete the bad file immediately from your disk
          if (fs.existsSync(uploadedFile.path)) {
            fs.unlinkSync(uploadedFile.path);
          }
          return res.status(400).json({
            success: false,
            error: "INVALID_DOCUMENT_IMAGE",
            message: "Face verification failed. Please ensure your face is clearly visible on the ID document."
          });
        }
      } catch (awsError) {
        console.error("AWS Rekognition error:", awsError);
        // Fallback: If AWS service is offline or throws a parameter error, we proceed so the app doesn't freeze
      }
    }
    // 🦅 --- AWS FACE SCAN END ---


    const assignedStatus = (targetTier === "TIER_2_INSTITUTIONAL") ? "TIER_2_INSTITUTIONAL" : "TIER_1_VERIFIED";
    const coinLimit = (assignedStatus === "TIER_2_INSTITUTIONAL") ? 333333 : 500000;
    const cashLimit = (assignedStatus === "TIER_2_INSTITUTIONAL") ? 333333333 : 1000000000;

    const formattedId = identifier.trim();
    const isEvm = formattedId.startsWith('0x');

    // Choose the target database collection dynamically
    const targetCollection = isEvm ? 'users' : 'agents';

    // 🦅 Query and save with the EXACT SAME casing that succeeded in your manual script
       const queryFilter = isEvm ? { publicAddress: formattedId } : { seagullNetId: formattedId };
    const publicAddressVal = isEvm ? formattedId : null;
    const walletAddressVal = isEvm ? formattedId : null;
                                                                                                                                                              // Update or create the record in the correct collection
    await activeDb.collection(targetCollection).updateOne(
      queryFilter,
      {
        $set: {
          publicAddress: publicAddressVal,
          walletAddress: walletAddressVal,
          kycStatus: assignedStatus,
          dailyLimitSeagullCoin: coinLimit,
          dailyLimitSeagullCash: cashLimit,
          operator: {
            fullName: fullName.trim(),
            dateOfBirth: dateOfBirth,
            country: country.trim(),
            document: {
              type: documentType,
              number: documentNumber.trim(),
              fileName: uploadedFile.filename,
              filePath: uploadedFile.path,
              uploadedAt: new Date()
            },
            globalTaxIdOrSsn: globalTaxIdOrSsn ? globalTaxIdOrSsn.trim() : null,
            passkey: passkeyPublicKey || null,
            verifiedAt: new Date()
          }
        }
      },
      { upsert: true } // Ensure it creates the user record if it doesn't exist
    );

    res.json({
      success: true,
      kycStatus: assignedStatus,
      message: `Identity successfully upgraded to ${assignedStatus}!`,
      registration: {
        identifier: formattedId,
        kycStatus: assignedStatus,
        dailyLimitSeagullCoin: coinLimit,
        dailyLimitSeagullCash: cashLimit,
        registeredName: fullName.trim()
      }
    });
    


  } catch (error) {
    console.error("Unified KYC Submit Error:", error);
    res.status(500).json({ success: false, error: "INTERNAL_SERVER_ERROR" });
  }
});

app.get('/api/balances/:address', async (req, res) => {
    let { address } = req.params;
    const cacheKey = `balance:${address.toLowerCase()}`;

    try {
        const cachedData = await redis.get(cacheKey);
        if (cachedData) {
            return res.json(JSON.parse(cachedData));
        }
        const User = mongoose.models.User || mongoose.model('User');                                                                                              let user = await User.findOne({
            $or: [
                { publicAddress: address },
                { walletAddress: address },
                { 'wallets.evm': address },
                { 'wallets.xrpl': address },
                { 'wallets.stellar': address }
            ]
        });

        // 🦅 Try DB first, fallback to URL parameter, then fallback to Frontend Headers
        let xrplAddr = user?.wallets?.xrpl || (address.startsWith('r') ? address : null) || req.headers['x-native-xrpl'];
        let stellarAddr = user?.wallets?.stellar || (address.startsWith('G') ? address : null) || req.headers['x-native-stellar'];

        const isHederaNative = address.startsWith('0.0.');
        const evmAddr = user?.wallets?.evm || (!isHederaNative && address.startsWith('0x') ? address : null);
        const hbarAddr = isHederaNative ? address : (user?.wallets?.hedera || req.headers['x-native-hedera'] || evmAddr);


        if (user?.mnemonic && (!xrplAddr || !stellarAddr)) {
            const derived = getChainAddresses(user.mnemonic);
            if (derived) {
                xrplAddr = xrplAddr || derived.xrpl;
                stellarAddr = stellarAddr || derived.stellar;

                user.wallets = {
                    evm: evmAddr,
                    xrpl: xrplAddr,
                    stellar: stellarAddr
                };
                await user.save();
            }
        }

        // Run live search parties
                // Run live search parties
        const results = await Promise.allSettled([
            xrplAddr ? fetchXRPL(xrplAddr) : Promise.resolve([]),
            stellarAddr ? fetchStellar(stellarAddr) : Promise.resolve([]),
            evmAddr ? fetchXDC(evmAddr) : Promise.resolve([]),
            evmAddr ? fetchFlare(evmAddr) : Promise.resolve([]),
            hbarAddr ? fetchHedera(hbarAddr) : Promise.resolve([])
        ]);


        const chains = ['XRPL', 'XLM', 'XDC', 'FLARE', 'HBAR'];


        const allBalances = chains.map((currentChain, index) => {
            const r = results[index];
            let items = (r && r.status === 'fulfilled') ? (r.value || []) : [];

            const fallbacks = [];

            // 🦅 COMPATIBILITY MATCHING Layer
            if (index === 0 && xrplAddr) {
                fallbacks.push(
                    { symbol: 'XRP', balance: '0.00' },
                    { symbol: 'SEAGULLCASH', balance: '0.00' },
                    { symbol: 'SEAGULLCOIN', balance: '0.00' },
                    { symbol: 'RLUSD', balance: '0.00' }
                );
            }
            if (index === 1 && stellarAddr) {
                fallbacks.push(
                    { symbol: 'XLM', balance: '0.00' },
                    { symbol: 'SEAGULLCASH', balance: '0.00' }
                );
            }
            if (index === 2 && evmAddr) {
                fallbacks.push(
                    { symbol: 'XDC', balance: '0.00' },
                    { symbol: 'SGC', balance: '0.00' } 
                );
            }
            if (index === 3 && evmAddr) {
                fallbacks.push(
                    { symbol: 'FLR', balance: '0.00' },
                    { symbol: 'SGC', balance: '0.00' } 
                );
            }
            if (index === 4 && hbarAddr) {
                fallbacks.push(
                    { symbol: 'HBAR', balance: '0.00' },
                    { symbol: 'SGCSH', balance: '0.00' }
                );
            }

            const combinedItems = [...items, ...fallbacks];
            const uniqueItems = [];
            const seenSymbols = new Set();

            for (const item of combinedItems) {
                let matchKey = (item.symbol || '').toUpperCase().trim();

                if (!seenSymbols.has(matchKey)) {
                    seenSymbols.add(matchKey);
                    uniqueItems.push(item);
                }
            }

            return uniqueItems.map(item => {
                const updatedItem = { ...item };
                updatedItem.chain = currentChain;

                if (!updatedItem.address) {                                                                                                                                   
                    if (index === 0) updatedItem.address = xrplAddr;
                    else if (index === 1) updatedItem.address = stellarAddr;
                    else if (index === 4) updatedItem.address = hbarAddr;
                    else updatedItem.address = evmAddr;
                }

                return updatedItem;
            });
        }).flat();

        await redis.setex(cacheKey, 30, JSON.stringify(allBalances));

        res.json(allBalances);

    } catch (err) {
        console.error("Radar Error:", err.message);
        res.status(500).json({ error: "Radar mapping failed" });
    }
});

app.get('/api/iso-terminal', async (req, res) => {
    try {
        const db = mongoose.connection.db;
       if (!db) {
            return res.status(503).json({ success: false, error: "Database connection initializing, please retry." });
        } 

        // 1. Concurrent Fetch - Pull both historical sets
           // 1. Concurrent Fetch - Pull both historical sets safely inside the async route
        const [oldMessages, newMessages] = await Promise.all([
            db.collection('isomessages').find().sort({createdAt: -1}).toArray(),
            db.collection('iso_messages').find().sort({timestamp: -1}).toArray()
        ]);

        // Helper function to format a raw hash/ID safely as a compliant 36-char UETR UUIDv4
        const formatToUetr = (hash) => {
            if (!hash) return "00000000-0000-4000-a000-000000000000";
            const clean = hash.replace(/[^a-fA-F0-9]/g, '');
            if (clean.length < 32) return "00000000-0000-4000-a000-" + clean.padEnd(12, '0').slice(0, 12);
            return `${clean.slice(0,8)}-${clean.slice(8,12)}-4${clean.slice(13,16)}-${(parseInt(clean.slice(16,17), 16) & 0x3 | 0x8).toString(16)}${clean.slice(17,20)}-${clean.slice(20,32)}`;
        };

        // 2. Map old messages (isomessages)
        const mappedOld = oldMessages.map(msg => {
            let extractedAmount = "0.0000000";
            if (msg.rawXml) {
                const amtMatch = msg.rawXml.match(/<IntrBkSttlmAmt[^>]*>([^<]+)<\/IntrBkSttlmAmt>/);
                if (amtMatch && amtMatch[1]) {
                    extractedAmount = amtMatch[1];
                }
            }

                        let extractedCurrency = "SEAGULLCASH";
            if (msg.rawXml) {
                const ccyMatch = msg.rawXml.match(/Ccy="([^"]+)"/);
                if (ccyMatch && ccyMatch[1]) {
                    extractedCurrency = ccyMatch[1];
                }
            } else if (msg.currency) {
                extractedCurrency = msg.currency; // 🦅 Allows RLUSD to pass through natively
            }


            const txHash = msg.txHash || msg._id.toString();
            const network = msg.chain || 'XRPL';
            const endToEndId = msg.endToEndId || 'NO_REF';
            const uetr = formatToUetr(txHash);
            const timestamp = msg.createdAt || new Date();

            // SWIFT Standard compliant pacs.008.001.08 XML
            const xml = msg.rawXml || `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pacs.008.001.08" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <FIToFICstmrCdtTrf>
    <GrpHdr>
      <MsgId>SGC-MSG-${txHash.slice(0, 12).toUpperCase()}</MsgId>
      <CreDtTm>${new Date(timestamp).toISOString()}</CreDtTm>
      <NbOfTxs>1</NbOfTxs>
      <SttlmInf>
        <SttlmMtd>IND</SttlmMtd>
      </SttlmInf>
    </GrpHdr>
    <CdtTrfTxInf>
      <PmtId>
        <InstrId>INSTR-${txHash.slice(0, 12).toUpperCase()}</InstrId>
        <EndToEndId>${endToEndId}</EndToEndId>
        <UETR>${uetr}</UETR>
      </PmtId>
      <IntrBkSttlmAmt Ccy="${extractedCurrency}">${extractedAmount}</IntrBkSttlmAmt>
      <InstgAgt>
        <FinInstnId>
          <Nm>SEAGULL_PROTOCOL_NODE</Nm>
        </FinInstnId>
      </InstgAgt>
      <Dbtr>
        <Nm>${msg.debtor?.name || 'SEAGULL_LIQUIDITY_POOL'}</Nm>
      </Dbtr>
      <Cdtr>
        <Nm>${msg.creditor?.name || 'EXTERNAL_RECIPIENT_WALLET'}</Nm>
      </Cdtr>
    </CdtTrfTxInf>
  </FIToFICstmrCdtTrf>
</Document>`;

            return {
                id: msg._id,
                uetr: txHash,
                type: 'pacs.008.001.08',
                amount: extractedAmount,
                currency: extractedCurrency,
                sender: msg.debtor?.agent || 'XLM',
                receiver: network,
                timestamp: msg.createdAt,
                rawXml: xml
            };
        });

        // 3. Map new messages (iso_messages)
        const mappedNew = newMessages.map(msg => {
            const txHash = msg.uetr || msg._id.toString();
            const amount = msg.amount || msg.instructedAmount || "0.0000000";
            const currency = msg.currency || "SEAGULLCASH";

            const senderNetwork = msg.sender || 'XLM';
            const receiverNetwork = msg.receiver || 'XRPL';
            const endToEndId = msg.endToEndId || 'NO_REF';
            const uetr = formatToUetr(txHash);
            const timestamp = msg.timestamp || new Date();

            // SWIFT Standard compliant pacs.008.001.08 XML
            const xml = msg.rawXml || `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pacs.008.001.08" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <FIToFICstmrCdtTrf>
    <GrpHdr>
      <MsgId>SGC-MSG-${txHash.slice(0, 12).toUpperCase()}</MsgId>
      <CreDtTm>${new Date(timestamp).toISOString()}</CreDtTm>
      <NbOfTxs>1</NbOfTxs>
      <SttlmInf>
        <SttlmMtd>IND</SttlmMtd>
      </SttlmInf>
    </GrpHdr>
    <CdtTrfTxInf>
      <PmtId>
        <InstrId>INSTR-${txHash.slice(0, 12).toUpperCase()}</InstrId>
        <EndToEndId>${endToEndId}</EndToEndId>
        <UETR>${uetr}</UETR>
      </PmtId>
      <IntrBkSttlmAmt Ccy="${currency}">${amount}</IntrBkSttlmAmt>
      <InstgAgt>
        <FinInstnId>
          <Nm>SEAGULL_PROTOCOL_NODE</Nm>
        </FinInstnId>
      </InstgAgt>
      <Dbtr>
        <Nm>${senderNetwork}_BRIDGE_VAULT</Nm>
      </Dbtr>
      <Cdtr>
        <Nm>${receiverNetwork}_BRIDGE_VAULT</Nm>
      </Cdtr>
    </CdtTrfTxInf>
  </FIToFICstmrCdtTrf>
</Document>`;

            return {
                id: msg._id,
                uetr: txHash,
                type: 'pacs.008.001.08',
                amount: amount,
                currency: currency,
                sender: senderNetwork,
                receiver: receiverNetwork,
                timestamp: msg.timestamp,
                rawXml: xml
            };
        });

        // 4. Combine and Sort Chronologically by the correct record dates
        const combined = [
            ...mappedOld.map(m => ({ ...m, sortDate: new Date(m.timestamp) })),
            ...mappedNew.map(m => ({ ...m, sortDate: new Date(m.timestamp) }))
        ];

        const sortedData = combined
            .sort((a, b) => b.sortDate - a.sortDate)
            .map(({ sortDate, ...rest }) => rest)
            .slice(0, 100);

        res.json(sortedData);
    } catch (err) {
        console.error("❌ ISO Terminal Sync Error:", err);
        res.status(500).json({ error: "Failed to sync professional-grade terminal" });
    }
});

// 🛡️ INSTITUTIONAL / CORPORATE KYC SUBMISSION (Multi-part for ID uploads)
// 🛡️ INSTITUTIONAL / CORPORATE KYC SUBMISSION (Multi-part for ID uploads)
   // 🛡️ INSTITUTIONAL / CORPORATE KYC SUBMISSION (Multi-part for ID uploads)
app.post('/api/agent/kyc/submit', upload.any(), async (req, res) => {
  try {
    // 🔍 Handle either single file format or array format dynamically
    const uploadedFile = req.file || (req.files && req.files[0]);

    if (!uploadedFile) {
      return res.status(400).json({ success: false, error: "MISSING_DOCUMENT_UPLOAD" });
    }

    const {
      seagullNetId,
      fullName,
      dateOfBirth,
      country,
      documentType,
      documentNumber,
      globalTaxIdOrSsn,
      passkeyPublicKey,
      targetTier // 👥 Received from the modal parameters
    } = req.body;

    // 🦅 THE BULLETPROOF DB RESOLVER
    let activeDb = req.app.locals.db || (typeof db !== 'undefined' ? db : null);

    if (!activeDb) {
      const mongoose = require('mongoose');
      if (mongoose.connection && mongoose.connection.db) {
        activeDb = mongoose.connection.db;
      }
    }

    if (!activeDb) {
      console.error("KYC Submit Error: Database instance not ready.");
      return res.status(500).json({ success: false, error: "DATABASE_NOT_INITIALIZED" });
    }

    // Determine target status and limits
    const assignedStatus = (targetTier === "TIER_2_INSTITUTIONAL") ? "TIER_2_INSTITUTIONAL" : "TIER_1_VERIFIED";
    const coinLimit = (assignedStatus === "TIER_2_INSTITUTIONAL") ? 333333 : 500000;
    const cashLimit = (assignedStatus === "TIER_2_INSTITUTIONAL") ? 333333333 : 1000000000;

    // Update the Agent Record in MongoDB
    await activeDb.collection('agents').updateOne(
      { seagullNetId: seagullNetId },
      {
        $set: {
          kycStatus: assignedStatus,
          dailyLimitSeagullCoin: coinLimit,
          dailyLimitSeagullCash: cashLimit,
          operator: {
            fullName: fullName.trim(),
            dateOfBirth: dateOfBirth,
            country: country.trim(),
            document: {
              type: documentType,
              number: documentNumber.trim(),
              fileName: uploadedFile.filename, // 🔍 Updated to use uploadedFile
              filePath: uploadedFile.path,     // 🔍 Updated to use uploadedFile
              uploadedAt: new Date()
            },
            globalTaxIdOrSsn: globalTaxIdOrSsn ? globalTaxIdOrSsn.trim() : null,
            passkey: passkeyPublicKey || null,
            verifiedAt: new Date()
          }
        }
      }
    );

    res.json({
      success: true,
      message: `Identity successfully upgraded to ${assignedStatus}!`,
      registration: {
        seagullNetId: seagullNetId,
        kycStatus: assignedStatus,
        dailyLimitSeagullCoin: coinLimit,
        dailyLimitSeagullCash: cashLimit,
        registeredName: fullName.trim()
      }
    });

  } catch (error) {
    console.error("KYC Submit Error:", error);
    res.status(500).json({ success: false, error: "INTERNAL_SERVER_ERROR" });
  }
});
;


// ACTIVE AGENT PROFILE STATUS
app.get('/api/agent/profile', async (req, res) => {
  try {
    const { id } = req.query;
    if (!id) {
      return res.status(400).json({ success: false, error: "MISSING_AGENT_ID" });
    }

    const db = mongoose.connection.db;
    if (!db) {
      return res.status(503).json({ success: false, error: "Database connection initializing, please retry." });
    }

    const cleanId = id.trim();
    const isEvm = cleanId.startsWith('0x');

    // 🦅 Dual-Lookup: Find by NetId OR bound EVM/Wallet Address
    let agent = await db.collection('agents').findOne({
      $or: [
        { seagullNetId: cleanId },
        { evmAddress: { $regex: new RegExp(`^${cleanId}$`, 'i') } },
        { walletAddress: { $regex: new RegExp(`^${cleanId}$`, 'i') } },
        { publicAddress: { $regex: new RegExp(`^${cleanId}$`, 'i') } }
      ]
    });

    // 🦅 Autonomous Auto-Provisioning: If it's an EVM address but lacks an agent profile, 
    // spin up a secure machine entity entry automatically so it inherits AI enclave flags.
    if (!agent && isEvm) {
      const agentNumber = Math.floor(1000 + Math.random() * 9000);
      const generatedNetId = `SGN-AI-${agentNumber}`;

      agent = {
        seagullNetId: generatedNetId,
        evmAddress: cleanId.toLowerCase(),
        walletAddress: cleanId,
        entityType: 'AUTONOMOUS_AI_AGENT',
        kycStatus: "TIER_0_UNVERIFIED",
        dailyLimitSeagullCoin: 20000,
        dailyLimitSeagullCash: 1000000,
        enclaveStatus: "HARDWARE_BOUND",
        createdAt: new Date()
      };

      await db.collection('agents').insertOne(agent);
      console.log(`🤖 Autonomous AI Agent Auto-Registered: ${generatedNetId} bound to EVM ${cleanId}`);
    }

    if (!agent) {
      return res.status(404).json({ success: false, error: "AGENT_NOT_FOUND" });
    }

    // Determine limits dynamically based on their actual KYC Status
    let coinLimit = 20000;       // Tier 0 Default SGC
    let cashLimit = 1000000;     // Tier 0 Default SGCASH
    const status = agent.kycStatus || "TIER_0_UNVERIFIED";

    if (status === "TIER_1_VERIFIED") {
      coinLimit = 500000;
      cashLimit = 1000000000;
    } else if (status === "TIER_2_INSTITUTIONAL") {
      coinLimit = 333333;
      cashLimit = 333333333;
    }

    // Return profile data including explicit AI classification flags and EVM binding
      res.json({
      success: true,
      seagullNetId: agent.seagullNetId,
      entityType: agent.entityType || 'AUTONOMOUS_AI_AGENT',
      evmAddress: agent.evmAddress || agent.walletAddress || null,
      kycStatus: status,
      dailyLimitSeagullCoin: coinLimit,
      dailyLimitSeagullCash: cashLimit,
      enclaveStatus: agent.enclaveStatus || "HARDWARE_BOUND",
      operator: agent.operator || null
    });

  } catch (error) {
    console.error("Agent Profile Fetch Error:", error);
    res.status(500).json({ success: false, error: "INTERNAL_ERROR" });
  }
});


app.get('/api/explorer/scout/:address', async (req, res) => {
    try {
        const { address } = req.params;
        const { refresh } = req.query;
        const cleanAddress = address ? address.trim() : '';

        if (!cleanAddress) return res.status(400).json({ success: false, error: 'Target identity missing.' });

        const dbo = mongoose.connection.useDb('boredseagullclub', { useCache: true });
        const cacheCollection = dbo.collection('address_cache');

        // 1. 🔥 Check MongoDB cache first (Instant read)
        if (!refresh) {
            const cachedRecord = await cacheCollection.findOne({ address: cleanAddress });
            if (cachedRecord && (Date.now() - cachedRecord.timestamp < 10 * 60 * 1000)) {
                return res.json({
                    success: true,
                    data: cachedRecord.data,
                    richlist: cachedRecord.richlist || {},
                    cached: true
                });
            }
        }

        // 2. 🦅 Run your multi-chain scout engine
        const scoutReport = [];

        if (cleanAddress.startsWith('r')) {
            const xrplAssets = await fetchXRPL(cleanAddress);
            scoutReport.push(...xrplAssets);
        } else if (cleanAddress.startsWith('G')) {
            const stellarAssets = await fetchStellar(cleanAddress);
            scoutReport.push(...stellarAssets);
        } else if (cleanAddress.startsWith('0x')) {
            const evmFlare = await fetchFlare(cleanAddress);
            const evmXdc = await fetchXDC(cleanAddress);
            scoutReport.push(...evmFlare, ...evmXdc);
        } else if (cleanAddress.startsWith('0.0.')) {
            // 🚀 HBAR ROUTING FIX
            const hederaAssets = await fetchHedera(cleanAddress);
            scoutReport.push(...hederaAssets);
        }

        // 🎯 3. FETCH RECENT TRANSACTIONS FROM YOUR ENTERPRISE LEDGER DATABASE
        const rawTxs = await dbo.collection('enterprisetransactions').find({
            $or: [
                { sender: cleanAddress },
                { destination: cleanAddress }
            ]
        }).sort({ timestamp: -1 }).limit(20).toArray();

        const formattedHistory = rawTxs.map(tx => ({
            hash: tx.hash,
            type: tx.sender === cleanAddress ? 'SEND' : 'RECEIVE',
            counterparty: tx.sender === cleanAddress ? tx.destination : tx.sender,
            amount: tx.amount,
            currency: tx.currency,
            timestamp: new Date(tx.timestamp).toLocaleString(),
            messageType: tx.messageType || 'pacs.008',
            remittanceInfo: tx.rawPayload?.tx_json?.Memos?.[0]?.Memo?.MemoData
                ? Buffer.from(tx.rawPayload.tx_json.Memos[0].Memo.MemoData, 'hex').toString('utf8')
                : '',
            rawPayload: tx.rawPayload
        }));

        // Attach history to any token objects in the scout report
        const finalizedReport = scoutReport.map(asset => {
            if (asset.symbol !== 'NFT') {
                return { ...asset, history: formattedHistory };
            }
            return asset;
        });

        const payloadResponse = {
            success: true,
            data: finalizedReport,
            richlist: {}
        };

        // 3. Save state to MongoDB so next time is instant
        await cacheCollection.updateOne(
            { address: cleanAddress },
            { $set: { data: finalizedReport, richlist: payloadResponse.richlist, timestamp: Date.now() } },
            { upsert: true }
        );

        res.json(payloadResponse);

    } catch (err) {
        console.error("🔍 ULTIMATE SCOUT EXCEPTION:", err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});






// --- HELPER FUNCTIONS (The Search Parties) ---
// 🦅 Define these at the top of your helpers section
const SEAGULL_COIN_XDC = process.env.SEAGULL_COIN_XDC || "0xd38109F587bd0326CAd60a18CF3C1ECD546809a6";
const ERC20_ABI = ["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)"];

async function fetchXDC(address) {
    try {
        // FORCE the high-speed endpoint and explicitly bind the XDC Network Chain ID (50)
        const safeAddress = ethers.getAddress(address.toLowerCase());
        global.__xdcBalCache = global.__xdcBalCache || new Map();
        const cached = global.__xdcBalCache.get(safeAddress);
        if (cached && Date.now() - cached.ts < 30000) {
            return cached.assets;
        }

        const xdcRpcs = [
            'https://rpc.ankr.com/xdc',
            'https://xdc.drpc.org',
            'https://rpc.primenumbers.xyz',
            'https://rpc.xdc.network'
        ].filter(Boolean);

        let lastErr;
        for (const rpcUrl of xdcRpcs) {
            try {
                const provider = new ethers.JsonRpcProvider(rpcUrl, undefined, {
                    staticNetwork: ethers.Network.from(50)
                });
                const nativeBal = await provider.getBalance(safeAddress);

                console.log(`\n🔍 [DEBUG XDC] Address: ${safeAddress} via ${rpcUrl}`);
                console.log(`   Forced Network Native BigInt: ${nativeBal.toString()}`);

                const assets = [{
                    name: 'XDC Network',
                    balance: ethers.formatEther(nativeBal),
                    symbol: 'XDC',
                    logo: '/assets/xdc.png'
                }];

                if (SEAGULL_COIN_XDC) {
                    const safeContract = ethers.getAddress(SEAGULL_COIN_XDC.toLowerCase());
                    const contract = new ethers.Contract(safeContract, ERC20_ABI, provider);
                    const tokenBal = await contract.balanceOf(safeAddress);

                    console.log(`   Forced Network SGC Token BigInt: ${tokenBal.toString()}`);

                    if (tokenBal > 0n) {
                        assets.push({
                            name: 'SeagullCoin (XDC)',
                            balance: ethers.formatUnits(tokenBal, 18),
                            symbol: 'SGC',
                            logo: '/assets/sgc.webp'
                        });
                    }
                }

                global.__xdcBalCache.set(safeAddress, { ts: Date.now(), assets });
                return assets;
            } catch (rpcErr) {
                lastErr = rpcErr;
            }
        }
        throw lastErr || new Error('All XDC RPC endpoints failed');
    } catch (e) {
        console.log("🔴 XDC/SGC Fetch Critical Exception:", e.message);
        const safeAddr = (() => { try { return ethers.getAddress(address.toLowerCase()); } catch { return ''; } })();
        const stale = safeAddr && global.__xdcBalCache?.get(safeAddr);
        return stale ? stale.assets : [];
    }                                                                                                       
}

async function fetchFlare(address) {
    try {
        // FORCE the premium endpoint and explicitly bind the Flare Network Chain ID (14)
        const provider = new ethers.JsonRpcProvider("https://rpc.ankr.com/flare", undefined, {
            staticNetwork: ethers.Network.from(14)
        });                                                                                                      
        const safeAddress = ethers.getAddress(address.toLowerCase());
        const nativeBal = await provider.getBalance(safeAddress);
        
        console.log(`\n🔍 [DEBUG FLARE] Address: ${safeAddress}`);
        console.log(`   Forced Network Native BigInt: ${nativeBal.toString()}`);

        let assets = [{
            name: 'Flare Network',                                                                                      
            balance: ethers.formatEther(nativeBal),
            symbol: 'FLR',                                                                                              
            logo: '/assets/flr.png'
        }];
        
        const sgcFlareAddr = process.env.SEAGULL_COIN_FLR;
        if (sgcFlareAddr) {                                                                                             
            const safeContract = ethers.getAddress(sgcFlareAddr.toLowerCase());
            const contract = new ethers.Contract(safeContract, ["function balanceOf(address) view returns (uint256)"], provider);                                                                                                   
            const tokenBal = await contract.balanceOf(safeAddress);
            
            console.log(`   Forced Network SGC Token BigInt: ${tokenBal.toString()}`);

            if (tokenBal > 0n) {                                                                                             
                assets.push({
                    name: 'SeagullCoin (FLR)',                                                                                  
                    balance: ethers.formatUnits(tokenBal, 18),
                    symbol: 'SGC',                                                                                             
                    logo: '/assets/sgc.webp'
                });                                                                                                     
            }
        }
        return assets;
    } catch (e) { 
        console.log("🔴 Flare/SGC Fetch Critical Exception:", e.message);
        return []; 
    }
}




// 🦅 THE UNIFIED ISO TRANSLATOR
const getChainAddresses = (mnemonic) => {
    try {
        // 1. XRPL (Standard r-address)
        const xrplWallet = xrpl.Wallet.fromMnemonic(mnemonic);

        // 2. Stellar (Standard SEP-0005 G-address)
        const seed = bip39.mnemonicToSeedSync(mnemonic);
        const stellarSeed = derivePath("m/44'/148'/0'", seed.toString('hex')).key;
        const stellarKeypair = StellarSdk.Keypair.fromRawEd25519Seed(stellarSeed);

        // 3. EVM (Standard 0x address)
        // We use ethers to get a real 0x address from the same mnemonic
        const evmWallet = ethers.Wallet.fromPhrase(mnemonic);

        return {
            evm: evmWallet.address,     // Properly starts with 0x
            xrpl: xrplWallet.address,   // Properly starts with r
            stellar: stellarKeypair.publicKey() // Properly starts with G
        };
    } catch (e) {
        console.error("Translation Error:", e.message);
        return null;
    }
};

async function fetchStellar(address) {
    if (!address || !address.startsWith('G')) return [];

    // 🦅 Official Sovereign Issuer
    const SGH_ISSUER = "GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7";

    try {
        const response = await axios.get(`https://horizon.stellar.org/accounts/${address}`);
        // Horizon returns an array of balances (native and credit_alphanum4/12)
        return response.data.balances.map(b => {
            const isNative = b.asset_type === 'native';
            const symbol = isNative ? 'XLM' : b.asset_code;

            // 🦅 The Match: Symbol variation + Issuer validation
            const isSGH = (
  b.asset_code === 'SEAGULLCASH' ||
  b.asset_code === 'SGH' ||
  b.asset_code === 'SGCSH'
) && b.asset_issuer === "GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7";


            return {
                name: isNative ? 'Stellar' : (isSGH ? 'SeagullCash (XLM)' : 'Stellar Asset'),
                balance: b.balance,
                symbol: symbol,
                logo: isNative ? '/assets/xlm.png' : '/assets/sgh.webp',
                address: address
            };
        });
    } catch (e) {
        // If account isn't funded or doesn't exist, return empty
        return [];
    }
}


                                                                                                            
                                                                                                            
  async function fetchXRPL(address) {
    if (!address || !address.startsWith('r')) return [];
    const client = new xrpl.Client(process.env.XRPL_RPC || "wss://s2.ripple.com");
    try {
        await client.connect();

        // 1. Native XRP (Calculates Spendable Balance vs Total)
        const accountInfo = await client.request({ command: "account_info", account: address });
        const ownerCount = accountInfo.result.account_data.OwnerCount || 0;
        const reserve = 1 + (ownerCount * 0.2); // 1 XRP base + 0.2 per object
        const totalXrp = Number(xrpl.dropsToXrp(accountInfo.result.account_data.Balance));
        
        let spendableXrp = totalXrp - reserve;
        if (spendableXrp < 0) spendableXrp = 0; // Failsafe

        let assets = [{
            name: 'XRP Ledger',
            balance: spendableXrp,
            symbol: 'XRP',
            logo: '/assets/xrp.png'
        }];

        // 2. Trustlines with Dual-Issuer Validation
        const lines = await client.request({ command: "account_lines", account: address });


        // 🦅 THE EXACT HEX COINS FROM THE LEDGER                                                                                           
         const HEX_MAP = {
            "53656167756C6C436F696E000000000000000000": { 
                name: "SeagullCoin", symbol: "SGCN", logo: "/assets/sgc.webp", issuer: "rnqiA8vuNriU9pqD1ZDGFH8ajQBL25Wkno" 
            },
            "53656167756C6C43617368000000000000000000": { 
                name: "SeagullCash", symbol: "SGCSH", logo: "/assets/sgh.webp", issuer: "rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK" 
            },
            "524C555344000000000000000000000000000000": { 
                name: "RLUSD", symbol: "RLUSD", logo: "https://files.catbox.moe/pcb99q.png", issuer: "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De" 
            }
        };

        lines.result.lines.forEach(line => {
            const assetData = HEX_MAP[line.currency];
            // 🦅 Only process if the hex matches AND the issuer is authentic
            if (assetData && line.account === assetData.issuer) {
                assets.push({
                    name: assetData.name,
                    balance: parseFloat(line.balance).toString(),
                    symbol: assetData.symbol,
                    logo: assetData.logo,
                    issuer: line.account
                });
            }
        });
         
        const ECOSYSTEM_ISSUERS = [
            'rftc7W745AzRikYjWDn669nCE4CNNttzcz',
            'rnCVggVUH7F76JBKNEEASZB8QahfYzc6fT',
            'rKoREYA3cFXPbAUtfj1Y2duMMymuWpuNDE',
            'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55'
        ].map(i => i.toLowerCase());

        // 3. 🔥 Fetch Live XRPL NFTs (account_nfts) filtered strictly by official issuers
        const nftRequest = await client.request({ command: "account_nfts", account: address });
        if (nftRequest.result && nftRequest.result.account_nfts) {
            const filteredNfts = nftRequest.result.account_nfts.filter(nft => {
                const nftIssuer = (nft.Issuer || '').trim();
                return ECOSYSTEM_ISSUERS.some(issuer => issuer.toLowerCase() === nftIssuer.toLowerCase());
            });

            filteredNfts.forEach(nft => {
                let decodedUri = nft.URI || '';
                if (/^[0-9A-Fa-f]+$/.test(decodedUri)) {
                    try {
                        decodedUri = new TextDecoder().decode(
                            new Uint8Array(nft.URI.match(/.{1,2}/g).map(byte => parseInt(byte, 16)))
                        );
                    } catch (e) {}
                }

                assets.push({
                    name: `XRPL NFT #${nft.NFTokenID.slice(-6)}`,
                    balance: 1,
                    symbol: 'NFT',
                    issuer: nft.Issuer || 'XRPL Mint',
                    taxon: nft.NFTokenTaxon,
                    owner: nft.Owner || address,
                    nftId: nft.NFTokenID,
                    uri: decodedUri,
                    chain: 'XRPL'
                });
            });
        }

        await client.disconnect();
        return assets;

    } catch (e) {
        if (client.isConnected()) await client.disconnect();
        return [];
    }
}   

async function fetchHedera(address) {
    try {
        // This hits the mirror node which handles both HBAR and HTS Tokens
        const url = `https://mainnet-public.mirrornode.hedera.com/api/v1/accounts/${address}`;
        const response = await axios.get(url);
        const data = response.data;

        let assets = [{                                                                                                 
            name: 'Hedera',
            balance: (data.balance.balance / 100000000).toFixed(2),                                                     
            symbol: 'HBAR',
            logo: '/assets/hbar.png'
        }];

        // 🦅 THE SEAGULL CASH PROBE (Hedera)
        const targetTokenId = process.env.SEAGULL_CASH_HBAR;
        if (targetTokenId && data.balance.tokens) {
            const tokenData = data.balance.tokens.find(t => t.token_id === targetTokenId);
            if (tokenData) {                                                                                                
                assets.push({
                    name: 'SeagullCash',
                    balance: (tokenData.balance / 1000000).toFixed(2), // Adjust decimals if not 8
                    symbol: 'SGCSH',
                    logo: '/assets/sgh.webp'
                });
            }
        }

        return assets;
    } catch (e) {
        console.log("Hedera/SGH Fetch Error:", e.message);
        return []; 
    }
}


// 🦅 THE MULTI-CHAIN PAYOUT ENGINE + ISO 20022 UNIFIED ARCHIVAL ENGINE
app.post('/api/wallet/broadcast', agentVelocityLimiter, validateAgentPayload, async (req, res) => {
    // 🦅 1. BLOCK-ISOLATED EXTRACTION: Prevent local scoping variables from leaking or resetting
    const incomingChain = String(req.body.chain || '').toUpperCase().trim();
    const incomingAmount = String(req.body.amount || '0').trim();
    const incomingAsset = String(req.body.asset || '').toUpperCase().trim();
    const incomingRecipient = String(req.body.recipient || '').trim();
    const incomingMemo = String(req.body.memo || '').trim();
    const incomingType = req.body.type;
    const incomingBlob = req.body.signedBlob;

    const results = [];

    try {
        console.log(`📥 PROCESSING ${incomingChain} ${incomingType || 'BLOB'} BATCH FOR MEMO: ${incomingMemo || 'NONE'}...`);

        // 🦅 2. THE NATIVE SDK KERNEL (Bypass the blob loop for Native HBAR)
        if (incomingChain === 'HBAR' && incomingType === 'NATIVE_SDK') {

            const rawEnvKey = process.env.HBAR_KEY;
            console.log("🔍 DEBUG: HBAR_KEY Type is:", typeof rawEnvKey);

            let cleanKey = String(rawEnvKey).trim();
            if (cleanKey.startsWith('0x')) cleanKey = cleanKey.slice(2);

            // 🦅 Modern Hedera SDK explicit key initialization (Silences the warning!)
            const operatorKey = PrivateKey.fromStringECDSA(cleanKey);


            const cleanHbarId = process.env.HBAR_OPERATOR_ID ? String(process.env.HBAR_OPERATOR_ID).trim() : "0.0.10419620";

            const parsedOperatorId = cleanHbarId.startsWith("0x")
                ? AccountId.fromSolidityAddress(cleanHbarId)
                : AccountId.fromString(cleanHbarId);

            const client = Client.forMainnet().setOperator(parsedOperatorId, operatorKey);
            let transaction = new TransferTransaction();

            if (incomingAsset === 'HBAR' || incomingAsset === 'NATIVE') {
                transaction
                    .addHbarTransfer(parsedOperatorId, new Hbar(incomingAmount).negated())
                    .addHbarTransfer(String(incomingRecipient).trim(), new Hbar(incomingAmount))
                    .setTransactionMemo(incomingMemo || "");
            } else {
                const targetTokenStr = process.env.SEAGULL_CASH_HBAR
                    ? String(process.env.SEAGULL_CASH_HBAR).trim()
                    : "0.0.3115556";

                const tokenId = targetTokenStr.startsWith("0x")
                    ? TokenId.fromSolidityAddress(targetTokenStr)
                    : TokenId.fromString(targetTokenStr);

                                // 🦅 Convert the text string to a number and shift 6 decimals over for SeagullCash
                const rawAmount = Math.round(parseFloat(incomingAmount) * 1000000);

                transaction
                    .addTokenTransfer(tokenId, parsedOperatorId, -rawAmount)
                    .addTokenTransfer(tokenId, String(incomingRecipient).trim(), rawAmount)
                    .setTransactionMemo(incomingMemo || "");

            }

            const response = await transaction.execute(client);
            const receipt = await response.getReceipt(client);                                                                          
            results.push(response.transactionId ? response.transactionId.toString() : 'HBAR_NATIVE_SUCCESS');
            console.log(`✅ HBAR Native SDK Success: ${results[0]}`);

        } else {
            // 🦅 3. FIXED BLOB LOGIC (Checks format safely before jumping into the loop)
            if (!incomingBlob) {
                return res.status(400).json({ success: false, error: "Missing signedBlob payload data" });
            }

            const blobs = Array.isArray(incomingBlob) ? incomingBlob : [incomingBlob];

            for (let blob of blobs) {
                let txHash;
                if (incomingChain === 'XRPL') {
                    const client = new xrpl.Client("wss://xrplcluster.com");
                    await client.connect();
                    const result = await client.request({ command: "submit", tx_blob: blob });
                    txHash = result.result.tx_json.hash;
                    await client.disconnect();
                }

                else if (incomingChain === 'XLM') {
                    const server = new StellarSdk.Horizon.Server("https://horizon.stellar.org");
                    const transaction = StellarSdk.TransactionBuilder.fromXDR(blob, StellarSdk.Networks.PUBLIC);
                    const result = await server.submitTransaction(transaction);                                                 
                    txHash = result.hash;
                }

                else if (['FLARE', 'XDC', 'HBAR', 'FLR'].includes(incomingChain)) {
                    const RPC_URLS = {
                        'FLARE': 'https://flare-api.flare.network/ext/C/rpc',
                        'FLR':   'https://flare-api.flare.network/ext/C/rpc',
                        'XDC':   'https://arpc.xinfin.network/',
                        'HBAR':  'https://mainnet.hashio.io/v1'
                    };
                    const provider = new ethers.JsonRpcProvider(RPC_URLS[incomingChain]);                                       
                    const txResponse = await provider.broadcastTransaction(blob);
                    txHash = txResponse.hash;
                }
                results.push(txHash);        
            }
        }

        // 🏛️ UNIFIED ISO 20022 TERMINAL GENERATION (Runs for ALL successful transmissions)
        try {                                                                                                           
            const finalTxHash = results[0] || 'GENERIC_HASH_ERR';

            // 🦅 ASSET DICTIONARY: Explicit mapping that checks all variations from walletRows
            let currencySymbol = 'SEAGULLCASH';
            if (['NATIVE', incomingChain, 'XRP', 'XLM', 'FLR', 'XDC'].includes(incomingAsset)) {
                currencySymbol = incomingChain === 'FLARE' ? 'FLR' : incomingChain;
            } else if (['SGC', 'SGCN', 'SEAGULLCOIN'].includes(incomingAsset)) {
                currencySymbol = 'SEAGULLCOIN';
            } else if (['SGH', 'SGCSH', 'SEAGULLCASH'].includes(incomingAsset)) {
                currencySymbol = 'SEAGULLCASH';
            } else if (incomingAsset === 'RLUSD') {
                currencySymbol = 'RLUSD';
            }

            const rawParsedAmount = parseFloat(incomingAmount);
            const formattedAmountStr = (!isNaN(rawParsedAmount) ? rawParsedAmount : 0).toFixed(7);

            // Set up dynamic address indicators for the ledger trace record
            let activeDebtorAddress = 'DEB_VAULT';
            if (incomingChain === 'HBAR') activeDebtorAddress = process.env.HBAR_ID || '0.0.10419620';
            else if (incomingChain === 'XRPL') activeDebtorAddress = 'rVKvTekTiqygS9qB27MPmsoDLyuD8PksF';
            else if (incomingChain === 'XLM') activeDebtorAddress = 'GAVRRQY2DBEKAPAG5DRRTRC3OBETKW4OW2VJON5FFBZGVT25ZCHRHBEK';
            else activeDebtorAddress = '0x870f64e73e7d2dc5022b4b74e58c323b3148a984';

            // 🦅 FIXED REPLACEMENT: Replaces the '@' and ALL periods globally to ensure a valid HashScan token path
            const clientExplorerHash = incomingChain === 'HBAR'
                ? String(finalTxHash).replace('@', '-').replace(/\./g, '-')
                : finalTxHash;

            const uetrUuid = `00000000-0000-4000-a000-${Date.now().toString().slice(-12)}`;
            const currentIsoTime = new Date().toISOString();
            const cleanShortHash = finalTxHash.includes('@') ? finalTxHash.split('@')[0] : finalTxHash.slice(0, 12);

            const isoXmlPayload = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pacs.008.001.08" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <FIToFICstmrCdtTrf>
    <GrpHdr>
      <MsgId>SGC-MSG-${cleanShortHash}</MsgId>
      <CreDtTm>${currentIsoTime}</CreDtTm>
      <NbOfTxs>1</NbOfTxs>
      <SttlmInf>
        <SttlmMtd>IND</SttlmMtd>
      </SttlmInf>
    </GrpHdr>
    <CdtTrfTxInf>                                                                                                 
      <PmtId>
        <InstrId>INSTR-${cleanShortHash}</InstrId>
        <EndToEndId>${incomingMemo || '551374'}</EndToEndId>
        <UETR>${uetrUuid}</UETR>
      </PmtId>
      <IntrBkSttlmAmt Ccy="${currencySymbol}">${formattedAmountStr}</IntrBkSttlmAmt>
      <InstgAgt>
        <FinInstnId>
          <Nm>SEAGULL_SOVEREIGN_NODE</Nm>
          <Othr>
            <Id>SGC-${incomingChain}-DIRECT</Id>
          </Othr>
        </FinInstnId>
      </InstgAgt>
      <Dbtr>
        <Nm>Sovereign Sending Wallet</Nm>                                                                         
      </Dbtr>                                
      <Cdtr>
        <Nm>Sovereign Recipient Wallet</Nm>
      </Cdtr>
    </CdtTrfTxInf>
  </FIToFICstmrCdtTrf>
</Document>`.trim();

            // Insert matching document object right into the live portal target stream
            await mongoose.connection.db.collection('iso_messages').insertOne({
                uetr: clientExplorerHash,
                amount: formattedAmountStr,
                currency: currencySymbol,
                sender: incomingChain,
                receiver: incomingChain,
                txHash: finalTxHash,
                chain: incomingChain,
                messageType: 'pacs.008',
                endToEndId: String(incomingMemo || '551374'),
                instructionId: String(new mongoose.Types.ObjectId()),
                debtor: {
                    name: 'Sovereign Sender',
                    address: String(activeDebtorAddress).trim(),
                    agent: 'SEAGULL_WALLET'
                },
                creditor: {
                    name: 'Sovereign Recipient',
                    address: String(incomingRecipient || 'UNKNOWN').trim(),
                    agent: String(incomingRecipient).startsWith('0x') ? 'EXTERNAL_WALLET' : 'NATIVE_WALLET'
                },
                remittanceInfo: `Sovereign Wallet Send: Direct ${incomingChain} Execution`,
                rawXml: isoXmlPayload,
                timestamp: new Date()
            });
            console.log(`🏛️ ISO 20022 Terminal Archive write complete for ${incomingChain} wallet send execution.`);

        } catch (isoErr) {
            console.error("⚠️ SYSTEM WARNING: ISO 20022 Dynamic Document Generation Halted:", isoErr.message);
        }

        // 🦅 4. SHARED DATABASE ALIGNMENT
        if (incomingMemo) {
            await mongoose.connection.db.collection('deposits').updateOne(
                { memo: String(incomingMemo).trim(), status: 'AWAITING_DEPOSIT' },
                {
                    $set: {
                        status: 'PROCESSING',
                        depositTxHash: results[0],
                        broadcastedAt: new Date()
                    }
                }
            );
            console.log(`🦅 Database synced for memo ${incomingMemo}.`);
        }

        res.json({ success: true, txHashes: results, txHash: results[0] });

    } catch (err) {                                                                                                 
        console.error("BROADCAST ERROR:", err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});



const TREASURY_EVM = "0x870f64e73e7d2dc5022b4b74e58c323b3148a984";

async function handleEVMSend(mnemonic, chain, amount, destination, symbol) {
    const RPC_URLS = {
        'FLARE': 'https://flare-api.flare.network/ext/C/rpc',
        'XDC': 'https://arpc.xinfin.network/',                                                                     
        'HBAR': 'https://mainnet.hashio.io/v1'
    };

    const provider = new ethers.JsonRpcProvider(RPC_URLS[chain]);
    const wallet = ethers.Wallet.fromPhrase(mnemonic).connect(provider);

    const total = parseFloat(amount);
    const fee = total * 0.005;
    const net = total - fee;

    // Map your Seagull Assets to their EVM Contract Addresses
    const CONTRACTS = {
        'FLARE': { SGC: '0x495daFA49eD19f3bFC3ddeb7e048f20ff149778f' },
        'XDC':   { SGC: '0xd38109f587bd0326cad60a18cf3c1ecd546809a6', },
        'HBAR':  { SGH: '0x00000000000000000000000000000000002f8a24' }
    };

    if (['FLR', 'XDC', 'HBAR', 'NATIVE'].includes(symbol)) {
        // 🦅 NATIVE TRANSFER + FEE
        const tx = await wallet.sendTransaction({
            to: destination,
            value: ethers.parseEther(net.toString())
        });

        // Send 0.5% to the Master Treasury
        await wallet.sendTransaction({
            to: TREASURY_EVM,
            value: ethers.parseEther(fee.toString())
        });
        return tx.hash;

    } else {
        // 🦅 SOVEREIGN TOKEN (SGC/SGH) + FEE
        const tokenAddress = CONTRACTS[chain][symbol === 'SGCSH' ? 'SGH' : 'SGC'];
        const abi = ["function transfer(address to, uint amount) public returns (bool)"];
        const contract = new ethers.Contract(tokenAddress, abi, wallet);

        // Primary Send
        const tx = await contract.transfer(destination, ethers.parseUnits(net.toString(), 18));

        // 0.5% Fee to the Master Treasury
        await contract.transfer(TREASURY_EVM, ethers.parseUnits(fee.toString(), 18));
        return tx.hash;
    }
}

async function handleXRPLSend(mnemonic, amount, destination, symbol) {
    const client = new xrpl.Client("wss://xrplcluster.com");
    await client.connect();
    const wallet = xrpl.Wallet.fromMnemonic(mnemonic);
    const TREASURY_XRPL = "rVKvTekTiqygS9qB27MPmsoDLyuD8PksF"; // 🦅 Your Treasury
    
    const totalAmount = parseFloat(amount);
    const feeAmount = (totalAmount * 0.005).toFixed(6);
    const destAmount = (totalAmount - parseFloat(feeAmount)).toFixed(6);

    // 🦅 DYNAMIC ISSUER ROUTING
    let issuer = 'rnqiA8vuNriU9pqD1ZDGFH8ajQBL25Wkno'; // Default SGC
    let currencyHex = '53656167756C6C436F696E000000000000000000';

    if (symbol === 'SGCSH' || symbol === 'SEAGULLCASH') {
        issuer = 'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK';
        currencyHex = '53656167756C6C43617368000000000000000000';
    } else if (symbol === 'RLUSD') {
        issuer = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
        currencyHex = '524C555344000000000000000000000000000000';
    }

    const isCustomToken = symbol !== 'XRP' && symbol !== 'NATIVE';

    const amountObj = isCustomToken ? {
        currency: currencyHex, issuer: issuer, value: destAmount
    } : xrpl.xrpToDrops(destAmount);
    
    const feeObj = isCustomToken ? {
        currency: currencyHex, issuer: issuer, value: feeAmount
    } : xrpl.xrpToDrops(feeAmount);

    // 1. Transaction to Destination
    const txDest = {
        TransactionType: "Payment",
        Account: "rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf",
        Amount: amountObj,
        Destination: destination
    };
    
    // 2. Transaction to Treasury (The 0.5% Fee)
    const txFee = {
        TransactionType: "Payment",
        Account: "rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf",
        Amount: feeObj,
        Destination: TREASURY_XRPL
    };

    // Execute Destination Tx
    const preparedDest = await client.autofill(txDest);
    const signedDest = wallet.sign(preparedDest);
    const result = await client.submitAndWait(signedDest.tx_blob);

    // Execute Fee Tx
    const preparedFee = await client.autofill(txFee);
    const signedFee = wallet.sign(preparedFee);
    await client.submit(signedFee.tx_blob);

    await client.disconnect();
    return result.result.hash;
}


async function handleStellarSend(mnemonic, amount, destination, symbol) {
    const server = new StellarSdk.Horizon.Server("https://horizon.stellar.org");                            
    // 🦅 Derive the Secret Key from Mnemonic                                                                   const seed = await bip39.mnemonicToSeed(mnemonic);
    const derived = derivePath("m/44'/148'/0'", seed.toString('hex'));
    const sourceKeys = StellarSdk.Keypair.fromRawEd25519Seed(derived.key);

    const account = await server.loadAccount(sourceKeys.publicKey());

    // 🦅 0.5% Sovereign Fee Calculation                                                                        const total = parseFloat(amount);                                                                           const feeAmt = (total * 0.005).toFixed(7);
    const netAmt = (total - parseFloat(feeAmt)).toFixed(7);

    // Identify if we are sending Native XLM or SeagullCash (SGH)
    const asset = (symbol === 'XLM' || symbol === 'NATIVE')
        ? StellarSdk.Asset.native()
        : new StellarSdk.Asset('SEAGULLCASH', 'GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7');

    // 🦅 The Atomic Batch: Two operations, one signature
    const transaction = new StellarSdk.TransactionBuilder(account, {
        fee: StellarSdk.BASE_FEE,
        networkPassphrase: StellarSdk.Networks.PUBLIC
    })
        .addOperation(StellarSdk.Operation.payment({
            destination: destination,
            asset: asset,
            amount: netAmt
        }))
        .addOperation(StellarSdk.Operation.payment({
            destination: 'GAVRRQY2DBEKAPAG5DRRTRC3OBETKW4OW2VJON5FFBZGVT25ZCHRHBEK', // Treasury
            asset: asset,
            amount: feeAmt
        }))
        .setTimeout(30)
        .build();

    transaction.sign(sourceKeys);

    const result = await server.submitTransaction(transaction);
    console.log(`✅ Stellar Atomic Payout Success: ${result.hash}`);
    return result.hash;
}

// Global error handler
app.use((err, req, res, next) => {
  logger.error({ module: 'GlobalError', error: err.message, stack: err.stack });
  res.status(500).json({ error: 'Internal Server Error' });
});                                                                                                         



let lastAuditStatus = 'UNKNOWN'; 
let lastAuditTime = null;
let maintenanceMode = false;
let server;

// Boot sequence (CLEAN API ONLY)
const start = async () => {
  console.log("!!! SEAGULL API BOOT SEQUENCE INITIATED !!!");
  try {
    // 1. Connect Database with expanded connection limits
    const conn = await mongoose.connect(process.env.MONGO_URI, {
      maxPoolSize: 100,
      minPoolSize: 20,
      socketTimeoutMS: 45000,
      serverSelectionTimeoutMS: 5000
    });
    logger.info({ event: 'mongodb_connected' });

    if (mongoose.connection.readyState !== 1) {
      await new Promise(resolve => mongoose.connection.once('open', resolve));
    }

    const db = conn.connection.db;
    if (!db) {
      throw new Error("Mongoose connection established but database object is undefined.");
    }

    // ⚡ Ensure indexes are provisioned instantly on boot
    await db.collection('users').createIndex({ walletAddress: 1, publicAddress: 1 }, { background: true });
    await db.collection('agents').createIndex({ seagullNetId: 1, walletAddress: 1 }, { background: true });
    await db.collection('tickets').createIndex({ userId: 1, address: 1, memo: 1 }, { background: true });
    await db.collection('iso_messages').createIndex({ timestamp: -1, uetr: 1 }, { background: true });
    await db.collection('deposits').createIndex({ memo: 1, status: 1 }, { background: true });

    app.set('db', db);

    // 2. Start lightweight price logging (Safe for API)
    startBackgroundDataLogging(db);

    // 3. Start Express & WebSockets
    server = app.listen(PORT, () => {
      logger.info({ event: 'api_server_listening', port: PORT });
    });

    await initSocket(server);
    logger.info({ event: 'all_api_services_online' });

  } catch (err) {
    logger.fatal({ event: 'api_bootstrap_failed', error: err.message });
    process.exit(1);
  }
};


// SPA catch-al (Frontend link)
// SPA catch-all (Frontend link)
// Dynamic Open Graph / X Card preview for shared TCG listings
app.get('/tcg/card/:cardId', async (req, res) => {
  const indexPath = path.join(__dirname, '..', 'dist', 'index.html');
  try {
    const _fs = require('fs');
    const _mongoose = require('mongoose');
    const cardId = req.params.cardId;
    let html = _fs.readFileSync(indexPath, 'utf8');

    if (_mongoose.Types.ObjectId.isValid(cardId) && _mongoose.connection.db) {
      const card = await _mongoose.connection.db
        .collection('tcg_listings')
        .findOne(
          { _id: new _mongoose.Types.ObjectId(cardId) },
          { projection: { cardName: 1, title: 1, game: 1, rarity: 1, condition: 1, grade: 1, priceSgh: 1, shippingCostSgh: 1, listingType: 1, currentBidSgh: 1, startingBidSgh: 1, status: 1 } }
        );

      if (card) {
        const esc = (str) => String(str || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const name = card.cardName || card.title || 'TCG Card';
        const totalSgh = Number(card.priceSgh || 0) + Number(card.shippingCostSgh || 0);
        const isAuction = card.listingType === 'AUCTION';
        const activeSgh = isAuction
          ? (Number(card.currentBidSgh || 0) > 0 ? Number(card.currentBidSgh) : Number(card.startingBidSgh || card.priceSgh || 0))
          : totalSgh;
        let usdPerSgh = Number(global.__sghUsdPerSgh || 0);
        if (!usdPerSgh) {
          try {
            const pRes = await fetch(`http://127.0.0.1:${req.socket.localPort}/api/tcg/sgh-price`, { signal: AbortSignal.timeout(1500) });
            const pData = await pRes.json();
            if (pData && pData.usdPerSgh) {
              usdPerSgh = Number(pData.usdPerSgh);
              global.__sghUsdPerSgh = usdPerSgh;
            }
          } catch (_) {}
        }
        const rlusdSuffix = usdPerSgh > 0 && activeSgh > 0
          ? ` (~${(activeSgh * usdPerSgh).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} RLUSD)`
          : '';
        const priceLabel = isAuction
          ? (Number(card.currentBidSgh || 0) > 0
              ? `High Bid: ${Number(card.currentBidSgh).toLocaleString()} SGH${rlusdSuffix}`
              : `Starting Bid: ${Number(card.startingBidSgh || card.priceSgh || 0).toLocaleString()} SGH${rlusdSuffix}`)
          : `${totalSgh.toLocaleString()} SGH${rlusdSuffix}`;

        const ogTitle = `${name} — ${priceLabel} | Seagull TCG Exchange`;
        const details = [card.game, card.rarity, card.grade || card.condition, card.status === 'SOLD' ? 'SOLD' : 'No Account Required • Escrow Protected'].filter(Boolean).join(' • ');
        const origin = 'https://seagull-xlm.xyz';
        const pageUrl = `${origin}/tcg/card/${cardId}`;
        const imageUrl = `${origin}/api/tcg/listings/${cardId}/image`;

        const metaTags = [
          `<meta property="og:type" content="website" />`,
          `<meta property="og:site_name" content="Seagull TCG Exchange" />`,
          `<meta property="og:url" content="${esc(pageUrl)}" />`,
          `<meta property="og:title" content="${esc(ogTitle)}" />`,
          `<meta property="og:description" content="${esc(details)}" />`,
          `<meta property="og:image" content="${esc(imageUrl)}" />`,
          `<meta property="og:image:secure_url" content="${esc(imageUrl)}" />`,
          `<meta property="og:image:type" content="image/jpeg" />`,
          `<meta property="og:image:width" content="1200" />`,
          `<meta property="og:image:height" content="630" />`,
          `<meta name="twitter:card" content="summary_large_image" />`,
          `<meta name="twitter:title" content="${esc(ogTitle)}" />`,
          `<meta name="twitter:description" content="${esc(details)}" />`,
          `<meta name="twitter:image" content="${esc(imageUrl)}" />`
        ].join('\n    ');

        html = html.replace(/<title>.*?<\/title>/i, `<title>${esc(ogTitle)}</title>`);
        html = html.replace('</head>', `    ${metaTags}\n  </head>`);
      }
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(html);
  } catch (err) {
    console.error('OG /tcg/card/:cardId error:', err);
    return res.sendFile(indexPath);
  }
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'dist', 'index.html'));
});

// ⚡ Direct start for PM2 cluster or standalone execution
start();

// Graceful shutdown
const shutdown = async (signal) => {
  logger.info({ event: 'shutdown_initiated', signal });
  maintenanceMode = true;

  if (server) {
    server.close((err) => {
      if (err) logger.error({ event: 'server_close_error', error: err.message });
      else logger.info({ event: 'http_server_closed' });
    });
  }

  setTimeout(async () => {
    try {
      await mongoose.connection.close(false);
      logger.info({ event: 'mongodb_closed' });
    } catch (err) {
      logger.error({ event: 'mongodb_close_error', error: err.message });
    }
    logger.info({ event: 'shutdown_complete' });
    process.exit(0);
  }, 8000);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => logger.error({ event: 'unhandled_rejection', reason }));

