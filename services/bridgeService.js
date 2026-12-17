const { ethers } = require('ethers');
const { generateSwiftXml } = require('../utils/isoHelpers');

// 🦅 THE SOVEREIGN OVERRIDE: Kills ENS, Checksums, and 0xxdc Double-Headers
ethers.resolveAddress = (target) => {
    if (typeof target === 'string') {
        let clean = target.toLowerCase().trim();
        if (clean.startsWith('0xxdc')) {
            clean = clean.replace('0xxdc', '0x');
        } else if (clean.startsWith('xdc')) {
            clean = clean.replace('xdc', '0x');
        }
        if (!clean.startsWith('0x')) clean = `0x${clean}`;
        return clean;
    }
    return target;
};

const path = require('path');
const xrpl = require('xrpl');
const { Client: XrplClient, xrpToDrops, Wallet } = require('xrpl');
const crypto = require('crypto');
const {
    Client: HbarClient,
    PrivateKey,
    TransferTransaction,
    AccountId,
    TokenId
} = require("@hashgraph/sdk");
const Decimal = require('decimal.js');
const { Builder } = require('xml2js');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

// --- HOURLY CIRCUIT BREAKER & DISCORD ALERTS ---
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
    console.error('[BRIDGE-DISCORD] Alert failed:', err.message);
  }
}

async function enforceCircuitBreaker(symbol, amountDecimal, chainUpper, walletAddress) {
  const now = Date.now();
  const oneHourAgo = now - 3600000;
  while (payoutWindow.length && payoutWindow[0].ts < oneHourAgo) payoutWindow.shift();

  const spentLastHour = payoutWindow
    .filter(p => p.symbol === symbol)
    .reduce((acc, p) => acc.plus(p.amount), new Decimal(0));

  const cap = new Decimal(HOURLY_CAPS[symbol] ?? HOURLY_CAPS.DEFAULT);
  const projected = spentLastHour.plus(amountDecimal);

  if (projected.gt(cap)) {
    const msg = `🚨 **BRIDGE CIRCUIT BREAKER TRIPPED**\nChain: \`${chainUpper}\`\nToken: \`${symbol}\`\nAttempted: \`${amountDecimal.toFixed(6)}\`\n1h Total Would Be: \`${projected.toFixed(6)}\` (Cap: \`${cap.toString()}\`)\nTarget: \`${walletAddress}\``;
    await sendDiscordAlert('Bridge Payout Blocked', msg, 0xff0000);
    throw new Error(`Circuit breaker tripped for ${symbol}: ${projected.toFixed(6)} > ${cap}`);
  }
  payoutWindow.push({ ts: now, symbol, amount: amountDecimal });
}


function generatePacs008(txHash, receiver, amount, symbol, chain) {
  const builder = new Builder();
  const safeChain = String(chain || "HBAR").toUpperCase();
  const safeSymbol = String(symbol || "SEAGULLCASH").toUpperCase();
  const safeAmount = String(amount || "0");
  const rawReceiver = String(receiver || "").trim();

  let safeReceiver;
  if (safeChain === 'HBAR') {
      safeReceiver = rawReceiver.replace(/[^\d.]/g, '');
  } else if (safeChain === 'XDC') {
      safeReceiver = rawReceiver.replace(/^0x/, 'xdc').replace(/[<>&"']/g, '');
  } else {
      safeReceiver = rawReceiver.replace(/[<>&"']/g, '');
  }

  const msg = {
    Document: {
      $: { xmlns: "urn:iso:std:iso:20022:tech:xsd:pacs.008.001.08" },
      FIToFICstmrCdtTrf: {
        GrpHdr: {
            MsgId: `SEAGULL-${safeChain}-${Date.now()}`,
            CreDtTm: new Date().toISOString()
        },
        CdtTrfTxInf: {
          PmtId: { EndToEndId: String(txHash) },
          IntrBkSttlmAmt: { $: { Ccy: safeSymbol }, _: safeAmount },
          InstdAmt: { $: { Ccy: safeSymbol }, _: safeAmount },
          ChrgBr: "DEBT",
          Dbtr: { Nm: "Seagull Hot Wallet" },
          Cdtr: {
              Nm: "End User",
              PstlAdr: { AdrLine: safeReceiver }
          },
          SplmtryData: { Envlp: { TxHash: String(txHash), Chain: safeChain } }
        }
      }
    }
  };
  return builder.buildObject(msg);
}

// 🦅 THE CLEAN START: Strict Symbol Handling without Overrides
async function settleOnChain(walletAddress, amount, symbol, chain) {
  const isObj = typeof walletAddress === 'object';

  const finalAddr = isObj ? (walletAddress.toAddress || walletAddress.targetAddr || walletAddress.userWallet || walletAddress.destination) : walletAddress;
  const finalAmt  = isObj ? (walletAddress.amount || walletAddress.targetAmount) : amount;
  const finalSym  = isObj ? (walletAddress.asset || walletAddress.symbol || "SEAGULLCASH") : symbol;
  const finalChain = isObj ? (walletAddress.toChain || walletAddress.chain || "FLARE") : chain;

  const selectedChain = String(finalChain || "FLARE").toUpperCase();
  const selectedSymbol = String(finalSym || "SEAGULLCASH").toUpperCase();

  const ethChains = ['FLARE', 'XDC', 'ETH', 'BASE', 'POLY'];
  const safeAddr = String(finalAddr || "").trim();

  const target = ethChains.includes(selectedChain)
                 ? (safeAddr.startsWith('0x') ? safeAddr : `0x${safeAddr}`)
                 : safeAddr.replace(/^0x/, '');

  console.log(`🧪 BRIDGE_RECEIVE_DEBUG: Symbol received is [${symbol}]`);

  const decimalMap = { 'XRPL': 6, 'HBAR': 6, 'XLM': 7, 'XDC': 18, 'FLARE': 18 };
  const destDecimals = decimalMap[selectedChain] || 18;

  let rawDecimalAmount = new Decimal(String(typeof finalAmt === 'object' ? finalAmt.amount : (finalAmt || "0")));

  const isConversion = isObj && (walletAddress.isConversion === true || walletAddress.convert === true);
  const sourceSym = String(isObj && (walletAddress.sourceSymbol || walletAddress.fromSymbol) ? (walletAddress.sourceSymbol || walletAddress.fromSymbol) : selectedSymbol).toUpperCase();
  const targetSym = selectedSymbol.toUpperCase();
  const sghPrice = isObj && walletAddress.livePrice ? walletAddress.livePrice : 0.000000073;

  // 🦅 STRICT PARITY & CONVERSION MAPPING
  if (sourceSym === 'RLUSD' && targetSym === 'SEAGULLCASH') {
      rawDecimalAmount = rawDecimalAmount.div(sghPrice);
      console.log(`⚖️  RLUSD -> SEAGULLCASH PARITY: Converted $${rawDecimalAmount} USD to SGH tokens`);
  } else if (sourceSym === 'SEAGULLCASH' && targetSym === 'RLUSD') {
      rawDecimalAmount = rawDecimalAmount.times(sghPrice);
      console.log(`⚖️  SEAGULLCASH -> RLUSD PARITY: Converted SGH tokens to $${rawDecimalAmount} RLUSD`);
  } else if (sourceSym === 'SEAGULLCOIN' && targetSym === 'SEAGULLCASH') {
      rawDecimalAmount = rawDecimalAmount.times(1000);
      console.log(`⚖️  GLOBAL SWAP: 1 Coin -> 1000 Cash applied for ${selectedChain}`);
  } else if (sourceSym === 'SEAGULLCASH' && targetSym === 'SEAGULLCOIN') {
      rawDecimalAmount = rawDecimalAmount.div(1000);
      console.log(`⚖️  GLOBAL CONVERSION: 1000 Cash -> 1 Coin applied for ${selectedChain}`);
  } else {
      console.log(`🚀 GLOBAL DIRECT: ${sourceSym} -> ${targetSym} Transfer on ${selectedChain}`);
  }

  const amountAfterFee = rawDecimalAmount.minus(rawDecimalAmount.times(0.004));
  const humanAmount = amountAfterFee.toFixed(6);
  const onChainAmount = amountAfterFee.times(new Decimal(10).pow(destDecimals)).toFixed(0);

  let txHash;
  console.log(`🚀 Bridge Ignited: [${selectedChain}] Sending ${humanAmount} ${selectedSymbol} to ${target}`);

//  await enforceCircuitBreaker(selectedSymbol, amountAfterFee, selectedChain, target);
  try {
  switch (selectedChain) {
    case 'XRP':
    case 'XRPL': {
      const xrpTarget = (isObj && (walletAddress.targetAddr || walletAddress.destinationAddress || walletAddress.destination)) || target;
            const BRIDGE_NODES = [
        process.env.XRPL_BRIDGE_RPC,
        'wss://s1.ripple.com',
        'wss://s2.ripple.com',
        'wss://xrpl.ws',
      ].filter(Boolean);

      let xClient;
      for (const url of BRIDGE_NODES) {
        try {
          xClient = new xrpl.Client(url, { connectionTimeout: 10000 });
          await xClient.connect();
          console.log(`✅ Connected to XRPL Bridge RPC: ${url}`);
          break;
        } catch (err) {
          console.warn(`⚠️ Bridge RPC failed (${url}):`, err.message);
        }
      }
      if (!xClient || !xClient.isConnected()) {
        throw new Error('❌ All XRPL bridge RPC nodes failed to connect');
      }


      const currentSymbol = String(selectedSymbol || "").toUpperCase().trim();
      const rawSecret = (process.env.BRIDGE_XRPL_SECRET || "").trim();
      const words = String(rawSecret || "").replace(/['"]/g, '').split(/\s+/);
      const cleanSecret = words.join(' ');

      if (!rawSecret) {
          throw new Error("❌ BRIDGE_XRPL_SECRET is missing from .env!");
      }

      let xWallet;
      if (words.length < 12) {
          try {
              xWallet = xrpl.Wallet.fromSeed(cleanSecret);
              console.log(`🦅 XRPL SENDER ACTIVE (SEED): ${xWallet.address}`);
          } catch (e) {
              throw new Error(`Invalid XRPL Secret: Found ${words.length} words...`);
          }
      } else {
          xWallet = xrpl.Wallet.fromMnemonic(cleanSecret);
          console.log(`🦅 XRPL SENDER ACTIVE (MNEMONIC): ${xWallet.address}`);
      }

      const cleanTarget = String(xrpTarget || target).trim();
      console.log(`🔍 DEBUG: Validating Destination: [${cleanTarget}]`);

      let finalMathAmount = humanAmount;
      if (currentSymbol === 'SEAGULLCOIN' && isConversion) {
          finalMathAmount = Number(humanAmount) / 1000;
          console.log(`⚖️  CONVERSION MODE: 1000 Cash -> 1 Coin applied.`);
      } else {
          console.log(`🚀 DIRECT MODE: 1:1 Transfer for ${currentSymbol}`);
      }

      const isoXml = generateSwiftXml({
        txHash: `SGC-TX-${Date.now()}`,
        amount: humanAmount,
        currency: selectedSymbol,
        endToEndId: Math.random().toString(36).substring(2).toUpperCase(),
        sender: sourceSym,
        receiver: 'XRPL'
      });

      const HEX_CASH = '53656167756C6C43617368000000000000000000';
      const HEX_COIN = '53656167756C6C436F696E000000000000000000';
      const HEX_RLUSD = '524C555344000000000000000000000000000000';

      let issuerAddress = '';
      let selectedHex = '';

      if (currentSymbol === 'SEAGULLCASH') {
          issuerAddress = 'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK';
          selectedHex = HEX_CASH;
      } else if (currentSymbol === 'SEAGULLCOIN') {
          issuerAddress = 'rnqiA8vuNriU9pqD1ZDGFH8ajQBL25Wkno';
          selectedHex = HEX_COIN;
      } else if (currentSymbol === 'RLUSD') {
          issuerAddress = 'rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De';
          selectedHex = HEX_RLUSD;
      }

      const displayAsset = (currentSymbol === 'XRP') ? 'XRP' : `${currentSymbol} (${selectedHex.substring(0,8)}...)`;
      console.log(`🚀 Bridge Ignited: [XRPL] Sending ${humanAmount} ${displayAsset} to ${cleanTarget}`);

      if (currentSymbol !== 'XRP' && (!issuerAddress || !selectedHex)) {
          throw new Error(`Unsupported Asset: ${currentSymbol}. Bridge only supports XRP, SEAGULLCASH, SEAGULLCOIN, or RLUSD.`);
      }

      const txJSON = {
        TransactionType: "Payment",
        Account: xWallet.address,
        Destination: cleanTarget,
        Amount: (currentSymbol === "XRP")
          ? xrpl.xrpToDrops(finalMathAmount)
          : {
              currency: selectedHex,
              issuer: issuerAddress,
              value: String(finalMathAmount)
            },
        Memos: [
          {
            Memo: {
              MemoType: Buffer.from("ISO20022_HASH").toString('hex').toUpperCase(),
              MemoFormat: Buffer.from("text/plain").toString('hex').toUpperCase(),
              MemoData: require('crypto').createHash('sha256').update(isoXml).digest('hex').toUpperCase()
            }
          }
        ]
      };

      const prepared = await xClient.autofill(txJSON);
      const signed = xWallet.sign(prepared);
      const result = await xClient.submitAndWait(signed.tx_blob);

      if (result.result.meta.TransactionResult !== "tesSUCCESS") {
        throw new Error(`XRPL Error: ${result.result.meta.TransactionResult}`);
      }

      txHash = result.result.hash;
      console.log(`✅ SUCCESS! ISO Message Anchored. Hash: ${txHash}`);
      await xClient.disconnect();
      break;
    }
    case 'XDC': {
      const sglcnContractAddr = "0xd38109F587bd0326CAd60a18CF3C1ECD546809a6";
      const xdcPkRaw = process.env.XDC_PRIVATE_KEY || process.env.XDC_PRIVATE_KEY_MAIN;
      const finalPk = xdcPkRaw.startsWith('0x') ? xdcPkRaw : `0x${xdcPkRaw}`;

      const xdcRpcs = [
          'https://rpc.ankr.com/xdc',
          'https://xdc.drpc.org',
          'https://rpc.primenumbers.xyz',
          'https://rpc.xdc.network'
        ].filter((v, i, a) => v && a.indexOf(v) === i);

        const wallet = new ethers.Wallet(finalPk);
        const cleanHex = target.toLowerCase().trim().replace(/^0x|^xdc/, '');
        const finalDestination = ethers.getAddress(`0x${cleanHex}`);
        const checksummedContract = ethers.getAddress(sglcnContractAddr);

        const iface = new ethers.Interface(["function transferFrom(address from, address to, uint256 amount)"]);
        const data = iface.encodeFunctionData("transferFrom", [ethers.getAddress("0x3b51f488f729e5cfa566990fd7f069f364b6984d"), finalDestination, onChainAmount]);

        const prevLock = global.__xdcTxLock || Promise.resolve();
        let releaseLock;
        global.__xdcTxLock = new Promise(resolve => { releaseLock = resolve; });
        await prevLock;

        try {
          global.__xdcLastNonce = global.__xdcLastNonce ?? -1;
          let lastErr;
          for (const rpcUrl of xdcRpcs) {
            try {
              const fetchReq = new ethers.FetchRequest(rpcUrl);
              fetchReq.timeout = 10000;
              fetchReq.setHeader('User-Agent', 'curl/8.5.0');
              fetchReq.setHeader('Accept', '*/*');
              const provider = new ethers.JsonRpcProvider(fetchReq, { name: 'xdc', chainId: 50 }, { staticNetwork: true, batchMaxCount: 1 });
              let gasPrice = ethers.parseUnits('15', 'gwei');
              try {
                const netGas = BigInt(await provider.send('eth_gasPrice', []));
                if (netGas > gasPrice) gasPrice = netGas;
              } catch (_) {}

              const chainNonce = await provider.getTransactionCount(wallet.address, 'pending');
              let attemptedNonce = Math.max(chainNonce, global.__xdcLastNonce + 1);

              for (let bump = 0; bump < 4; bump++) {
                try {
                  const tx = {
                    to: checksummedContract,
                    data: data,
                    value: 0,
                    gasLimit: 150000,
                    gasPrice,
                    nonce: attemptedNonce,
                    chainId: 50,
                    type: 0
                  };
                  const signedTx = await wallet.signTransaction(tx);
                  const response = await provider.broadcastTransaction(signedTx);
                  global.__xdcLastNonce = attemptedNonce;
                  txHash = response.hash;
                  break;
                } catch (sendErr) {
                  const msg = sendErr.message || '';
                  if (sendErr.code === 'NONCE_EXPIRED' || sendErr.code === 'REPLACEMENT_UNDERPRICED' || /nonce too low|already known|replacement transaction underpriced/i.test(msg)) {
                    global.__xdcLastNonce = Math.max(global.__xdcLastNonce, attemptedNonce);
                    attemptedNonce += 1;
                    console.warn(`⚠️ [XDC Nonce Bump] ${rpcUrl} bumping nonce to ${attemptedNonce}`);
                    continue;
                  }
                  throw sendErr;
                }
              }
              if (txHash) break;
            } catch (rpcErr) {
              lastErr = rpcErr;
              console.warn(`⚠️ [XDC RPC Failover] ${rpcUrl} failed: ${rpcErr.message}`);
            }
          }
          if (!txHash) throw lastErr || new Error('All XDC RPC endpoints failed');
        } finally {
          releaseLock();
        }
        console.log(`✅ SUCCESS! XDC Tx Hash: ${txHash}`);
      break;
    }
    case 'FLARE': {
      const sglcnContractAddr = "0x495daFA49eD19f3bFC3ddeb7e048f20ff149778f";
      const rpc = process.env.FLARE_RPC_URL || "https://flare-api.flare.network/ext/C/rpc";

      try {
          const provider = new ethers.JsonRpcProvider(rpc);
          const checksummedContract = ethers.getAddress(sglcnContractAddr);
          const checksummedTarget   = ethers.getAddress(target);
          const wallet = new ethers.Wallet(process.env.BRIDGE_FLARE_PRIVATE_KEY);

          const iface = new ethers.Interface(["function transferFrom(address from, address to, uint256 amount)"]);
          const data = iface.encodeFunctionData("transferFrom", [ethers.getAddress("0x6fed6c7501ac980548dae096f022ae3758e6decc"), checksummedTarget, onChainAmount]);

          const tx = {
              to: checksummedContract,
              data: data,
              gasLimit: 120000,
              gasPrice: (await provider.getFeeData()).gasPrice,
              nonce: await provider.getTransactionCount(wallet.address),
              chainId: 14,
              type: 0
          };

          const signedTx = await wallet.signTransaction(tx);
          const response = await provider.broadcastTransaction(signedTx);

          txHash = response.hash;
          console.log(`✅ SUCCESS! Flare Tx Hash: ${txHash}`);
      } catch (err) {
          console.error("🆘 BASH ERROR:", err.message);
          throw err;
      }
      break;
    }
    case 'XLM': {
      const StellarSdk = require('@stellar/stellar-sdk');
      const server = new StellarSdk.Horizon.Server(process.env.STELLAR_RPC_URL || "https://horizon.stellar.org");

      const rawSecret = (process.env.BRIDGE_STELLAR_SECRET || "").trim();
      const source = StellarSdk.Keypair.fromSecret(rawSecret);

      const isoXml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pacs.008.001.08">
  <FIToFICstmrCdtTrf>
    <GrpHdr><MsgId>SEAGULL-XLM-${Date.now()}</MsgId></GrpHdr>
    <CdtTrfTxInf>
      <PmtId><EndToEndId>${Math.random().toString(36).substring(2)}</EndToEndId></PmtId>
      <IntrBkSttlmAmt Ccy="${selectedSymbol}">${humanAmount}</IntrBkSttlmAmt>
      <Dbtr><Nm>Seagull Hot Wallet</Nm></Dbtr>
      <Cdtr><Nm>End User</Nm><PstlAdr><AdrLine>${target}</AdrLine></PstlAdr></Cdtr>
    </CdtTrfTxInf>
  </FIToFICstmrCdtTrf>
</Document>`;

      const xmlHash = crypto.createHash('sha256').update(isoXml).digest();

      let asset;
      const cleanSym = selectedSymbol.toUpperCase();

      if (cleanSym === 'XLM') {
          asset = StellarSdk.Asset.native();
      } else {
          const assetCode = (cleanSym === 'SEAGULLCOIN') ? 'SeagullCoin' : 'SeagullCash';
          const issuer = 'GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7';
          asset = new StellarSdk.Asset(assetCode, issuer);
      }

      const account = await server.loadAccount(process.env.STELLAR_DEPOSIT_ADDRESS || "GD2VMYH62JD2ZGTMMWFCU5YNMASC5NWZ5FM5WN2GWLYAACYXP6BKG44I");
      const tx = new StellarSdk.TransactionBuilder(account, { fee: StellarSdk.BASE_FEE })
        .addOperation(StellarSdk.Operation.payment({
            destination: target,
            asset: asset,
            amount: new Decimal(humanAmount).toFixed(7)
        }))
        .addOperation(StellarSdk.Operation.manageData({
            name: 'ISO_2022_HASH',
            value: xmlHash
        }))
        .addMemo(StellarSdk.Memo.text("SeagullNet-Settlement"))
        .setNetworkPassphrase(StellarSdk.Networks.PUBLIC)
        .setTimeout(30)
        .build();

      tx.sign(source);
      try {
        const res = await server.submitTransaction(tx);
        txHash = res.hash;
      } catch (xlmErr) {
        const codes = xlmErr?.response?.data?.extras?.result_codes;
        const detail = codes ? JSON.stringify(codes) : (xlmErr?.response?.data?.title || xlmErr.message);
        throw new Error(`Stellar Error: ${detail}`);
      }
      break;
    }
    case 'HBAR': {
      const hToken = (selectedSymbol === 'SEAGULLCASH') ? "0.0.3115556" : (process.env.HEDERA_COIN_TOKEN_ID || "0.0.3116734");
      const hAcc = process.env.HEDERA_ACCOUNT_ID || "0.0.10419620";
      const rawKey = process.env.HBAR_HOT_WALLET_KEY || process.env.HEDERA_PRIVATE_KEY || "";
      const hPk = String(rawKey).trim().replace(/^0x/, '');

      const client = HbarClient.forMainnet();
      let privateKey;
      try {
          privateKey = PrivateKey.fromStringECDSA(hPk);
      } catch (e) {
          try {
              privateKey = PrivateKey.fromStringED25519(hPk);
          } catch (err) {
              privateKey = PrivateKey.fromString(hPk);
          }
      }
      client.setOperator(AccountId.fromString(hAcc), privateKey);

      let recipient;
      if (target.startsWith("0x")) {
        try {
          const mRes = await fetch(`https://mainnet-public.mirrornode.hedera.com/api/v1/accounts/${target}`);
          const mData = await mRes.json();
          recipient = mData && mData.account ? AccountId.fromString(mData.account) : AccountId.fromEvmAddress(0, 0, target);
        } catch (_) {
          recipient = AccountId.fromEvmAddress(0, 0, target);
        }
      } else {
        recipient = AccountId.fromString(target);
      }

      const isoXml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pacs.008.001.08">
  <FIToFICstmrCdtTrf>
    <GrpHdr><MsgId>SEAGULL-HBAR-${Date.now()}</MsgId><CreDtTm>${new Date().toISOString()}</CreDtTm></GrpHdr>
    <CdtTrfTxInf>
      <IntrBkSttlmAmt Ccy="${selectedSymbol}">${humanAmount}</IntrBkSttlmAmt>
      <Dbtr><Nm>Seagull Treasury</Nm></Dbtr>
      <Cdtr><Nm>Recipient</Nm><PstlAdr><AdrLine>${target}</AdrLine></PstlAdr></Cdtr>
    </CdtTrfTxInf>
  </FIToFICstmrCdtTrf>
</Document>`;

      const xmlHash = crypto.createHash('sha256').update(isoXml).digest('hex');

      const amtNum = Number(onChainAmount);
      const transaction = await new TransferTransaction()
        .addTokenTransfer(TokenId.fromString(hToken), AccountId.fromString(hAcc), -amtNum)
        .addTokenTransfer(TokenId.fromString(hToken), recipient, amtNum)
        .setTransactionMemo(xmlHash)
        .freezeWith(client);

      const response = await (await transaction.sign(privateKey)).execute(client);
      await response.getReceipt(client);

      txHash = response.transactionId.toString();
      break;
    }
    default:
      throw new Error(`Chain ${chain} not supported`);
  }

  const finalIsoRecord = generatePacs008(txHash, target, humanAmount, selectedSymbol, selectedChain);
  console.log("📄 FINAL ISO 20022 RECORD GENERATED:\n", finalIsoRecord);

  await sendDiscordAlert(
    `Bridge Payout Sent (${selectedChain})`,
    `Amount: \`${humanAmount} ${selectedSymbol}\`\nTo: \`${target}\`\nTX: \`${txHash}\``,
    0x00ff88
  );
  return txHash;
  } catch (err) {
    await sendDiscordAlert(
      `Bridge Payout Failed (${selectedChain})`,
      `Amount: \`${humanAmount} ${selectedSymbol}\`\nTo: \`${target}\`\nError: \`${err.message}\``,
      0xffaa00
    );
    throw err;
  }
}

async function execute(session) {
    const targetAddr = session.targetAddr ||
                       session.userWallet ||
                       (session.outbound && session.outbound.destination) ||
                       session.destination;

    let targetAmount = session.amount || (session.outbound && session.outbound.amount);
    if (typeof targetAmount === 'object' && targetAmount.amount) {
        targetAmount = targetAmount.amount;
    }

    // 🦅 ENFORCE EXPLICIT ASSET: Throw an error if no asset is provided instead of defaulting to Cash
    const targetAsset = session.asset || 
                        session.symbol || 
                        session.toSymbol || 
                        (session.outbound && session.outbound.symbol) || 
                        (session.conversion && session.conversion.token) || 
                        session.toToken;

    if (!targetAsset) {
        throw new Error("❌ EXECUTE ERROR: Missing target asset symbol. Refusing to guess or default to prevent asset mismatch.");
    }
                        
    const targetChain = session.toChain || (session.outbound && session.outbound.chain);

    if (!targetChain) {
        throw new Error("❌ EXECUTE ERROR: Missing target chain in session object.");
    }

    if (!targetAddr || targetAddr === "undefined") {
        console.log("DEBUG SESSION OBJECT:", JSON.stringify(session, null, 2));
        throw new Error("❌ EXECUTE ERROR: Target Address not found in session object.");
    }

    return await settleOnChain(
        targetAddr,
        targetAmount,
        targetAsset,
        targetChain
    );
}

module.exports = {                                                                                    settleOnChain,
    execute
};
