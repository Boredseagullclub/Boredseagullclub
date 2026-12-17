const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const mongoose = require('mongoose');
const Queue = require('bull'); // 👈 Enter Redis
const { ethers } = require('ethers');
const xrpl = require('xrpl');
const stellar = require('@stellar/stellar-sdk');
const StellarSdk = require('@stellar/stellar-sdk');
const { Client: HbarClient, TransferTransaction, Hbar } = require("@hashgraph/sdk");

const { getAndIncrementNonce, syncNonceWithChain, decrementNonce } = require('./nonceManager');
const { settleOnChain } = require('./bridgeService');
const socketService = require('./socketService');
const EngineTransaction = require('../models/Transaction');
const logger = require('../utils/logger');
const config = require('../config');

// 🦅 REDIS QUEUE INITIALIZATION
const redisUrl = process.env.REDIS_URI || 'redis://127.0.0.1:6379';
const payoutQueue = new Queue('bridge-payouts', redisUrl, {
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: true, // Keep Redis memory clean
  }
});

// 🦅 THE SOVEREIGN OVERRIDE: Kills ENS and Checksum errors
ethers.resolveAddress = (target) => {
  if (typeof target === 'string') {
    let clean = target.toLowerCase().trim();
    clean = clean.replace(/^0x/, '').replace(/^xdc/, '');
    return `0x${clean}`;
  }
  return target;
};

const TREASURY = {
  XRPL: { address: 'rVKvTekTiqygS9qB27MPmsoDLyuD8PksF' },
  XLM: { address: 'GD2VMYH62JD2ZGTMMWFCU5YNMASC5NWZ5FM5WN2GWLYAACYXP6BKG44I' },
  HBAR: { address: '0.0.10419620' },
  XDC: { address: 'xdc3B51F488f729e5Cfa566990Fd7f069F364b6984D' },
  FLARE: { address: '0x6FeD6C7501Ac980548DAE096F022Ae3758E6DecC' }
};

const notifyUser = (socketService && socketService.notifyUser)
  ? socketService.notifyUser
  : (uid, ev, data) => console.log(`📢 MOCK_NOTIFY: [${ev}] for ${uid}`);

/**
 * 🦅 CORE ENGINE: Now takes a Bull Job instead of a raw ID
 */
async function executeOnChainPayout(job) {
  const withdrawalId = job.data.withdrawalId;
  const safeId = new mongoose.Types.ObjectId(withdrawalId);

  // 🦅 1. THE ATOMIC LOCK (The Vault Door)
  const result = await mongoose.connection.db.collection('deposits').findOneAndUpdate(
    { _id: safeId, status: { $in: ['CREDITED', 'DETECTED', 'PENDING'] } },
    { $set: { status: 'PROCESSING', startedAt: new Date() } },
    { returnDocument: 'after' }
  );

  const payout = result?.value || result;

  if (!payout) {
    console.log(`🔒 [IDEMPOTENCY DROP] Lock failed for ${withdrawalId}. Ticket is already locked, completed, or invalid.`);
    return; // Safely exit without failing the Redis job
  }

  job.progress(10); // Update Redis job state

  // 🦅 2. THE SOVEREIGN SYNC
  const ticket = await mongoose.connection.db.collection('deposits').findOne({ memo: payout.memo }) || payout;

  // 🚨 Strict Validation - No Guesses
  const toChain = String(ticket.toChain || payout.toChain).toUpperCase();
  const fromChain = String(ticket.fromChain || payout.chain).toUpperCase();

  if (!toChain || toChain === 'UNDEFINED') throw new Error(`CRITICAL: toChain is missing.`);
  if (!fromChain || fromChain === 'UNDEFINED') throw new Error(`CRITICAL: fromChain is missing.`);

  // 🎯 3. STRICT TARGET RESOLUTION & CHAIN ENFORCEMENT
  const fromSymbol = String(ticket.fromSymbol || ticket.fromToken || ticket.symbol)?.toUpperCase().trim();
  let token = String(ticket.toSymbol || ticket.toToken || ticket.targetToken || ticket.token)?.toUpperCase().trim();

  if (!fromSymbol || fromSymbol === 'UNDEFINED') throw new Error(`CRITICAL: fromSymbol is missing in ticket.`);

  // 🚨 THE EVM WALL: XDC and Flare ONLY support SeagullCoin.
  // If a ticket asks for something else on these chains, force it to SeagullCoin.
  if (['XDC', 'FLARE'].includes(toChain)) {
    token = 'SEAGULLCOIN';
  }

// 🚨 THE XLM/HBAR WALL: These chains ONLY support SeagullCash.
  // If a ticket asks for SeagullCoin on these chains, force it back to SeagullCash.
  if (['XLM', 'HBAR'].includes(toChain)) {
    token = 'SEAGULLCASH';
  }

  if (!token || token === 'UNDEFINED') throw new Error(`CRITICAL: toSymbol (token) is missing in ticket.`);

  const amount = parseFloat(ticket.amount ? ticket.amount.toString() : "0");

  let ratio = "1:1";
  let amountToSend;

    // 🦅 THE SOVEREIGN CROSS-ASSET ENGINE
  if (fromSymbol === 'RLUSD' && token === 'SEAGULLCASH') {
    const sghPrice = ticket.livePrice || 0.000000073;
    amountToSend = (amount / sghPrice).toFixed(7);
    ratio = "1:1 USD Parity (Expansion)";
  } else if (fromSymbol === 'SEAGULLCASH' && token === 'RLUSD') {
    const sghPrice = ticket.livePrice || 0.000000073;
    amountToSend = (amount * sghPrice).toFixed(7);
    ratio = "1:1 USD Parity (Contraction)";
  } else if (fromSymbol === 'SEAGULLCASH' && token === 'SEAGULLCOIN') {
    amountToSend = (amount / 1000).toFixed(7);
    ratio = "1000:1 (Contraction)";
  } else if (fromSymbol === 'SEAGULLCOIN' && token === 'SEAGULLCASH') {
    amountToSend = (amount * 1000).toFixed(7);
    ratio = "1:1000 (Expansion)";
  } else {
    amountToSend = amount.toFixed(7);
    ratio = "1:1 (Parity)";
  }


  job.progress(30);
  console.log(`🛰️  VOYAGE: [${fromChain}] -> [${toChain}] | Math: ${ratio} | Source: ${fromSymbol} | Target: ${token}`);


  const rpcUrl = process.env[`${toChain}_RPC_URL`];
  const hotWalletKey = process.env[`${toChain}_HOT_WALLET_KEY`];

  if (!rpcUrl || !hotWalletKey) {
    const msg = `Missing RPC/Key for ${toChain}`;
    await mongoose.connection.db.collection('withdrawals').updateOne({ _id: safeId }, { $set: { status: 'FAILED', error: msg, updatedAt: new Date() } });
    throw new Error(msg);
  }

  try {
    // 🦅 4. THE SUPER SANITIZER
    const rawAddr = String(ticket.destinationAddress || payout.walletAddress || "").trim();
    let finalAddress = "";

    if (toChain === 'HBAR' || toChain === 'XRP' || toChain === 'XRPL') {
      finalAddress = rawAddr;
    } else if (toChain === 'XLM') {
      finalAddress = rawAddr.toUpperCase().replace(/^0X/, '');
    } else {
      let cleanHex = rawAddr.toLowerCase().replace(/^0x/, '').replace(/^xdc/, '');
      finalAddress = `0x${cleanHex}`;
    }

    job.progress(50);
    console.log(`🚀 Bridge Ignited: [${toChain}] Sending ${amountToSend} ${token} to ${finalAddress}`);

    // 🚀 5. THE UNIVERSAL BROADCAST
    const txHash = await settleOnChain(finalAddress, amountToSend, token, toChain);
    job.progress(80);

    // 🏦 5.5 INSTITUTIONAL ARCHIVE
    try {
      await mongoose.connection.db.collection('isomessages').insertOne({
        txHash: txHash,
        chain: toChain,
        messageType: 'pacs.008',
        endToEndId: ticket.memo || `SGL-${Date.now()}`,
        instructionId: safeId.toString(),
        debtor: {
          name: "Seagull Liquidity Node",
          address: TREASURY[toChain]?.address || "INTERNAL_VAULT",
          agent: "SEAGULL_PROTOCOL"
        },
        creditor: {
          name: "Sovereign Recipient",
          address: finalAddress,
          agent: "EXTERNAL_WALLET"
        },
        remittanceInfo: `Bridge Settlement: ${fromChain} to ${toChain}`,
        rawXml: `<FIToFICstmrCdtTrf><GrpHdr><MsgId>${txHash}</MsgId></GrpHdr><CdtTrfTxInf><PmtId><EndToEndId>${ticket.memo}</EndToEndId></PmtId><IntrBkSttlmAmt Ccy="${token}">${amountToSend}</IntrBkSttlmAmt></CdtTrfTxInf></FIToFICstmrCdtTrf>`,
        createdAt: new Date()
      });
      console.log(`🏦 ISO ARCHIVE: Message recorded for ${txHash}`);
    } catch (isoErr) {
      console.error(`⚠️ ISO ARCHIVE FAILED: ${isoErr.message}`);
    }

       // 🦅 6. THE ATOMIC COMPLETION
    // 1. Mark the internal deposit as complete
    await mongoose.connection.db.collection('deposits').updateOne(
      { _id: safeId },
      {
        $set: {
          status: 'COMPLETED',
          payoutHash: txHash,
          token: token,
          confirmations: 1,
          updatedAt: new Date(),
          isoAnchored: true,
          conversion: { ratio, baseAmount: amount, issuedAmount: amountToSend }
        }
      }
    );

    // 2. THE UI FIX: Mark the actual user-facing ticket as complete!
    await mongoose.connection.db.collection('tickets').updateOne(
      { 
        $or: [
          { _id: safeId },
          { memo: ticket.memo || payout.memo }
        ]
      },
      {
        $set: {
          status: 'COMPLETED',
          outTxHash: txHash,
          updatedAt: new Date()
        }
      }
    );


    // 📢 7. THE NOTIFICATION
    const userId = payout.userId || payout.user_id;
    if (userId && typeof notifyUser === 'function') {
      notifyUser(userId, 'BRIDGE_SETTLED', { txHash, asset: token, amount: amountToSend, status: 'COMPLETED', network: toChain });
    }

    job.progress(100);
    console.log(`✅ VOYAGE COMPLETE: [${fromChain} ➔ ${toChain}] Hash: ${txHash}\n`);
    return txHash;

  } catch (err) {
    console.error(`❌ SETTLEMENT FAILED: ${err.message}`);
    await mongoose.connection.db.collection('deposits').updateOne({ _id: safeId }, { $set: { status: 'FAILED', error: err.message, updatedAt: new Date() } });
    throw err; // Throwing fails the job in Redis, triggering the automatic exponential backoff retry
  }
}

// 🦅 THE BOOTLOADER (Replaces the setInterval loop entirely)
const startEngine = async () => {
  try {
    const mongoUri = process.env.MONGO_URI || process.env.MOGNODB_URI;
    if (!mongoUri) throw new Error("MONGO_URI is missing.");
    await mongoose.connect(mongoUri);

    console.log(`✅ DATABASE CONNECTED. Redis Queue Listening [PM2 ID: ${process.env.pm_id || 'LOCAL'}]`);

    // The worker processes 5 jobs concurrently without blocking the event loop
    payoutQueue.process(5, async (job) => {
      console.log(`📥 [REDIS] Job Picked: ${job.data.withdrawalId}`);
      return await executeOnChainPayout(job);
    });

    payoutQueue.on('completed', (job, result) => {
      console.log(`🎯 [REDIS] Job ${job.id} finalized successfully.`);
    });

    payoutQueue.on('failed', (job, err) => {
      console.error(`💀 [REDIS] Job ${job.id} failed: ${err.message}. Retries left: ${job.opts.attempts - job.attemptsMade}`);
    });

  } catch (err) {
    console.error("🚨 CRITICAL: Engine failed to boot:", err.message);
  }
};

if (require.main === module || process.env.pm_exec_path === __filename || process.env.name === 'payoutEngine') {
  startEngine();
}
module.exports = { executeOnChainPayout, payoutQueue };
