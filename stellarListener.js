const StellarSdk = require('@stellar/stellar-sdk');
const mongoose = require('mongoose');
const Decimal = require('decimal.js');

const Deposit = require('./models/Deposit');
const User = require('./models/User');
const Ledger = require('./models/Ledger');
const logger = require('./logger');
const axios = require('axios');
const client = require('prom-client');
const { register } = require('./services/metrics');
const { handleInboundDeposit } = require('./UnifiedOrchestrator'); // 🦅 Added Orchestrator

const HORIZON = process.env.STELLAR_HORIZON_URL || 'https://horizon.stellar.org';
const DEPOSIT_ADDRESS = process.env.STELLAR_DEPOSIT_ADDRESS;
const SEAGULLCASH_ISSUER =
  process.env.STELLAR_SEAGULLCASH_ISSUER ||
  'GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7';

const server = new StellarSdk.Horizon.Server(HORIZON);

let highestSeenLedger = 0;
let reconnectAttempts = 0;

setInterval(updateLedgerLag, 60000);
setInterval(saveLedgerCheckpoint, 30000);

async function startStellarListener() {
  console.log(`[STELLAR-LISTENER] Booting up... Watching ${DEPOSIT_ADDRESS} on ${HORIZON}`);

  const lastLedger = await Ledger.findOne({ chain: 'XLM' }).sort({ ledger_index: -1 });
  if (lastLedger) {
    highestSeenLedger = lastLedger.ledger_index;
    console.log(`[STELLAR-LISTENER] Resuming from ledger: ${highestSeenLedger}`);
  }

  await scanGaps();
  startStream();
}

function startStream() {
  reconnectAttempts = 0;
  // 🦅 FIXED CURSOR: Horizon streams require paging_tokens, not ledgers.
  const cursor = 'now'; 

  console.log(`[STELLAR-LISTENER] Connecting to live stream (cursor: now)...`);

  const es = server
    .payments()
    .forAccount(DEPOSIT_ADDRESS)
    .cursor(cursor)
    .join('transactions')
    .stream({
      onmessage: async (payment) => {
        try {
          await handlePayment(payment);
        } catch (err) {
          console.error(`[STELLAR-LISTENER] ❌ Payment processing error:`, err.message);
        }
      },
      onerror: (err) => {
        console.error(`[STELLAR-LISTENER] ⚠️ Stream error! Reconnecting...`, err.message || err);
        es.close();
        reconnectAttempts++;
        const delay = Math.min(1000 * Math.pow(1.6, reconnectAttempts), 60000);
        setTimeout(startStream, delay);
      }
    });
}

async function handlePayment(payment) {
  if (payment.type !== 'payment') return;

  const ledger = payment.ledger;
  if (ledger > highestSeenLedger) {
    highestSeenLedger = ledger;
  }

  const txHash = payment.transaction_hash;
  const tx = payment.transaction_attr;
  
  let memo = null;
  if (tx && tx.memo_type === 'text') memo = tx.memo;
  if (tx && tx.memo_type === 'id') memo = tx.memo?.toString();

  let token = 'XLM';
  let amount = payment.amount;

  if (payment.asset_type !== 'native') {
    // 🦅 CASE-INSENSITIVE SMART CHECK
    const code = payment.asset_code ? payment.asset_code.toUpperCase() : '';
    if (
      (code === 'SEAGULLCASH' || code === 'SGCASH') &&
      payment.asset_issuer === SEAGULLCASH_ISSUER
    ) {
      token = 'SEAGULLCASH'; 
    } else {
      return; 
    }
  }

  console.log(`[STELLAR-INSPECT] Evaluating tx: ${txHash.slice(0, 12)}... | Asset: ${token} | Memo: ${memo || 'NONE'}`);

  if (!memo) return;

  // 🦅 1. CHECK FOR BRIDGE TICKET FIRST (Orchestrator Integration)
  const safeMemoNum = !isNaN(memo) ? Number(memo) : memo;
  
  const bridgeMatch = await mongoose.connection.db.collection('tickets').findOne({
    $or: [
      { memo: memo },
      { memo: safeMemoNum },
      { tag: memo },
      { tag: safeMemoNum }
    ],
    status: { $in: ['PENDING', 'AWAITING_DEPOSIT', 'DETECTED'] }
  });

  if (bridgeMatch) {
    console.log(`[STELLAR-LISTENER] Bridge ticket matched for identifier: ${memo}. Routing to orchestrator.`);
    await handleInboundDeposit('XLM', {
      hash: txHash,
      amount: amount,
      memo: memo
    });
    return; // Exit here so it doesn't try to credit a standard user wallet
  }

  // 🦅 2. NOW CHECK IF IT ALREADY EXISTS FOR STANDARD USER WALLET
  const exists = await Deposit.exists({ txHash, chain: 'XLM' });
  if (exists) {
    console.log(`[STELLAR-LISTENER] ⚠️ Transaction ${txHash.slice(0,12)} already indexed. Skipping.`);
    return;
  }

  if (!/^\d+$/.test(memo)) {
    return;
  }

  const user = await User.findOne({ depositTag: memo }, { _id: 1 });
  if (!user) {
    return;
  }

  console.log(`[STELLAR-LISTENER] Standard deposit matched for User: ${user._id}. Crediting wallet.`);

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await Deposit.create([{
        userId: user._id,
        walletAddress: payment.from,
        chain: 'XLM',
        token,
        txHash,
        amount: mongoose.Types.Decimal128.fromString(amount),
        confirmations: 1,
        ledgerIndex: ledger,
        timestamp: new Date(payment.created_at),
        status: 'DETECTED',
        memo
      }], { session });

      await User.updateOne(
        { _id: user._id },
        { $inc: { [`balances.${token}`]: mongoose.Types.Decimal128.fromString(amount) } },
        { session }
      );
    });
    console.log(`[STELLAR-LISTENER] ✅ Successfully credited ${amount} ${token} to user.`);
  } catch (err) {
    if (err.code !== 11000) {
      console.error(`[STELLAR-LISTENER] ❌ Database write failed:`, err.message);
    }
  } finally {
    session.endSession();
  }
}

async function saveLedgerCheckpoint() {
  if (!highestSeenLedger) return;
  try {
    await Ledger.findOneAndUpdate(
      { chain: 'XLM' },
      { ledger_index: highestSeenLedger, updatedAt: new Date() },
      { upsert: true }
    );
  } catch (err) {}
}

async function updateLedgerLag() {
  try {
    const latest = (await server.ledgers().order('desc').limit(1).call()).records[0].sequence;
  } catch (err) {}
}

async function scanGaps() {
  try {
    console.log(`[STELLAR-LISTENER] Scanning recent ledgers for missed transactions...`);
    const recent = await server
      .payments()
      .forAccount(DEPOSIT_ADDRESS)
      .order('desc')
      .limit(20)
      .join('transactions')
      .call();

    for (const payment of recent.records.reverse()) {
      await handlePayment(payment);
    }
    console.log(`[STELLAR-LISTENER] Gap scan complete.`);
  } catch (err) {
    console.error(`[STELLAR-LISTENER] ❌ Gap scan failed:`, err.message);
  }
}

// 🦅 THE MISSING IGNITION BLOCK
// This tells PM2 to actually start the connection and run the listener
if (require.main === module) {
  const mongoUri = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/boredseagullclub";
  mongoose.connect(mongoUri)
    .then(() => {
      console.log('✅ [STELLAR-LISTENER] MongoDB connected. Initiating worker...');
      startStellarListener();
    })
    .catch(err => {
      console.error('❌ [STELLAR-LISTENER] MongoDB connection failed:', err);
      process.exit(1);
    });
}

module.exports = startStellarListener;
