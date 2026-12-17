require('dotenv').config();
const Deposit = require('../models/Deposit');
const User = require('../models/User');
const mongoose = require('mongoose');
const Decimal = require('decimal.js');
const logger = require('../utils/logger');
const axios = require('axios');

const SLACK_WEBHOOK = process.env.SLACK_WEBHOOK_URL;

// Per-chain confirmation modules
const chainConfirmations = {
  FLARE: require('./ChainConfirmations/evm'),
  XDC: require('./ChainConfirmations/evm'),
  XRPL: require('./ChainConfirmations/xrpl'),
  XLM: require('./ChainConfirmations/stellar'),
  HBAR: require('./ChainConfirmations/hedera'),
};

// Atomic transaction wrapper
async function withTransaction(fn) {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const result = await fn(session);
    await session.commitTransaction();
    return result;
  } catch (err) {
    await session.abortTransaction();
    throw err;
  } finally {
    session.endSession();
  }
}

// Safe credit using Decimal.js
async function creditUser(user, token, amount, session) {
  const current = user.balances.get(token)
    ? new Decimal(user.balances.get(token).toString())
    : new Decimal(0);

  const delta = new Decimal(amount.toString());
  const newBalance = current.plus(delta);

  user.balances.set(token, mongoose.Types.Decimal128.fromString(newBalance.toFixed(18)));
  await user.save({ session });
}

// Slack alert
async function sendSlackAlert(message) {
  if (!SLACK_WEBHOOK) return;
  try {
    await axios.post(SLACK_WEBHOOK, { text: message });
  } catch (err) {
    logger.error(`[DepositEngine] Slack alert failed: ${err.message}`);
  }
}

// Process single deposit safely
async function processDeposit(dep) {
  if (!dep || !['DETECTED', 'AWAITING_DEPOSIT', 'PENDING'].includes(dep.status)) return 'SKIPPED';

  return withTransaction(async (session) => {
    // Atomic Optimistic Lock
    const locked = await Deposit.findOneAndUpdate(
      { _id: dep._id, status: { $in: ['DETECTED', 'AWAITING_DEPOSIT', 'PENDING'] } },
      { status: 'PROCESSING' },
      { session, new: true }
    );

    if (!locked) {
      return 'SKIPPED';
    }

    const confirmFn = chainConfirmations[dep.chain];
    if (!confirmFn) throw new Error(`Unsupported chain: ${dep.chain}`);

    const { confirmed, confirmations = 0 } = await confirmFn(dep);

    if (!confirmed) {
      // Revert status to retry on next cycle
      await Deposit.updateOne(
        { _id: dep._id },
        {
          $set: {
            status: 'AWAITING_DEPOSIT',
            lastChecked: new Date(),
            confirmations
          }
        },
        { session }
      );
      return 'SKIPPED';
    }

    const user = await User.findOne({
      $or: [
        { publicAddress: dep.userId },
        { publicAddress: dep.walletAddress },
        { 'wallets.stellar': dep.walletAddress },
        { 'wallets.xrpl': dep.walletAddress }
      ]
    }).session(session);

    if (!user) throw new Error('User not found for deposit');

    await creditUser(user, dep.token || dep.symbol, dep.amount, session);

    const updated = await Deposit.findOneAndUpdate(
      { _id: dep._id, status: 'PROCESSING' },
      { status: 'CREDITED', creditedAt: new Date(), confirmations },
      { session, new: true }
    );

    if (!updated) throw new Error('Deposit state changed unexpectedly');

    logger.info({
      module: 'DepositEngine',
      depositId: dep._id,
      token: dep.token || dep.symbol,
      amount: dep.amount.toString(),
      status: 'CREDITED'
    });

    return 'CREDITED';
  }).catch(async (err) => {
    logger.error({ module: 'DepositEngine', depositId: dep._id, error: err.message });

    await Deposit.updateOne(
      { _id: dep._id },
 
     { status: 'FAILED', error: err.message }
    ).catch(() => {});

    await sendSlackAlert(`[DepositEngine] ❌ Deposit ${dep._id} FAILED: ${err.message}`);
    return 'FAILED';
  });
}

let isRunning = false;

// Main cycle — Parallelized execution for enterprise scale
async function runConfirmationCycle() {
  if (isRunning) return;
  isRunning = true;

  try {
    const deposits = await Deposit.find({
      status: { $in: ['DETECTED', 'AWAITING_DEPOSIT', 'PENDING'] }
    }).limit(50);

    if (deposits.length === 0) return;

    // 🚀 Process all fetched deposits concurrently instead of sequentially
    const results = await Promise.allSettled(deposits.map(dep => processDeposit(dep)));

    const creditedCount = results.filter(r => r.status === 'fulfilled' && r.value === 'CREDITED').length;

    if (creditedCount > 0) {
      logger.info({
        module: 'DepositEngine',
        msg: 'Cycle complete',
        credited: creditedCount,
        totalEvaluated: deposits.length
      });
    }
  } finally {
    isRunning = false;
  }
}

module.exports = { runConfirmationCycle, processDeposit };
