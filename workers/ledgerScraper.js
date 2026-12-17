const xrpl = require('xrpl');
const mongoose = require('mongoose');
const EnterpriseTransaction = require('../models/Transaction');

// 🎯 CRITICAL ECOSYSTEM REGISTRY (Strict Whitelist: NFT Collections Only)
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

const ALLOWED_ISSUERS = Array.from(new Set(COLLECTION_REGISTRY.map(c => c.issuer)));

// Helper to decode XRPL hex Memos (ISO/Custom data support)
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

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function processAndSaveTx(txItem) {
    if (!txItem) return;

    const tx = txItem.tx_json || txItem.tx || txItem;
    const meta = txItem.meta || txItem.metaData;
    const hash = txItem.hash || tx.hash;
    if (!tx || !hash) return;

    let matchedAssetType = null;
    let detectedCurrency = 'XRPL_NFT';
    let detectedIssuer = '';
    let nftTokenId = null;
    let assetUri = null;

    const sender = tx.Account;
    const destination = tx.Destination || tx.Target || tx.Owner || 'N/A';
    const decodedMemos = parseMemos(tx.Memos);

    // Strict Collection Validation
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
                    amount: '0',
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
        console.log(`⚡ [Enterprise Indexed] ${detectedCurrency} (${tx.TransactionType}) | Hash: ${hash}`);
    } catch (err) {
        console.error("Database write error:", err.message);
    }
}

async function startEngine() {
    await mongoose.connect("mongodb://localhost:27017/boredseagullclub");
    console.log("🗄️ Connected to MongoDB. Initializing Dynamic Enterprise NFT Sync...");

    let client;
    async function getConnectedClient() {
        if (client && client.isConnected()) return client;
        client = new xrpl.Client("wss://s2.ripple.com", { connectionTimeout: 20000 });
        await client.connect();
        return client;
    }

    const accountsToSweep = new Set(ALLOWED_ISSUERS);
    const sweptAccounts = new Set();

    while (accountsToSweep.size > 0) {
        const address = accountsToSweep.values().next().value;
        accountsToSweep.delete(address);
        if (sweptAccounts.has(address)) continue;
        sweptAccounts.add(address);

        let marker = undefined;
        let totalSynced = 0;
        let pageFailedCount = 0;

        console.log(`\n📥 Sweeping timeline for account: ${address} (Queue size: ${accountsToSweep.size})`);

        while (pageFailedCount < 5) {
            try {
                const xrplClient = await getConnectedClient();
                const params = {
                    command: 'account_tx',
                    account: address,
                    limit: 200
                };
                if (marker) params.marker = marker;

                const res = await xrplClient.request(params);
                const txs = res.result.transactions || [];

                for (const item of txs) {
                    const tx = item.tx_json || item.tx || item;
                    const sender = tx.Account;
                    const destination = tx.Destination || tx.Target || tx.Owner;

                    if (sender && !sweptAccounts.has(sender)) accountsToSweep.add(sender);
                    if (destination && !sweptAccounts.has(destination)) accountsToSweep.add(destination);

                    await processAndSaveTx(item);
                }

                totalSynced += txs.length;
                marker = res.result.marker;
                pageFailedCount = 0;

                process.stdout.write(`🔄 Synced batch: ${totalSynced} records for ${address}\r`);

                if (!marker) break;
                await sleep(1000);
            } catch (err) {
                pageFailedCount++;
                console.error(`\n⚠️ Error on ${address} (Retry ${pageFailedCount}/5):`, err.message);
                try { if (client) await client.disconnect(); } catch (e) {}
                await sleep(5000 * pageFailedCount);
            }
        }
        console.log(`\n✅ Finished ${address}: ${totalSynced} records.`);
    }

    console.log("\n✅ Deep Dynamic NFT Sync Complete. Starting Live WebSocket Stream...");
    const liveClient = await getConnectedClient();
    liveClient.on('transaction', async (tx) => {
        await processAndSaveTx(tx);
    });
    await liveClient.request({ command: "subscribe", streams: ["transactions"] });
}

startEngine().catch(console.error);
