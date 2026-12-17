const { sendTcgDiscordAlert } = require('./utils/discordTcgAlerts');
require('dotenv').config();
const { Client, Wallet } = require('xrpl');
const mongoose = require('mongoose');
const Decimal = require('decimal.js');

const Deposit = require('./models/Deposit');
const User = require('./models/User');
const Ledger = require('./models/Ledger');
const { LRUCache } = require('lru-cache');
const config = require('./config');
const { handleInboundDeposit } = require('./UnifiedOrchestrator');

let highestSeenLedger = 0;
let lastNetworkLedger = 0;

const userCache = new LRUCache({ max: 5000, ttl: 1000 * 60 * 60 });

// In-memory active lock for currently executing transactions & 30-min cooldown per offered NFT ID
const processingTxHashes = new Set();
const recentlyOfferedNftIds = new LRUCache({ max: 1000, ttl: 1000 * 60 * 30 });

// Guard against startXrplListener being called multiple times in the same process
let listenerStarted = false;

// Payment Token Issuers & Hex Codes
const APARTMENT_PAYMENT_ISSUER = 'rKjevbXgCs6sP8XTLz6SgcE5RKCLuiS1r3'; // SeagullApartment token issuer
const APARTMENT_HEX = '53656167756C6C41706172746D656E7400000000';

const MANSIONS_PAYMENT_ISSUER = 'rHr4mUQjRusoNNYnzCp5BFumyWjycgVHJS';  // SeagullMansions token issuer
const MANSIONS_HEX = '53656167756C6C4D616E73696F6E730000000000';

// Shared NFT Issuer & Treasury Wallet
const PROPERTY_NFT_ISSUER = 'rQrd9HrDAwq2ehHe9rNFLQMwoJ1G4puA55';
const MINT_TREASURY_ADDRESS = 'rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf';

const escHtml = (str) =>
  String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function notifyTcgSale(order, paidAmount, txHash) {
  const formattedAmt = Number(paidAmount).toLocaleString();
  const cardName = escHtml(order.cardName);
  const game = escHtml(order.game);
  const memo = escHtml(order.memo);

  // 1. Public Telegram Alert -> https://t.me/seagullmeme (NO buyer shipping address!)
  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const tgChatId = (process.env.TELEGRAM_CHAT_ID || '@seagullmeme').trim();

  if (tgToken && tgChatId) {
    const tgText =
      `🃏 <b>SEAGULL TCG CARD SOLD!</b>\n\n` +
      `<b>Card:</b> ${cardName} (${game})\n` +
      `<b>Escrow Paid:</b> ${formattedAmt} SeagullCash (SGH)\n` +
      `<b>Order Memo:</b> <code>${memo}</code>\n` +
      `<b>XRPL TX:</b> <a href="https://xrpscan.com/tx/${txHash}">View on XRPSCAN</a>\n\n` +
      `📦 <i>Seller: Go to seagull-xlm.xyz/tcg → SELLER CHECK and enter your Listing Password to unlock shipping details &amp; submit USPS tracking.</i>`;

    fetch(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: tgChatId,
        text: tgText,
        parse_mode: 'HTML',
        disable_web_page_preview: true
      })
    })
      .then(r => r.json())
      .then(d => { if (!d.ok) console.error('[TCG TG ERROR]:', d.description); })
      .catch(err => console.error('[TCG TG ERROR]:', err.message));
  }

  // 2. Optional Discord Webhook Alert
  const discordUrl = process.env.TCG_DISCORD_WEBHOOK?.trim();
  if (discordUrl) {
    fetch(discordUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content:
          `🃏 **SEAGULL TCG CARD SOLD!**\n` +
          `**Card:** ${order.cardName} (${order.game})\n` +
          `**Escrow Paid:** ${formattedAmt} SeagullCash (SGH)\n` +
          `**Order Memo:** \`${order.memo}\`\n` +
          `**TX:** https://xrpscan.com/tx/${txHash}\n` +
          `📦 *Seller: Unlock shipping details on seagull-xlm.xyz/tcg → SELLER CHECK using your Listing Password.*`
      })
    }).catch(err => console.error('[TCG DISCORD ERROR]:', err.message));
  }
}

let treasuryTxQueue = Promise.resolve();
function withTreasuryLock(task) {
  const run = treasuryTxQueue.then(task, task);
  treasuryTxQueue = run.catch(() => {});
  return run;
}


let cachedSghAsset = null;
let isProcessingTcgPayouts = false;

async function resolveSeagullCashAsset(client, treasuryAddress) {
  if (cachedSghAsset) return cachedSghAsset;

  // 1. Check .env overrides first
  if (process.env.SEAGULLCASH_CURRENCY && process.env.SEAGULLCASH_ISSUER) {
    cachedSghAsset = {
      currency: process.env.SEAGULLCASH_CURRENCY.trim(),
      issuer: process.env.SEAGULLCASH_ISSUER.trim()
    };
    return cachedSghAsset;
  }

  // 2. Check config.TOKENS
  const cfgSpec = config.TOKENS?.SEAGULLCASH;
  if (cfgSpec?.currency && cfgSpec?.networks?.XRP?.issuer) {
    cachedSghAsset = {
      currency: cfgSpec.currency,
      issuer: cfgSpec.networks.XRP.issuer
    };
    return cachedSghAsset;
  }

  // 3. Auto-detect exact currency hex & issuer from Treasury's live XRPL trustlines
  const linesResp = await client.request({
    command: 'account_lines',
    account: treasuryAddress
  });

  const expectedIssuer = process.env.XRPL_SGC_ISSUER || 'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK';
  const matchLine = (linesResp.result?.lines || []).find(line => {
    const decoded = line.currency.length > 3
      ? Buffer.from(line.currency, 'hex').toString('utf8').replace(/\0/g, '').trim().toUpperCase()
      : line.currency.toUpperCase();
    return line.account === expectedIssuer || decoded.includes('CASH') || decoded === 'SGCASH';
  });

  if (!matchLine) {
    throw new Error(`Could not find SeagullCash trustline on Treasury wallet ${treasuryAddress}`);
  }

  cachedSghAsset = { currency: matchLine.currency, issuer: matchLine.account };
  console.log(`[TCG-PAYOUT] Resolved SeagullCash asset: ${cachedSghAsset.currency} / ${cachedSghAsset.issuer}`);
  return cachedSghAsset;
}

let isProcessingAuctions = false;

async function processTcgAuctionLifecycle(client) {
  if (isProcessingAuctions || !client.isConnected()) return;
  isProcessingAuctions = true;
  try {
    const db = mongoose.connection.db;
    const listingsCol = db.collection('tcg_listings');
    const bidsCol = db.collection('tcg_bids');
    const ordersCol = db.collection('tcg_orders');
    const offersCol = db.collection('tcg_offers');
    const now = new Date();

    // 1. Settle ended auctions
    const endedAuctions = await listingsCol.find({
      listingType: 'AUCTION',
      status: 'AVAILABLE',
      auctionEndsAt: { $lte: now }
    }).limit(10).toArray();

    for (const listing of endedAuctions) {
      const winningBid = await bidsCol.findOne({ listingId: listing._id, status: 'LEADING' });
      if (!winningBid) {
        await listingsCol.updateOne(
          { _id: listing._id, status: 'AVAILABLE' },
          { $set: { status: 'EXPIRED', updatedAt: now } }
        );
        continue;
      }

      const lockRes = await listingsCol.updateOne(
        { _id: listing._id, status: 'AVAILABLE' },
        { $set: { status: 'SOLD', soldAt: now, wonBidMemo: winningBid.memo, updatedAt: now } }
      );
      if (lockRes.modifiedCount !== 1) continue;

      await bidsCol.updateOne(
        { _id: winningBid._id, status: 'LEADING' },
        { $set: { status: 'WON', wonAt: now, updatedAt: now } }
      );

      sendTcgDiscordAlert({ type: 'SALE', listing, amount: winningBid.bidCardSgh, currency: 'SGH', buyerWallet: winningBid.buyerWallet || '', txHash: winningBid.inboundTxHash || '' });

      await ordersCol.insertOne({
        memo: winningBid.memo,
        tag: winningBid.memo,
        fromAuctionBidId: winningBid._id,
        listingId: listing._id,
        game: winningBid.game,
        cardName: winningBid.cardName,
        rarity: winningBid.rarity,
        imageUrl: winningBid.imageUrl,
        condition: winningBid.condition,
        conditionNotes: winningBid.conditionNotes,
        grade: winningBid.grade,
        cardPriceSgh: winningBid.bidCardSgh,
        shippingCostSgh: winningBid.shippingCostSgh,
        expectedAmountSgh: winningBid.expectedAmountSgh,
        paidAmountSgh: winningBid.paidAmount || winningBid.expectedAmountSgh,
        depositAddress: winningBid.depositAddress,
        buyerName: winningBid.buyerName,
        shippingAddress: winningBid.shippingAddress,
        buyerCodeHash: winningBid.buyerCodeHash,
        buyerBioHash: winningBid.buyerBioHash || '',
        buyerWallet: winningBid.buyerWallet,
        sellerPayoutAddress: winningBid.sellerPayoutAddress,
        sellerContact: winningBid.sellerContact,
        status: 'PAID',
        trackingNumber: '',
        carrier: winningBid.isInternational ? 'INTL_POST' : 'USPS',
        shippingCountry: winningBid.shippingCountry,
        isInternational: winningBid.isInternational,
        buyerConfirmed: false,
        readyForPayout: false,
        escrowFrozen: false,
        disputeReason: '',
        payoutSent: false,
        inboundTxHash: winningBid.inboundTxHash,
        paymentCurrency: 'SGH',
        paidAt: now,
        createdAt: now,
        updatedAt: now
      });

      // Refund any pending funded offers on this auction card
      await offersCol.updateMany(
        { listingId: listing._id, status: 'FUNDED' },
        { $set: { status: 'REJECTED', refundPending: true, rejectedAt: now, updatedAt: now } }
      );
      console.log(`[TCG-AUCTION-WON] ✅ Auction "${listing.cardName}" settled -> Order #${winningBid.memo} (${winningBid.bidCardSgh} SGH)`);
    }

    // 2. Safety net: if a listing was bought via Buy It Now, refund any orphaned LEADING bid
    const leadingBids = await bidsCol.find({ status: 'LEADING' }).limit(50).toArray();
    for (const lb of leadingBids) {
      const l = await listingsCol.findOne({ _id: lb.listingId }, { projection: { status: 1, wonBidMemo: 1 } });
      if (!l || (l.status !== 'AVAILABLE' && l.wonBidMemo !== lb.memo)) {
        await bidsCol.updateOne(
          { _id: lb._id, status: 'LEADING' },
          { $set: { status: 'OUTBID', refundPending: true, outbidAt: now, updatedAt: now } }
        );
      }
    }

    // 3. Process ONE SGH bid refund (OUTBID / LATE / CANCELLED)
    const claimRes = await bidsCol.findOneAndUpdate(
      {
        refundPending: true,
        refundSent: { $ne: true },
        refundProcessing: { $ne: true },
        refundFailed: { $ne: true },
        status: { $in: ['OUTBID', 'LATE', 'CANCELLED'] }
      },
      { $set: { refundProcessing: true, refundAttemptedAt: now, updatedAt: now } },
      { returnDocument: 'after' }
    );
    const bid = claimRes?.value || (claimRes?._id ? claimRes : null);
    if (!bid) return;

    try {
      const treasurySecret = process.env.TREASURY_SECRET ? process.env.TREASURY_SECRET.trim() : '';
      if (!treasurySecret) throw new Error('Missing TREASURY_SECRET in .env');
      const treasuryWallet = treasurySecret.includes(' ')
        ? Wallet.fromMnemonic(treasurySecret)
        : Wallet.fromSeed(treasurySecret);

      const dest = String(bid.buyerWallet || '').trim();
      const refundAmount = String(bid.paidAmount || bid.expectedAmountSgh || '0').trim();
      if (!/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(dest) || new Decimal(refundAmount).lte(0)) {
        throw new Error(`Invalid bid refund dest (${dest}) or amount (${refundAmount})`);
      }

      const sghAsset = await resolveSeagullCashAsset(client, treasuryWallet.address);
      const refundTx = {
        TransactionType: 'Payment',
        Account: 'rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf',
        Destination: dest,
        Amount: { currency: sghAsset.currency, issuer: sghAsset.issuer, value: refundAmount }
      };
      console.log(`[TCG-BID-REFUND] Returning ${refundAmount} SGH to ${dest} (Bid #${bid.memo})...`);
      const prepared = await client.autofill(refundTx);
      const signed = treasuryWallet.sign(prepared);
      const result = await client.submitAndWait(signed.tx_blob);
      const txResult = result?.result?.meta?.TransactionResult;
      if (txResult !== 'tesSUCCESS') throw new Error(`XRPL refund failed: ${txResult}`);

      await bidsCol.updateOne(
        { _id: bid._id },
        { $set: { refundSent: true, refundPending: false, refundProcessing: false, refundTxHash: signed.hash, refundedAt: new Date(), updatedAt: new Date() } }
      );
      console.log(`[TCG-BID-REFUND] ✅ Refunded Bid #${bid.memo} (${signed.hash})`);
    } catch (refErr) {
      console.error(`[TCG-BID-REFUND-ERROR] Bid #${bid.memo}:`, refErr.message);
      await bidsCol.updateOne(
        { _id: bid._id },
        { $set: { refundProcessing: false, refundFailed: true, refundError: refErr.message, updatedAt: new Date() } }
      );
    }
  } catch (err) {
    console.error('[TCG-AUCTION-LIFECYCLE-ERROR]:', err.message);
  } finally {
    isProcessingAuctions = false;
  }
}

let isProcessingOfferRefunds = false;

async function processTcgOfferRefunds(client) {
  processTcgAuctionLifecycle(client).catch(() => {});
  if (isProcessingOfferRefunds || !client.isConnected()) return;
  isProcessingOfferRefunds = true;

  try {
    const offersCol = mongoose.connection.db.collection('tcg_offers');
    const now = new Date();

    // 1. Auto-expire any FUNDED offers past their deadline
    await offersCol.updateMany(
      { status: 'FUNDED', expiresAt: { $lte: now } },
      { $set: { status: 'EXPIRED', refundPending: true, updatedAt: now } }
    );

    // 2. Atomically claim ONE offer awaiting refund
    const claimRes = await offersCol.findOneAndUpdate(
      {
        refundPending: true,
        refundSent: { $ne: true },
        refundProcessing: { $ne: true },
        refundFailed: { $ne: true },
        status: { $in: ['CANCELLED', 'REJECTED', 'EXPIRED'] }
      },
      { $set: { refundProcessing: true, refundAttemptedAt: now, updatedAt: now } },
      { returnDocument: 'after' }
    );

    const offer = claimRes?.value || (claimRes?._id ? claimRes : null);
    if (!offer) return;

    try {
      const treasurySecret = process.env.TREASURY_SECRET ? process.env.TREASURY_SECRET.trim() : '';
      if (!treasurySecret) throw new Error('Missing TREASURY_SECRET in .env');

      const treasuryWallet = treasurySecret.includes(' ')
        ? Wallet.fromMnemonic(treasurySecret)
        : Wallet.fromSeed(treasurySecret);

      const dest = String(offer.buyerWallet || '').trim();
      const isRlusd = offer.paymentCurrency === 'RLUSD';
      // 100% refund of what the buyer actually sent (including the 5% fee for RLUSD)
      const refundAmount = String(
        offer.paidAmount || (isRlusd ? offer.expectedAmountRlusd : offer.expectedAmountSgh) || '0'
      ).trim();

      if (!/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(dest) || new Decimal(refundAmount).lte(0)) {
        throw new Error(`Invalid refund destination (${dest}) or amount (${refundAmount})`);
      }

      let amountObj;
      if (isRlusd) {
        amountObj = {
          currency: '524C555344000000000000000000000000000000',
          issuer: 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De',
          value: refundAmount
        };
      } else {
        const sghAsset = await resolveSeagullCashAsset(client, treasuryWallet.address);
        amountObj = {
          currency: sghAsset.currency,
          issuer: sghAsset.issuer,
          value: refundAmount
        };
      }

      console.log(`[TCG-OFFER-REFUND] Returning ${refundAmount} ${isRlusd ? 'RLUSD' : 'SGH'} to ${dest} (Offer #${offer.memo})...`);

      const refundTx = {
        TransactionType: 'Payment',
        Account: "rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf",
        Destination: dest,
        Amount: amountObj,
        Memos: [
          {
            Memo: {
              MemoType: Buffer.from('TCG_OFFER_REFUND', 'utf8').toString('hex').toUpperCase(),
              MemoData: Buffer.from(`Offer ${offer.memo} ${offer.status}`, 'utf8').toString('hex').toUpperCase()
            }
          }
        ]
      };

      const submitRes = await withTreasuryLock(async () => {
        const prepared = await client.autofill(refundTx);
        const signed = treasuryWallet.sign(prepared);
        return client.submitAndWait(signed.tx_blob);
      });

      const txResult = submitRes.result?.meta?.TransactionResult;
      if (txResult !== 'tesSUCCESS') {
        throw new Error(`XRPL refund failed: ${txResult}`);
      }

      await offersCol.updateOne(
        { _id: offer._id },
        {
          $set: {
            refundPending: false,
            refundProcessing: false,
            refundSent: true,
            refundTxHash: submitRes.result.hash,
            refundedAt: new Date(),
            updatedAt: new Date()
          }
        }
      );

      console.log(`[TCG-OFFER-REFUND-SUCCESS] ✅ Returned ${refundAmount} ${isRlusd ? 'RLUSD' : 'SGH'} to ${dest} | TX: ${submitRes.result.hash}`);
    } catch (refundErr) {
      await offersCol.updateOne(
        { _id: offer._id },
        {
          $set: {
            refundProcessing: false,
            refundFailed: true,
            refundError: refundErr.message,
            updatedAt: new Date()
          }
        }
      );
      console.error(`[TCG-OFFER-REFUND-ERROR] Offer #${offer.memo}:`, refundErr.message);
    }
  } catch (err) {
    console.error('[TCG-OFFER-REFUND-LOOP-ERROR]:', err.message);
  } finally {
    isProcessingOfferRefunds = false;
  }
}


async function processTcgPayouts(client) {
  if (isProcessingTcgPayouts || !client.isConnected()) return;
  isProcessingTcgPayouts = true;

  try {
    const tcgOrdersCol = mongoose.connection.db.collection('tcg_orders');
    const now = new Date();

    // Atomically claim ONE eligible order at a time so no parallel tick can ever double-pay
    const claimRes = await tcgOrdersCol.findOneAndUpdate(
      {
        payoutSent: { $ne: true },
        payoutProcessing: { $ne: true },
        payoutFailed: { $ne: true },
        escrowFrozen: { $ne: true },
        $or: [
          { status: 'COMPLETED', readyForPayout: true },
          { status: 'DELIVERED', escrowReleaseAt: { $lte: now } }
        ]
      },
      {
        $set: {
          payoutProcessing: true,
          payoutAttemptedAt: now,
          updatedAt: now
        }
      },
      { returnDocument: 'after' }
    );

    const order = claimRes?.value || (claimRes?._id ? claimRes : null);
    if (!order) return;
    
    try {
    const treasurySecret = process.env.TREASURY_SECRET ? process.env.TREASURY_SECRET.trim() : '';
    if (!treasurySecret) {
      throw new Error('Missing TREASURY_SECRET in .env — cannot sign SeagullCash payout.');
    }

    const treasuryWallet = treasurySecret.includes(' ')
      ? Wallet.fromMnemonic(treasurySecret)
      : Wallet.fromSeed(treasurySecret);

    const dest = String(order.sellerPayoutAddress || '').trim();
    const payoutAmount = String(order.paidAmountSgh || order.expectedAmountSgh || '0').trim();

    // Guard 1: Invalid XRPL address
    if (!/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(dest) || new Decimal(payoutAmount).lte(0)) {
      await tcgOrdersCol.updateOne(
        { _id: order._id },
        {
          $set: {
            payoutProcessing: false,
            payoutFailed: true,
            payoutError: `Invalid payout address (${dest}) or amount (${payoutAmount})`,
            updatedAt: new Date()
          }
        }
      );
      console.error(`[TCG-PAYOUT-ERROR] Order #${order.memo}: Invalid destination or amount.`);
      return;
    }

    // Guard 2: House Listing (Treasury cannot send an XRPL Payment to itself)
    if (dest === treasuryWallet.address) {
      await tcgOrdersCol.updateOne(
        { _id: order._id },
        {
          $set: {
            status: 'COMPLETED',
            payoutSent: true,
            payoutProcessing: false,
            payoutTxHash: 'HOUSE_LISTING_TREASURY',
            payoutSentAt: new Date(),
            updatedAt: new Date()
          }
        }
      );
      console.log(`[TCG-PAYOUT] Order #${order.memo} is a House Listing — funds already in Treasury.`);
      return;
    }

    const sghAsset = await resolveSeagullCashAsset(client, treasuryWallet.address);

    console.log(`[TCG-PAYOUT] Sending ${payoutAmount} SeagullCash to ${dest} for Order #${order.memo}...`);

    const paymentTx = {
      TransactionType: 'Payment',
      Account: "rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf",
      Destination: dest,
      Amount: {
        currency: sghAsset.currency,
        issuer: sghAsset.issuer,
        value: payoutAmount
      },
      Memos: [
        {
          Memo: {
            MemoType: Buffer.from('TCG_ESCROW_PAYOUT', 'utf8').toString('hex').toUpperCase(),
            MemoData: Buffer.from(`Order ${order.memo}`, 'utf8').toString('hex').toUpperCase()
          }
        }
      ]
    };

      const submitRes = await withTreasuryLock(async () => {
        const prepared = await client.autofill(paymentTx);
        const signed = treasuryWallet.sign(prepared);
        return client.submitAndWait(signed.tx_blob);
      });
      const txResult = submitRes.result?.meta?.TransactionResult;

      if (txResult !== 'tesSUCCESS') {
        throw new Error(`XRPL payout failed with code: ${txResult}`);
      }

      const payoutTxHash = submitRes.result.hash;

      await tcgOrdersCol.updateOne(
        { _id: order._id },
        {
          $set: {
            status: 'COMPLETED',
            payoutSent: true,
            payoutProcessing: false,
            payoutFailed: false,
            payoutError: '',
            payoutTxHash,
            payoutSentAt: new Date(),
            updatedAt: new Date()
          }
        }
      );

      console.log(`[TCG-PAYOUT-SUCCESS] ✅ Released ${payoutAmount} SeagullCash to ${dest} for Order #${order.memo} | TX: ${payoutTxHash}`);

      // Optional Telegram payout confirmation
      const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
      const tgChatId = (process.env.TELEGRAM_CHAT_ID || '@seagullmeme').trim();
      if (tgToken && tgChatId) {
        fetch(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: tgChatId,
            text:
              `💸 <b>TCG ESCROW PAYOUT RELEASED!</b>\n\n` +
              `<b>Card:</b> ${escHtml(order.cardName)}\n` +
              `<b>Order Memo:</b> <code>${escHtml(order.memo)}</code>\n` +
              `<b>Paid Seller:</b> ${Number(payoutAmount).toLocaleString()} SeagullCash (SGH)\n` +
              `<b>Payout TX:</b> <a href="https://xrpscan.com/tx/${payoutTxHash}">View on XRPSCAN</a>`,
            parse_mode: 'HTML',
            disable_web_page_preview: true
          })
        }).catch(() => {});
      }
    } catch (sendErr) {
      // Flag failed (e.g., seller missing SeagullCash trustline: tecPATH_DRY) so it doesn't loop forever
      await tcgOrdersCol.updateOne(
        { _id: order._id },
        {
          $set: {
            payoutProcessing: false,
            payoutFailed: true,
            payoutError: sendErr.message,
            updatedAt: new Date()
          }
        }
      );
      console.error(`[TCG-PAYOUT-ERROR] Order #${order.memo} failed:`, sendErr.message);
    }
  } catch (err) {
    console.error('[TCG-PAYOUT-LOOP-ERROR]:', err.message);
  } finally {
    isProcessingTcgPayouts = false;
  }
}


// The 5 Exclusive Whole Mansion NFT IDs (Requires 1 Full SeagullMansions Token)
const WHOLE_MANSION_NFT_IDS = new Set([
  '00081F40FC69103C8AEBE206163BC88C42EA2ED6CEF190C7A30B8F2A0405C68F',
  '00081F40FC69103C8AEBE206163BC88C42EA2ED6CEF190C78C25BE290405C68E',
  '00081F40FC69103C8AEBE206163BC88C42EA2ED6CEF190C7753FED280405C68D',
  '00081F40FC69103C8AEBE206163BC88C42EA2ED6CEF190C75E5A1C270405C68C',
  '00081F40FC69103C8AEBE206163BC88C42EA2ED6CEF190C7308E7A250405C68A'
]);

const getSyncStatus = () => ({
  processedLedger: highestSeenLedger,
  networkLedger: lastNetworkLedger,
  gap: lastNetworkLedger - highestSeenLedger,
  isSynced: lastNetworkLedger > 0 && lastNetworkLedger - highestSeenLedger < 10,
  bufferSize: 0,
});

// Fetches ALL NFTs in the treasury wallet (handles pagination if > 400)
async function getAllTreasuryNfts(client, treasuryAddress) {
  let allNfts = [];
  let marker = undefined;
  do {
    const resp = await client.request({
      command: 'account_nfts',
      account: treasuryAddress,
      limit: 400,
      ...(marker ? { marker } : {})
    });
    const page = resp.result?.account_nfts || [];
    allNfts = allNfts.concat(page);
    marker = resp.result?.marker;
  } while (marker);
  return allNfts;
}

// Check if an inbound txHash has already been saved in EITHER deposits or tickets in MongoDB
async function isTxAlreadyProcessedInDb(txHash) {
  if (!txHash) return false;

  const [inDeposits, inRawDeposits, inTickets] = await Promise.all([
    Deposit.exists({ txHash, chain: 'XRPL' }).catch(() => false),
    mongoose.connection.db.collection('deposits').findOne({ txHash }, { projection: { _id: 1 } }).catch(() => null),
    mongoose.connection.db.collection('tickets').findOne({ inboundTxHash: txHash }, { projection: { _id: 1 } }).catch(() => null)
  ]);

  return Boolean(inDeposits || inRawDeposits || inTickets);
}

/**
 * Dispatches an unstaked Property NFT:
 * - mintCategory === 'APARTMENT'      -> Taxon 2 (1 SeagullApartment token)
 * - mintCategory === 'WHOLE_MANSION'  -> One of the 5 Whole Mansion IDs (1 SeagullMansions token)
 * - mintCategory === 'MANSION_ROOM'   -> Taxon 0 excluding the 5 Whole Mansion IDs (0.15 SeagullMansions token)
 */
async function dispatchPropertyNFT(client, recipientAddress, txHash, cleanTagOrMemo, mintCategory, paidAmountStr, tokenName) {
  const ticketsCol = mongoose.connection.db.collection('tickets');
  const depositsCol = mongoose.connection.db.collection('deposits');

  // 1. Check if this txHash already minted a ticket
  const existingTicketForTx = await ticketsCol.findOne({ inboundTxHash: txHash });
  if (existingTicketForTx) {
    console.log(`[NFT-MINT-SKIP] txHash ${txHash} already processed on ticket ${existingTicketForTx._id}. Skipping duplicate offer.`);
    return;
  }

  // 2. If memo/tag provided, atomically lock the ticket so no parallel process/scan can double-mint it
  if (cleanTagOrMemo) {
    const alreadyClaimed = await ticketsCol.findOne({
      $or: [{ memo: String(cleanTagOrMemo) }, { tag: String(cleanTagOrMemo) }],
      status: { $in: ['COMPLETED', 'PROCESSING_MINT'] }
    });
    if (alreadyClaimed) {
      console.log(`[NFT-MINT-SKIP] Ticket ${cleanTagOrMemo} is already ${alreadyClaimed.status}. Preventing aftershock offer.`);
      return;
    }

    await ticketsCol.updateOne(
      {
        $or: [{ memo: String(cleanTagOrMemo) }, { tag: String(cleanTagOrMemo) }],
        status: { $nin: ['COMPLETED', 'PROCESSING_MINT'] }
      },
      {
        $set: {
          status: 'PROCESSING_MINT',
          inboundTxHash: txHash,
          recipientWallet: recipientAddress,
          updatedAt: new Date()
        }
      }
    );
  }

  console.log(`[NFT-MINT] Starting ${mintCategory} dispatch for recipient: ${recipientAddress} (Paid: ${paidAmountStr} ${tokenName})`);

  const treasurySecret = process.env.TREASURY_SECRET ? process.env.TREASURY_SECRET.trim() : '';
  if (!treasurySecret) {
    throw new Error('Missing TREASURY_SECRET in .env! Cannot sign NFT offer.');
  }

  const treasuryWallet = treasurySecret.includes(' ')
    ? Wallet.fromMnemonic(treasurySecret)
    : Wallet.fromSeed(treasurySecret);

  const treasuryNfts = await getAllTreasuryNfts(client, treasuryWallet.address);
  console.log(`[NFT-MINT] Found ${treasuryNfts.length} total NFTs in treasury wallet ${treasuryWallet.address}.`);

  const availableNfts = [];
  for (const nft of treasuryNfts) {
    if (nft.Issuer !== PROPERTY_NFT_ISSUER) continue;
    const nftIdUpper = String(nft.NFTokenID || '').toUpperCase();
    const taxon = Number(nft.NFTokenTaxon);

    // Skip NFTs that were just offered in the last 30 minutes
    if (recentlyOfferedNftIds.has(nftIdUpper)) continue;

    if (mintCategory === 'APARTMENT') {
      // Apartments are Taxon 2
      if (taxon === 2) {
        availableNfts.push(nft);
      }
    } else if (mintCategory === 'WHOLE_MANSION') {
      // Must be one of the 5 specific Whole Mansion NFT IDs
      if (WHOLE_MANSION_NFT_IDS.has(nftIdUpper)) {
        availableNfts.push(nft);
      }
    } else if (mintCategory === 'MANSION_ROOM') {
      // Mansion Rooms are Taxon 0 and NOT one of the 5 Whole Mansion IDs
      if (taxon === 0 && !WHOLE_MANSION_NFT_IDS.has(nftIdUpper)) {
        availableNfts.push(nft);
      }
    }
  }

  if (availableNfts.length === 0) {
    throw new Error(`No available NFTs for category ${mintCategory} from issuer ${PROPERTY_NFT_ISSUER} in treasury ${treasuryWallet.address}!`);
  }

  // Pick a random NFT from the matching pool
  const randomIndex = Math.floor(Math.random() * availableNfts.length);
  const selectedNft = availableNfts[randomIndex];
  const selectedIdUpper = String(selectedNft.NFTokenID).toUpperCase();
  recentlyOfferedNftIds.set(selectedIdUpper, true);

  console.log(`[NFT-MINT] Dispatching ${mintCategory} NFT ${selectedNft.NFTokenID} to ${recipientAddress}...`);

  const offerTx = {
    TransactionType: 'NFTokenCreateOffer',
    Account: "rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf",
    NFTokenID: selectedNft.NFTokenID,
    Amount: '0',
    Destination: recipientAddress,
    Flags: 1
  };

    const submitRes = await withTreasuryLock(async () => {
    const prepared = await client.autofill(offerTx);
    const signed = treasuryWallet.sign(prepared);
    return client.submitAndWait(signed.tx_blob);
  });


  const txResult = submitRes.result?.meta?.TransactionResult;
  if (txResult !== 'tesSUCCESS') {
    recentlyOfferedNftIds.delete(selectedIdUpper);
    throw new Error(`NFTokenCreateOffer failed with XRPL result code: ${txResult}`);
  }

  const offerId = submitRes.result?.meta?.offer_id || submitRes.result?.hash;
  console.log(`[NFT-MINT-SUCCESS] ✅ Sent ${mintCategory} NFT ${selectedNft.NFTokenID} offer (${offerId}) to ${recipientAddress}`);

  // Save to BOTH Mongoose Deposit (if schema allows) AND raw deposits collection (guaranteed to succeed without userId)
  await Deposit.create({
    walletAddress: recipientAddress,
    chain: 'XRPL',
    token: tokenName,
    txHash: txHash,
    amount: mongoose.Types.Decimal128.fromString(String(paidAmountStr)),
    confirmations: 1,
    status: 'COMPLETED'
  }).catch(() => {});

  await depositsCol.updateOne(
    { txHash, chain: 'XRPL' },
    {
      $setOnInsert: {
        walletAddress: recipientAddress,
        chain: 'XRPL',
        token: tokenName,
        txHash: txHash,
        amount: mongoose.Types.Decimal128.fromString(String(paidAmountStr)),
        confirmations: 1,
        status: 'COMPLETED',
        createdAt: new Date()
      }
    },
    { upsert: true }
  ).catch(() => {});

  if (cleanTagOrMemo) {
    await ticketsCol.updateOne(
      { $or: [{ memo: String(cleanTagOrMemo) }, { tag: String(cleanTagOrMemo) }] },
      {
        $set: {
          status: 'COMPLETED',
          mintCategory: mintCategory,
          nftId: selectedNft.NFTokenID,
          nftOfferId: offerId,
          recipientWallet: recipientAddress,
          inboundTxHash: txHash,
          updatedAt: new Date()
        }
      }
    );
  } else {
    await ticketsCol.findOneAndUpdate(
      { status: { $in: ['PENDING', 'WAITING_FOR_PAYMENT', 'AWAITING_DEPOSIT', 'PROCESSING_MINT'] } },
      {
        $set: {
          status: 'COMPLETED',
          mintCategory: mintCategory,
          nftId: selectedNft.NFTokenID,
          nftOfferId: offerId,
          recipientWallet: recipientAddress,
          inboundTxHash: txHash,
          updatedAt: new Date()
        }
      },
      { sort: { createdAt: -1 } }
    );
  }
}

async function startXrplListener() {
  if (listenerStarted) {
    console.log('[XRPL] Listener already running in this process, skipping duplicate start.');
    return;
  }
  listenerStarted = true;

  const client = new Client(process.env.XRPL_WS_URL);
  const depositAddress = process.env.XRPL_DEPOSIT_ADDRESS;
  const watchedAddresses = Array.from(new Set([depositAddress, MINT_TREASURY_ADDRESS].filter(Boolean)));

  const updateNetworkStatus = async () => {
    try {
      const info = await client.request({ command: 'server_info' });
      lastNetworkLedger = info.result.info.validated_ledger?.seq || 0;
    } catch {}
  };

  let reconnectAttempts = 0;
  const MAX_RECONNECT = 20;
  const BASE_DELAY = 1000;
  const MAX_DELAY = 60000;
  let isConnecting = false;

  const connectAndSubscribe = async () => {
    if (isConnecting || client.isConnected()) return;
    isConnecting = true;

    try {
      console.log('[XRPL] Attempting connection to WebSocket...');
      await client.connect();
      await client.request({ command: 'subscribe', accounts: watchedAddresses });
      console.log(`[XRPL] Connected & successfully subscribed to accounts: ${watchedAddresses.join(', ')}`);
      reconnectAttempts = 0;
      await updateNetworkStatus();
    } catch (err) {
      reconnectAttempts++;
      const delay = Math.min(BASE_DELAY * (1.6 ** (reconnectAttempts - 1)), MAX_DELAY);
      console.error(`[XRPL] Connection attempt ${reconnectAttempts} failed:`, err.message);

      if (reconnectAttempts < MAX_RECONNECT) {
        setTimeout(connectAndSubscribe, delay);
      } else {
        console.error('[XRPL] Max reconnect attempts reached, listener stopped.');
        process.exit(1);
      }
    } finally {
      isConnecting = false;
    }
  };

  client.on('disconnected', (code) => {
    console.warn(`[XRPL] Disconnected from WebSocket (code: ${code || 'unknown'})`);
    connectAndSubscribe();
  });

  client.on('error', (err) => console.error('[XRPL] Client error event:', err));

  const processAndSaveTransaction = async (tx, meta) => {
    console.log(`[XRPL-INSPECT] Evaluating tx: ${tx?.hash?.slice(0, 12)}... | Type: ${tx?.TransactionType} | Result: ${meta?.TransactionResult} | Dest: ${tx?.Destination}`);

    if (!tx || !tx.hash || !meta || tx.TransactionType !== 'Payment' || meta.TransactionResult !== 'tesSUCCESS' || !watchedAddresses.includes(tx.Destination)) {
      console.log(`[XRPL-FILTERED] Transaction dropped by basic gates.`);
      return;
    }

    // In-memory lock: if this exact tx.hash is currently mid-execution, block concurrent duplicate triggers
    if (processingTxHashes.has(tx.hash)) {
      console.log(`[XRPL-FILTERED] Transaction ${tx.hash.slice(0, 12)}... is already in-flight. Skipping concurrent execution.`);
      return;
    }
    processingTxHashes.add(tx.hash);

    try {
      if (tx.ledger_index > highestSeenLedger) highestSeenLedger = tx.ledger_index;

      let amount = null;
      let token = null;

      const da = meta.delivered_amount || tx.Amount || tx.DeliverMax;

      if (!da || da === 'unavailable') {
        console.warn(`[XRPL-FILTERED] Skipping tx ${tx.hash.slice(0, 12)}... - amount payload unavailable`);
        return;
      }

      if (typeof da === 'string') {
        token = 'XRP';
        amount = new Decimal(da).div(1000000).toString();
      } else if (da?.currency && da?.issuer) {
        const txCurrencyHex = da.currency.length > 3 ? Buffer.from(da.currency, 'hex').toString('utf8').replace(/\0/g, '').trim() : da.currency;
        const upCurrency = txCurrencyHex.toUpperCase();
        const txCurrencyDecoded = txCurrencyHex;

        if (
          txCurrencyDecoded.toUpperCase().includes('APARTMENT') ||
          da.currency === APARTMENT_HEX ||
          da.issuer === APARTMENT_PAYMENT_ISSUER
        ) {
          token = 'SEAGULLAPARTMENT';
          amount = da.value;
        } else if (
          txCurrencyDecoded.toUpperCase().includes('MANSION') ||
          da.currency === MANSIONS_HEX ||
          da.issuer === MANSIONS_PAYMENT_ISSUER
        ) {
          token = 'SEAGULLMANSIONS';
          amount = da.value;
        } else {
          const match = Object.entries(config.TOKENS || {}).find(([key, spec]) => {
            const xrpl = spec.networks?.XRP;
            return xrpl?.issuer === da.issuer && (spec.currency === da.currency || spec.currency === txCurrencyHex);
          });

          if (match) {
            token = match[0];
            amount = da.value;
          } else if (upCurrency === 'RLUSD' || upCurrency === '524C555344000000000000000000000000000000') {
            token = 'RLUSD';
            amount = da.value;
          } else if (upCurrency.includes('COIN') || upCurrency === 'SGC') {
            token = 'SEAGULLCOIN';
            amount = da.value;
          } else if (upCurrency.includes('CASH') || upCurrency === 'SGCASH') {
            token = 'SEAGULLCASH';
            amount = da.value;
          } else if (da.issuer === process.env.XRPL_SGC_ISSUER || da.issuer === 'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK') {
            token = 'SEAGULLCASH';
            amount = da.value;
          }
        }
      }

      if (!token || !amount || new Decimal(amount).isZero()) {
        console.log(`[XRPL-FILTERED] Token or amount invalid/zero. Extracted token: ${token}, amount: ${amount} | Raw da: ${JSON.stringify(da)}`);
        return;
      }

      // Check MongoDB (Deposit model, raw deposits collection, and tickets inboundTxHash)
      if (await isTxAlreadyProcessedInDb(tx.hash)) {
        console.log(`[XRPL-FILTERED] Transaction already exists in database: ${tx.hash}`);
        return;
      }

      const tag = String(tx.DestinationTag ?? '').trim();
      let memoText = null;
      if (tx.Memos && tx.Memos.length > 0) {
        const hexData = tx.Memos[0].Memo.MemoData;
        if (hexData) {
          memoText = Buffer.from(hexData, 'hex').toString('utf8').replace(/\0/g, '').trim();
        }
      }

      const cleanTag = (tag && tag !== '0') ? tag : '';
      const cleanMemo = memoText ? memoText.replace(/\0/g, '').trim() : '';
      const identifier = cleanTag || cleanMemo;

      // ==========================================
      // SEAGULLCASH DIRECT-TREASURY ATM (RLUSD <-> SGH, 0% CHART IMPACT)
        // ==========================================
        const isAtmAsset = (token === "RLUSD" || token === "SEAGULLCASH" || token === "SGH");
        if (isAtmAsset && identifier) {
          const mongoose = require("mongoose");
          const atmCol = mongoose.connection.db.collection("tcg_atm_orders");
          const atmOrder = await atmCol.findOne({ memo: identifier, status: "WAITING_FOR_PAYMENT" });

          if (atmOrder) {
            const expectedInCurr = atmOrder.expectedInCurrency || "RLUSD";
            const tokenMatches =
              (expectedInCurr === "RLUSD" && token === "RLUSD") ||
              (expectedInCurr === "SEAGULLCASH" && (token === "SEAGULLCASH" || token === "SGH"));

            if (!tokenMatches) {
              console.warn(`[ATM-WRONG-ASSET] Memo ${identifier} expected ${expectedInCurr}, received ${token}`);
              return;
            }

            const receivedDec = new Decimal(amount);
            const expectedDec = new Decimal(atmOrder.expectedInAmount || atmOrder.expectedRlusd || 0);
            if (receivedDec.lt(expectedDec.mul(0.99))) {
              console.warn(`[ATM-UNDERPAID] Received ${amount} ${token} for memo ${identifier}, expected ${expectedDec.toString()}`);
              return;
            }

            await atmCol.updateOne(
              { _id: atmOrder._id },
              { $set: { status: "DISPENSING", inboundTxHash: tx.hash, paidAmount: Number(amount), paidCurrency: token, paidAt: new Date() } }
            );

            try {
              const treasurySecret = process.env.TREASURY_SECRET ? process.env.TREASURY_SECRET.trim() : "";
              if (!treasurySecret) throw new Error("Missing TREASURY_SECRET in .env");

              const xrplLib = require("xrpl");
              const treasuryWallet = (treasurySecret.includes(" ") ? xrplLib.Wallet.fromMnemonic(treasurySecret) : xrplLib.Wallet.fromSeed(treasurySecret));
              const isBuySgh = (atmOrder.direction || "RLUSD_TO_SGH") === "RLUSD_TO_SGH";

              const payoutVal = String(
                isBuySgh
                  ? Math.floor(Number(atmOrder.payoutAmount || atmOrder.estSgh || 0))
                  : Number(atmOrder.payoutAmount || 0).toFixed(4)
              );

              // Direct treasury Payment: NO SendMax, NO Paths, NO tfPartialPayment -> 0% AMM/chart impact
              const directTx = {
                TransactionType: "Payment",
                Account: "rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf",
                Destination: atmOrder.destinationAddress,
                Amount: isBuySgh
                  ? {
                      currency: "53656167756C6C43617368000000000000000000",
                      issuer: "rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK",
                      value: payoutVal
                    }
                  : {
                      currency: "524C555344000000000000000000000000000000",
                      issuer: "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De",
                      value: payoutVal
                    }
              };

              const payClient = new xrplLib.Client("wss://xrplcluster.com");
              await payClient.connect();
              try {
                const prepared = await payClient.autofill(directTx);
                const signed = treasuryWallet.sign(prepared);
                const result = await payClient.submitAndWait(signed.tx_blob);
                const txResult = result?.result?.meta?.TransactionResult;

                if (txResult !== "tesSUCCESS") {
                  throw new Error(`Direct treasury payout failed: ${txResult}`);
                }

                await atmCol.updateOne(
                  { _id: atmOrder._id },
                  {
                    $set: {
                      status: "COMPLETED",
                      payoutTxHash: result.result.hash,
                      deliveredAmount: Number(payoutVal),
                      deliveredCurrency: isBuySgh ? "SEAGULLCASH" : "RLUSD",
                      deliveredSgh: isBuySgh ? Number(payoutVal) : 0,
                      completedAt: new Date()
                    }
                  }
                );
                console.log(`[ATM-DIRECT-SUCCESS] Memo #${identifier} | ${amount} ${token} -> ${payoutVal} ${isBuySgh ? "SGH" : "RLUSD"} | TX: ${result.result.hash}`);
                if (process.env.DISCORD_ATM_WEBHOOK) {
                  fetch(process.env.DISCORD_ATM_WEBHOOK, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      content: `✅ **ATM PAYOUT** | Memo #${identifier}\n**In:** ${amount} ${token}\n**Out:** ${payoutVal} ${isBuySgh ? "SGH" : "RLUSD"}\n**TX:** https://livenet.xrpl.org/transactions/${result.result.hash}`
                    })
                  }).catch(() => {});
                }
              } finally {
                await payClient.disconnect();
              }
            } catch (payErr) {
              console.error(`[ATM-DIRECT-ERROR] Memo #${identifier}:`, payErr.message);
              if (process.env.DISCORD_ATM_WEBHOOK) {
                const isBreaker = /circuit breaker/i.test(payErr.message || "");
                fetch(process.env.DISCORD_ATM_WEBHOOK, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    content: `${isBreaker ? "🚨 **CIRCUIT BREAKER TRIPPED**" : "❌ **ATM PAYOUT FAILED**"} | Memo #${identifier}\n**Error:** ${payErr.message}`
                  })
                }).catch(() => {});
              }
              await atmCol.updateOne(
                { _id: atmOrder._id },
                { $set: { status: "FAILED", error: payErr.message, failedAt: new Date() } }
              );
            }
            return;
          }
        }

        const decAmount = new Decimal(amount);

      // 1. APARTMENT MINT (1 SeagullApartment Token -> Taxon 2 Apartment NFT)
      if (token === 'SEAGULLAPARTMENT' && decAmount.gte(1)) {
        console.log(`[XRPL-MINT] Detected ${amount} SeagullApartment token from ${tx.Account} (Identifier: ${identifier || 'NONE'})`);
        try {
          await dispatchPropertyNFT(client, tx.Account, tx.hash, identifier, 'APARTMENT', amount, 'SEAGULLAPARTMENT');
        } catch (mintErr) {
          console.error('[XRPL-MINT-ERROR] Failed to dispatch Apartment NFT:', mintErr.message);
        }
        return;
      }

            // 3. TCG MARKETPLACE ORDER VERIFICATION (Single Orders & Multi-Seller Carts + Atomic SOLD Lock)
      const expectedSghIssuer = (
        process.env.SEAGULLCASH_ISSUER ||
        config.TOKENS?.SEAGULLCASH?.networks?.XRP?.issuer ||
        process.env.XRPL_SGC_ISSUER ||
        'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK'
      ).trim();

      const expectedRlusdIssuer = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
      const isSghTcgPay = token === 'SEAGULLCASH' && da?.issuer === expectedSghIssuer;
      const isRlusdTcgPay = token === 'RLUSD' && da?.issuer === expectedRlusdIssuer;

      if ((isSghTcgPay || isRlusdTcgPay) && identifier) {
        const tcgOrdersCol = mongoose.connection.db.collection('tcg_orders');
        const tcgListingsCol = mongoose.connection.db.collection('tcg_listings');
        const depositsCol = mongoose.connection.db.collection('deposits');

        const tcgOrders = await tcgOrdersCol.find({
          $or: [
            { checkoutMemo: String(identifier) },
            { memo: String(identifier) },
            { tag: String(identifier) }
          ],
          status: 'WAITING_FOR_PAYMENT'
        }).sort({ cartPackageIndex: 1, createdAt: 1 }).toArray();

        if (tcgOrders.length > 0) {
          let expectedGrandTotal = new Decimal(0);
          if (isRlusdTcgPay) {
            if (tcgOrders.some(o => o.paymentCurrency !== 'RLUSD')) {
              console.warn(`[TCG-CURRENCY-MISMATCH] Received RLUSD for SGH order memo ${identifier}`);
              return;
            }
            const firstRlusd = tcgOrders[0].expectedAmountRlusd;
            const sharedGrandTotal = tcgOrders.length > 1 && tcgOrders.every(o => o.expectedAmountRlusd === firstRlusd);
            expectedGrandTotal = sharedGrandTotal
              ? new Decimal(firstRlusd || '0')
              : tcgOrders.reduce((acc, o) => acc.plus(new Decimal(o.expectedAmountRlusd || '0')), new Decimal(0));
          } else {
            for (const ord of tcgOrders) {
              expectedGrandTotal = expectedGrandTotal.plus(new Decimal(ord.expectedAmountSgh || '0'));
            }
          }

          const requiredMin = isRlusdTcgPay ? expectedGrandTotal.mul(0.99) : expectedGrandTotal;
          if (expectedGrandTotal.gt(0) && decAmount.gte(requiredMin)) {
            // Record txHash in deposits once so gap scans never re-process it
            await depositsCol.updateOne(
              { txHash: tx.hash, chain: 'XRPL' },
              {
                $setOnInsert: {
                  walletAddress: tx.Account,
                  chain: 'XRPL',
                  token: isRlusdTcgPay ? 'RLUSD' : 'SEAGULLCASH',
                  txHash: tx.hash,
                  amount: mongoose.Types.Decimal128.fromString(String(amount)),
                  confirmations: 1,
                  status: 'COMPLETED',
                  createdAt: new Date()
                }
              },
              { upsert: true }
            ).catch(() => {});

            const now = new Date();
            const isQuoteExpired = tcgOrders.some(
              o => o.quoteExpiresAt && now > new Date(o.quoteExpiresAt)
            );
            if (isQuoteExpired) {
              console.warn(`[TCG-QUOTE-EXPIRED] Payment ${tx.hash.slice(0, 12)}... arrived after 20-min price lock for memo ${identifier}. Freezing for review/refund.`);
              for (const ord of tcgOrders) {
                const shareSgh = (!isRlusdTcgPay && tcgOrders.length === 1)
                  ? String(amount)
                  : String(ord.expectedAmountSgh || '0');
                await tcgOrdersCol.updateOne(
                  { _id: ord._id },
                  {
                    $set: {
                      status: 'DISPUTED',
                      escrowFrozen: true,
                      readyForPayout: false,
                      disputeReason: 'Payment received after 20-minute price-lock quote expired. Admin review/refund required.',
                      paidAmountSgh: shareSgh,
                      buyerWallet: tx.Account,
                      inboundTxHash: tx.hash,
                      paidAt: now,
                      updatedAt: now
                    }
                  }
                );
              }
              return;
            }
            for (const ord of tcgOrders) {
              const targetListingIds = Array.isArray(ord.listingIds) && ord.listingIds.length > 0
                ? ord.listingIds
                : (ord.listingId ? [ord.listingId] : []);

              const lockedIds = [];
              let anyAlreadySold = false;

              for (const lid of targetListingIds) {
                const lockRes = await tcgListingsCol.updateOne(
                  { _id: lid, status: 'AVAILABLE' },
                  { $set: { status: 'SOLD', soldAt: now } }
                );
                if (lockRes.modifiedCount === 1) {
                  lockedIds.push(lid);
                } else {
                  anyAlreadySold = true;
                }
              }

              const packageShareSgh = (!isRlusdTcgPay && tcgOrders.length === 1)
                ? String(amount)
                : String(ord.expectedAmountSgh || '0');

              if (anyAlreadySold) {
                // Release any other listings we locked in this failed sub-order so they aren't stuck SOLD
                if (lockedIds.length > 0) {
                  await tcgListingsCol.updateMany(
                    { _id: { $in: lockedIds } },
                    { $set: { status: 'AVAILABLE' }, $unset: { soldAt: '' } }
                  );
                }
                console.warn(`[TCG-OVERBOOKED] Package #${ord.memo} had an already-sold card! Flagging for refund.`);
                await tcgOrdersCol.updateOne(
                  { _id: ord._id },
                  {
                    $set: {
                      status: 'DISPUTED',
                      escrowFrozen: true,
                      readyForPayout: false,
                      disputeReason: 'One or more cards in this package were already sold to another buyer. Refund required.',
                      paidAmountSgh: packageShareSgh,
                      buyerWallet: tx.Account,
                      inboundTxHash: tx.hash,
                      paidAt: now,
                      updatedAt: now
                    }
                  }
                );
                continue;
              }

              console.log(`[TCG-SALE-VERIFIED] ✅ ${packageShareSgh} SeagullCash allocated for "${ord.cardName}" (Order: ${ord.memo})`);

              await tcgOrdersCol.updateOne(
                { _id: ord._id },
                {
                  $set: {
                    status: 'PAID',
                    paidAmountSgh: packageShareSgh,
                    buyerWallet: tx.Account,
                    inboundTxHash: tx.hash,
                    paidAt: now,
                    updatedAt: now
                  }
                }
              );

              notifyTcgSale(ord, packageShareSgh, tx.hash).catch(() => {});
            }
            return;
          } else {
                (async () => {
                  for (const soldLid of lockedIds) {
                    const soldItem = await tcgListingsCol.findOne({ _id: soldLid });
                    if (soldItem) sendTcgDiscordAlert({ type: 'SALE', listing: soldItem, amount: isRlusdTcgPay ? (ord.expectedAmountRlusd || amount) : packageShareSgh, currency: isRlusdTcgPay ? 'RLUSD' : 'SGH', buyerWallet: tx.Account || '', txHash: tx.hash || '' });
                  }
                })();
            console.warn(`[TCG-UNDERPAID] Received ${amount} SGH for memo ${identifier}, expected ${expectedGrandTotal.toString()} SGH.`);
            return;
          }
        }
      

        // 3B. TCG ESCROW OFFER DEPOSIT VERIFICATION
        const tcgOffersCol = mongoose.connection.db.collection('tcg_offers');
        const pendingOffer = await tcgOffersCol.findOne({
          memo: String(identifier),
          status: 'WAITING_FOR_DEPOSIT'
        });

        if (pendingOffer) {
          const expectsRlusd = pendingOffer.paymentCurrency === 'RLUSD';
          if ((expectsRlusd && !isRlusdTcgPay) || (!expectsRlusd && !isSghTcgPay)) {
            console.warn(`[TCG-OFFER-CURRENCY-MISMATCH] Memo ${identifier} expected ${pendingOffer.paymentCurrency}, got ${token}`);
            return;
          }

          const expectedDec = new Decimal(
            expectsRlusd ? (pendingOffer.expectedAmountRlusd || '0') : (pendingOffer.expectedAmountSgh || '0')
          );
          const minRequired = expectsRlusd ? expectedDec.mul(0.99) : expectedDec;

          if (expectedDec.gt(0) && decAmount.gte(minRequired)) {
            await depositsCol.updateOne(
              { txHash: tx.hash, chain: 'XRPL' },
              {
                $setOnInsert: {
                  walletAddress: tx.Account,
                  chain: 'XRPL',
                  token: expectsRlusd ? 'RLUSD' : 'SEAGULLCASH',
                  txHash: tx.hash,
                  amount: mongoose.Types.Decimal128.fromString(String(amount)),
                  confirmations: 1,
                  status: 'COMPLETED',
                  createdAt: new Date()
                }
              },
              { upsert: true }
            ).catch(() => {});

            await tcgOffersCol.updateOne(
              { _id: pendingOffer._id, status: 'WAITING_FOR_DEPOSIT' },
              {
                $set: {
                  status: 'FUNDED',
                  buyerWallet: tx.Account,
                  paidAmount: String(amount),
                  inboundTxHash: tx.hash,
                  fundedAt: new Date(),
                  updatedAt: new Date()
                }
              }
            );
            console.log(`[TCG-OFFER-FUNDED] ✅ Offer #${identifier} funded with ${amount} ${token} from ${tx.Account}`);
            return;
          } else {
            console.warn(`[TCG-OFFER-UNDERPAID] Received ${amount} ${token} for offer #${identifier}, expected ${expectedDec.toString()}`);
            return;
          }
        }

        // 3C. TCG AUCTION BID DEPOSIT VERIFICATION (SGH ONLY)
        const tcgBidsCol = mongoose.connection.db.collection('tcg_bids');
        const pendingBid = await tcgBidsCol.findOne({
          memo: String(identifier),
          status: 'WAITING_FOR_DEPOSIT'
        });

        if (pendingBid) {
          if (!isSghTcgPay) {
            console.warn(`[TCG-BID-CURRENCY-MISMATCH] Bid #${identifier} expected SGH, got ${token}`);
            return;
          }
          const expectedDec = new Decimal(pendingBid.expectedAmountSgh || '0');
          if (expectedDec.gt(0) && decAmount.gte(expectedDec)) {
            await depositsCol.updateOne(
              { txHash: tx.hash, chain: 'XRPL' },
              {
                $setOnInsert: {
                  walletAddress: tx.Account,
                  chain: 'XRPL',
                  token: 'SEAGULLCASH',
                  txHash: tx.hash,
                  amount: mongoose.Types.Decimal128.fromString(String(amount)),
                  confirmations: 1,
                  status: 'COMPLETED',
                  createdAt: new Date()
                }
              },
              { upsert: true }
            ).catch(() => {});

            const now = new Date();
            const listingsCol = mongoose.connection.db.collection('tcg_listings');
            const auctionListing = await listingsCol.findOne({
              _id: pendingBid.listingId,
              listingType: 'AUCTION',
              status: 'AVAILABLE',
              auctionEndsAt: { $gt: now }
            });

            const curBidNum = Number(auctionListing?.currentBidSgh || 0);
            const newBidNum = Number(pendingBid.bidCardSgh || 0);
            const startBidNum = Number(auctionListing?.startingBidSgh || auctionListing?.priceSgh || 0);
            const beatsCurrent = auctionListing && (curBidNum > 0 ? newBidNum > curBidNum : newBidNum >= startBidNum);

            if (!beatsCurrent) {
              await tcgBidsCol.updateOne(
                { _id: pendingBid._id, status: 'WAITING_FOR_DEPOSIT' },
                {
                  $set: {
                    status: 'LATE',
                    refundPending: true,
                    buyerWallet: tx.Account,
                    paidAmount: String(amount),
                    inboundTxHash: tx.hash,
                    fundedAt: now,
                    updatedAt: now
                  }
                }
              );
              console.log(`[TCG-BID-LATE] Bid #${identifier} arrived after auction ended or was already beaten -> auto-refund queued.`);
              return;
            }

            // Refund previous leading bidder
            await tcgBidsCol.updateMany(
              { listingId: pendingBid.listingId, status: 'LEADING' },
              { $set: { status: 'OUTBID', refundPending: true, outbidAt: now, updatedAt: now } }
            );

            // Promote this bid to LEADING
            await tcgBidsCol.updateOne(
              { _id: pendingBid._id, status: 'WAITING_FOR_DEPOSIT' },
              {
                $set: {
                  status: 'LEADING',
                  buyerWallet: tx.Account,
                  paidAmount: String(amount),
                  inboundTxHash: tx.hash,
                  fundedAt: now,
                  updatedAt: now
                }
              }
            );

            // Anti-snipe: extend by 2 minutes if within final 2 minutes
            const listingUpdate = {
              currentBidSgh: String(pendingBid.bidCardSgh),
              highestBidderWallet: tx.Account,
              highestBidMemo: pendingBid.memo,
              updatedAt: now
            };
            if (auctionListing.auctionEndsAt.getTime() - now.getTime() <= 2 * 60 * 1000) {
              const extended = new Date(now.getTime() + 2 * 60 * 1000);
              listingUpdate.auctionEndsAt = extended;
              listingUpdate.expiresAt = extended;
            }

            await listingsCol.updateOne(
              { _id: pendingBid.listingId },
              { $set: listingUpdate, $inc: { bidCount: 1 } }
            );
            console.log(`[TCG-BID-LEADING] ✅ Bid #${identifier} is now LEADING at ${pendingBid.bidCardSgh} SGH from ${tx.Account}`);
            sendTcgDiscordAlert({ type: 'BID', listing: auctionListing, amount: pendingBid.bidCardSgh, currency: 'SGH', buyerWallet: tx.Account || '', txHash: tx.hash || '' });
            return;
          } else {
            console.warn(`[TCG-BID-UNDERPAID] Received ${amount} SGH for bid #${identifier}, expected ${expectedDec.toString()}`);
            return;
          }
        }
      }

      // 2. MANSIONS MINT (1 Token = Whole Mansion | 0.15 Token = Mansion Room)
      if (token === 'SEAGULLMANSIONS') {
        if (decAmount.gte(1)) {
          console.log(`[XRPL-MINT] Detected ${amount} SeagullMansions token (WHOLE MANSION tier) from ${tx.Account} (Identifier: ${identifier || 'NONE'})`);
          try {
            await dispatchPropertyNFT(client, tx.Account, tx.hash, identifier, 'WHOLE_MANSION', amount, 'SEAGULLMANSIONS');
          } catch (mintErr) {
            console.error('[XRPL-MINT-ERROR] Failed to dispatch Whole Mansion NFT:', mintErr.message);
          }
          return;
        } else if (decAmount.gte('0.15')) {
          console.log(`[XRPL-MINT] Detected ${amount} SeagullMansions token (MANSION ROOM tier) from ${tx.Account} (Identifier: ${identifier || 'NONE'})`);
          try {
            await dispatchPropertyNFT(client, tx.Account, tx.hash, identifier, 'MANSION_ROOM', amount, 'SEAGULLMANSIONS');
          } catch (mintErr) {
            console.error('[XRPL-MINT-ERROR] Failed to dispatch Mansion Room NFT:', mintErr.message);
          }
          return;
        } else {
          console.warn(`[XRPL-MINT-FILTERED] SeagullMansions amount ${amount} is below the 0.15 minimum threshold.`);
          return;
        }
      }

      if (!identifier) {
        console.log(`[XRPL-FILTERED] Transaction dropped: No DestinationTag or Memo found.`);
        return;
      }

      const bridgeMatch = await mongoose.connection.db.collection('tickets').findOne({
        $or: [
          { memo: cleanMemo },
          { memo: Number(cleanMemo) },
          { tag: cleanTag },
          { tag: Number(cleanTag) }
        ],
        status: { $in: ['PENDING', 'AWAITING_DEPOSIT', 'DETECTED'] }
      });

      if (bridgeMatch) {
        console.log(`[XRPL-LISTENER] Bridge ticket matched for identifier: ${identifier}. Routing to orchestrator.`);
        await handleInboundDeposit('XRPL', {
          hash: tx.hash,
          amount: amount,
          tag: cleanTag,
          memo: cleanMemo
        });
        return;
      }

      let user = userCache.get(identifier);
      if (!user) {
        user = await User.findOne({ depositTag: identifier });
        if (!user) {
          console.log(`[XRPL-FILTERED] No user or bridge ticket found for identifier: ${identifier}`);
          return;
        }
        userCache.set(identifier, user);
      }

      try {
        await Deposit.create({
          userId: user._id,
          walletAddress: tx.Account,
          chain: 'XRPL',
          token,
          txHash: tx.hash,
          amount: mongoose.Types.Decimal128.fromString(amount),
          confirmations: 1,
          ledgerIndex: tx.ledger_index || null,
          timestamp: tx.date ? new Date((tx.date + 946684800) * 1000) : new Date(),
          status: 'DETECTED',
        });

        await User.updateOne(
          { _id: user._id },
          { $inc: { [`balances.${token}`]: mongoose.Types.Decimal128.fromString(amount) } }
        );

        if (highestSeenLedger > 0) {
          await Ledger.findOneAndUpdate(
            { chain: 'XRPL' },
            { ledger_index: highestSeenLedger, updatedAt: new Date() },
            { upsert: true }
          );
        }

        console.log(
          `[XRPL-DEPOSIT-SUCCESS] ${amount} ${token} | tag:${tag} memo:${cleanMemo} | ` +
          `tx:${tx.hash.slice(0, 12)}... | ledger:${tx.hash.slice(0, 8)}`
        );
      } catch (err) {
        if (err.code !== 11000) {
          console.error('[XRPL Direct Write] Failed:', err.message);
        }
      }
    } finally {
      // Release the active in-flight lock once execution finishes (DB records now permanently guard against replays)
      processingTxHashes.delete(tx.hash);
    }
  };

  const scanRecentMintDeposits = async () => {
    try {
      const resp = await client.request({
        command: 'account_tx',
        account: MINT_TREASURY_ADDRESS,
        ledger_index_min: -1,
        ledger_index_max: -1,
        limit: 20
      });
      for (const item of resp.result.transactions || []) {
        const tx = item.tx_json || item.tx || item.transaction;
        const meta = item.meta;
        if (item.validated && tx && meta) {
          if (!tx.hash && item.hash) tx.hash = item.hash;
          if (!tx.ledger_index && item.ledger_index) tx.ledger_index = item.ledger_index;
          await processAndSaveTransaction(tx, meta);
        }
      }
    } catch (err) {
      console.error('Mint treasury scan failed:', err.message);
    }
  };

  const scanGaps = async () => {
    try {
      await scanRecentMintDeposits();

      const last = await Ledger.findOne({ chain: 'XRPL' })
        .sort({ ledger_index: -1 })
        .select('ledger_index')
        .lean();

      if (last?.ledger_index > highestSeenLedger) highestSeenLedger = last.ledger_index;

      if (!highestSeenLedger || highestSeenLedger === 0) {
        return;
      }

      let minLedger = highestSeenLedger + 1;
      let marker = null;
      let pageCount = 0;

      do {
        const req = {
          command: 'account_tx',
          account: depositAddress,
          ledger_index_min: minLedger,
          ledger_index_max: -1,
          forward: true,
          limit: 50,
          ...(marker ? { marker } : {}),
        };
        const resp = await client.request(req);
        for (const item of resp.result.transactions || []) {
          const tx = item.tx_json || item.tx || item.transaction;
          if (item.validated && tx && item.meta) {
            if (!tx.hash && item.hash) tx.hash = item.hash;
            if (!tx.ledger_index && item.ledger_index) tx.ledger_index = item.ledger_index;
            await processAndSaveTransaction(tx, item.meta);
          }
        }
        marker = resp.result.marker;
        pageCount++;
        if (pageCount > 10) break;
      } while (marker);
    } catch (err) {
      console.error('Gap scan skipped safely:', err.message);
    }
  };

  client.on('transaction', async (ev) => {
    const tx = ev.tx_json || ev.transaction || ev.tx;
    const meta = ev.meta;

    if (!ev || !ev.validated || !tx || !meta) {
      return;
    }

    if (!tx.ledger_index && ev.ledger_index) tx.ledger_index = ev.ledger_index;
    if (!tx.hash && ev.hash) tx.hash = ev.hash;

    await processAndSaveTransaction(tx, meta);
  });

  await connectAndSubscribe();
  await updateNetworkStatus();

  setInterval(() => {
    console.log(`[XRPL-HEARTBEAT] Listener active | Connected: ${client.isConnected()} | Last Network Ledger: ${lastNetworkLedger} | Highest Seen: ${highestSeenLedger}`);
  }, 15000);

  scanGaps().catch(err => console.error('Initial gap scan failed:', err.message));

  setInterval(() => {
    if (client.isConnected()) {
      scanGaps().catch(err => console.error('Periodic gap scan failed:', err.message));
    }
  }, 15 * 60 * 1000);

      setInterval(() => {
    if (client.isConnected()) {
      processTcgPayouts(client).catch(err => console.error('TCG payout check failed:', err.message));
      processTcgOfferRefunds(client).catch(err => console.error('TCG offer refund check failed:', err.message));
    }
  }, 20 * 1000);



  console.log(`XRPL listener fully initialized | watching ${watchedAddresses.join(', ')}`);
}

if (require.main === module) {
  const mongoUri = process.env.MONGO_URI || "mongodb://localhost:27017/boredseagullclub";
  mongoose.connect(mongoUri)
    .then(() => {
      console.log('MongoDB connected for XRPL listener');
      startXrplListener();
    })
    .catch(err => {
      console.error('MongoDB connection failed:', err);
      process.exit(1);
    });
}

module.exports = { startXrplListener, getSyncStatus };
