const axios = require('axios');
const mongoose = require('mongoose');
const EnterpriseTransaction = require('./models/Transaction');

const STELLAR_HORIZON_URL = 'https://horizon.stellar.org';
const SEAGULL_CASH_ISSUER = 'GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7';
const ASSET_CODE = 'SeagullCash';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Helper for consistent rate-limit aware fetching
async function fetchWithRetry(url, contextLabel, baseWaitTime = 15000) {
    let retryCount = 0;
    while (true) {
        try {
            const res = await axios.get(url);
            
            // Analyze headers for rate limit info if available
            const rateLimitRemaining = res.headers['x-ratelimit-remaining'];
            if (rateLimitRemaining && parseInt(rateLimitRemaining) < 5) {
                console.log(`\n⚠️ Low rate limit remaining (${rateLimitRemaining}). Proactive throttle...`);
                await sleep(5000); 
            }
            
            return res.data;
        } catch (err) {
            // HANDLE 404: Account doesn't exist anymore (merged/inactive)
            if (err.response && err.response.status === 404) {
                console.log(`\n⚠️ 404 Not Found for ${contextLabel}. Account likely merged or inactive. Skipping.`);
                return null; 
            }
            // HANDLE 429: Rate Limit
            else if (err.response && err.response.status === 429) {
                 retryCount++;
                 const maxWait = 300000; // 5 minutes max
                 const waitTime = Math.min(baseWaitTime * Math.pow(1.5, retryCount), maxWait);
                 
                 console.error(`\n⚠️ Rate limit (429) hit fetching ${contextLabel}. Retry ${retryCount}. Cooling down for ${Math.round(waitTime/1000)}s...`);
                 await sleep(waitTime);
            } 
            // HANDLE Network issues
            else if (err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT') {
                 console.error(`\nNetwork error fetching ${contextLabel}: ${err.code}. Retrying in 5s...`);
                 await sleep(5000);
            }
            else {
                 console.error(`\n❌ Error fetching ${contextLabel}: ${err.message}`);
                 throw err; 
            }
        }
    }
}


async function processAndSaveStellarPayment(opData) {
    if (!opData) return;

    let isTargetAsset = false;

    // Standard payments
    if (opData.type === 'payment' || opData.type === 'path_payment_strict_receive' || opData.type === 'path_payment_strict_send') {
        isTargetAsset = opData.asset_code === ASSET_CODE && opData.asset_issuer === SEAGULL_CASH_ISSUER;
    } 
    // Trades (DEX activity)
    else if (opData.type === 'trade') {
         isTargetAsset = (opData.base_asset_code === ASSET_CODE && opData.base_asset_issuer === SEAGULL_CASH_ISSUER) ||
                         (opData.counter_asset_code === ASSET_CODE && opData.counter_asset_issuer === SEAGULL_CASH_ISSUER);
    }
    // Trustlines
    else if(opData.type === 'change_trust'){
        isTargetAsset = opData.asset && opData.asset.includes(`${ASSET_CODE}:${SEAGULL_CASH_ISSUER}`);
    }

    if (!isTargetAsset) return;

    const hash = opData.transaction_hash;
    if (!hash) return;

    try {
        const txData = opData.transaction; 
        if (!txData) {
            console.warn(`Missing tx data for ${hash}. Ensure join=transactions is used.`);
            return;
        }

        const createdAt = txData.created_at ? new Date(txData.created_at) : new Date();
        const successful = txData.successful;
        const sender = opData.from || txData.source_account;
        let destination = opData.to || 'N/A';
        let detectedAmount = opData.amount || '0';

        // Extract correct amount for trades
        if (opData.type === 'trade') {
            if (opData.base_asset_code === ASSET_CODE) {
                detectedAmount = opData.base_amount;
            } else {
                detectedAmount = opData.counter_amount;
            }
        }

        const memoType = txData.memo_type || 'none';
        const memoValue = txData.memo || null;
        const decodedMemos = memoType !== 'none' ? [{ type: memoType, data: memoValue }] : [];

        await EnterpriseTransaction.updateOne(
            { hash: hash },
            {
                $set: {
                    chain: 'STELLAR',
                    hash: hash,
                    ledgerIndex: txData.ledger,
                    type: opData.type || 'payment',
                    status: successful ? 'SUCCESS' : 'FAILED',
                    timestamp: createdAt,
                    sender: sender,
                    destination: destination,
                    amount: detectedAmount,
                    currency: ASSET_CODE,
                    issuer: SEAGULL_CASH_ISSUER,
                    nftTokenId: null,
                    uri: memoType === 'text' ? memoValue : null,
                    memos: decodedMemos,
                    rawPayload: { operation: opData }
                }
            },
            { upsert: true }
        );
        process.stdout.write(`⚡ [Indexed] Hash: ${hash.substring(0,8)}... | Type: ${opData.type} | Amount: ${detectedAmount}\r`);
    } catch (err) {
        console.error(`\nError saving hash ${hash}:`, err.message);
    }
}


async function sweepAccountHistory(accountId, accountLabel) {
    let cursor = '0';
    let totalSynced = 0;
    
    console.log(`\n🔍 Sweeping history for ${accountLabel} (${accountId})...`);

    while (true) {
        const baseUrl = `${STELLAR_HORIZON_URL}/accounts/${accountId}/operations`;
        const url = cursor === '0'
            ? `${baseUrl}?limit=200&order=asc&join=transactions`
            : `${baseUrl}?cursor=${cursor}&limit=200&order=asc&join=transactions`;

        const data = await fetchWithRetry(url, `account ops for ${accountId}`);
        
        // If data is null (e.g. 404 error returned), break the loop to skip this account
        if (!data) break;

        const ops = data?._embedded?.records || [];
        if (ops.length === 0) break;

        for (const item of ops) {
            await processAndSaveStellarPayment(item);
        }

        cursor = ops[ops.length - 1].paging_token;
        totalSynced += ops.length;
        
        await sleep(1500); 
    }
    console.log(`\n✅ Finished sweeping ${accountLabel}. Processed ${totalSynced} raw operations.`);
}

async function startStellarGenesisEngine() {
    await mongoose.connect("mongodb://localhost:27017/boredseagullclub");
    console.log("🗄️ Connected to MongoDB. Initializing Deep Asset Sync...");

    await sweepAccountHistory(SEAGULL_CASH_ISSUER, "Issuer Account");

    console.log(`\n📡 Fetching all active trustlines (holders) for ${ASSET_CODE}...`);
    let holders = [];
    let holderCursor = '';
    
    while (true) {
        const url = holderCursor === ''
            ? `${STELLAR_HORIZON_URL}/accounts?asset=${ASSET_CODE}:${SEAGULL_CASH_ISSUER}&limit=200`
            : `${STELLAR_HORIZON_URL}/accounts?asset=${ASSET_CODE}:${SEAGULL_CASH_ISSUER}&cursor=${holderCursor}&limit=200`;

        const data = await fetchWithRetry(url, 'trustlines');
        if (!data) break;

        const accounts = data?._embedded?.records || [];
        if (accounts.length === 0) break;

        for (const acc of accounts) {
            holders.push(acc.account_id);
        }

        holderCursor = accounts[accounts.length - 1].paging_token;
        process.stdout.write(`Found ${holders.length} holders so far...\r`);
        
        await sleep(1500);
    }

    console.log(`\n✅ Identified ${holders.length} accounts holding ${ASSET_CODE}.`);

    for (let i = 0; i < holders.length; i++) {
        await sweepAccountHistory(holders[i], `Holder ${i + 1}/${holders.length}`);
    }

    console.log("\n🚀 Deep Genesis Sync Complete. All historical data acquired. Transitioning to Live Stream...");
    startStellarLiveStream();
}

function startStellarLiveStream() {
    async function pollLiveStream() {
        try {
            const url = `${STELLAR_HORIZON_URL}/operations?cursor=now&order=asc&join=transactions`;
            console.log(`\n📡 Listening to global live stream for new ${ASSET_CODE} activity...`);
            const res = await axios.get(url, {
                headers: { Accept: 'text/event-stream' },
                responseType: 'stream'
            });

            let buffer = '';
            res.data.on('data', async (chunk) => {
                buffer += chunk.toString();
                const lines = buffer.split('\n');
                buffer = lines.pop(); 
                
                for (const line of lines) {
                    if (line.startsWith('data:')) {
                        try {
                            const dataStr = line.replace('data:', '').trim();
                            if (dataStr.length < 10) continue; 
                            
                            const opData = JSON.parse(dataStr);
                            await processAndSaveStellarPayment(opData);
                        } catch (e) {
                            // Ignore SSE heartbeats
                        }
                    }
                }
            });

            res.data.on('error', (err) => {
                console.error("Live stream error, restarting in 5s...", err.message);
                setTimeout(pollLiveStream, 5000);
            });
            
        } catch (err) {
            console.error("Failed to connect live stream, retrying in 10s...", err.message);
            setTimeout(pollLiveStream, 10000);
        }
    }

    pollLiveStream();
}

startStellarGenesisEngine().catch(console.error);
