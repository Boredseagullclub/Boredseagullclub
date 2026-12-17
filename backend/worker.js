require('dotenv').config();
const mongoose = require('mongoose');
const cron = require('node-cron');
const Redis = require('ioredis');
const { default: Redlock } = require('redlock');
const crypto = require('crypto');
global.crypto = crypto;
const axios = require('axios');

const { ethers } = require('ethers');
const xrpl = require('xrpl');
const EnterpriseTransaction = require('../models/Transaction');
const { syncMarketPrices } = require('./marketIndexer');
const { performFullAudit } = require('./reconciler');
const { runConfirmationCycle: runConfirmationEngine } = require('../services/ConfirmationEngine');
const { triggerGlobalEcosystemSync } = require('../holderindexer');


// Safe fallback stubs for batch pollers if listener files aren't exporting them yet
// ⚡ THE FIX: Active REST Pollers to catch missed blocks when websockets drop
const pollXrplBatch = async () => {
    try {
        // Use JSON-RPC to avoid opening a new websocket every 10 seconds
        const rpcUrl = 'https://s2.ripple.com:51234';
        const issuers = ['rnqiA8vuNriU9pqD1ZDGFH8ajQBL25Wkno', 'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK'];

        for (const account of issuers) {
            const res = await axios.post(rpcUrl, {
                method: "account_tx",
                params: [{ account, limit: 20 }]
            });
            const txs = res.data?.result?.transactions || [];
            for (const tx of txs) await processAndSaveTx(tx);
        }
    } catch (err) {
        logger.error({ module: 'Poller', event: 'xrpl_catchup_error', error: err.message });
    }
};

const pollStellarBatch = async () => {
    try {
        const res = await axios.get(`${STELLAR_HORIZON_URL}/payments?asset=${STELLAR_ASSET_CODE}:${SEAGULL_CASH_ISSUER}&limit=20&order=desc`);
        const records = res.data?._embedded?.records || [];
        for (const op of records) await processAndSaveStellarPayment(op);
    } catch (err) {
        logger.error({ module: 'Poller', event: 'stellar_catchup_error', error: err.message });
    }
};

const pollHederaBatch = async () => {
    try {
        const res = await axios.get(`${HEDERA_MIRROR_URL}/api/v1/transactions?cryptoTransfer.tokenid=${HBAR_TOKEN_ID}&limit=20&order=desc`);
        const transactions = res.data?.transactions || [];
        for (const tx of transactions) await processAndSaveHederaTransaction(tx);
    } catch (err) {
        logger.error({ module: 'Poller', event: 'hedera_catchup_error', error: err.message });
    }
};

// ⚡ THE FIX: Active REST Poller to catch missed XDC blocks when websockets zombie out
const pollEvmBatch = async () => {
    try {
        // --- XDC REST CATCH-UP ---
        const xdcBlockHex = await rpcCall('eth_blockNumber', []);
        const xdcBlockNum = parseInt(xdcBlockHex, 16);

        // Grab the last 50 blocks to catch anything the websocket missed
        const xdcLogs = await rpcCall('eth_getLogs', [{
            fromBlock: `0x${(xdcBlockNum - 50).toString(16)}`,
            toBlock: xdcBlockHex,
            address: XDC_CONTRACT_ADDRESS,
            topics: [TRANSFER_EVENT_TOPIC]
        }]);

        for (const log of xdcLogs) {
            const txHash = log.transactionHash;
            const txTimestamp = await getBlockTimestamp(log.blockNumber);
            const sender = log.topics[1] ? 'xdc' + log.topics[1].slice(26).toLowerCase() : 'N/A';
            const destination = log.topics[2] ? 'xdc' + log.topics[2].slice(26).toLowerCase() : 'N/A';
            const amount = (Number(BigInt(log.data || 0)) / 1e18).toString();
            const uniqueKey = `${txHash}-${destination}-${amount}`;

            // 🚀 THE FIX: Check the actual smart contract function call to tag Liquidity & Swaps in the REST Poller
            let txType = 'token_transfer';
            try {
                const txDetails = await rpcCall('eth_getTransactionByHash', [txHash]);
                if (txDetails && txDetails.input && txDetails.input.length >= 10) {
                    const methodId = txDetails.input.slice(0, 10).toLowerCase();
                    if (EVM_DEX_SIGNATURES[methodId]) {
                        txType = EVM_DEX_SIGNATURES[methodId];
                    }
                }
            } catch (e) {}

            const result = await EnterpriseTransaction.updateOne(
                { hash: uniqueKey },
                { $set: { chain: 'XDC', hash: uniqueKey, ledgerIndex: parseInt(log.blockNumber, 16), type: txType, status: 'SUCCESS', timestamp: txTimestamp, sender, destination, amount, currency: ASSET_CODE, issuer: XDC_CONTRACT_ADDRESS, nftTokenId: null, uri: null, memos: [], rawPayload: log }},
                { upsert: true }
            );

            // Emit to UI instantly if it's a block the websocket missed
            if (result.upsertedCount > 0 && ioEmitter) {
                ioEmitter.to('feed_ALL').emit('new_transaction', { hash: uniqueKey, type: txType, amount, currency: ASSET_CODE, chain: 'XDC', status: 'SUCCESS', timestamp: txTimestamp.toUTCString(), nftTokenId: null, uri: null, rawPayload: log });
            }
        }
    } catch (err) {
        logger.error({ module: 'Poller', event: 'evm_catchup_error', error: err.message });
    }
};




const { lastAuditStatusGauge } = require('../services/metrics');
const logger = require('../logger');

// ⚡ STELLAR ASSET HISTORY & LIVE SSE STREAM WORKER SERVICE
const STELLAR_HORIZON_URL = 'https://horizon.stellar.org';
const SEAGULL_CASH_ISSUER = 'GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7';
const STELLAR_ASSET_CODE = 'SeagullCash';

const HEDERA_MIRROR_URL = 'https://mainnet-public.mirrornode.hedera.com';
const HBAR_TOKEN_ID = '0.0.3115556';
const HBAR_CONTRACT_ADDRESS = '0x00000000000000000000000000000000002f8a24';
const HBAR_ASSET_CODE = 'SeagullCash';
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const XDC_RPC_URL = 'https://erpc.xinfin.network';
const XDC_CONTRACT_ADDRESS = '0xd38109F587bd0326CAd60a18CF3C1ECD546809a6';
const ASSET_CODE = 'SeagullCoin';
const TRANSFER_EVENT_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const START_BLOCK = 75000000;

const FLR_RPC_URL = 'https://flare-api.flare.network/ext/C/rpc';
const FLR_CONTRACT_ADDRESS = '0x495daFA49eD19f3bFC3ddeb7e048f20ff149778f';
const FLR_START_BLOCK = 50000000;

// Common Uniswap V2 / XSwap Router Method IDs
const EVM_DEX_SIGNATURES = {
    '0xf305d719': 'Add Liquidity',
    '0xe8e33700': 'Add Liquidity',
    '0xbaa2abde': 'Remove Liquidity',
    '0x02751cec': 'Remove Liquidity',
    '0x38ed1739': 'Swap',
    '0x7ff36ab5': 'Swap',
    '0x18cbafe5': 'Swap',
    '0x5c11d795': 'Swap'
};


const criticalEnvVars = ['MONGO_URI', 'XRP_HOT_WALLET_SEED', 'XDC_HOT_WALLET_KEY', 'FLR_HOT_WALLET_KEY', 'XLM_HOT_WALLET_SECRET', 'HBAR_HOT_WALLET_KEY'];
criticalEnvVars.forEach(key => {
  if (!process.env[key]) {
    logger.fatal({ event: 'worker_missing_env', key });
    process.exit(1);
  }
});

let isShuttingDown = false;
const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
const redlock = new Redlock([redis], {
  driftFactor: 0.02,
  retryCount: 3,
  retryDelay: 200,
  retryJitter: 100,
  automaticExtensionThreshold: 500
});

const { Emitter } = require('@socket.io/redis-emitter');

// Bind the Redis client to the Socket.io Redis Emitter
const ioEmitter = new Emitter(redis);
console.log("⚡ Redis Emitter initialized for live worker broadcasting");


// 🎯 CRITICAL ECOSYSTEM REGISTRY (Strict Whitelist: Tokens & Collections Only)
const COLLECTION_REGISTRY = [
    { name: 'GENESIS', issuer: 'rftc7W745AzRikYjWDn669nCE4CNNttzcz', taxon: 23173 },
    { name: '2ND_EDITION', issuer: 'rnCVggVUH7F76JBKNEEASZB8QahfYzc6fT', taxon: 148407461 },
    { name: '3RD_EDITION', issuer: 'rKoREYA3cFXPbAUtfj1Y2duMMymuWpuNDE', taxon: 3 },
    { name: 'MANSIONS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 0 },
    { name: 'BUSINESS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 3 },
    { name: 'APARTMENTS', issuer: 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55', taxon: 2 },
    { name: 'HERON', issuer: 'rKoREYA3cFXPbAUtfj1Y2duMMymuWpuNDE', taxon: 1 },
    { name: 'SEAGULLVERSE', issuer: 'rnCVggVUH7F76JBKNEEASZB8QahfYzc6fT', taxon: 2 }
];

const TOKEN_CONFIGS = {
    'SeagullCoin': {
        issuer: 'rnqiA8vuNriU9pqD1ZDGFH8ajQBL25Wkno',
        hex: '53656167756C6C436F696E000000000000000000'
    },
    'SeagullCash': {
        issuer: 'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK',
        hex: '53656167756C6C43617368000000000000000000'
    }
};

function parseCurrencyCode(currencyField) {
    if (!currencyField || currencyField === 'XRP') return 'XRP';
    if (currencyField.length === 40) {
        try {
            return Buffer.from(currencyField, 'hex').toString('utf8').replace(/\0/g, '').trim();
        } catch (e) {
            return 'UNKNOWN';
        }
    }
    return currencyField;
}

function parseMemos(memosArray) {
    if (!Array.isArray(memosArray)) return [];
    return memosArray.map(m => {
        const memoData = m.Memo?.MemoData;
        const memoType = m.Memo?.MemoType;
        return {
            type: memoType ? Buffer.from(memoType, 'hex').toString('utf8') : null,
            data: memoData ? Buffer.from(memoData, 'hex').toString('utf8') : null
        };
    });
}



// ⚡ INGESTION PROCESSOR & WHITELIST FILTER
async function processAndSaveTx(txItem) {
    if (!txItem) return;

    const tx = txItem.transaction || txItem.tx_json || txItem.tx || txItem;
    const meta = txItem.meta || txItem.metaData;
    const hash = txItem.transaction?.hash || txItem.hash || tx?.hash;

    if (!tx || !hash) return;

    let matchedAssetType = null;
    let detectedAmount = '0';
    let detectedCurrency = 'XRP';
    let detectedIssuer = '';
    let nftTokenId = null;
    let assetUri = null;

    const sender = tx.Account;
    const destination = tx.Destination || tx.Target || tx.Owner || 'N/A';
    const decodedMemos = parseMemos(tx.Memos);

        // 🚀 THE FIX: Check all possible XRPL fields where a token object can hide
    const potentialTokenObjects = [
        tx.Amount,
        tx.DeliverMax,
        tx.LimitAmount, // Catches TrustSet
        tx.TakerGets,   // Catches DEX OfferCreate
        tx.TakerPays    // Catches DEX OfferCreate
    ].filter(obj => typeof obj === 'object' && obj !== null);

    for (const amtObj of potentialTokenObjects) {
        const currField = amtObj.currency;
        const issuerField = amtObj.issuer;
        const decodedCurr = parseCurrencyCode(currField);

        for (const [tokenName, config] of Object.entries(TOKEN_CONFIGS)) {
            if (
                issuerField === config.issuer &&
                (currField === config.hex || decodedCurr === tokenName)
            ) {
                matchedAssetType = tokenName;
                detectedCurrency = tokenName;
                detectedAmount = amtObj.value || '0';
                detectedIssuer = config.issuer;
                break;
            }
        }
        // If we found a match in one of the fields, stop checking the others
        if (matchedAssetType) break;
    }


    if (['NFTokenMint', 'NFTokenCreateOffer', 'NFTokenAcceptOffer'].includes(tx.TransactionType)) {
        const nftIssuer = tx.Issuer || sender;
        const txTaxon = tx.NFTokenTaxon !== undefined ? tx.NFTokenTaxon : tx.NFToken?.NFTokenTaxon;

        const collectionMatch = COLLECTION_REGISTRY.find(col =>
            col.issuer === nftIssuer &&
            (col.taxon === undefined || txTaxon === col.taxon || tx.Taxon === col.taxon)
        );

        if (collectionMatch) {
            matchedAssetType = collectionMatch.name;
            detectedCurrency = collectionMatch.name;
            detectedIssuer = nftIssuer;
            nftTokenId = tx.NFTokenID || null;
            assetUri = tx.URI ? Buffer.from(tx.URI, 'hex').toString('utf8') : null;
        }
    }

    if (!matchedAssetType) return;

    try {
        const rawTimestamp = txItem.date || tx.date;
        const parsedTimestamp = rawTimestamp ? new Date((rawTimestamp + 946684800) * 1000) : new Date();

        await EnterpriseTransaction.updateOne(
            { hash: hash },
            {
                $set: {
                    chain: 'XRPL',
                    hash: hash,
                    ledgerIndex: tx.ledger_index || txItem.ledger_index,
                    type: tx.TransactionType,
                    status: (meta?.TransactionResult) === 'tesSUCCESS' ? 'SUCCESS' : 'FAILED',
                    timestamp: parsedTimestamp,
                    sender: sender,
                    destination: destination,
                    amount: detectedAmount,
                    currency: detectedCurrency,
                    issuer: detectedIssuer,
                    nftTokenId: nftTokenId,
                    uri: assetUri,
                    memos: decodedMemos,
                    rawPayload: txItem
                }
            },
            { upsert: true }
        );
           // 🚀 LIVE STREAM HOOK: Shouts to all connected Express PM2 workers via Redis
        if (ioEmitter) {
            ioEmitter.to('feed_ALL').emit('new_transaction', {
                hash: hash,
                type: tx.TransactionType,
                amount: detectedAmount,
                currency: detectedCurrency,
                chain: 'XRPL',
                status: (meta?.TransactionResult) === 'tesSUCCESS' ? 'SUCCESS' : 'FAILED',
                timestamp: parsedTimestamp.toUTCString(),
                nftTokenId: nftTokenId,
                uri: assetUri,
                rawPayload: txItem
            });
        }

        logger.info({ module: 'LiveStream', event: 'indexed', currency: detectedCurrency, type: tx.TransactionType, hash });
    } catch (err) {
        logger.error({ module: 'LiveStream', event: 'db_error', error: err.message });
    }
}

// ⚡ PERSISTENT LIVE XRPL WEBSOCKET STREAM
async function startLiveXrplStream() {
  const WS_URL = process.env.XRPL_WS_URL || 'wss://s2.ripple.com';

  while (!isShuttingDown) {
    let client;
    try {
      client = new xrpl.Client(WS_URL, { connectionTimeout: 10000 });
      await client.connect();
      logger.info({ module: 'LiveStream', event: 'websocket_connected' });

      client.on('transaction', async (txItem) => {
        if (isShuttingDown) return;
        try {
          await processAndSaveTx(txItem);
        } catch (err) {
          logger.error({ module: 'LiveStream', event: 'tx_processing_error', error: err.message });
        }
      });

      await client.request({ command: "subscribe", streams: ["transactions"] });

      await new Promise((resolve, reject) => {
        client.on('error', reject);
        client.on('close', () => reject(new Error('WebSocket connection closed')));
      });

    } catch (err) {
      logger.warn({ module: 'LiveStream', event: 'websocket_disconnected', error: err.message });
      if (client && client.isConnected()) {
        try { await client.disconnect(); } catch (e) {}
      }
      if (!isShuttingDown) {
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }
  }
}


async function processAndSaveStellarPayment(opData) {
    if (!opData) return;
    const opId = opData.id; // Unique operation ID
    const hash = opData.transaction_hash;
    if (!opId || !hash) return;

    try {
        const txResponse = await axios.get(`${STELLAR_HORIZON_URL}/transactions/${hash}`);
        const txData = txResponse.data;

        const createdAt = txData.created_at ? new Date(txData.created_at) : new Date();
        const ledger = txData.ledger;
        const sender = opData.source_account || txData.source_account;

        let destination = opData.to || opData.destination || opData.account || 'N/A';
        let detectedAmount = opData.amount || opData.starting_balance || '0';

        const memoType = txData.memo_type || 'none';
        const memoValue = txData.memo || null;
        const decodedMemos = memoType !== 'none' ? [{ type: memoType, data: memoValue }] : [];

        const isSuccessful = opData.transaction_successful === true || txData?.successful === true;

        const result = await EnterpriseTransaction.updateOne(
            { hash: `${hash}-${opId}` }, // Unique composite key prevents operation collisions
            {
                $set: {
                    chain: 'STELLAR',
                    hash: hash, // Keep the main transaction hash accessible for explorers
                    operationId: opId,
                    ledgerIndex: ledger,
                    type: opData.type || 'payment',
                    status: isSuccessful ? 'SUCCESS' : 'FAILED',
                    timestamp: createdAt,
                    sender: sender,
                    destination: destination,
                    amount: detectedAmount,
                    currency: STELLAR_ASSET_CODE,
                    issuer: SEAGULL_CASH_ISSUER,
                    nftTokenId: null,
                    uri: memoType === 'text' ? memoValue : null,
                    memos: decodedMemos,
                    rawPayload: { operation: opData, transaction: txData }
                }
            },
            { upsert: true }
        );

        if (result.upsertedCount > 0 || result.modifiedCount > 0) {
            console.log(`⚡ [Stellar Indexed] ${opData.type} | Hash: ${hash} -> Acct: ${destination}`);
        // 🚀 LIVE STREAM HOOK: Shouts to all connected Express PM2 workers via Redis
            if (ioEmitter) {
                ioEmitter.to('feed_ALL').emit('new_transaction', {
                    hash: hash,
                    type: opData.type || 'payment',
                    amount: detectedAmount,
                    currency: STELLAR_ASSET_CODE,
                    chain: 'STELLAR',
                    status: isSuccessful ? 'SUCCESS' : 'FAILED',
                    timestamp: createdAt.toUTCString(),
                    nftTokenId: null,
                    uri: memoType === 'text' ? memoValue : null,
                    rawPayload: { operation: opData, transaction: txData }
                });
            }
        }
    } catch (err) {
        console.error(`Stellar DB error for hash ${hash}:`, err.message);
    }
}

function startStellarLiveStream() {
    let lastCursor = 'now';
    async function pollLiveStream() {
        if (isShuttingDown) return;
        let streamRes = null;
        try {
            streamRes = await axios.get(`${STELLAR_HORIZON_URL}/payments?asset=${STELLAR_ASSET_CODE}:${SEAGULL_CASH_ISSUER}&cursor=${lastCursor}&order=asc`, {
                headers: { Accept: 'text/event-stream' },
                responseType: 'stream',
                timeout: 30000
            });

            streamRes.data.on('data', async (chunk) => {
                if (isShuttingDown) return;
                const lines = chunk.toString().split('\n');
                for (const line of lines) {
                    if (line.startsWith('data:')) {
                        try {
                            const opData = JSON.parse(line.replace('data:', '').trim());
                            if (opData && opData.paging_token) {
                                lastCursor = opData.paging_token;
                            }
                            await processAndSaveStellarPayment(opData);
                        } catch (e) {}
                    }
                }
            });

            streamRes.data.on('error', () => {
                try { streamRes.data.destroy(); } catch(e) {}
                setTimeout(pollLiveStream, 5000);
            });

            streamRes.data.on('close', () => {
                setTimeout(pollLiveStream, 5000);
            });
        } catch (err) {
            if (streamRes?.data) {
                try { streamRes.data.destroy(); } catch(e) {}
            }
            setTimeout(pollLiveStream, 10000);
        }
    }
    pollLiveStream();
}

async function processAndSaveHederaTransaction(tx) {
    if (!tx) return;
    const hash = tx.transaction_id;
    if (!hash) return;

    try {
        const timestamp = tx.consensus_timestamp ? new Date(parseFloat(tx.consensus_timestamp) * 1000) : new Date();

        // 🚀 HEDERA DECODE: Format raw Hedera types into clean Explorer tags
        let txType = 'Transfer';
        if (tx.name === 'CONTRACTCALL') txType = 'Contract Call';
        else if (tx.name === 'ETHEREUMTRANSACTION') txType = 'EVM Transaction';
        else if (tx.name === 'CRYPTOAPPROVEALLOWANCE') txType = 'Approve Allowance';

        // Check EVM input data if present to decode AMM Liquidity / Swap actions
        if (tx.evm_transaction && tx.evm_transaction.input && tx.evm_transaction.input.length >= 10) {
            const methodId = tx.evm_transaction.input.slice(0, 10).toLowerCase();
            if (EVM_DEX_SIGNATURES[methodId]) {
                txType = EVM_DEX_SIGNATURES[methodId];
            }
        }

        // 🚀 HEDERA STATUS: Pull exact revert reasons instead of generic 'FAILED'
        const hederaResult = tx.result || 'SUCCESS';
        const isSuccess = hederaResult.toUpperCase() === 'SUCCESS';
        const finalStatus = isSuccess ? 'SUCCESS' : hederaResult; // Captures 'CONTRACT_REVERT_EXECUTED'

        const tokenTransfers = tx.token_transfers?.filter(t => t.token_id === HBAR_TOKEN_ID) || [];

        // Helper function to keep MongoDB and socket emission DRY
        const emitHederaTx = async (key, type, status, sender, destination, amount) => {
            const result = await EnterpriseTransaction.updateOne(
                { hash: key },
                {
                    $set: {
                        chain: 'HBAR',
                        hash: key,
                        ledgerIndex: tx.block_number || 0,
                        type,
                        status,
                        timestamp,
                        sender,
                        destination,
                        amount,
                        currency: HBAR_ASSET_CODE,
                        issuer: HBAR_CONTRACT_ADDRESS,
                        nftTokenId: null,
                        uri: null,
                        memos: [],
                        rawPayload: { tx }
                    }
                },
                { upsert: true }
            );

            if (result.upsertedCount > 0 && ioEmitter) {
                ioEmitter.to('feed_ALL').emit('new_transaction', {
                    hash: key,
                    type,
                    amount,
                    currency: HBAR_ASSET_CODE,
                    chain: 'HBAR',
                        status,
                    timestamp: timestamp.toUTCString(),
                    nftTokenId: null,
                    uri: null,
                    rawPayload: { tx }
                });
            }
        };

        // 1. If tokens actually moved, map the exact amounts
        if (tokenTransfers.length > 0) {
            for (const transfer of tokenTransfers) {
                const sender = tx.payer_account_id || hash.split('-')[0] || 'N/A';
                const destination = transfer.account || 'N/A';
                const amount = (parseFloat(transfer.amount || 0) / 100000000).toString();
                const uniqueKey = `${hash}-${destination}-${amount}`;

                await emitHederaTx(uniqueKey, txType, finalStatus, sender, destination, amount);
                console.log(`⚡ [Hedera Indexed] ${txType} | Hash: ${hash} -> Amt: ${amount}`);
            }
        }
        // 2. Catch zero-value EVM calls, Pool interactions, Approvals, and Reverts
        else if (['Contract Call', 'EVM Transaction', 'Approve Allowance', 'Add Liquidity', 'Remove Liquidity', 'Swap'].includes(txType) || !isSuccess) {
            const sender = tx.payer_account_id || hash.split('-')[0] || 'N/A';
            const uniqueKey = `${hash}-contract-action`;

            await emitHederaTx(uniqueKey, txType, finalStatus, sender, HBAR_CONTRACT_ADDRESS, "0");
            console.log(`⚡ [Hedera Contract Action] ${txType} | Hash: ${hash} | Status: ${finalStatus}`);
        }

    } catch (err) {
        console.error(`Database error for hash ${hash}:`, err.message);
    }
}

async function startHederaGenesisEngine() {
    console.log("🗄️ Hedera Genesis Engine: Fetching token holder balances...");

    let balanceUrl = `${HEDERA_MIRROR_URL}/api/v1/tokens/${HBAR_TOKEN_ID}/balances?limit=100`;
    const accounts = new Set();

    while (balanceUrl && !isShuttingDown) {
        try {
            const res = await axios.get(balanceUrl);
            const balances = res.data?.balances || [];
            for (const entry of balances) {
                if (entry.account) accounts.add(entry.account);
            }
            const relativeNext = res.data?.links?.next;
            balanceUrl = relativeNext ? (relativeNext.startsWith('http') ? relativeNext : `${HEDERA_MIRROR_URL}${relativeNext}`) : null;
        } catch (err) {
            console.error("⚠️ Failed to fetch token balances:", err.message);
            break;
        }
    }

    console.log(`📥 Found ${accounts.size} accounts holding SeagullCash. Sweeping transaction histories...`);

    for (const accountId of accounts) {
        if (isShuttingDown) break;
        let txUrl = `${HEDERA_MIRROR_URL}/api/v1/transactions?account.id=${accountId}&limit=100&order=asc`;
        while (txUrl && !isShuttingDown) {
            try {
                const res = await axios.get(txUrl);
                const transactions = res.data?.transactions || [];
                for (const tx of transactions) {
                    if (isShuttingDown) break;
                    await processAndSaveHederaTransaction(tx);
                }
                const relativeNext = res.data?.links?.next;
                txUrl = relativeNext ? (relativeNext.startsWith('http') ? relativeNext : `${HEDERA_MIRROR_URL}${relativeNext}`) : null;
                await sleep(200);
            } catch (err) {
                break;
            }
        }
    }

    console.log("✅ Hedera Genesis Sweep Complete.");

    if (!isShuttingDown) {
        console.log("⚡ Hedera Live Polling Active.");
        while (!isShuttingDown) {
            try {
                const liveUrl = `${HEDERA_MIRROR_URL}/api/v1/transactions?cryptoTransfer.tokenid=${HBAR_TOKEN_ID}&limit=10&order=desc`;
                const res = await axios.get(liveUrl);
                const transactions = res.data?.transactions || [];

                for (const item of transactions) {
                    if (isShuttingDown) break;
                    await processAndSaveHederaTransaction(item);
                }
            } catch (err) {
                console.error("Hedera live poll error:", err.message);
            }
            await sleep(5000);
        }
    }
}

async function rpcCall(method, params = []) {
    const res = await axios.post(XDC_RPC_URL, {
        jsonrpc: '2.0',
        method: method,
        params: params,
        id: 1
    });
    if (res.data.error) {
        throw new Error(res.data.error.message);
    }
    return res.data.result;
}

const blockCache = {};
async function getBlockTimestamp(blockHex) {
    if (blockCache[blockHex]) return blockCache[blockHex];

    const block = await rpcCall('eth_getBlockByNumber', [blockHex, false]);
    const timestamp = new Date(parseInt(block.timestamp, 16) * 1000);

    blockCache[blockHex] = timestamp;
    return timestamp;
}


// ==========================================
// 🚀 UNIVERSAL EVM INDEXER (XDC, FLARE, BASE, POLYGON)
// ==========================================
async function startEvmEngine(chainName, rpcUrl, contractAddress, assetCode, genesisBlock) {
    logger.info({ module: `${chainName}Worker`, event: 'initializing_evm_engine' });

    const rpcCall = async (method, params = []) => {
        const res = await axios.post(rpcUrl, { jsonrpc: '2.0', method: method, params: params, id: 1 });
        if (res.data.error) throw new Error(res.data.error.message);
        return res.data.result;
    };

    const getBlockTimestamp = async (blockHex) => {
        if (blockCache[blockHex]) return blockCache[blockHex];
        const block = await rpcCall('eth_getBlockByNumber', [blockHex, false]);
        const timestamp = new Date(parseInt(block.timestamp, 16) * 1000);
        blockCache[blockHex] = timestamp;
        return timestamp;
    };

    const prefix = chainName === 'XDC' ? 'xdc' : '0x';
    const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

    // --- PHASE 1: GENESIS SWEEP ---
    const latestBlockHex = await rpcCall('eth_blockNumber', []);
    const latestBlockNumber = parseInt(latestBlockHex, 16);
    let fromBlock = genesisBlock;
    const CHUNK_SIZE = chainName === 'XDC' ? 2000 : 20; // Flare requires smaller chunks
    let totalSynced = 0;

    while (fromBlock <= latestBlockNumber && !isShuttingDown) {
        const toBlock = Math.min(fromBlock + CHUNK_SIZE, latestBlockNumber);
        try {
            const logs = await rpcCall('eth_getLogs', [{
                fromBlock: `0x${fromBlock.toString(16)}`,
                toBlock: `0x${toBlock.toString(16)}`,
                address: contractAddress,
                topics: [TRANSFER_TOPIC]
            }]);

            for (const log of logs) {
                const txHash = log.transactionHash;
                const blockNum = parseInt(log.blockNumber, 16);
                const txTimestamp = await getBlockTimestamp(log.blockNumber);

                const rawSender = log.topics[1] ? log.topics[1].slice(26) : null;
                const rawDest = log.topics[2] ? log.topics[2].slice(26) : null;
                const sender = rawSender ? prefix + rawSender : 'N/A';
                const destination = rawDest ? prefix + rawDest : 'N/A';

                const amount = (Number(BigInt(log.data || 0)) / 1e18).toString();
                const uniqueKey = `${txHash}-${destination}-${amount}`;

                await EnterpriseTransaction.updateOne(
                    { hash: uniqueKey },
                    { $set: {
                        chain: chainName, hash: uniqueKey, ledgerIndex: blockNum, type: 'token_transfer', status: 'SUCCESS',                                   timestamp: txTimestamp, sender, destination, amount, currency: assetCode, issuer: contractAddress,
                        nftTokenId: null, uri: null, memos: [], rawPayload: log
                    }}, { upsert: true }
                );
                totalSynced++;
            }
            fromBlock = toBlock + 1;
            await sleep(150);
        } catch (err) {
            logger.warn({ module: `${chainName}Genesis`, error: err.message, range: `${fromBlock}-${toBlock}` });
            await sleep(3000);
        }
    }
    logger.info({ module: `${chainName}Worker`, event: 'genesis_complete', totalSynced });

    // --- PHASE 2: LIVE STREAM POLLING ---
    if (isShuttingDown) return;
    logger.info({ module: `${chainName}Worker`, event: 'live_polling_active' });
    let lastCheckedBlock = parseInt(await rpcCall('eth_blockNumber', []), 16);

    while (!isShuttingDown) {
        try {
            const currentBlockHex = await rpcCall('eth_blockNumber', []);
            const currentBlock = parseInt(currentBlockHex, 16);

            if (currentBlock > lastCheckedBlock) {
                const logs = await rpcCall('eth_getLogs', [{
                    fromBlock: `0x${(lastCheckedBlock + 1).toString(16)}`,
                    toBlock: `0x${currentBlock.toString(16)}`,
                    address: contractAddress,
                    topics: [TRANSFER_TOPIC]
                }]);

                for (const log of logs) {
                    const txHash = log.transactionHash;
                    const txTimestamp = await getBlockTimestamp(log.blockNumber);

                    const rawSender = log.topics[1] ? log.topics[1].slice(26) : null;
                    const rawDest = log.topics[2] ? log.topics[2].slice(26) : null;
                    const sender = rawSender ? prefix + rawSender : 'N/A';
                    const destination = rawDest ? prefix + rawDest : 'N/A';
                    const amount = (Number(BigInt(log.data || 0)) / 1e18).toString();
                    const uniqueKey = `${txHash}-${destination}-${amount}`;

                    await EnterpriseTransaction.updateOne(
                        { hash: uniqueKey },
                        { $set: { chain: chainName, hash: uniqueKey, ledgerIndex: parseInt(log.blockNumber, 16), type: 'token_transfer', status: 'SUCCESS', timestamp: txTimestamp, sender, destination, amount, currency: assetCode, issuer: contractAddress, nftTokenId: null, uri: null, memos: [], rawPayload: log }}, { upsert: true }
                    );

                    if (ioEmitter) {
                        ioEmitter.to('feed_ALL').emit('new_transaction', {
                            hash: uniqueKey, type: 'token_transfer', amount, currency: assetCode, chain: chainName,
                            status: 'SUCCESS', timestamp: txTimestamp.toUTCString(), nftTokenId: null, uri: null, rawPayload: log
                        });
                    }
                }
                lastCheckedBlock = currentBlock;
            }
        } catch (err) {}
        await sleep(chainName === 'XDC' ? 3000 : 5000); // Poll speed based on block time
    }
}


async function startXdcLiveStream() {
    console.log("⚡ XDC Persistent WebSocket Stream Active...");

    // 🌊 The Waterfall Array: Cycles through endpoints if one throws a 403 or drops
    const wsUrls = [
        process.env.XDC_WS_URL,           // 1. Prioritize custom .env if you ever add one
        'wss://ws.xinfin.network',        // 2. Primary public
        'wss://erpc.xdcrpc.com/ws',       // 3. Secondary public
        'wss://xdc.blocksscan.io/ws',     // 4. Fallback explorer WSS
        XDC_RPC_URL.replace('https://', 'wss://').replace('http://', 'ws://') // 5. Base RPC conversion
    ].filter(Boolean); // Remove any empty/undefined entries

    let urlIndex = 0;

    while (!isShuttingDown) {
        let ws;
        const currentUrl = wsUrls[urlIndex % wsUrls.length];

        try {
            ws = new (require('ws'))(currentUrl);

            ws.on('open', () => {
                console.log(`✅ XDC Stream Connected successfully to: ${currentUrl}`);
                ws.send(JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'eth_subscribe',
                    params: ['logs', { address: XDC_CONTRACT_ADDRESS, topics: [TRANSFER_EVENT_TOPIC] }]
                }));
            });

            ws.on('message', async (data) => {
                if (isShuttingDown) return;
                try {
                    const response = JSON.parse(data);
                    if (response.method === 'eth_subscription' && response.params?.result) {
                        const log = response.params.result;
                        const txHash = log.transactionHash;
                        const blockNumber = parseInt(log.blockNumber, 16);
                        const txTimestamp = await getBlockTimestamp(log.blockNumber);

                        const rawSender = log.topics[1] ? '0x' + log.topics[1].slice(26) : 'N/A';
                        const rawDest = log.topics[2] ? '0x' + log.topics[2].slice(26) : 'N/A';
                        const sender = rawSender !== 'N/A' ? 'xdc' + rawSender.slice(2) : 'N/A';
                        const destination = rawDest !== 'N/A' ? 'xdc' + rawDest.slice(2) : 'N/A';

                                    const rawWei = BigInt(log.data || 0);
            const amount = (Number(rawWei) / 1e18).toString();
            const uniqueKey = `${txHash}-${destination}-${amount}`;

            // 🚀 THE FIX: Check the actual smart contract function call to tag Liquidity & Swaps
            let txType = 'token_transfer';
            try {
                // Fetch the full transaction payload to see what the user actually clicked
                const txDetails = await rpcCall('eth_getTransactionByHash', [txHash]);
                if (txDetails && txDetails.input && txDetails.input.length >= 10) {
                    const methodId = txDetails.input.slice(0, 10).toLowerCase();
                    if (EVM_DEX_SIGNATURES[methodId]) {
                        txType = EVM_DEX_SIGNATURES[methodId];
                    }
                }
            } catch (e) {
                // Silently fallback to token_transfer if the RPC drops the query
            }

            const result = await EnterpriseTransaction.updateOne(
                { hash: uniqueKey },
                {
                    $set: {
                        chain: 'XDC',
                        hash: uniqueKey,
                        ledgerIndex: blockNumber,
                        type: txType, // 👈 Now saves as 'Add Liquidity', 'Swap', etc.
                        status: 'SUCCESS',
                        timestamp: txTimestamp,
                        sender: sender,
                        destination: destination,
                        amount: amount,
                        currency: ASSET_CODE,
                        issuer: XDC_CONTRACT_ADDRESS,
                        nftTokenId: null,
                        uri: null,
                        memos: [],
                        rawPayload: log
                    }
                },
                { upsert: true }
            );

            if (result.upsertedCount > 0 && ioEmitter) {
                ioEmitter.to('feed_ALL').emit('new_transaction', {
                    hash: uniqueKey,
                    type: txType, // 👈 Broadcasts the correct DEX tag to the frontend
                    amount: amount,
                    currency: ASSET_CODE,
                    chain: 'XDC',
                    status: 'SUCCESS',
                    timestamp: txTimestamp.toUTCString(),
                    nftTokenId: null,
                    uri: null,
                    rawPayload: log
                });
            }


                        console.log(`⚡ [XDC Live Streamed] SeagullCoin | Hash: ${txHash} -> Dest: ${destination} | Amt: ${amount}`);
                    }
                } catch (err) {
                    console.error("⚠️ XDC stream message error:", err.message);
                }
            });

            await new Promise((resolve, reject) => {
                ws.on('error', reject);
                ws.on('close', () => reject(new Error('XDC WebSocket closed')));
            });

        } catch (err) {
            console.warn(`⚠️ XDC WSS failed on ${currentUrl} (${err.message}). Waterfalling to next node...`);
            if (ws) {
                try { ws.terminate(); } catch (e) {}
            }

            // Advance the index to try the next URL in the waterfall array
            urlIndex++;

            if (!isShuttingDown) {
                // Brief pause so it doesn't spam rapidly failing endpoints
                await sleep(2000);
            }
        }
    }
}

async function flrRpcCall(method, params = []) {
    const res = await axios.post(FLR_RPC_URL, {
        jsonrpc: '2.0',
        method: method,
        params: params,
        id: 1
    });
    if (res.data.error) throw new Error(res.data.error.message);
    return res.data.result;
}

const flrBlockCache = {};
async function getFlrBlockTimestamp(blockHex) {
    if (flrBlockCache[blockHex]) return flrBlockCache[blockHex];
    const block = await flrRpcCall('eth_getBlockByNumber', [blockHex, false]);
    const timestamp = new Date(parseInt(block.timestamp, 16) * 1000);
    flrBlockCache[blockHex] = timestamp;
    return timestamp;
}

async function startFlrSync() {
    console.log("📥 Sweeping Flare Genesis logs...");
    let fromBlock = FLR_START_BLOCK;
    const latestBlockHex = await flrRpcCall('eth_blockNumber', []);
    const latestBlockNumber = parseInt(latestBlockHex, 16);
    const CHUNK_SIZE = 2000;

    while (fromBlock <= latestBlockNumber && !isShuttingDown) {
        const toBlock = Math.min(fromBlock + CHUNK_SIZE, latestBlockNumber);
        try {
            const logs = await flrRpcCall('eth_getLogs', [{
                fromBlock: `0x${fromBlock.toString(16)}`,
                toBlock: `0x${toBlock.toString(16)}`,
                address: FLR_CONTRACT_ADDRESS,
                topics: [TRANSFER_EVENT_TOPIC]
            }]);

            for (const log of logs) {
                const txHash = log.transactionHash;
                const destination = log.topics[2] ? '0x' + log.topics[2].slice(26).toLowerCase() : 'N/A';
                const amount = (Number(BigInt(log.data || 0)) / 1e18).toString();
                const uniqueKey = `${txHash}-${destination}-${amount}`;

                await EnterpriseTransaction.updateOne(
                    { hash: uniqueKey },
                    { $set: {
                        chain: 'FLARE', hash: uniqueKey, ledgerIndex: parseInt(log.blockNumber, 16),
                        type: 'token_transfer', status: 'SUCCESS',
                        timestamp: await getFlrBlockTimestamp(log.blockNumber),
                        sender: log.topics[1] ? '0x' + log.topics[1].slice(26).toLowerCase() : 'N/A',
                        destination, amount, currency: ASSET_CODE, issuer: FLR_CONTRACT_ADDRESS,
                        nftTokenId: null, uri: null, memos: [], rawPayload: log
                    }}, { upsert: true }
                );
            }
            fromBlock = toBlock + 1;
            await sleep(150);
        } catch (err) { await sleep(3000); }
    }
}

async function startFlrLiveStream() {
    console.log("⚡ Flare Live Polling Active...");
    let lastCheckedBlock = parseInt(await flrRpcCall('eth_blockNumber', []), 16);

    while (!isShuttingDown) {
        try {
            const latestBlockNumber = parseInt(await flrRpcCall('eth_blockNumber', []), 16);
            if (latestBlockNumber > lastCheckedBlock) {
                const logs = await flrRpcCall('eth_getLogs', [{
                    fromBlock: `0x${(lastCheckedBlock + 1).toString(16)}`,
                    toBlock: `0x${latestBlockNumber.toString(16)}`,
                    address: FLR_CONTRACT_ADDRESS,
                    topics: [TRANSFER_EVENT_TOPIC]
                }]);

                for (const log of logs) {
                    const txHash = log.transactionHash;
                    const destination = log.topics[2] ? '0x' + log.topics[2].slice(26).toLowerCase() : 'N/A';
                    const amount = (Number(BigInt(log.data || 0)) / 1e18).toString();
                    const uniqueKey = `${txHash}-${destination}-${amount}`;
                    const txTimestamp = await getFlrBlockTimestamp(log.blockNumber);
                    const sender = log.topics[1] ? '0x' + log.topics[1].slice(26).toLowerCase() : 'N/A';

                    // 🚀 FLARE FIX: Check the actual smart contract function call to tag Liquidity & Swaps
                    let txType = 'token_transfer';
                    try {
                        const txDetails = await flrRpcCall('eth_getTransactionByHash', [txHash]);
                        if (txDetails && txDetails.input && txDetails.input.length >= 10) {
                            const methodId = txDetails.input.slice(0, 10).toLowerCase();
                            if (EVM_DEX_SIGNATURES[methodId]) {
                                txType = EVM_DEX_SIGNATURES[methodId];
                            }
                        }
                    } catch (e) {}

                    await EnterpriseTransaction.updateOne(
                        { hash: uniqueKey },
                        { $set: { chain: 'FLARE', hash: uniqueKey, ledgerIndex: parseInt(log.blockNumber, 16), type: txType, status: 'SUCCESS', timestamp: txTimestamp, sender, destination, amount, currency: ASSET_CODE, issuer: FLR_CONTRACT_ADDRESS, nftTokenId: null, uri: null, memos: [], rawPayload: log }}, { upsert: true }
                    );

                    if (ioEmitter) ioEmitter.to('feed_ALL').emit('new_transaction', { hash: uniqueKey, type: txType, amount, currency: ASSET_CODE, chain: 'FLARE', status: 'SUCCESS', timestamp: txTimestamp.toUTCString(), nftTokenId: null, uri: null, rawPayload: log });
                }
                lastCheckedBlock = latestBlockNumber;
            }
        } catch (err) {}
        await sleep(5000);
    }
}


async function startFlrWorkerEngine() {
    await startFlrSync();
    if (!isShuttingDown) await startFlrLiveStream();
}


// 🎰 SLOT MACHINE WINNER PAYOUT PROCESSOR
async function processSlotMachineWinners() {
  const payoutsCollection = mongoose.connection.db.collection('payouts');
  const pendingWins = await payoutsCollection.find({ status: 'PENDING', gameSource: 'SLOTS' }).toArray();

  if (pendingWins.length === 0) return;

  const ERC20_ABI = ["function transfer(address to, uint256 value) returns (bool)"];

  for (let win of pendingWins) {
    const destinationAddress = win.userWallet || win.destinationAddress || win.address || win.userAddress;
    const { _id, sourceChain, amount, wagerTimestamp } = win;

    const auditString = `SLOT_PAYOUT_${wagerTimestamp || Date.now()}`;
    const hexData = ethers.hexlify(ethers.toUtf8Bytes(auditString));

    const isXRPL = sourceChain === 'XRPL';
    const isEVM = ['FLARE', 'FLR', 'XDC'].includes(sourceChain);
    const isValidFormat = (isXRPL && destinationAddress.startsWith('r')) ||
                          (isEVM && (destinationAddress.startsWith('0x') || destinationAddress.startsWith('xdc')));

    if (!isValidFormat) {
      logger.error({ module: 'SlotPayouts', event: 'invalid_destination', id: _id, destinationAddress, sourceChain });
      await payoutsCollection.updateOne({ _id }, { $set: { status: 'FAILED', errorMessage: 'Invalid Destination Format' } });
      continue;
    }

    let outboundTxHash = "";
    try {
      if (sourceChain === 'XRPL') {
        const client = new xrpl.Client("wss://s2.ripple.com", { connectionTimeout: 10000 });
        try {
          await client.connect();
          const treasuryWallet = process.env.XRP_SECRET.split(/\s+/).length >= 12
            ? xrpl.Wallet.fromMnemonic(process.env.XRP_SECRET)
            : xrpl.Wallet.fromSecret(process.env.XRP_SECRET);

          const txJson = {
            TransactionType: "Payment",
            Account: treasuryWallet.address,
            Destination: destinationAddress,
            Amount: {
              currency: '53656167756C6C436F696E000000000000000000',
              issuer: 'rnqiA8vuNriU9pqD1ZDGFH8ajQBL25Wkno',
              value: amount.toString()
            },
            Memos: [{
              Memo: {
                MemoType: Buffer.from("transaction-payout", "utf8").toString("hex").toUpperCase(),
                MemoData: Buffer.from(auditString, "utf8").toString("hex").toUpperCase()
              }
            }]
          };

          const prepared = await client.autofill(txJson);
          const signed = treasuryWallet.sign(prepared);
          const result = await client.submitAndWait(signed.tx_blob);

          if (result.result.meta.TransactionResult !== "tesSUCCESS") {
            throw new Error(result.result.meta.TransactionResult);
          }
          outboundTxHash = result.result.hash;

        } finally {
          await client.disconnect();
        }
      } else if (['FLARE', 'FLR', 'XDC'].includes(sourceChain)) {
        const rpcUrl = sourceChain === 'XDC' ? 'https://erpc.xdcrpc.com/' : 'https://flare-api.flare.network/ext/C/rpc';
        const privKey = sourceChain === 'XDC' ? process.env.XDC_PRIVATE_KEY : process.env.FLARE_HOT_WALLET_KEY;
        const provider = new ethers.JsonRpcProvider(rpcUrl);
        const treasuryWallet = new ethers.Wallet(privKey.trim(), provider);
        const contractAddress = sourceChain === 'XDC' ? '0xd38109F587bd0326CAd60a18CF3C1ECD546809a6' : '0x495daFA49eD19f3bFC3ddeb7e048f20ff149778f';
        const tokenContract = new ethers.Contract(contractAddress, ERC20_ABI, treasuryWallet);

        const nonce = await provider.getTransactionCount(treasuryWallet.address, 'pending');
        const network = await provider.getNetwork();
        let cleanRecipient = destinationAddress.startsWith('xdc') ? '0x' + destinationAddress.slice(3) : destinationAddress;
        const feeData = await provider.getFeeData();

        const txResponse = await treasuryWallet.sendTransaction({
          to: contractAddress,                                                                                                                   value: 0,
          gasLimit: 150000n,
          gasPrice: feeData.gasPrice,
          nonce: nonce,
          chainId: Number(network.chainId),
          data: tokenContract.interface.encodeFunctionData("transfer", [cleanRecipient, ethers.parseUnits(amount.toString(), 18)]) + hexData.slice(2)
        });

        await txResponse.wait();
        outboundTxHash = txResponse.hash;
      }

      await payoutsCollection.updateOne({ _id }, { $set: { status: 'COMPLETED', payoutTxHash: outboundTxHash, processedAt: new Date() } });
      logger.info({ module: 'SlotPayouts', event: 'payout_dispatched', amount, audit: auditString });
    } catch (innerErr) {
      logger.error({ module: 'SlotPayouts', event: 'payout_failed', id: _id, error: innerErr.message });
      await payoutsCollection.updateOne({ _id }, { $set: { status: 'FAILED', errorMessage: innerErr.message, updatedAt: new Date() } });
    }
  }
}

// 🦅 TREASURY STAKING INTAKE PROCESSOR
async function processTreasuryStakes() {
  const WS_URL = process.env.XRPL_WS_URL || 'wss://xrplcluster.com';
  const TREASURY_ADDRESS = 'rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf';
  const secretKey = process.env.TREASURY_SECRET || process.env.XRP_SECRET;

  if (!secretKey) return;

  const client = new xrpl.Client(WS_URL, { connectionTimeout: 10000 });
  try {
    await client.connect();                                                                                                                const treasuryWallet = secretKey.split(/\s+/).length >= 12
      ? xrpl.Wallet.fromMnemonic(secretKey)
      : xrpl.Wallet.fromSecret(secretKey);

    const nftsRes = await client.request({
      command: "account_nfts",
      account: TREASURY_ADDRESS
    }).catch(() => ({ result: { account_nfts: [] } }));

    const ownedNfts = nftsRes.result?.account_nfts || [];

    for (const collection of COLLECTION_REGISTRY) {
      const issuerNftsRes = await client.request({
        command: "account_nfts",
        account: collection.issuer
      }).catch(() => ({ result: { account_nfts: [] } }));

      const issuerNfts = issuerNftsRes.result?.account_nfts || [];
      const matchedNfts = issuerNfts.filter(nft => (nft.NFTokenTaxon ?? 0) === collection.taxon);

      for (const nft of matchedNfts) {
        const nftId = nft.NFTokenID;
        if (!nftId || ownedNfts.some(n => n.NFTokenID === nftId)) continue;

        let offers = [];
        try {
          const offersRes = await client.request({ command: "nft_sell_offers", nft_id: nftId });
          offers = offersRes.result?.offers || [];
        } catch (e) {
          continue;
        }

        const targetOffer = offers.find(offer => (offer.destination || offer.Destination) === TREASURY_ADDRESS);
        if (!targetOffer) continue;

        const offerIndex = targetOffer.nft_offer_index || targetOffer.index;
        logger.info({ module: 'TreasuryStakes', event: 'stake_detected', nftId, offerIndex });

        const ledgerIndex = await client.getLedgerIndex();
        const acceptTx = {
          TransactionType: "NFTokenAcceptOffer",
          Account: treasuryWallet.address,
          NFTokenSellOffer: offerIndex,
          LastLedgerSequence: ledgerIndex + 20
        };

        const prepared = await client.autofill(acceptTx);
        const signed = treasuryWallet.sign(prepared);
        const result = await client.submitAndWait(signed.tx_blob);

        if (result.result.meta.TransactionResult === "tesSUCCESS") {
          logger.info({ module: 'TreasuryStakes', event: 'stake_accepted', nftId });
        }
      }
    }
  } catch (err) {
    logger.error({ module: 'TreasuryStakes', error: err.message });
  } finally {
    if (client.isConnected()) await client.disconnect();
  }
}

const startWorker = async () => {
  console.log("=========================================");
  console.log("🦅 STATELESS SEAGULL WORKER INITIALIZING");
  console.log("=========================================");

  try {
    await mongoose.connect(process.env.MONGO_URI, { dbName: 'boredseagullclub' });
    logger.info({ event: 'worker_mongodb_connected' });
console.log(`📡 Connected to MongoDB Database: ${mongoose.connection.name} on host: ${mongoose.connection.host}`);



    // 2. Stateless Polling Loops (Runs every 10 seconds)
    setInterval(async () => {
      if (isShuttingDown) return;
      try {
        await pollXrplBatch();
        await pollStellarBatch();
        await pollHederaBatch();
        await pollEvmBatch();
        await updateHolderBalances();
      } catch (err) {
        logger.error({ module: 'StatelessPollers', error: err.message });
      }
    }, 10000);

    // 3. Confirmation Engine Loop
    setInterval(async () => {
      if (isShuttingDown) return;
      try {
        await redlock.using(['lock:confirmation-engine'], 30000, async (signal) => {
          await runConfirmationEngine();
          if (signal.aborted) throw signal.error;
        });
      } catch (err) {
        if (err.name === 'ExecutionError' || err.name === 'LockError') return;
        logger.error({ module: 'WorkerConfirmationEngine', error: err.message });
      }
    }, 10000);

    // 4. Slot Win & Jackpot Payout Dispatcher Loop
    setInterval(async () => {
      if (isShuttingDown) return;
      try {
        await redlock.using(['lock:slot-payout-engine'], 25000, async (signal) => {
          await processSlotMachineWinners();
          if (signal.aborted) throw signal.error;
        });
      } catch (err) {
        if (err.name === 'ExecutionError' || err.name === 'LockError') return;
        logger.error({ module: 'WorkerSlotPayouts', error: err.message });
      }
    }, 6000);

    // 5. Hourly Audit Cron
    cron.schedule('0 * * * *', async () => {
      if (isShuttingDown) return;
      try {
        const r = await performFullAudit();
        lastAuditStatusGauge.set(r.overallStatus === 'SOLVENT' ? 1 : 0);
        logger.info({ module: 'WorkerAudit', status: r.overallStatus });
      } catch (e) {
        logger.error({ module: 'WorkerAuditCron', error: e.message });
      }
    });

    // 6. Treasury Staking Intake Loop
    setInterval(async () => {
      if (isShuttingDown) return;
      try {
        await redlock.using(['lock:treasury-stake-engine'], 45000, async (signal) => {
          await processTreasuryStakes();
          if (signal.aborted) throw signal.error;
        });
      } catch (err) {
        if (err.name === 'ExecutionError' || err.name === 'LockError') return;
        logger.error({ module: 'WorkerTreasuryStakes', error: err.message });
      }
    }, 10000);

    // 7. NFT Market Indexer Loop
    setInterval(async () => {
      if (isShuttingDown) return;
      try {
        await redlock.using(['lock:market-indexer'], 55000, async (signal) => {
          await syncMarketPrices();
          if (signal.aborted) throw signal.error;
        });
      } catch (err) {
        if (err.name === 'ExecutionError' || err.name === 'LockError') return;
        logger.error({ module: 'WorkerMarketIndexer', error: err.message });
      }
    }, 120000);

        // 8. Global Ecosystem Holder Sync (Runs every 5 minutes)
    setInterval(async () => {
      if (isShuttingDown) return;
      try {
        // Lock for 270,000ms (4.5 minutes) to ensure PM2 workers never overlap
        await redlock.using(['lock:global-ecosystem-sync'], 270000, async (signal) => {
          await triggerGlobalEcosystemSync();
          if (signal.aborted) throw signal.error;
        });
      } catch (err) {
        if (err.name === 'ExecutionError' || err.name === 'LockError') return;
        logger.error({ module: 'WorkerGlobalSync', error: err.message });
      }
    }, 300000); // 300,000 ms = exactly 5 minutes



    // Launch Pure Live Streams Only (No Scraping)
    startLiveXrplStream().catch(err => logger.error({ module: 'WorkerLiveStream', error: err.message }));
    startStellarLiveStream();
    startXdcLiveStream().catch(err => logger.error({ module: 'WorkerXdcStream', error: err.message }));




      // 10. Launch Flare Network Standalone Engine
    startFlrWorkerEngine().catch(err => {
      logger.error({ module: 'WorkerFlrStream', error: err.message });
    });


    console.log("✅ ALL STATELESS WORKER LOOPS & LIVE STREAM ACTIVE");

  } catch (err) {
    logger.fatal({ event: 'worker_bootstrap_failed', error: err.message });
    process.exit(1);
  }
};

const shutdownWorker = async (signal) => {
  isShuttingDown = true;
  logger.info({ event: 'worker_shutdown_initiated', signal });
  try {
    await mongoose.connection.close(false);
    logger.info({ event: 'worker_mongodb_closed' });
  } catch (err) {
    logger.error({ event: 'worker_mongodb_close_error', error: err.message });
  }
  process.exit(0);
};

process.on('SIGTERM', () => shutdownWorker('SIGTERM'));
process.on('SIGINT', () => shutdownWorker('SIGINT'));

startWorker();
