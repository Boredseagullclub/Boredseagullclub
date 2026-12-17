require('dotenv').config();
const axios = require('axios');
const mongoose = require('mongoose');
const crypto = require('crypto');
const EnterpriseTransaction = require('./models/Transaction');

const HEDERA_MIRROR_URL = 'https://mainnet-public.mirrornode.hedera.com';
const HBAR_TOKEN_ID = '0.0.3115556';
const HBAR_CONTRACT_ADDRESS = '0x00000000000000000000000000000000002f8a24';
const HBAR_AMM_POOL_ID = '0.0.3116733' || '';
const ASSET_CODE = 'SeagullCash';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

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

async function processAndSaveTransaction(tx) {
    if (!tx) return;
    const rawTxId = tx.transaction_id;
    if (!rawTxId || !tx.consensus_timestamp) return;

    const hashscanFriendlyId = tx.consensus_timestamp;

    try {
        const timestamp = new Date(parseFloat(tx.consensus_timestamp) * 1000);

        let txType = 'Transfer';
        if (tx.name === 'CONTRACTCALL') txType = 'Contract Call';
        else if (tx.name === 'ETHEREUMTRANSACTION') txType = 'EVM Transaction';
        else if (tx.name === 'CRYPTOAPPROVEALLOWANCE') txType = 'Approve Allowance';
        else if (tx.name === 'TOKENCREATION') txType = 'Token Creation'; // Catch genesis creation

        if (tx.evm_transaction && tx.evm_transaction.input && tx.evm_transaction.input.length >= 10) {
            const methodId = tx.evm_transaction.input.slice(0, 10).toLowerCase();
            if (EVM_DEX_SIGNATURES[methodId]) {
                txType = EVM_DEX_SIGNATURES[methodId];
            }
        }

        const hederaResult = tx.result || 'SUCCESS';
        const isSuccess = hederaResult.toUpperCase() === 'SUCCESS';
        const finalStatus = isSuccess ? 'SUCCESS' : hederaResult;

        const tokenTransfers = tx.token_transfers?.filter(t => t.token_id === HBAR_TOKEN_ID) || [];

        const saveHederaTx = async (uniqueDocId, type, status, sender, destination, amount) => {
            const validHash = (tx.evm_transaction && tx.evm_transaction.hash) ? tx.evm_transaction.hash : hashscanFriendlyId;
            const deterministicUetr = crypto.createHash('sha256').update(uniqueDocId).digest('hex').replace(/^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12}).*$/, '$1-$2-$3-$4-$5');

            await EnterpriseTransaction.updateOne(
                { hash: validHash },
                {
                    $set: {
                        chain: 'HBAR',
                        hash: validHash,
                        messageType: txType === 'Swap' ? 'pacs.009' : 'pacs.008',
                        uetr: deterministicUetr,
                        ledgerIndex: tx.block_number || 0,
                        type,
                        status,
                        timestamp,
                        sender,
                        destination,
                        amount,
                        currency: ASSET_CODE,
                        issuer: HBAR_CONTRACT_ADDRESS,
                        nftTokenId: null,
                        uri: null,
                        memos: [{ type: 'ISO20022', data: 'Hedera Enterprise Settlement Channel' }],
                        rawPayload: { tx }
                    }
                },
                { upsert: true }
            );
        };

        if (tokenTransfers.length > 0) {
            for (let i = 0; i < tokenTransfers.length; i++) {
                const transfer = tokenTransfers[i];
                const sender = tx.payer_account_id || rawTxId.split('-')[0] || 'N/A';
                const destination = transfer.account || 'N/A';
                const amount = (parseFloat(transfer.amount || 0) / 1000000).toString();


                const uniqueDocId = `${hashscanFriendlyId}-transfer-${i}-${destination}`;

                await saveHederaTx(uniqueDocId, txType, finalStatus, sender, destination, amount);
                console.log(`⚡ [Hedera Scraped] ${txType} | Hash: ${hashscanFriendlyId} -> Amt: ${amount}`);
            }
        }
        else if (['Contract Call', 'EVM Transaction', 'Approve Allowance', 'Add Liquidity', 'Remove Liquidity', 'Swap', 'Token Creation'].includes(txType) || !isSuccess) {
            const sender = tx.payer_account_id || rawTxId.split('-')[0] || 'N/A';
            const uniqueDocId = `${hashscanFriendlyId}-contract-action`;

            await saveHederaTx(uniqueDocId, txType, finalStatus, sender, HBAR_CONTRACT_ADDRESS, "0");
            console.log(`⚡ [Hedera Contract Scraped] ${txType} | Hash: ${hashscanFriendlyId} | Status: ${finalStatus}`);
        }

    } catch (err) {
        console.error(`Database error for hash ${rawTxId}:`, err.message);
    }
}

async function runAccountSweep() {
    await mongoose.connect("mongodb://localhost:27017/boredseagullclub");
    console.log("🗄️ Connected to MongoDB. Fetching Hedera token holder balances & SaucerSwap AMM hooks...");

    const accounts = new Set();
    let totalSynced = 0;

    // 🚀 FIX 1: Fetch the Treasury Account to guarantee Genesis Distribution is captured
    try {
        const tokenInfoRes = await axios.get(`${HEDERA_MIRROR_URL}/api/v1/tokens/${HBAR_TOKEN_ID}`);
        if (tokenInfoRes.data && tokenInfoRes.data.treasury_account_id) {
            accounts.add(tokenInfoRes.data.treasury_account_id);
            console.log(`🏦 Added Treasury Account: ${tokenInfoRes.data.treasury_account_id} (Captures Genesis)`);
        }
    } catch (err) {
        console.error("⚠️ Failed to fetch treasury account.");
    }

    // 🚀 FIX 2: Explicitly scrape Block 50370811
    try {
        console.log("🔍 Scraping explicit Genesis Block 50370811...");
        const blockRes = await axios.get(`${HEDERA_MIRROR_URL}/api/v1/blocks/50370811`);
        if (blockRes.data && blockRes.data.timestamp) {
            const genesisTxUrl = `${HEDERA_MIRROR_URL}/api/v1/transactions?timestamp=gte:${blockRes.data.timestamp.from}&timestamp=lte:${blockRes.data.timestamp.to}`;
            const genesisTxs = await axios.get(genesisTxUrl);
            for (const tx of genesisTxs.data.transactions || []) {
                await processAndSaveTransaction(tx);
                totalSynced++;
            }
            console.log("✅ Block 50370811 scraped successfully.");
        }
    } catch (err) {
        console.error("⚠️ Failed to fetch Block 50370811.");
    }

    // Standard Balance Sweep Loop
    let balanceUrl = `${HEDERA_MIRROR_URL}/api/v1/tokens/${HBAR_TOKEN_ID}/balances?limit=100`;

    while (balanceUrl) {
        try {
            const res = await axios.get(balanceUrl);
            const balances = res.data?.balances || [];
            for (const entry of balances) {
                if (entry.account) accounts.add(entry.account);
            }

            const relativeNext = res.data?.links?.next;
            balanceUrl = relativeNext ? new URL(relativeNext, HEDERA_MIRROR_URL).toString() : null;

        } catch (err) {
            if (err.response && err.response.status === 429) {
                console.log("⏳ Mirror Node rate limit hit while fetching balances. Cooling down...");
                await sleep(5000);
                continue;
            }
            console.error("⚠️ Failed to fetch token balances:", err.message);
            break;
        }
    }

    if (HBAR_AMM_POOL_ID) accounts.add(HBAR_AMM_POOL_ID);

    console.log(`📥 Found ${accounts.size} total accounts/pools. Sweeping transaction histories...`);

    for (const accountId of accounts) {
        let txUrl = `${HEDERA_MIRROR_URL}/api/v1/transactions?account.id=${accountId}&timestamp=gte:1688755107.000000000&limit=100&order=asc`;

        while (txUrl) {
            try {
                const res = await axios.get(txUrl);
                const transactions = res.data?.transactions || [];
                for (const tx of transactions) {
                    await processAndSaveTransaction(tx);
                    totalSynced++;
                }

                const relativeNext = res.data?.links?.next;
                txUrl = relativeNext ? new URL(relativeNext, HEDERA_MIRROR_URL).toString() : null;

                await sleep(150);
            } catch (err) {
                if (err.response && err.response.status === 429) {
                    console.log("⏳ Mirror Node rate limit hit while fetching history. Cooling down...");
                    await sleep(5000);
                    continue;
                }
                break;
            }
        }
    }

    console.log(`\n✅ Hedera account balance & transaction sweep complete. Total records processed: ${totalSynced}`);
    process.exit(0);
}

runAccountSweep().catch(console.error);
