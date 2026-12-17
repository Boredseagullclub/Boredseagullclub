const { ethers } = require('ethers');
const xrpl = require('xrpl');
const mongoose = require('mongoose');

// The REAL Ecosystem Registry
const REGS = {
    XDC_SGC:      '0xd38109f587bd0326cad60a18cf3c1ecd546809a6', // SeagullCoin on XDC
    FLR_SGC:      '0x495daFA49eD19f3bFC3ddeb7e048f20ff149778f', // SeagullCoin on Flare
    XRPL_SGC:     'rnqiA8vuNriU9pqD1ZDGFH8ajQBL25Wkno',         // SeagullCoin on XRPL
    XRPL_SGCSH:   'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK',         // SeagullCash on XRPL
    HEDERA_SGCSH: '0.0.3115556',                                // SeagullCash on Hedera (HTS ID)
    STELLAR_SGCSH:'GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7'
};

function getDbSafely() {
    if (mongoose.connection.readyState !== 1) {
        throw new Error("Mongoose is not fully connected to MongoDB yet.");
    }
    const targetDb = mongoose.connection.useDb('SeagullNet');
    if (!targetDb) {
        throw new Error("Failed to switch to the SeagullNet database instance.");
    }
    return targetDb;
}

/**
 * 🏛️ TASK A: INDEX NATIVE EVM HOLDERS (XDC & Flare) - Batch Optimized
 */
async function syncEvmHolders(chainKey, rpcUrl, contractAddress) {
    try {
        const db = getDbSafely();
        const provider = new ethers.JsonRpcProvider(rpcUrl);
        const contract = new ethers.Contract(contractAddress, [
            "function balanceOf(address owner) view returns (uint256)"
        ], provider);

        const uniqueAddresses = new Set();
        const historicalTxs = await db.collection('iso_messages').find({ chain: chainKey.toUpperCase() }).toArray();
        historicalTxs.forEach(tx => {
            if (tx.sender) uniqueAddresses.add(tx.sender);
            if (tx.receiver) uniqueAddresses.add(tx.receiver);
            if (tx.debtorAccount) uniqueAddresses.add(tx.debtorAccount);
            if (tx.creditorAccount) uniqueAddresses.add(tx.creditorAccount);
        });

        const colName = `${chainKey.toLowerCase()}_holders`;
        let bulkOps = [];
        let totalSynced = 0;

        for (const wallet of uniqueAddresses) {
            if (!wallet || wallet === ethers.ZeroAddress || wallet.startsWith('r') || wallet.startsWith('G')) continue;
            try {
                let cleanWallet = wallet;
                if (cleanWallet.toLowerCase().startsWith('xdc')) {
                    cleanWallet = '0x' + cleanWallet.slice(3);
                }
                const rawBal = await contract.balanceOf(cleanWallet);
                const cleanBal = parseFloat(ethers.formatEther(rawBal));

                if (cleanBal > 0) {
                    bulkOps.push({
                        updateOne: {
                            filter: { walletAddress: cleanWallet.toLowerCase() },
                            update: { $set: { balance: cleanBal, lastUpdated: new Date() } },
                            upsert: true
                        }
                    });
                }

                // Flush in batches of 500 to protect RAM
                if (bulkOps.length >= 500) {
                    await db.collection(colName).bulkWrite(bulkOps);
                    totalSynced += bulkOps.length;
                    bulkOps = [];
                }
            } catch (e) {
                // Skip invalid or non-EVM addresses gracefully
            }
        }

        // Flush remainder
        if (bulkOps.length > 0) {
            await db.collection(colName).bulkWrite(bulkOps);
            totalSynced += bulkOps.length;
        }

        console.log(`[INDEXER SUCCESS] Fully Synced ${totalSynced} records to ${colName}`);
    } catch (err) {
        console.error(`[INDEXER CRITICAL] EVM Sync failed for ${chainKey}:`, err.message);
    }
}

/**
 * 🏛️ TASK B: INDEX NATIVE XRPL TRUSTLINE HOLDERS - Memory-Safe Batch Stream
 */
async function syncXrplHolders(ticker, issuerAddress) {
    let client;
    try {
        const db = getDbSafely();
        client = new xrpl.Client("wss://xrpl.ws");
        await client.connect();

        let marker = undefined;
        const colName = `xrpl_${ticker.toLowerCase()}_holders`;
        let totalSynced = 0;

        do {
            const response = await client.request({
                command: "account_lines",
                account: issuerAddress,
                limit: 400,
                marker: marker
            });

            if (response.result && response.result.lines && response.result.lines.length > 0) {
                const bulkOps = response.result.lines.map(line => {
                    const verifiedPositiveBalance = Math.abs(parseFloat(line.balance) * -1);
                    return {
                        updateOne: {
                            filter: { walletAddress: line.account },
                            update: { $set: { balance: verifiedPositiveBalance, lastUpdated: new Date() } },
                            upsert: true
                        }
                    };
                });

                // Write immediately per page to prevent memory bloating
                await db.collection(colName).bulkWrite(bulkOps);
                totalSynced += bulkOps.length;
            }
            marker = response.result.marker;
        } while (marker);

        console.log(`[INDEXER SUCCESS] Fully Synced ${totalSynced} trustlines into ${colName}`);
    } catch (err) {
        console.error(`[INDEXER CRITICAL] XRPL sync failed for ${ticker}:`, err.message);
    } finally {
        if (client) await client.disconnect();
    }
}

/**
 * 🏛️ TASK C: INDEX NATIVE STELLAR CASH HOLDERS - Cursor Paging with Instant Writes
 */
async function syncStellarCash(issuerAddress) {
    try {
        const db = getDbSafely();
        let url = `https://horizon.stellar.org/accounts?asset=SGCSH%3A${issuerAddress}&limit=200`;
        const colName = 'stellar_sgcsh_holders';
        let totalSynced = 0;

        while (url) {
            const res = await fetch(url);
            if (res.status !== 200) throw new Error(`Horizon API returned status ${res.status}`);
            const data = await res.json();
            const accounts = data._embedded?.records || [];

            if (accounts.length === 0) break;

            const bulkOps = [];
            accounts.forEach(acc => {
                const targetBal = acc.balances.find(b => String(b.asset_code).toUpperCase() === 'SGCSH' && b.asset_issuer === issuerAddress);
                bulkOps.push({
                    updateOne: {
                        filter: { walletAddress: acc.account_id },
                        update: { $set: { balance: targetBal ? parseFloat(targetBal.balance) : 0, lastUpdated: new Date() } },
                        upsert: true
                    }
                });
            });

            if (bulkOps.length > 0) {
                await db.collection(colName).bulkWrite(bulkOps);
                totalSynced += bulkOps.length;
            }

            url = data._links?.next?.href || null;
        }

        console.log(`[INDEXER SUCCESS] Synced ${totalSynced} global records to ${colName}`);
    } catch (err) {
        console.error(`[INDEXER CRITICAL] Stellar snapshot failed:`, err.message);
    }
}

/**
 * 🏛️ TASK D: INDEX NATIVE HEDERA CASH HOLDERS - Chunked Batch Writes
 */
async function syncHederaCash(tokenId) {
    try {
        const db = getDbSafely();
        let url = `https://mainnet.mirrornode.hedera.com/api/v1/tokens/${tokenId}/balances?limit=100&order=desc`;
        const colName = 'hedera_sgcsh_holders';
        let totalSynced = 0;

        while (url) {
            const res = await fetch(url);
            if (res.status !== 200) throw new Error(`Hedera Mirror API returned status ${res.status}`);
            const data = await res.json();
            const holderList = data.balances || [];

            if (holderList.length === 0) break;

            const bulkOps = holderList.map(item => ({
                updateOne: {
                    filter: { walletAddress: item.account },
                    update: { $set: { balance: parseFloat(item.balance) / 1000000, lastUpdated: new Date() } },
                    upsert: true
                }
            }));

            if (bulkOps.length > 0) {
                await db.collection(colName).bulkWrite(bulkOps);
                totalSynced += bulkOps.length;
            }

            url = data.links?.next ? `https://mainnet.mirrornode.hedera.com${data.links.next}` : null;
        }

        console.log(`[INDEXER SUCCESS] Synced ${totalSynced} comprehensive records to ${colName}`);
    } catch (err) {
        console.error(`[INDEXER CRITICAL] Hedera snapshot failed:`, err.message);
    }
}

async function triggerGlobalEcosystemSync() {
    console.log(`[${new Date().toISOString()}] 🚀 Initiating Strict Multi-Chain Holder Sync...`);
    try {
        getDbSafely();

        // 1. SeagullCoin Track (SGC)
        await syncEvmHolders('XDC', 'https://erpc.xdcrpc.com/', REGS.XDC_SGC);
        await syncEvmHolders('FLARE', 'https://flare-api.flare.network/ext/C/rpc', REGS.FLR_SGC);
        await syncXrplHolders('SGC', REGS.XRPL_SGC);

        // 2. SeagullCash Track (SGCSH)
        await syncXrplHolders('SGCSH', REGS.XRPL_SGCSH);
        await syncStellarCash(REGS.STELLAR_SGCSH);
        await syncHederaCash(REGS.HEDERA_SGCSH);

        console.log(`[${new Date().toISOString()}] 🏁 All sync operational loops executed.`);
    } catch (dbErr) {
        console.error("[INDEXER ABORTED] Database driver state unready:", dbErr.message);
    }
}

module.exports = { triggerGlobalEcosystemSync };
