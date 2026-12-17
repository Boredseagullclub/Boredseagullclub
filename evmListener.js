const { ethers } = require('ethers');
const mongoose = require('mongoose');
const logger = require('./logger');
const config = require('./config');

const Deposit = require('./models/Deposit');
const User = require('./models/User');
const { handleInboundDeposit } = require('./UnifiedOrchestrator'); // 🦅 Added Orchestrator

const SUPPORTED_CHAINS = {
  XDC: {
    name: 'XDC',
    endpoints: [
      'https://erpc.xdcrpc.com/',
      'https://rpc.xinfin.network'
    ],
    chainId: 50,
    nativeToken: 'XDC',
    decimals: 18,
  },
  FLR: {
    name: 'FLR',
    endpoints: [
      'https://flare.public-rpc.com',
      'https://flare-api.flare.network/ext/C/rpc'
    ],
    chainId: 14,
    nativeToken: 'FLR',
    decimals: 18,
  },
  HBAR: {
    name: 'HBAR',
    endpoints: ['https://mainnet.hashio.io/api'],
    chainId: 295,
    nativeToken: 'HBAR',
    decimals: 18, // Adjust if your HSCS contract uses 6
  }
};

const TRANSFER_SIG = ethers.id ? ethers.id('Transfer(address,address,uint256)') : ethers.utils.id('Transfer(address,address,uint256)');
let providers = {};
let isRunning = {};

async function startEvmListeners() {
  for (const [chainKey, chainConfig] of Object.entries(SUPPORTED_CHAINS)) {
    logger.info({ module: 'EvmListener', event: 'start', chain: chainKey });
    startEvmListenerWithBackoff(chainKey, chainConfig);
  }
}

function startEvmListenerWithBackoff(chainKey, chainConfig, attempt = 0) {
  if (isRunning[chainKey]) return;

  const network = ethers.Network.from(chainConfig.chainId);
  const httpEndpoints = chainConfig.endpoints.filter(ep => ep.startsWith('https://') || ep.startsWith('http://'));
  let activeUrl = httpEndpoints[attempt % httpEndpoints.length] || chainConfig.endpoints[0];

  try {
    const provider = new (ethers.JsonRpcProvider || ethers.providers.JsonRpcProvider)(activeUrl, network, {
      staticNetwork: network,
      batchMaxCount: 1
    });

    if (typeof provider.detectNetwork === 'function') {
      provider.detectNetwork = async () => network;
    }

    provider.pollingInterval = 12000;

    provider.getBlockNumber().then(() => {
      providers[chainKey] = provider;
      isRunning[chainKey] = true;
      logger.info({ module: 'EvmListener', event: 'connected', chain: chainKey, activeUrl });

        let lastScannedBlock = 0;

      provider.on('block', async (currentBlock) => {
        try {
    const targetBlock = currentBlock - 4;
if (targetBlock < 0) return;


          if (!lastScannedBlock) {
            lastScannedBlock = targetBlock - 1;
          }
          if (targetBlock <= lastScannedBlock) return;

          const fromBlock = lastScannedBlock + 1;
          const toBlock = targetBlock;

          const logs = await provider.getLogs({
            fromBlock: fromBlock,
            toBlock: toBlock,
            topics: [TRANSFER_SIG]
          });

          lastScannedBlock = toBlock; // Update marker AFTER fetching

          for (const log of logs) {
            try {
              await processTransferLog(log, chainKey, chainConfig);
            } catch (logErr) {}
          }
        } catch (blockErr) {
          logger.debug({ module: 'EvmListener', chain: chainKey, event: 'block_poll_error', error: blockErr.message });
        }
      });

    }).catch(err => {
      throw err;
    });

  } catch (err) {
    logger.debug({ module: 'EvmListener', chain: chainKey, event: 'endpoint_failed', url: activeUrl });
    isRunning[chainKey] = false;
    const nextAttempt = attempt + 1;
    const delay = Math.min(1000 * Math.pow(2, nextAttempt), 30000);
    setTimeout(() => startEvmListenerWithBackoff(chainKey, chainConfig, nextAttempt), delay);
  }
}

async function processTransferLog(log, chainKey, chainConfig) {
  if (!log.topics || log.topics.length !== 3) return;

  const rawFrom = log.topics[1].slice(-40).toLowerCase();
  const rawTo = log.topics[2].slice(-40).toLowerCase();

  const cleanFromAddress = '0x' + rawFrom;
  const cleanToAddress = '0x' + rawTo;

  // Master Deposit Address
  const MASTER_DEPOSITS = [ "3b51f488f729e5cfa566990fd7f069f364b6984d", "6fed6c7501ac980548dae096f022ae3758e6decc", "00000000000000000000000000000000009ef0a4" ];


  // 1. LOUD DETECTION
  if (MASTER_DEPOSITS.includes(rawTo)) {
    console.log(`[${chainKey}-TREASURY-HIT] 🚨 INBOUND DETECTED | Hash: ${log.transactionHash.slice(0,15)}... | From: ${cleanFromAddress}`);
  }

  const toRegex = new RegExp(`^(0x|xdc)?${rawTo}$`, 'i');
  const fromRegex = new RegExp(`^(0x|xdc)?${rawFrom}$`, 'i');

    const logAddressClean = log.address.toLowerCase().replace(/^xdc/, '0x');
  
  const tokenInfo = Object.values(config.TOKENS || {}).find(t => {
    const netConfig = t.networks?.[chainKey] || {};
    const configContract = (netConfig.contract || netConfig.issuer || netConfig.tokenId || '').toLowerCase();
    
    // Check standard EVM match
    if (configContract.replace(/^xdc/, '0x') === logAddressClean) return true;
    
    // 🦅 HEDERA EVM FALLBACK: Check if the log address matches the specific SeagullCash / SeagullCoin EVM contracts
    if (chainKey === 'HBAR') {
      if (logAddressClean === '0x00000000000000000000000000000000002f8a24') return t.symbol === 'SEAGULLCASH';
      // Add your SeagullCoin HBAR EVM contract address here if it differs
    }
    
    return false;
  });

  // 2. THE KILL SWITCH CHECK
  if (!tokenInfo) {
    if (MASTER_DEPOSITS.includes(rawTo)) { 
      console.log(`[${chainKey}-ERROR] ❌ Dropping transaction! Contract (${logAddressClean}) doesn't match config.TOKENS`);
    }
    return; 
  }



  const tokenSymbol = tokenInfo.symbol;
  const decimals = tokenInfo.networks[chainKey].decimals || 18;
  const formatUnits = ethers.formatUnits || ethers.utils.formatUnits;
  const amount = formatUnits(log.data, decimals);
  const txHash = log.transactionHash;

  console.log(`[EVM-INSPECT] ${chainKey} Transfer: ${txHash.slice(0, 12)}... | ${amount} ${tokenSymbol} | From: ${cleanFromAddress}`);

    // 3. BRIDGE TICKET CHECK
  const bridgeMatch = await mongoose.connection.db.collection('tickets').findOne(
    {
      $or: [
        // 🦅 STRICT MATCH 1: Prioritize the ephemeral temp wallet first
        { depositAddress: toRegex, depositAddress: { $nin: MASTER_DEPOSITS } },
        // 🦅 STRICT MATCH 2: If sent to Master Treasury, match exact Wallet AND Amount
        { walletAddress: fromRegex, amount: amount },
        { walletAddress: fromRegex, amount: Number(amount) }
      ],
      status: { $in: ['PENDING', 'AWAITING_DEPOSIT', 'DETECTED'] }
    },
    // 🦅 THE "STOP GUESSING" FIX: Always grab the newest ticket (-1), not a stale one from yesterday
    { sort: { _id: -1 } } 
  );

  if (bridgeMatch) {
    // 🦅 THE SPAM FIX: Stops the Red X E11000 database errors by killing duplicates instantly
    if (bridgeMatch.sourceTxHash === txHash) {
      return; 
    }

    console.log(`[EVM-LISTENER] Bridge ticket matched for EVM deposit. Routing to orchestrator.`);

    await mongoose.connection.db.collection('tickets').updateOne(
      { _id: bridgeMatch._id },
      { $set: { sourceTxHash: txHash } }
    );

    const syntheticTag = bridgeMatch.memo || bridgeMatch.tag || bridgeMatch.session_id || bridgeMatch._id.toString();

    await handleInboundDeposit(chainKey, {
      hash: txHash,
      amount: amount,
      tag: syntheticTag
    });

    return;
  }


  // 4. STANDARD USER DEPOSIT FALLBACK
  const user = await User.findOne({ [`evmDeposits.${chainKey}`]: { $regex: toRegex } }).lean();
  if (!user) return;

  await Deposit.updateOne(
    { txHash: txHash, chain: chainKey },
    {
      $setOnInsert: {
        userId: user._id,
        walletAddress: cleanFromAddress,
        chain: chainKey,
        token: tokenSymbol,
        txHash: txHash,
        amount: mongoose.Types.Decimal128.fromString(amount),
        txTimestamp: new Date(),
        status: 'DETECTED',
        confirmations: 1,
      }
    },
    { upsert: true }
  );

  logger.info({
    module: 'EvmListener',
    event: 'deposit_detected',
    chain: chainKey,
    token: tokenSymbol,
    amount,
    txHash
  });
}



// Ensure direct execution starts the listener and connects to the database
if (require.main === module) {
  const mongoUri = process.env.MONGO_URI || "mongodb://localhost:27017/boredseagullclub";
  mongoose.connect(mongoUri)
    .then(() => {
      logger.info({ module: 'EvmListener', event: 'db_connected' });
      startEvmListeners();
    })
    .catch(err => {
      logger.error({ module: 'EvmListener', event: 'db_connection_failed', error: err.message });
      process.exit(1);
    });
}

module.exports = startEvmListeners;
