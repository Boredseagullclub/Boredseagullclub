const express = require('express');
const router = express.Router();
const xrpl = require('xrpl');
const { ethers } = require('ethers');
const axios = require('axios');
const mongoose = require('mongoose');

const RPC_POOL = {
  XDC: 'https://rpc.xdc.org',
  FLARE: 'https://flare-api.flare.network/ext/C/rpc',
  STELLAR: 'https://horizon.stellar.org',
  HEDERA: 'https://mainnet.hashio.io/api'
};

const XDC_FALLBACKS = [
  'https://rpc.xdc.org',
  'https://rpc1.xinfin.network',
  'https://rpc.xdcrpc.com'
];

const FLARE_FALLBACKS = [
  'https://flare-api.flare.network/ext/C/rpc',
  'https://flare.rpc.thirdweb.com',
  'https://rpc.au.cc/flare'
];

const HEDERA_FALLBACKS = [
  'https://mainnet.hashio.io/api'
];

const REGISTRY = {
  // 🦅 1. XRPL AMM Accounts
  SGC_XRPL_AMM: 'r9PmYJ2woapLpLaMEHqEBhB1a9wQXKhnLT',
  SGH_XRPL_AMM: 'r3EUeFhi8RnaEjuW7sDNP78AHKmG6VJH44',
  SGH_RLUSD_AMM: 'rKh15hEFgYPz4bmjUkwhs1LFBkS6Jz3qkC',

  // 🦅 2. XDC AMM Pool Contract & WXDC-USD Pool
  SGC_XDC_POOL: '0x1c55eba3bb492d2e3af4eb3a9308b8046d7e4ccb',
  XDC_USD_POOL: '0x29f804974da123e8e48acb107be76b9f2ce1b408',

  // 🦅 3. Flare AMM Pool Contract & FLR-USD Pool
  SGC_FLR_POOL: '0x42ee196a26ffea3a66d6180fe84bbc43cfa63bb8',
  SGC_FLR_TOKEN: '0x495dafa49ed19f3bfc3ddeb7e048f20ff149778f',
  FLR_USD_POOL: '0x3bc1ecbcd645e525508c570a0ff04480a5614a86',

  // 🦅 4. Stellar Native AMM Pool ID & XLM-USDC Pool ID
  SGH_XLM_POOL_ID: 'a65f8aa88eaee9de6d5f40421e45a76ed6545de7815434646523869745907c05',
  XLM_USD_POOL_ID: 'LCSGRVA5R2NY6PDSBFSRMCFXJN63PLEZKLOK4DG7ESDR2HM4PMAIQQUG',

  // 🦅 5. Hedera Native Pool Configurations & HBAR-USD Pool Hex
  SGH_HBAR_NATIVE_POOL: '0.0.3116733',
  SGH_HBAR_TOKEN_HEX: '0x00000000000000000000000000000000002f8a24',
  HBAR_USD_POOL_HEX: '0x00000000000000000000000000000000003c3f99'
};

const xdcProvider = new (ethers.JsonRpcProvider || ethers.providers.JsonRpcProvider)(RPC_POOL.XDC, { chainId: 50, name: 'xdc' }, { staticNetwork: true });
const flrProvider = new (ethers.JsonRpcProvider || ethers.providers.JsonRpcProvider)(RPC_POOL.FLARE, { chainId: 14, name: 'flare' }, { staticNetwork: true });
const hbarProvider = new (ethers.JsonRpcProvider || ethers.providers.JsonRpcProvider)(RPC_POOL.HEDERA, { chainId: 295, name: 'hedera' }, { staticNetwork: true });

function hederaIdToHex(idString) {
  const parts = idString.split('.');
  if (parts.length !== 3) return idString;
  const num = parseInt(parts[2], 10);
  const hex = num.toString(16).padStart(40, '0');
  return `0x${hex}`;
}

const AMM_PAIR_ABI = [
  "function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)",
  "function token0() external view returns (address)"
];

// Server-Friendly highly available public fallback with redundant no-auth exchange routing
async function fetchL1MarketFallback(symbol) {
  const sym = symbol.toUpperCase();
  
  // Primary Fallback: MEXC (Highly permissive public API, doesn't block DO datacenters)
  try {
    const res = await axios.get(`https://api.mexc.com/api/v3/ticker/price?symbol=${sym}USDT`, { timeout: 2000 });
    if (res.data && res.data.price) return parseFloat(parseFloat(res.data.price).toFixed(6));
  } catch (e) {}

  // Secondary Fallback: KuCoin (Robust API with no US geo-blocks on public endpoints)
  try {
    const res = await axios.get(`https://api.kucoin.com/api/v1/market/orderbook/level1?symbol=${sym}-USDT`, { timeout: 2000 });
    if (res.data && res.data.data && res.data.data.price) return parseFloat(parseFloat(res.data.data.price).toFixed(6));
  } catch (e) {}
  
  // Tertiary Fallback: Gate.io
  try {
    const res = await axios.get(`https://api.gateio.ws/api/v4/spot/tickers?currency_pair=${sym}_USDT`, { timeout: 2000 });
    if (res.data && res.data[0] && res.data[0].last) return parseFloat(parseFloat(res.data[0].last).toFixed(6));
  } catch (e) {}

  return 0;
}

async function fetchCurrentLedgerPrices() {
  const db = mongoose.connection.db;
  const stamp = new Date();

  const liveMatrix = {
    SGC_XRP: 0.00006400,
    SGH_XRP: 0.0000000173,
    SGC_XDC: 0.00001921,
    SGC_FLR: 0.00000763,
    SGH_XLM: 0.0000000038,
    SGH_HBAR: 0.0000000019,
    SGH_USD: 0.00,
    SGC_USD: 0.00,
    XRP_USD: 0.00,
    XLM_USD: 0.00,
    HBAR_USD: 0.00,
    XDC_USD: 0.00,
    FLR_USD: 0.00
  };

  try {
    if (db) {
      const lastEntry = await db.collection('price_history').find({}).sort({ timestamp: -1 }).limit(1).toArray();
      if (lastEntry.length > 0) {
        Object.keys(liveMatrix).forEach(key => {
          // Force the system to bypass the database cache for L1 USD prices so you don't load old ghost data
          if (['XLM_USD', 'HBAR_USD', 'XDC_USD', 'FLR_USD'].includes(key)) return;
          if (lastEntry[0][key] > 0) liveMatrix[key] = lastEntry[0][key];
        });
      }
    }
  } catch (e) {}

  // =========================================================================
  // 🦅 1. NATIVE XRPL AMM POOL QUERIES
  // =========================================================================
  const XRPL_NODES = ["wss://xrplcluster.com", "wss://xrpl.ws"];
  for (const nodeUrl of XRPL_NODES) {
    const xrplClient = new xrpl.Client(nodeUrl);
    try {
      await xrplClient.connect();

      try {
        const sgcAmmInfo = await xrplClient.request({ command: "amm_info", amm_account: REGISTRY.SGC_XRPL_AMM });
        const amount = sgcAmmInfo.result.amm.amount;
        const amount2 = sgcAmmInfo.result.amm.amount2;
        const xrpDrops = typeof amount === 'string' ? parseFloat(amount) : parseFloat(amount2);
        const tokenValue = typeof amount === 'object' ? parseFloat(amount.value) : parseFloat(amount2.value);
        if (tokenValue > 0 && xrpDrops > 0) liveMatrix.SGC_XRP = parseFloat(((xrpDrops / 1000000) / tokenValue).toFixed(8));
      } catch (e) {}

      try {
        const sghAmmInfo = await xrplClient.request({ command: "amm_info", amm_account: REGISTRY.SGH_XRPL_AMM });
        const amount = sghAmmInfo.result.amm.amount;
        const amount2 = sghAmmInfo.result.amm.amount2;
        const xrpDrops = typeof amount === 'string' ? parseFloat(amount) : parseFloat(amount2);
        const tokenValue = typeof amount === 'object' ? parseFloat(amount.value) : parseFloat(amount2.value);
        if (tokenValue > 0 && xrpDrops > 0) liveMatrix.SGH_XRP = parseFloat(((xrpDrops / 1000000) / tokenValue).toFixed(11));
      } catch (e) {}

      try {
        const rlusdAmmInfo = await xrplClient.request({ 
          command: "amm_info", 
          asset: { currency: "53656167756C6C43617368000000000000000000", issuer: "rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK" },
          asset2: { currency: "524C555344000000000000000000000000000000", issuer: "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De" }
        });
        const amount = rlusdAmmInfo.result.amm.amount;
        const amount2 = rlusdAmmInfo.result.amm.amount2;
        const amt1IsRlusd = typeof amount === 'object' && amount.currency === '524C555344000000000000000000000000000000';
        const rlusdObj = amt1IsRlusd ? amount : amount2;
        const sghObj = amt1IsRlusd ? amount2 : amount;
        const rlusdValue = parseFloat(rlusdObj.value);
        const sghValue = parseFloat(sghObj.value);
        if (sghValue > 0 && rlusdValue > 0) {
          liveMatrix.SGH_USD = parseFloat((rlusdValue / sghValue).toFixed(12));
        }
      } catch (e) {}

      if (liveMatrix.SGH_USD > 0 && liveMatrix.SGH_XRP > 0) {
        liveMatrix.XRP_USD = parseFloat((liveMatrix.SGH_USD / liveMatrix.SGH_XRP).toFixed(4));
        if (liveMatrix.SGC_XRP > 0) {
          liveMatrix.SGC_USD = parseFloat((liveMatrix.SGC_XRP * liveMatrix.XRP_USD).toFixed(6));
        }
      }

      await xrplClient.disconnect();
      break; 
    } catch (e) {
      if (xrplClient.isConnected()) await xrplClient.disconnect();
    }
  }

  // =========================================================================
  // 🦅 2. XDC NATIVE AMM CONTRACT EXTRACTION
  // =========================================================================
  for (const rpcUrl of XDC_FALLBACKS) {
    try {
      const fallbackProvider = new ethers.JsonRpcProvider(rpcUrl, { chainId: 50, name: 'xdc' }, { staticNetwork: true });
      const poolContract = new ethers.Contract(REGISTRY.SGC_XDC_POOL, AMM_PAIR_ABI, fallbackProvider);
      const reserves = await poolContract.getReserves();
      const r0 = parseFloat(reserves[0]);
      const r1 = parseFloat(reserves[1]);
      if (r0 > 0 && r1 > 0) {
        liveMatrix.SGC_XDC = parseFloat((r0 / r1).toFixed(8));
        break; 
      }
    } catch (e) {}
  }

  // =========================================================================
  // 🦅 3. FLARE NETWORKS LIVE CONTRACT EXTRACTION
  // =========================================================================
  for (const rpcUrl of FLARE_FALLBACKS) {
    try {
      const fallbackProvider = new ethers.JsonRpcProvider(rpcUrl, { chainId: 14, name: 'flare' }, { staticNetwork: true });
      const flrContract = new ethers.Contract(REGISTRY.SGC_FLR_POOL, AMM_PAIR_ABI, fallbackProvider);
      const reserves = await flrContract.getReserves();
      const t0 = await flrContract.token0();
      const r0 = parseFloat(reserves[0]);
      const r1 = parseFloat(reserves[1]);
      if (r0 > 0 && r1 > 0) {
        if (t0.toLowerCase() === REGISTRY.SGC_FLR_TOKEN.toLowerCase()) {
          liveMatrix.SGC_FLR = parseFloat((r1 / r0).toFixed(8));
        } else {
          liveMatrix.SGC_FLR = parseFloat((r0 / r1).toFixed(8));
        }
        break;
      }
    } catch (e) {}
  }

  // =========================================================================
  // 🦅 4. STELLAR DECENTRALIZED DEX NATIVE AMM LIQUIDITY RADAR
  // =========================================================================
  try {
    const url = `${RPC_POOL.STELLAR}/liquidity_pools/${REGISTRY.SGH_XLM_POOL_ID}`;
    const stellarRes = await axios.get(url, { timeout: 2000 });
    if (stellarRes.data?.reserves) {
      const reserves = stellarRes.data.reserves;
      const xlmReserve = reserves.find(r => r.asset.includes('native'));
      const tokenReserve = reserves.find(r => !r.asset.includes('native'));
      if (xlmReserve && tokenReserve) {
        const xlmAmount = parseFloat(xlmReserve.amount);
        const tokenAmount = parseFloat(tokenReserve.amount);
        if (tokenAmount > 0) liveMatrix.SGH_XLM = parseFloat((xlmAmount / tokenAmount).toFixed(11));
      }
    }
  } catch (e) {}

  // =========================================================================
  // 🦅 5. HEDERA REAL-TIME EVM SMART CONTRACT READER
  // =========================================================================
  try {
    const computedPoolHex = hederaIdToHex(REGISTRY.SGH_HBAR_NATIVE_POOL);
    const hbarContract = new ethers.Contract(computedPoolHex, AMM_PAIR_ABI, hbarProvider);
    const reserves = await hbarContract.getReserves();
    const t0 = await hbarContract.token0();
    const r0 = parseFloat(reserves[0]);
    const r1 = parseFloat(reserves[1]);
    if (r0 > 0 && r1 > 0) {
      if (t0.toLowerCase() === REGISTRY.SGH_HBAR_TOKEN_HEX.toLowerCase()) {
        liveMatrix.SGH_HBAR = parseFloat((r1 / r0).toFixed(11));
      } else {
        liveMatrix.SGH_HBAR = parseFloat((r0 / r1).toFixed(11));
      }
    }
  } catch (e) {}

  // =========================================================================
  // 🦅 6. INDIVIDUAL NATIVE L1 DIRECT USD PRICE EXTRACTION (WITH ROBUST FAILOVERS)
  // =========================================================================
  
  // 1. Stellar XLM-USDC
  try {
    const stellarXlmRes = await axios.get(`${RPC_POOL.STELLAR}/liquidity_pools/${REGISTRY.XLM_USD_POOL_ID}`, { timeout: 2000 });
    if (stellarXlmRes.data?.reserves) {
      const resv = stellarXlmRes.data.reserves;
      const xlmReserve = resv.find(r => r.asset.includes('native'));
      const usdReserve = resv.find(r => !r.asset.includes('native'));
      if (xlmReserve && usdReserve) {
        const xlmAmt = parseFloat(xlmReserve.amount);
        const usdAmt = parseFloat(usdReserve.amount);
        if (xlmAmt > 0 && usdAmt > 0) liveMatrix.XLM_USD = parseFloat((usdAmt / xlmAmt).toFixed(6));
      }
    }
  } catch (e) {}
  
  // If standard pool read failed, use the fallback
  if (liveMatrix.XLM_USD === 0) {
    const fallbackXlm = await fetchL1MarketFallback('XLM');
    if (fallbackXlm > 0) liveMatrix.XLM_USD = fallbackXlm;
  }

  // 2. Individual EVM V2/V3 Pool Fetcher with Network Fallback
  async function fetchIndividualEvmPrice(provider, poolAddress, isV3 = false, symbolFallback) {
    try {
      if (isV3) {
        const v3Abi = ["function slot0() external view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool)"];
        const contract = new ethers.Contract(poolAddress, v3Abi, provider);
        const slot0 = await contract.slot0();
        const sqrtPriceX96 = slot0.sqrtPriceX96;
        if (sqrtPriceX96 && sqrtPriceX96 > 0n) {
          let price = (Number(sqrtPriceX96) / (2 ** 96)) ** 2 * 1e12; 
          if (price > 10000) price = 1 / price;
          return parseFloat(price.toFixed(6));
        }
      } else {
        const v2Abi = ["function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32)"];
        const contract = new ethers.Contract(poolAddress, v2Abi, provider);
        const reserves = await contract.getReserves();
        const r0 = parseFloat(reserves[0]);
        const r1 = parseFloat(reserves[1]);
        if (r0 > 0 && r1 > 0) {
          let p0 = (r1 / 1e6) / (r0 / 1e18);
          let p1 = (r0 / 1e6) / (r1 / 1e18);
          if (p0 > 0.0001 && p0 < 10000) return parseFloat(p0.toFixed(6));
          if (p1 > 0.0001 && p1 < 10000) return parseFloat(p1.toFixed(6));
        }
      }
    } catch (err) {}
    
    // If the node rejects the contract read, fetch the asset's active baseline market price
    return await fetchL1MarketFallback(symbolFallback);
  }

  const hbarPrice = await fetchIndividualEvmPrice(hbarProvider, REGISTRY.HBAR_USD_POOL_HEX, false, 'HBAR');
  if (hbarPrice > 0) liveMatrix.HBAR_USD = hbarPrice;

  const xdcPrice = await fetchIndividualEvmPrice(xdcProvider, REGISTRY.XDC_USD_POOL, false, 'XDC');
  if (xdcPrice > 0) liveMatrix.XDC_USD = xdcPrice;

  const flrPrice = await fetchIndividualEvmPrice(flrProvider, REGISTRY.FLR_USD_POOL, true, 'FLR');
  if (flrPrice > 0) liveMatrix.FLR_USD = flrPrice;

  return { timestamp: stamp, ...liveMatrix };
}

function startBackgroundDataLogging() {
  console.log("🦅 RATIO RECORDER ARCHIVE: Automated 24/7 background ledger loop initialized.");
  setInterval(async () => {
    try {
      const db = mongoose.connection.db;
      if (!db) return;
      const snapshot = await fetchCurrentLedgerPrices();
      await db.collection('price_history').insertOne(snapshot);
    } catch (err) {}
  }, 60000);
}

router.get('/live-matrix', async (req, res) => {
  const db = mongoose.connection.db;
  if (req.query.historical === 'true' && db) {
    try {
      const historyDocs = await db.collection('price_history').find({}).sort({ timestamp: -1 }).limit(60).toArray();
      if (historyDocs.length > 0) return res.json({ success: true, history: historyDocs });
    } catch (e) {}
  }

  try {
    const freshPayload = await fetchCurrentLedgerPrices();

       // 🦅 24-HOUR PERCENTAGE CHANGE ENGINE
    let changes = {};
    if (db) {
      const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const validL1Filter = {
        XLM_USD: { $gte: 0.05, $lte: 2.0 },
        HBAR_USD: { $gte: 0.01, $lte: 2.0 },
        XDC_USD: { $gte: 0.005, $lte: 1.0 }
      };

      // 1. Find the closest clean price snapshot from ~24 hours ago
      let pastDocs = await db.collection('price_history')
        .find({ timestamp: { $lte: oneDayAgo }, ...validL1Filter })
        .sort({ timestamp: -1 })
        .limit(1)
        .toArray();

      // 2. If no 24h record exists yet, grab the oldest VALID record
      if (pastDocs.length === 0) {
        pastDocs = await db.collection('price_history')
          .find(validL1Filter)
          .sort({ timestamp: 1 })
          .limit(1)
          .toArray();
      }

      // 3. Calculate % change for every asset
      if (pastDocs.length > 0) {
        const baseline = pastDocs[0];
        Object.keys(freshPayload).forEach(key => {
          if (typeof freshPayload[key] === 'number') {
            if (baseline[key] && baseline[key] > 0) {
              const change = ((freshPayload[key] - baseline[key]) / baseline[key]) * 100;
              changes[key] = parseFloat(change.toFixed(2));
            } else {
              changes[key] = 0;
            }
          }
        });
      }
    }


    return res.json({
      success: true,
      pairs: freshPayload,
      changes: changes, // Inject the new 24h deltas here
      timestamp: freshPayload.timestamp
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});



module.exports = { router, startBackgroundDataLogging };
