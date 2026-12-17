require('dotenv').config();
const axios = require('axios');
const mongoose = require('mongoose');
const crypto = require('crypto');
const EnterpriseTransaction = require('./models/Transaction');

const FLR_CONTRACT_ADDRESS = '0x495daFA49eD19f3bFC3ddeb7e048f20ff149778f';
const FLR_AMM_POOL_ADDRESS = '0x42ee196a26ffea3a66d6180fe84bbc43cfa63bb8';

const ASSET_CODE = 'SeagullCoin';

// Event Topics
const TRANSFER_EVENT_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const MINT_EVENT_TOPIC = '0x4c2097bfc8d0d34b31c905b9b3294109b5cf438a2e5d752dd70a6c0211516e45';
const BURN_EVENT_TOPIC = '0xd0ade1597f72250d4fc35c6ca822e03233b28b7a95612c9b4e7b3014a5d8525b';

const START_BLOCK = 8892666;
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Uniswap V2 / Flare AMM Router Function Signatures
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

const FLARE_RPC_NODES = [
    'https://flare-api.flare.network/ext/C/rpc',
    'https://rpc.ftso.au/flare',
    'https://flare.public-rpc.com'
];

let currentRpcIndex = 0;

async function rpcCall(method, params = []) {
    let attempts = 0;
    while (attempts < FLARE_RPC_NODES.length) {
        const activeNodeUrl = FLARE_RPC_NODES[currentRpcIndex];
        try {
            const res = await axios.post(activeNodeUrl, {
                jsonrpc: '2.0',
                method: method,
                params: params,
                id: 1
            }, { timeout: 10000 });

            if (res.data.error) {
                throw new Error(res.data.error.message);
            }
            return res.data.result;
        } catch (err) {
            const status = err.response ? err.response.status : 'Timeout/Network';
            console.warn(`\n⚠️ Node ${activeNodeUrl} failed (${status}). Rotating to backup RPC...`);
            currentRpcIndex = (currentRpcIndex + 1) % FLARE_RPC_NODES.length;
            attempts++;
            await sleep(1500);
        }
    }
    throw new Error("CRITICAL: All Flare RPC fallback nodes are currently offline or rate-limiting.");
}

// 🚀 INSTITUTIONAL SPEED OPTIMIZATION: Batch block timestamp fetching
const blockTimestampCache = new Map();

async function getBlockTimestampsBatch(blockHexArray) {
    const uniqueBlocks = [...new Set(blockHexArray)];
    const missingBlocks = uniqueBlocks.filter(b => !blockTimestampCache.has(b));

    if (missingBlocks.length > 0) {
        const batchRequests = missingBlocks.map((blockHex, index) => ({
            jsonrpc: '2.0',
            method: 'eth_getBlockByNumber',
            params: [blockHex, false],
            id: index + 1
        }));

        try {
            const activeNodeUrl = FLARE_RPC_NODES[currentRpcIndex];
            const res = await axios.post(activeNodeUrl, batchRequests, { timeout: 10000 });
            const results = Array.isArray(res.data) ? res.data : [res.data];
            results.forEach((item, idx) => {
                if (item && item.result) {
                    const blockHex = missingBlocks[idx];
                    const timestamp = new Date(parseInt(item.result.timestamp, 16) * 1000);
                    blockTimestampCache.set(blockHex, timestamp);
                }
            });
        } catch (err) {
            for (const blockHex of missingBlocks) {
                try {
                    const block = await rpcCall('eth_getBlockByNumber', [blockHex, false]);
                    const timestamp = new Date(parseInt(block.timestamp, 16) * 1000);
                    blockTimestampCache.set(blockHex, timestamp);
                } catch (e) {
                    blockTimestampCache.set(blockHex, new Date());
                }
            }
        }
    }
}

const txCache = {};
async function getTransactionDetails(txHash) {
    if (txCache[txHash]) return txCache[txHash];
    try {
        const tx = await rpcCall('eth_getTransactionByHash', [txHash]);
        txCache[txHash] = tx;
        return tx;
    } catch (err) {
        return null;
    }
}

async function startflrSync() {
      await mongoose.connect("mongodb://localhost:27017/boredseagullclub");
    console.log("🗄️ Connected to MongoDB. Initializing FLR Institutional Log Sync...");

    const latestBlockHex = await rpcCall('eth_blockNumber', []);
    const latestBlockNumber = parseInt(latestBlockHex, 16);
    console.log(`📥 Latest FLR Block: ${latestBlockNumber}. Sweeping logs from block ${START_BLOCK}...`);

    let fromBlock = START_BLOCK;
    const CHUNK_SIZE = 200; // 🚀 Increased from 29 to 2000 for high-speed indexing
    let totalSynced = 0;

    const monitoredAddresses = [FLR_CONTRACT_ADDRESS.toLowerCase()];
    if (FLR_AMM_POOL_ADDRESS) {
        monitoredAddresses.push(FLR_AMM_POOL_ADDRESS.toLowerCase());
    }

    while (fromBlock <= latestBlockNumber) {
        const toBlock = Math.min(fromBlock + CHUNK_SIZE, latestBlockNumber);

        try {
            const logs = await rpcCall('eth_getLogs', [{
                fromBlock: `0x${fromBlock.toString(16)}`,
                toBlock: `0x${toBlock.toString(16)}`,
                address: monitoredAddresses,
                topics: [[TRANSFER_EVENT_TOPIC, MINT_EVENT_TOPIC, BURN_EVENT_TOPIC]]
            }]);

            if (logs && logs.length > 0) {
                const blockHexes = logs.map(l => l.blockNumber);
                await getBlockTimestampsBatch(blockHexes);

                for (const log of logs) {
                    const txHash = log.transactionHash;
                    const blockNumber = parseInt(log.blockNumber, 16);
                    const txTimestamp = blockTimestampCache.get(log.blockNumber) || new Date();
                    const primaryTopic = log.topics[0];

                    let txType = 'token_transfer';
                    let rawSender = 'N/A';
                    let rawDest = 'N/A';
                    let amount = '0';

                    if (primaryTopic === TRANSFER_EVENT_TOPIC) {
                        rawSender = log.topics[1] ? '0x' + log.topics[1].slice(26).toLowerCase() : 'N/A';
                        rawDest = log.topics[2] ? '0x' + log.topics[2].slice(26).toLowerCase() : 'N/A';
                        amount = (Number(BigInt(log.data || 0)) / 1e18).toString();

                        const txDetails = await getTransactionDetails(txHash);
                        if (txDetails && txDetails.input && txDetails.input.length >= 10) {
                            const methodId = txDetails.input.slice(0, 10).toLowerCase();
                            if (EVM_DEX_SIGNATURES[methodId]) {
                                txType = EVM_DEX_SIGNATURES[methodId];
                            }
                        }
                    } else if (primaryTopic === MINT_EVENT_TOPIC) {
                        txType = 'Add Liquidity';
                        rawSender = log.topics[1] ? '0x' + log.topics[1].slice(26).toLowerCase() : 'N/A';
                        rawDest = FLR_AMM_POOL_ADDRESS ? FLR_AMM_POOL_ADDRESS.toLowerCase() : 'N/A';
                        amount = (Number(BigInt(log.data || 0)) / 1e18).toString();
                    } else if (primaryTopic === BURN_EVENT_TOPIC) {
                        txType = 'Remove Liquidity';
                        rawSender = FLR_AMM_POOL_ADDRESS ? FLR_AMM_POOL_ADDRESS.toLowerCase() : 'N/A';
                        rawDest = log.topics[1] ? '0x' + log.topics[1].slice(26).toLowerCase() : 'N/A';
                        amount = (Number(BigInt(log.data || 0)) / 1e18).toString();
                    }

                    const logIndex = parseInt(log.logIndex || '0x0', 16);
                    const uniqueDocId = `${txHash}-${logIndex}`;
                    const deterministicUetr = crypto.createHash('sha256').update(uniqueDocId).digest('hex').replace(/^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12}).*$/, '$1-$2-$3-$4-$5');

                    await EnterpriseTransaction.updateOne(
                        { hash: txHash },
                        {
                            $set: {
                                chain: 'FLARE',
                                hash: txHash,
                                uniqueDocId: uniqueDocId,
                                messageType: txType === 'Swap' ? 'pacs.009' : 'pacs.008',
                                uetr: deterministicUetr,
                                ledgerIndex: blockNumber,
                                type: txType,
                                status: 'SUCCESS',
                                timestamp: txTimestamp,
                                sender: rawSender,
                                destination: rawDest,
                                amount: amount,
                                currency: ASSET_CODE,
                                issuer: FLR_CONTRACT_ADDRESS,
                                nftTokenId: null,
                                uri: null,
                                memos: [{ type: 'ISO20022', data: 'Flare Enterprise Settlement Channel' }],
                                rawPayload: log
                            }
                        },
                        { upsert: true, strict: false }
                    );
                    totalSynced++;
                }
            }

            process.stdout.write(`🔄 Synced blocks ${fromBlock} - ${toBlock} | Total records: ${totalSynced}\r`);
            fromBlock = toBlock + 1;
            await sleep(10); // Reduced delay for faster processing
        } catch (err) {
            console.error(`\n⚠️ FLR RPC error at block range ${fromBlock}-${toBlock}:`, err.message);
            await sleep(2000);
        }
    }

    console.log(`\n✅ FLR Institutional Log Sync Complete. Total indexed: ${totalSynced}`);
    process.exit(0);
}

startflrSync().catch(console.error);

