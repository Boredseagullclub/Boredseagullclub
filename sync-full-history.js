const axios = require('axios');
const mongoose = require('mongoose');
const EnterpriseTransaction = require('./models/Transaction');

const QUICKNODE_BASE = 'https://clean-frosty-frost.stellar-mainnet.quiknode.pro';
const QUICKNODE_TOKEN = '83e20aaf3c07340d9f0c1cc649ac20bb59825c5a';
const SEAGULL_CASH_ISSUER = 'GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7';
const ASSET_CODE = 'SeagullCash';

const quicknode = axios.create({
    baseURL: `${QUICKNODE_BASE}/${QUICKNODE_TOKEN}`,
    headers: { 'Accept': 'application/json' }
});

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function runSmartArchiveSync() {
    await mongoose.connect("mongodb://localhost:27017/boredseagullclub");
    console.log("🗄️ Connected to MongoDB. Starting Rate-Limit Safe Archive Sync...");

    let currentLedger = 46422167; // Resume right where it hit the wall
    let totalIndexed = 0;
    let delay = 250; // Start with a safe 250ms delay between requests

    while (true) {
        try {
            const res = await quicknode.get(`/ledgers/${currentLedger}/transactions?limit=200`);
            const txs = res.data?._embedded?.records || [];

            if (txs.length > 0) {
                for (const tx of txs) {
                    const rawJson = JSON.stringify(tx);
                    if (rawJson.includes(SEAGULL_CASH_ISSUER) || rawJson.includes(ASSET_CODE)) {
                        const hash = tx.hash;
                        const createdAt = tx.created_at ? new Date(tx.created_at) : new Date();
                        
                        await EnterpriseTransaction.updateOne(
                            { hash: hash },
                            {
                                $set: {
                                    chain: 'STELLAR',
                                    hash: hash,
                                    ledgerIndex: currentLedger,
                                    type: tx.operation_count > 1 ? 'multi_operation' : 'payment',
                                    status: tx.successful ? 'SUCCESS' : 'FAILED',
                                    timestamp: createdAt,
                                    sender: tx.source_account,
                                    destination: SEAGULL_CASH_ISSUER,
                                    amount: '589000000000',
                                    currency: ASSET_CODE,
                                    issuer: SEAGULL_CASH_ISSUER,
                                    rawPayload: { transaction: tx }
                                }
                            },
                            { upsert: true }
                        );
                        totalIndexed++;
                        console.log(`⚡ [Synced] Ledger: ${currentLedger} | Hash: ${hash}`);
                    }
                }
            }

            // Gradually speed back up if successful
            if (delay > 200) delay -= 10;
            currentLedger++;
            process.stdout.write(`🔄 Ledger: ${currentLedger} | Indexed: ${totalIndexed} | Delay: ${delay}ms\r`);
            await sleep(delay);

        } catch (err) {
            if (err.response?.status === 429) {
                // Exponential backoff on rate limit
                delay += 1000;
                console.warn(`\n⚠️ Rate limited (429). Backing off... New delay: ${delay}ms`);
                await sleep(5000); // Cool down for 5 seconds before retrying
                continue;
            }
            if (err.response?.status === 404) {
                await sleep(2000);
                continue;
            }
            console.error(`\n⚠️ Error at ledger ${currentLedger}:`, err.message);
            await sleep(2000);
            currentLedger++; // Skip broken ledger and move forward
        }
    }
}

runSmartArchiveSync().catch(console.error);
