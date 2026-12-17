const mongoose = require('mongoose');
const xrpl = require('xrpl');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/boredseagullclub';
const WS_URL = process.env.XRPL_WS_URL || 'wss://xrplcluster.com';

const ISSUERS = [
    { address: 'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK', name: 'SeagullCash' },
    { address: 'rnqiA8vuNriU9pqD1ZDGFH8ajQBL25Wkno', name: 'SeagullCoin' }
];

async function runBackfill() {
    const client = new xrpl.Client(WS_URL);
    try {
        await client.connect();
        console.log("🔌 Connected to XRPL WebSocket node...");

        await mongoose.connect(MONGO_URI);
        const db = mongoose.connection.useDb('boredseagullclub', { useCache: true });
        console.log("🔥 Connected to MongoDB...");

        for (const issuer of ISSUERS) {
            console.log(`\n📦 Fetching historical transactions for ${issuer.name} (${issuer.address})...`);
            
            let marker = undefined;
            let totalFetched = 0;

            do {
                const response = await client.request({
                    command: 'account_tx',
                    account: issuer.address,
                    ledger_index_min: -1,
                    ledger_index_max: -1,
                    forward: true, // true gets oldest first (day 1 to present)
                    limit: 200,
                    marker: marker
                });

                const txs = response.result.transactions || [];
                
                for (const item of txs) {
                    const tx = item.tx || item;
                    const meta = item.meta || {};
                    
                    const doc = {
                        hash: tx.hash,
                        sender: tx.Account,
                        destination: tx.Destination || tx.Account,
                        amount: tx.Amount ? (typeof tx.Amount === 'string' ? xrpl.dropsToXrp(tx.Amount) : (tx.Amount.value || '0')) : '0',
                        currency: tx.Amount && typeof tx.Amount === 'object' ? tx.Amount.currency : 'XRP',
                        chain: 'XRPL',
                        issuer: issuer.address,
                        rawPayload: item,
                        status: meta.TransactionResult === 'tesSUCCESS' ? 'SUCCESS' : 'FAILED',
                        timestamp: tx.date ? new Date((tx.date + 946684800) * 1000) : new Date(),
                        updatedAt: new Date()
                    };

                    await db.collection('enterprisetransactions').updateOne(
                        { hash: doc.hash },
                        { $set: doc },
                        { upsert: true }
                    );
                    totalFetched++;
                }

                marker = response.result.marker;
                console.log(`Progress: Pulled ${totalFetched} transactions for ${issuer.name}...`);

            } while (marker);

            console.log(`✅ Completed backfill for ${issuer.name}. Total processed: ${totalFetched}`);
        }

        console.log("\n🚀 Historical token backfill complete!");
        await client.disconnect();
        process.exit(0);
    } catch (err) {
        console.error("❌ Fatal Backfill Error:", err);
        if (client.isConnected()) await client.disconnect();
        process.exit(1);
    }
}

runBackfill();
