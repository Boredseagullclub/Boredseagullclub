// BridgeService.js
const { ethers } = require('ethers');
const { Client: XrplClient, Wallet, xrpToDrops } = require('xrpl');
const StellarSdk = require('@stellar/stellar-sdk');
const { Client, TransferTransaction, Hbar } = require('@hashgraph/sdk');
const Decimal = require('decimal.js');
const config = require('./config');
const logger = require('./logger');

// --- HOURLY CIRCUIT BREAKER CAPS (Adjust to your normal volume) ---
const HOURLY_CAPS = {
  XRP: 500,
  XLM: 2000,
  HBAR: 5000,
  FLR: 10000,
  XDC: 10000,
  RLUSD: 500,
  SEAGULLCASH: 100000,
  SEAGULLCOIN: 100000,
  DEFAULT: 1000
};

// In-memory rolling 1-hour payout log: [{ ts, symbol, amount }]
const payoutWindow = [];

async function sendDiscordAlert(title, description, color = 0x00ff88) {
  const url = process.env.DISCORD_BRIDGE_WEBHOOK_URL || process.env.DISCORD_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        embeds: [{ title, description, color, timestamp: new Date().toISOString() }]
      })
    });
  } catch (err) {
    logger.error({ module: 'BridgeService', event: 'discord_alert_failed', err: err.message });
  }
}

async function enforceCircuitBreaker(symbol, amountDecimal, chainUpper, walletAddress) {
  const now = Date.now();
  const oneHourAgo = now - 3600000;

  // Prune entries older than 1 hour
  while (payoutWindow.length && payoutWindow[0].ts < oneHourAgo) {
    payoutWindow.shift();
  }

  const spentLastHour = payoutWindow
    .filter(p => p.symbol === symbol)
    .reduce((acc, p) => acc.plus(p.amount), new Decimal(0));

  const cap = new Decimal(HOURLY_CAPS[symbol] ?? HOURLY_CAPS.DEFAULT);
  const projected = spentLastHour.plus(amountDecimal);

  if (projected.gt(cap)) {
    const msg = `🚨 **BRIDGE CIRCUIT BREAKER TRIPPED**\nChain: \`${chainUpper}\`\nToken: \`${symbol}\`\nAttempted: \`${amountDecimal.toString()}\`\n1h Total Would Be: \`${projected.toString()}\` (Cap: \`${cap.toString()}\`)\nTarget: \`${walletAddress}\``;
    logger.error({ module: 'BridgeService', event: 'circuit_breaker_tripped', symbol, chainUpper, projected: projected.toString(), cap: cap.toString() });
    await sendDiscordAlert('Bridge Payout Blocked', msg, 0xff0000);
    throw new Error(`Circuit breaker tripped for ${symbol}: ${projected} > ${cap}`);
  }

  payoutWindow.push({ ts: now, symbol, amount: amountDecimal });
}

/**
 * SETTLE ON CHAIN
 * This is the ONLY place where money leaves the engine.
 * Fees are deducted here for Outbound transfers.
 */
async function settleOnChain(walletAddress, tokenSymbol, amount, chain) {
  const symbol = tokenSymbol.toUpperCase();
  const chainUpper = chain.toUpperCase();

  // 1. DETERMINE FEE (0.4% Native vs 0.1% Seagull)
  let feeRate = config.FEES[symbol];
  if (!feeRate) {
    const isNative = Object.values(config.CHAINS).some(c => c.nativeSymbol === symbol);
    feeRate = isNative ? config.FEES.NATIVE_ASSET : config.FEES.DEFAULT;
  }

  // 2. CALCULATE DEDUCTION
  const rawAmount = new Decimal(amount.toString());
  const feeToTake = rawAmount.times(feeRate);
  const amountToActuallySend = rawAmount.minus(feeToTake);

  // 3. ENFORCE HOURLY CIRCUIT BREAKER BEFORE SIGNING ANYTHING
  await enforceCircuitBreaker(symbol, amountToActuallySend, chainUpper, walletAddress);

  logger.info({
    module: 'BridgeService',
    event: 'outbound_fee_applied',
    token: symbol,
    original: amount.toString(),
    fee: feeToTake.toString(),
    finalPayout: amountToActuallySend.toString()
  });

  let txHash;

  // 4. EXECUTE ON-CHAIN PAYOUT
  try {
    switch (chainUpper) {
      case 'FLR':
      case 'XDC': {
        const provider = new ethers.JsonRpcProvider(process.env[`${chainUpper}_RPC_URL`]);
        const wallet = new ethers.Wallet(process.env.BRIDGE_PRIVATE_KEY, provider);
        const tokenSpec = config.TOKENS[symbol]?.networks?.[chainUpper];
        if (!tokenSpec) throw new Error(`Token spec missing for ${symbol} on ${chainUpper}`);

        const contract = new ethers.Contract(tokenSpec.contract, ['function transfer(address,uint256)'], wallet);
        const tx = await contract.transfer(walletAddress, ethers.parseUnits(amountToActuallySend.toFixed(tokenSpec.decimals), tokenSpec.decimals));
        await tx.wait();
        txHash = tx.hash;
        break;
      }

      case 'XRPL': {
        const xClient = new XrplClient(process.env.XRPL_RPC_URL);
        await xClient.connect();
        const xWallet = Wallet.fromSeed(process.env.BRIDGE_XRPL_SECRET);

        const prepared = await xClient.autofill({
          TransactionType: 'Payment',
          Account: process.env.BRIDGE_XRPL_ADDRESS,
          Amount: symbol === 'XRP'
            ? xrpToDrops(amountToActuallySend.toString())
            : {
                currency: symbol,
                issuer: config.TOKENS[symbol].networks.XRP.issuer,
                value: amountToActuallySend.toString()
              },
          Destination: walletAddress
        });
        const signed = xWallet.sign(prepared);
        const result = await xClient.submitAndWait(signed.tx_blob);
        await xClient.disconnect();
        txHash = result.result.hash;
        break;
      }

      case 'XLM': {
        const server = new StellarSdk.Horizon.Server(process.env.STELLAR_HORIZON_URL);
        const source = StellarSdk.Keypair.fromSecret(process.env.BRIDGE_STELLAR_SECRET.trim());
        // FIXED: Load the treasury account, NOT the secondary signer's public key
        const treasuryAddress = process.env.STELLAR_DEPOSIT_ADDRESS || 'GD2VMYH62JD2ZGTMMWFCU5YNMASC5NWZ5FM5WN2GWLYAACYXP6BKG44I';
        const account = await server.loadAccount(treasuryAddress);

        const asset = symbol === 'XLM'
          ? StellarSdk.Asset.native()
          : new StellarSdk.Asset(symbol, config.TOKENS[symbol].networks.XLM.issuer);

        const txStellar = new StellarSdk.TransactionBuilder(account, {
          fee: StellarSdk.BASE_FEE,
          networkPassphrase: process.env.STELLAR_NETWORK === 'PUBLIC' ? StellarSdk.Networks.PUBLIC : StellarSdk.Networks.TESTNET
        })
          .addOperation(StellarSdk.Operation.payment({
            destination: walletAddress,
            asset: asset,
            amount: amountToActuallySend.toFixed(7)
          }))
          .setTimeout(30)
          .build();

        txStellar.sign(source);
        const res = await server.submitTransaction(txStellar);
        txHash = res.hash;
        break;
      }

      case 'HBAR': {
        const hClient = process.env.HEDERA_NETWORK === 'testnet' ? Client.forTestnet() : Client.forMainnet();
        hClient.setOperator(process.env.BRIDGE_HBAR_ACCOUNT_ID, process.env.BRIDGE_HBAR_PRIVATE_KEY);

        const tinybars = Number(amountToActuallySend.times(1e8).toFixed(0));
        const hTx = new TransferTransaction()
          .addHbarTransfer(process.env.BRIDGE_HBAR_ACCOUNT_ID, Hbar.fromTinybars(-tinybars))
          .addHbarTransfer(walletAddress, Hbar.fromTinybars(tinybars));

        const response = await hTx.execute(hClient);
        txHash = response.transactionId.toString();
        break;
      }

      default:
        throw new Error(`Chain ${chain} not supported in BridgeService`);
    }

    await sendDiscordAlert(
      `Bridge Payout Sent (${chainUpper})`,
      `Amount: \`${amountToActuallySend.toString()} ${symbol}\`\nTo: \`${walletAddress}\`\nTX: \`${txHash}\``,
      0x00ff88
    );

    return txHash;
  } catch (err) {
    await sendDiscordAlert(
      `Bridge Payout Failed (${chainUpper})`,
      `Amount: \`${amountToActuallySend.toString()} ${symbol}\`\nTo: \`${walletAddress}\`\nError: \`${err.message}\``,
      0xffaa00
    );
    throw err;
  }
}

module.exports = { settleOnChain };
