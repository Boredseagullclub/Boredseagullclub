const { ethers } = require('ethers');
const xrpl = require('xrpl');
const mongoose = require('mongoose');

// The REAL Ecosystem Registry
const REGS = {
    XDC_SGC:      '0xd38109f587bd0326cad60a18cf3c1ecd546809a6', 
    FLR_SGC:      '0x495daFA49eD19f3bFC3ddeb7e048f20ff149778f', 
    XRPL_SGC:     'rnqiA8vuNriU9pqD1ZDGFH8ajQBL25Wkno',         
    XRPL_SGCSH:   'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK',         
    HEDERA_SGCSH: '0.0.3115556',                                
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
 * 🏛️ TASK A: INDEX NATIVE EVM HOLDERS - Explorer Discovery & RPC Waterfall
 */
async function syncEvmHolders(chainKey, chainId, rpcUrls, contractAddress) {
    try {
        const db = getDbSafely();
        
        const contracts = rpcUrls.map(url => {
            const provider = new ethers.JsonRpcProvider(url, chainId, { staticNetwork: true });
            return new ethers.Contract(contractAddress, ["function balanceOf(address) view returns (uint256)"], provider);
        });

        const uniqueAddresses = new Set();
        const colName = `${chainKey.toLowerCase()}_holders`;

        // 1. EXPLORER DISCOVERY
        try {
            const fetchHeaders = {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0',
                'Accept': 'application/json'
            };

            if (chainKey === 'XDC') {
                // Method 1: Loop pages in case it forces a 10-item limit per page
                let page = 1;
                while (page <= 50) {
                    let url = `https://api.xdcscan.io/api?module=token&action=tokenholderlist&contractaddress=${contractAddress}&page=${page}&offset=1000`;
                    const res = await fetch(url, { headers: fetchHeaders, signal: AbortSignal.timeout(5000) });
                    if (!res.ok) break;
                    const data = await res.json();
                    if (data && data.result && Array.isArray(data.result) && data.result.length > 0) {
                        data.result.forEach(item => {
                            if (item.TokenHolderAddress) uniqueAddresses.add(item.TokenHolderAddress.toLowerCase());
                        });
                        if (data.result.length < 10) break; 
                        page++;
                    } else {
                        break;
                    }
                }

                // Method 2: If the API hard-caps the free tier at 10 total, scrape Token Transfers to bypass
                if (uniqueAddresses.size <= 10) {
                    let txUrl = `https://api.xdcscan.io/api?module=account&action=tokentx&contractaddress=${contractAddress}&page=1&offset=10000&sort=desc`;
                    const txRes = await fetch(txUrl, { headers: fetchHeaders, signal: AbortSignal.timeout(5000) });
                    if (txRes.ok) {
                        const txData = await txRes.json();
                        if (txData && txData.result && Array.isArray(txData.result)) {
                            txData.result.forEach(tx => {
                                if (tx.from) uniqueAddresses.add(tx.from.toLowerCase());
                                if (tx.to) uniqueAddresses.add(tx.to.toLowerCase());
                            });
                        }
                    }
                }
            } else if (chainKey === 'FLARE') {
                let url = `https://flare-explorer.flare.network/api/v2/tokens/${contractAddress}/holders`;
                while (url) {
                    const res = await fetch(url, { headers: fetchHeaders, signal: AbortSignal.timeout(5000) });
                    if (!res.ok) break;
                    const data = await res.json();
                    if (data && data.items) {
                        data.items.forEach(item => {
                            if (item.address && item.address.hash) uniqueAddresses.add(item.address.hash.toLowerCase());
                        });
                    }
                    url = data.next_page_params ? `https://flare-explorer.flare.network/api/v2/tokens/${contractAddress}/holders?${new URLSearchParams(data.next_page_params)}` : null;
                }
            }
            console.log(`[EVM DISCOVERY] Discovered ${uniqueAddresses.size} wallets on ${chainKey} Explorer.`);
        } catch (e) {
            console.warn(`[EVM DISCOVERY WARNING] Explorer API failed for ${chainKey}. Relying on internal database.`);
        }

        // 2. DATABASE FALLBACK
        const historicalTxs = await db.collection('DB_ISO_messages').find({ chain: chainKey.toUpperCase() }).toArray();
        historicalTxs.forEach(tx => {
            if (tx.sender) uniqueAddresses.add(tx.sender.toLowerCase());
            if (tx.receiver) uniqueAddresses.add(tx.receiver.toLowerCase());
            if (tx.debtorAccount) uniqueAddresses.add(tx.debtorAccount.toLowerCase());
            if (tx.creditorAccount) uniqueAddresses.add(tx.creditorAccount.toLowerCase());
        });

        const deposits = await db.collection('deposits').find({ chain: chainKey.toUpperCase() }).toArray();
        deposits.forEach(dep => {
            if (dep.walletAddress) uniqueAddresses.add(dep.walletAddress.toLowerCase());
        });

        // 3. EXECUTE THE RPC WATERFALL SWEEP
        let bulkOps = [];
        let totalSynced = 0;

        for (const wallet of uniqueAddresses) {
            if (!wallet || wallet === ethers.ZeroAddress || wallet.startsWith('r') || wallet.startsWith('G') || wallet.startsWith('g')) continue;
            
            // Increased to 200ms to ensure the RPC doesn't throttle the larger wallet batch
            await new Promise(resolve => setTimeout(resolve, 200));

            try {
                let cleanWallet = wallet.startsWith('xdc') ? '0x' + wallet.slice(3) : wallet;
                
                let rawBal;
                let success = false;

                for (const contract of contracts) {
                    try {
                        rawBal = await Promise.race([
                            contract.balanceOf(cleanWallet),
                            new Promise((_, reject) => setTimeout(() => reject(new Error('RPC Timeout')), 5000))
                        ]);
                        success = true;
                        break; 
                    } catch (e) {}
                }

                if (!success) continue; 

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

                if (bulkOps.length >= 500) {
                    await db.collection(colName).bulkWrite(bulkOps);
                    totalSynced += bulkOps.length;
                    bulkOps = [];
                }
            } catch (e) {} 
        }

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
 * 🏛️ TASK B: INDEX NATIVE XRPL TRUSTLINE HOLDERS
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
 * 🏛️ TASK C: INDEX NATIVE STELLAR CASH HOLDERS 
 */
async function syncStellarCash(issuerAddress) {
    try {
        const db = getDbSafely();
        const colName = 'stellar_sgcsh_holders';
        let totalSynced = 0;

        const assetVariations = ['SeagullCash', 'SGCSH', 'SEAGULLCASH', 'SGH', 'SeagullCoin', 'SGC', 'SEAGULLCOIN'];

        for (const assetCode of assetVariations) {
            const encodedAsset = encodeURIComponent(`${assetCode}:${issuerAddress}`);
            let url = `https://horizon.stellar.org/accounts?asset=${encodedAsset}&limit=200`;
            
            while (url) {
                const res = await fetch(url);
                if (!res.ok) break; 
                
                const data = await res.json();
                const accounts = data._embedded?.records || [];
                if (accounts.length === 0) break;

                const bulkOps = [];
                accounts.forEach(acc => {
                    const targetBal = acc.balances.find(b => b.asset_code && b.asset_code.toLowerCase() === assetCode.toLowerCase());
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
        }

        console.log(`[INDEXER SUCCESS] Synced ${totalSynced} global records to ${colName}`);
    } catch (err) {
        console.error(`[INDEXER CRITICAL] Stellar snapshot failed:`, err.message);
    }
}

/**
 * 🏛️ TASK D: INDEX NATIVE HEDERA CASH HOLDERS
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

        await syncEvmHolders('XDC', 50, [
            'https://rpc.xdc.org',
            'https://erpc.xdcrpc.com/', 
            'https://50.rpc.thirdweb.com/'
        ], REGS.XDC_SGC);
        
        await syncEvmHolders('FLARE', 14, [
            'https://flare-api.flare.network/ext/C/rpc', 
            'https://flare.public-rpc.com',
            'https://rpc.ankr.com/flare'
        ], REGS.FLR_SGC);
        
        await syncXrplHolders('SGC', REGS.XRPL_SGC);

        await syncXrplHolders('SGCSH', REGS.XRPL_SGCSH);
        await syncStellarCash(REGS.STELLAR_SGCSH);
        await syncHederaCash(REGS.HEDERA_SGCSH);

        console.log(`[${new Date().toISOString()}] 🏁 All sync operational loops executed.`);
    } catch (dbErr) {
        console.error("[INDEXER ABORTED] Database driver state unready:", dbErr.message);
    }
}

module.exports = { triggerGlobalEcosystemSync };
