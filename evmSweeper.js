const { ethers } = require('ethers');
const mongoose = require('mongoose');
const crypto = require('crypto');
const config = require('./config');
const logger = require('./logger');

// 🦅 GAS SPONSOR KEYS (Low-balance wallets dedicated strictly to funding gas)
// Falls back to treasury keys if specific funder keys are not defined
const GAS_FUNDER_PRIVATE_KEYS = {
    XDC: process.env.XDC_GAS_FUNDER_PRIVATE_KEY || process.env.XDC_PRIVATE_KEY,
    FLARE: process.env.FLR_GAS_FUNDER_PRIVATE_KEY || process.env.FLARE_HOT_WALLET_KEY
};

// Master Treasuries are strictly RECIPIENTS here. Signer keys are never needed for them.
const MASTER_DEPOSITS = {
    XDC: "0x3b51f488f729e5cfa566990fd7f069f364b6984d",
    FLARE: "0x6fed6c7501ac980548dae096f022ae3758e6decc"
};

const SUPPORTED_CHAINS = {
    XDC: {
        rpc: 'https://erpc.xdcrpc.com/',
        chainId: 50,
        tokenContract: '0xd38109F587bd0326CAd60a18CF3C1ECD546809a6' // SGC on XDC
    },
    FLARE: {
        rpc: 'https://flare.public-rpc.com',
        chainId: 14,
        tokenContract: '0x495daFA49eD19f3bFC3ddeb7e048f20ff149778f' // SGC on Flare
    }
};

const ERC20_ABI = [
    "function transfer(address to, uint256 amount) returns (bool)",
    "function balanceOf(address account) view returns (uint256)"
];

let isSweeperRunning = false;

// 🦅 Decrypts AES-256-GCM vaulted keys; falls back cleanly to plaintext if not encrypted
function resolvePrivateKey(record) {
    if (typeof record.privateKey === 'string' && record.privateKey.startsWith('0x')) {
        return record.privateKey;
    }

    if (record.encryptedKey && record.iv && record.authTag) {
        const vaultSecret = process.env.EVM_VAULT_ENCRYPTION_KEY || process.env.JWT_SECRET;
        if (!vaultSecret) {
            throw new Error("EVM_VAULT_ENCRYPTION_KEY missing in environment variables.");
        }
        const keyHash = crypto.createHash('sha256').update(vaultSecret).digest();
        const decipher = crypto.createDecipheriv('aes-256-gcm', keyHash, Buffer.from(record.iv, 'hex'));
        decipher.setAuthTag(Buffer.from(record.authTag, 'hex'));
        let decrypted = decipher.update(record.encryptedKey, 'hex', 'utf8');
        decrypted += decipher.final('utf8');
        return decrypted;
    }

    return record.privateKey;
}

// 🦅 Releases stuck 'SWEEPING' locks older than 15 minutes
async function releaseStaleLocks() {
    const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
    await mongoose.connection.db.collection('ephemeral_keys').updateMany(
        { status: 'SWEEPING', lockedAt: { $lt: fifteenMinutesAgo } },
        { $set: { status: 'ACTIVE' },$unset: { lockedAt: "" } }
    );
}

async function runSweeper() {
    if (isSweeperRunning) {
        logger.warn({ module: 'EvmSweeper', event: 'busy', message: 'Previous sweep cycle still in progress. Skipping.' });
        return;
    }

    isSweeperRunning = true;
    logger.info({ module: 'EvmSweeper', event: 'start', message: 'Initiating atomic EVM sweep cycle' });

    try {
        await releaseStaleLocks();

        while (true) {
            // 🦅 ATOMIC LOCK: Grab one active wallet at a time to prevent double-spending
            const record = await mongoose.connection.db.collection('ephemeral_keys').findOneAndUpdate(
                { status: 'ACTIVE' },
                { $set: { status: 'SWEEPING', lockedAt: new Date() } },
                { returnDocument: 'after' }
            );

            if (!record) break; // Queue empty

            const chainUpper = record.chain === 'FLR' ? 'FLARE' : record.chain.toUpperCase();
            const chainConfig = SUPPORTED_CHAINS[chainUpper];
            const gasFunderKey = GAS_FUNDER_PRIVATE_KEYS[chainUpper];
            const masterAddress = MASTER_DEPOSITS[chainUpper];

            if (!chainConfig || !gasFunderKey) {
                logger.warn(`⚠️ [SWEEPER] Skipping ${record.depositAddress} - Missing config or gas funder key for ${chainUpper}`);
                await mongoose.connection.db.collection('ephemeral_keys').updateOne(
                    { _id: record._id },
                    { $set: { status: 'ACTIVE' },$unset: { lockedAt: "" } }
                );
                continue;
            }

            const provider = new ethers.JsonRpcProvider(chainConfig.rpc);
            const gasFunderWallet = new ethers.Wallet(gasFunderKey, provider);

            let rawPrivateKey;
            try {
                rawPrivateKey = resolvePrivateKey(record);
            } catch (decErr) {
                logger.error({ module: 'EvmSweeper', event: 'decrypt_failed', address: record.depositAddress, error: decErr.message });
                await mongoose.connection.db.collection('ephemeral_keys').updateOne(
                    { _id: record._id },
                    { $set: { status: 'FAILED_KEY_ERROR', error: decErr.message } }
                );
                continue;
            }

            const tempWallet = new ethers.Wallet(rawPrivateKey, provider);
            const tokenContract = new ethers.Contract(chainConfig.tokenContract, ERC20_ABI, tempWallet);

            try {
                // 1. Inspect SGC Token Balance
                const tokenBalance = await tokenContract.balanceOf(tempWallet.address);

                if (tokenBalance === 0n) {
                    const ageInHours = (Date.now() - new Date(record.createdAt).getTime()) / (1000 * 60 * 60);
                    if (ageInHours > 24) {
                        await markAsSwept(record._id, 'EXPIRED_EMPTY');
                    } else {
                        // Return to ACTIVE pool to await deposit
                        await mongoose.connection.db.collection('ephemeral_keys').updateOne(
                            { _id: record._id },
                            { $set: { status: 'ACTIVE' },$unset: { lockedAt: "" } }
                        );
                    }
                    continue;
                }

                console.log(`[SWEEPER] Found ${ethers.formatUnits(tokenBalance, 18)} SGC in ${tempWallet.address} on ${chainUpper}`);

                // 2. Dynamic Gas Estimation with 25% safety buffer
                const feeData = await provider.getFeeData();
                const minGasPrice = ethers.parseUnits('30', 'gwei');
                const gasPrice = (feeData.gasPrice && feeData.gasPrice > minGasPrice) ? feeData.gasPrice : minGasPrice;

                let estimatedGasLimit;
                try {
                    const rawGas = await tokenContract.transfer.estimateGas(masterAddress, tokenBalance);
                    estimatedGasLimit = (rawGas * 125n) / 100n;
                } catch {
                    estimatedGasLimit = 80000n; // Safe fallback limit
                }

                const requiredGas = gasPrice * estimatedGasLimit;
                const nativeBalance = await provider.getBalance(tempWallet.address);

                // 3. Sponsor Gas from Dedicated Funder if needed
                if (nativeBalance < requiredGas) {
                    const deficit = requiredGas - nativeBalance;
                    console.log(`[SWEEPER] Funding gas deficit (${ethers.formatEther(deficit)}) to ${tempWallet.address}...`);

                    const fundTx = await gasFunderWallet.sendTransaction({
                        to: tempWallet.address,
                        value: deficit
                    });
                    await fundTx.wait(1);
                    console.log(`[SWEEPER] Gas funded successfully: ${fundTx.hash}`);
                }

                // 4. Sweep SGC Token Liquidity to Master Treasury
                console.log(`[SWEEPER] Sweeping to Master Treasury (${masterAddress})...`);
                const sweepTx = await tokenContract.transfer(masterAddress, tokenBalance, {
                    gasLimit: estimatedGasLimit,
                    gasPrice: gasPrice
                });

                const receipt = await sweepTx.wait(1);
                console.log(`[SWEEPER] ✅ Sweep confirmed on-chain! Block: ${receipt.blockNumber} | Tx: ${sweepTx.hash}`);

                // 5. Finalize Database State
                await markAsSwept(record._id, 'SWEPT', sweepTx.hash);

            } catch (sweepErr) {
                logger.error({ module: 'EvmSweeper', address: tempWallet.address, error: sweepErr.message });
                await mongoose.connection.db.collection('ephemeral_keys').updateOne(
                    { _id: record._id },
                    { 
                        $set: { status: 'ACTIVE', lastError: sweepErr.message }, 
                        $inc: { sweepRetries: 1 },$unset: { lockedAt: "" } 
                    }
                );
            }
        }
    } catch (dbErr) {
        logger.error({ module: 'EvmSweeper', event: 'db_error', error: dbErr.message });
    } finally {
        isSweeperRunning = false;
    }
}

async function markAsSwept(recordId, finalStatus, txHash = null) {
    const update = {
        status: finalStatus,
        sweptAt: new Date()
    };
    if (txHash) update.sweepTxHash = txHash;

    await mongoose.connection.db.collection('ephemeral_keys').updateOne(
        { _id: recordId },
        { $set: update,$unset: { lockedAt: "" } }
    );
}

// Direct execution harness
if (require.main === module) {
    const mongoUri = process.env.MONGO_URI || "mongodb://localhost:27017/boredseagullclub";
    mongoose.connect(mongoUri)
        .then(() => {
            logger.info({ module: 'EvmSweeper', event: 'db_connected' });
            runSweeper();
            setInterval(runSweeper, 15 * 60 * 1000);
        })
        .catch(err => {
            logger.error({ module: 'EvmSweeper', event: 'db_connection_failed', error: err.message });
            process.exit(1);
        });
}

module.exports = runSweeper;
