const BridgeService = require('./services/bridgeService');
const Session = require('./models/Session');
const Withdrawal = require('./models/Withdrawal');
const logger = require('./utils/logger');
const { ethers } = require('ethers');
const mongoose = require('mongoose');
const Queue = require('bull');
const payoutQueue = new Queue('bridge-payouts', process.env.REDIS_URI || 'redis://127.0.0.1:6379');

/**
 * 🦅 THE ENS GLOBAL KILLER
 */
if (ethers.resolveAddress) {
    ethers.resolveAddress = (target) => {
        if (typeof target === 'string' && target.startsWith('0x')) return target;
        return target;
    };
}

/**
 * handleInboundDeposit
 * Fixed for Strict Model Validation and Cross-Chain Execution.
 */

async function handleInboundDeposit(sourceChain, incomingTx) {
    let session = null;

    try {
        const txHash = incomingTx.hash;
        const txAmount = String(incomingTx.amount);

        const sessionId = (
            incomingTx.memo ||
            incomingTx.destinationTag ||
            incomingTx.memo_text ||
            incomingTx.tag
        );

        logger.info(`🔍 [${sourceChain}] Processing Inbound: ${txHash} | Amt: ${txAmount} | ID: ${sessionId || 'NONE'}`);

        // 🦅 BOUNTY HUNTER: Search the 'tickets' collection first, checking both Strings and Numbers
        let ticket = await mongoose.connection.db.collection('tickets').findOne({
            $or: [
                { sourceTxHash: txHash },
                { memo: String(sessionId) },
                { tag: String(sessionId) },
                { memo: Number(sessionId) },
                { tag: Number(sessionId) }
            ]
        });

        // 🦅 FALLBACK: Check 'deposits' strictly by transaction hash or explicit session ID (Amount-only match removed)
        if (!ticket && sessionId) {
            ticket = await mongoose.connection.db.collection('deposits').findOne({
                $or: [
                    { sourceTxHash: txHash },
                    { memo: String(sessionId) },
                    { tag: String(sessionId) },
                    { memo: Number(sessionId) },
                    { tag: Number(sessionId) }
                ]
            });
        }

        if (sessionId) {
            session = await Session.findOne({
                $or: [
                    { session_id: String(sessionId) },
                    { sessionId: String(sessionId) },
                    { "inbound.tag": String(sessionId) }
                ]
            }).lean();
        }

        if (!ticket && !session) {
            logger.warn(`⚠️  [${sourceChain}] STALL: No matching Ticket or Session for Tx ${txHash}`);
            return;
        }

        // 🦅 5. UNIFIED PAYOUT MAPPING
        const resolvedTargetChain = (ticket?.toChain || session?.targetChain).toUpperCase();
        const resolvedSourceChain = (sourceChain || ticket?.fromChain || ticket?.chain).toUpperCase();

        const resolvedFromToken = (
            ticket?.fromToken ||
            ticket?.fromSymbol ||
            ticket?.symbol ||
            session?.sourceToken ||
            session?.fromToken
        )?.toUpperCase();

        let resolvedToToken = (
            ticket?.toToken ||
            ticket?.toSymbol ||
            ticket?.targetToken ||
            ticket?.token ||
            ticket?.receiveToken ||
            session?.targetToken ||
            session?.toToken
        )?.toUpperCase();

        if (!resolvedToToken) {
            if (resolvedFromToken === 'SEAGULLCASH') {
                resolvedToToken = 'SEAGULLCOIN';
            } else if (resolvedFromToken === 'SEAGULLCOIN') {
                resolvedToToken = 'SEAGULLCASH';
            } else {
                resolvedToToken = resolvedFromToken;
            }
        }

        const payoutData = {
            amount: txAmount,
            token: resolvedToToken,
            fromSymbol: resolvedFromToken,
            toSymbol: resolvedToToken,
            toAddress: (ticket?.destinationAddress || ticket?.walletAddress || ticket?.toAddress || session?.targetAddress || "").trim(),
            toChain: resolvedTargetChain,
            fromChain: resolvedSourceChain,
            status: 'PENDING',
            memo: String(sessionId || ticket?.memo || ticket?.tag || ""),
            sourceTxHash: txHash,
            createdAt: new Date()
        };

        if (!payoutData.toAddress) {
            throw new Error("Payout failed: No toAddress found in Ticket or Session.");
        }

        // 🦅 6. EXECUTE PAYOUT TRIGGER
        const insertResult = await mongoose.connection.db.collection('deposits').insertOne({
            ...payoutData,
            txHash: `PENDING_${txHash}`,
            status: 'CREDITED',
            symbol: resolvedToToken,
            address: payoutData.toAddress,
            destination: payoutData.toAddress,
            walletAddress: payoutData.toAddress,
            target: payoutData.toAddress,
            to: payoutData.toAddress
        });

        logger.info(`🎯 [${resolvedTargetChain}] ALIGNED WITH ECOSYSTEM: Record added for ${resolvedToToken}.`);

        await payoutQueue.add({ withdrawalId: insertResult.insertedId });
        logger.info(`📥 [REDIS] Ticket pushed to worker queue: ${insertResult.insertedId}`);

        if (ticket) {
            await mongoose.connection.db.collection('tickets').updateOne(
                { _id: ticket._id },
                { $set: { status: 'COMPLETED', actualAmountReceived: txAmount, sourceTxHash: txHash, updatedAt: new Date() } }
            );
            await mongoose.connection.db.collection('deposits').updateOne(
                { _id: ticket._id },
                { $set: { status: 'COMPLETED', actualAmountReceived: txAmount, sourceTxHash: txHash, updatedAt: new Date() } }
            );
        }

        logger.info(`✅ BRIDGE QUEUED: ${sourceChain} -> ${payoutData.toChain} | Dest: ${payoutData.toAddress}`);

    } catch (err) {
        logger.error(`❌ BRIDGE FAILED [${sourceChain}]: ${err.message}`);
        if (session && session._id) {
            await Session.updateOne(
                { _id: session._id },
                { $set: { status: 'failed', lastError: err.message, updatedAt: new Date() } }
            );
        }
    }
}


module.exports = { handleInboundDeposit };
