require('dotenv').config();
const axios = require('axios');
const mongoose = require('mongoose');
const EnterpriseTransaction = require('./models/Transaction');

// Note: erpc is often more stable for heavy indexer queries on XinFin
const XDC_RPC_URL = 'https://erpc.xinfin.network';
const XDC_CONTRACT_ADDRESS = '0xd38109F587bd0326CAd60a18CF3C1ECD546809a6';
const XDC_AMM_POOL_ADDRESS = '0x1c55eba3bb492d2e3af4eb3a9308b8046d7e4ccb';

const ASSET_CODE = 'SeagullCoin';

// Event Topics
const TRANSFER_EVENT_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const MINT_EVENT_TOPIC = '0x4c2097bfc8d0d34b31c905b9b3294109b5cf438a2e5d752dd70a6c0211516e45'; // Mint
const BURN_EVENT_TOPIC = '0xd0ade1597f72250d4fc35c6ca822e03233b28b7a95612c9b4e7b3014a5d8525b'; // Burn

const START_BLOCK = 61033490;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Uniswap V2 / XSwap Router Function Signatures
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

async function startXdcSync() {
    await mongoose.connect("mongodb://localhost:27017/boredseagullclub");
    console.log("🗄️ Connected to MongoDB. Initializing XDC Network Historical Log Sync...");

    const latestBlockHex = await rpcCall('eth_blockNumber', []);
    const latestBlockNumber = parseInt(latestBlockHex, 16);
    console.log(`📥 Latest XDC Block: ${latestBlockNumber}. Sweeping logs from block ${START_BLOCK}...`);

    let fromBlock = START_BLOCK;
    const CHUNK_SIZE = 2000;
    let totalSynced = 0;

    const monitoredAddresses = [XDC_CONTRACT_ADDRESS.toLowerCase()];
    if (XDC_AMM_POOL_ADDRESS) {
        monitoredAddresses.push(XDC_AMM_POOL_ADDRESS.toLowerCase());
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

            for (const log of logs) {
                const txHash = log.transactionHash;
                const blockNumber = parseInt(log.blockNumber, 16);
                const txTimestamp = await getBlockTimestamp(log.blockNumber);
                const primaryTopic = log.topics[0];

                let txType = 'token_transfer';
                let rawSender = 'N/A';
                let rawDest = 'N/A';
                let amount = '0';

                if (primaryTopic === TRANSFER_EVENT_TOPIC) {
                    rawSender = log.topics[1] ? '0x' + log.topics[1].slice(26) : 'N/A';
                    rawDest = log.topics[2] ? '0x' + log.topics[2].slice(26) : 'N/A';
                    const rawWei = BigInt(log.data || 0);
                    amount = (Number(rawWei) / 1e18).toString();

                    const txDetails = await getTransactionDetails(txHash);
                    if (txDetails && txDetails.input && txDetails.input.length >= 10) {
                        const methodId = txDetails.input.slice(0, 10).toLowerCase();
                        if (EVM_DEX_SIGNATURES[methodId]) {
                            txType = EVM_DEX_SIGNATURES[methodId];
                        }
                    }
                } else if (primaryTopic === MINT_EVENT_TOPIC) {
                    txType = 'Add Liquidity';
                    rawSender = log.topics[1] ? '0x' + log.topics[1].slice(26) : 'N/A';
                    rawDest = XDC_AMM_POOL_ADDRESS;
                    amount = (Number(BigInt(log.data || 0)) / 1e18).toString();
                } else if (primaryTopic === BURN_EVENT_TOPIC) {
                    txType = 'Remove Liquidity';
                    rawSender = XDC_AMM_POOL_ADDRESS;
                    rawDest = log.topics[1] ? '0x' + log.topics[1].slice(26) : 'N/A';
                    amount = (Number(BigInt(log.data || 0)) / 1e18).toString();
                }

                const sender = rawSender !== 'N/A' && rawSender.startsWith('0x') ? 'xdc' + rawSender.slice(2) : rawSender;
                const destination = rawDest !== 'N/A' && rawDest.startsWith('0x') ? 'xdc' + rawDest.slice(2) : rawDest;

                // 🚀 FIXED: Use a unique database document ID/query filter without corrupting the core transaction hash field
                const logIndex = parseInt(log.logIndex || '0x0', 16);
                const uniqueDocId = `${txHash}-${logIndex}`;

                await EnterpriseTransaction.updateOne(
                    { hash: txHash }, // Keep the pure 64-char transaction hash intact for Genesis matching
                    {
                        $set: {
                            chain: 'XDC',
                            hash: txHash, // Preserved raw hash so GENESIS_HASHES.includes(tx.hash) passes instantly
                            uniqueDocId: uniqueDocId,
                            ledgerIndex: blockNumber,
                            type: txType,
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
                totalSynced++;
            }

            process.stdout.write(`🔄 Synced blocks ${fromBlock} - ${toBlock} | Total records: ${totalSynced}\r`);
            fromBlock = toBlock + 1;
            await sleep(100);
        } catch (err) {
            console.error(`\n⚠️ XDC RPC error at block range ${fromBlock}-${toBlock}:`, err.message);
            await sleep(5000);
        }
    }

    console.log(`\n✅ XDC EVM Log Sync Complete. Total indexed: ${totalSynced}`);
    process.exit(0);
}

startXdcSync().catch(console.error);
