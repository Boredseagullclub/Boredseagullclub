const User = require('../models/User');
const { Client: XrplClient } = require('xrpl');
const StellarSdk = require('@stellar/stellar-sdk');
const { Client: HederaClient, AccountBalanceQuery, HbarUnit, PrivateKey } = require('@hashgraph/sdk');
const { ethers } = require('ethers');
const Decimal = require('decimal.js');
const axios = require('axios');
const logger = require('../logger');
const config = require('../config');
const { updateLastAuditResult } = require('../middleware/solvencyGuard');
const { capturedFeesGauge } = require('../services/metrics');

async function performFullAudit() {
  logger.info({ module: 'Reconciler', event: 'audit_started' });

  const report = {
    timestamp: new Date().toISOString(),
    liabilities: {},
    assets: {},
    errors: [],
    discrepancies: [],
    overallStatus: 'SOLVENT',
    criticalDeficits: [],
  };

  try {
    // 1. DB liabilities - Aggregate balance objects
    const dbAgg = await User.aggregate([
      { $match: { balances: { $exists: true, $ne: {} } } },
      { $project: { balances: { $objectToArray: '$balances' } } },
      { $unwind: '$balances' },
      {
        $group: {
          _id: '$balances.k',
          totalOwed: { $sum: '$balances.v' }
        }
      },
    ]);

    report.liabilities = dbAgg.reduce((acc, { _id, totalOwed }) => {
      acc[_id] = new Decimal(totalOwed ? totalOwed.toString() : 0);
      return acc;
    }, {});

    // 2. Fetch On-chain Assets
    const fetchResult = await getVerifiedOnChainBalances();
    report.assets = fetchResult.balances;
    report.errors = fetchResult.errors;

    // 3. Compare Union of Tokens
    const allTokens = new Set([
      ...Object.keys(report.liabilities),
      ...Object.keys(report.assets),
    ]);

    for (const token of allTokens) {
      const owed = report.liabilities[token] || new Decimal(0);
      const held = report.assets[token] || new Decimal(0);
      const diff = held.minus(owed);

      const surplus = diff.gt(0) ? diff.toNumber() : 0;
      capturedFeesGauge.set({ token: token.toUpperCase() }, surplus);

      const entry = {
        token,
        owed: owed.toString(),
        held: held.toString(),
        difference: diff.toString(),
        status: diff.gte(0) ? 'SOLVENT' : 'DEFICIT',
      };

      report.discrepancies.push(entry);

      if (diff.lt(0)) {
        report.overallStatus = 'DEFICIT';
        const missing = diff.abs();
        report.criticalDeficits.push({ token, missing: missing.toString() });

        logger.error({
          module: 'Reconciler',
          event: 'DEFICIT_DETECTED',
          token,
          owed: owed.toString(),
          held: held.toString(),
          missing: missing.toString(),
        });

        await sendDeficitAlert({
          token,
          missing: missing.toString(),
          owed: owed.toString(),
          held: held.toString(),
        });
      }
    }

    if (report.errors.length > 0) {
      report.overallStatus = report.overallStatus === 'SOLVENT' ? 'PARTIAL' : report.overallStatus;
    }

    updateLastAuditResult(report);
    return report;

  } catch (err) {
    logger.error({
      module: 'Reconciler',
      event: 'audit_critical_failure',
      error: err.message,
      stack: err.stack,
    });
    throw err;
  }
}

async function getVerifiedOnChainBalances() {
  const balances = {};
  const errors = [];

  if (!config?.CHAINS || !config?.TOKENS) {
    throw new Error('Missing config for reconciler');
  }

  // --- XRPL ---
  const xrpl = new XrplClient(process.env.XRPL_WS_URL || 'wss://xrplcluster.com');
  try {
    await xrpl.connect();
    const accountInfo = await xrpl.request({
      command: 'account_info',
      account: process.env.XRPL_DEPOSIT_ADDRESS,
      ledger_index: 'validated'
    });
    balances.XRP = new Decimal(accountInfo.result.account_data.Balance).div(1_000_000);

    const accountLines = await xrpl.request({
      command: 'account_lines',
      account: process.env.XRPL_DEPOSIT_ADDRESS,
      ledger_index: 'validated'
    });

    accountLines.result.lines.forEach(line => {
      const tokenEntry = Object.entries(config.TOKENS).find(([_, spec]) =>
        spec.networks?.XRP?.issuer === line.account
      );
      if (tokenEntry) {
        const [tokenName] = tokenEntry;
        balances[tokenName] = new Decimal(line.balance).abs();
      }
    });
  } catch (err) {
    errors.push({ chain: 'XRPL', error: err.message });
  } finally {
    if (xrpl.isConnected()) await xrpl.disconnect();
  }

  // --- Stellar ---
  try {
    const stellar = new StellarSdk.Horizon.Server(process.env.STELLAR_HORIZON_URL || 'https://horizon.stellar.org');
    const acct = await stellar.loadAccount(process.env.STELLAR_DEPOSIT_ADDRESS);

    for (const bal of acct.balances) {
      if (bal.asset_type === 'native') {
        balances.XLM = new Decimal(bal.balance);
      } else {
        const tokenEntry = Object.entries(config.TOKENS).find(
          ([_, spec]) => spec.networks?.XLM?.issuer === bal.asset_issuer && spec.networks?.XLM?.code === bal.asset_code
        );
        if (tokenEntry) {
          const [token] = tokenEntry;
          balances[token] = new Decimal(bal.balance);
        }
      }
    }
  } catch (err) {
    errors.push({ chain: 'XLM', error: err.message });
  }

  // --- EVM (XDC + FLR) ---
  for (const chain of ['XDC', 'FLR']) {
    try {
      const rpcUrl = process.env[`${chain}_RPC_URL`];
      const rawAddress = process.env[`${chain}_DEPOSIT_ADDRESS`];
      if (!rpcUrl || !rawAddress) throw new Error(`Missing config for ${chain}`);

      let depositAddr = rawAddress.trim().toLowerCase();
      if (chain === 'XDC' && depositAddr.startsWith('xdc')) {
        depositAddr = '0x' + depositAddr.slice(3);
      }

      const chainId = chain === 'XDC' ? 50 : 14;
      const provider = new ethers.JsonRpcProvider(rpcUrl, null, {
        staticNetwork: ethers.Network.from(chainId),
        batchMaxCount: 1
      });

      const nativeBal = await provider.getBalance(depositAddr);
      const nativeSymbol = config.CHAINS?.[chain]?.nativeSymbol || chain;
      const nativeDec = config.CHAINS?.[chain]?.decimals || 18;
      balances[nativeSymbol] = new Decimal(nativeBal.toString()).div(new Decimal(10).pow(nativeDec));

      const tokenEntries = Object.entries(config.TOKENS).filter(([_, spec]) => spec.networks?.[chain]?.contract);
      const abi = ['function balanceOf(address) view returns (uint256)'];

      const tokenBalances = await Promise.all(tokenEntries.map(async ([token, spec]) => {
        try {
          const contractAddress = spec.networks[chain].contract.trim().toLowerCase();
          const contract = new ethers.Contract(contractAddress, abi, provider);
          const bal = await contract.balanceOf(depositAddr);
          return { token, bal, dec: spec.networks[chain].decimals || 18 };
        } catch (e) {
          return { token, bal: 0, dec: 18, failed: true };
        }
      }));

      tokenBalances.forEach(({ token, bal, dec, failed }) => {
        if (failed) return;
        const current = balances[token] || new Decimal(0);
        balances[token] = current.plus(new Decimal(bal.toString()).div(new Decimal(10).pow(dec)));
      });
    } catch (err) {
      errors.push({ chain, error: err.message });
    }
  }

  // --- Hedera ---
  try {
    const rawId = process.env.HEDERA_OPERATOR_ID || process.env.HEDERA_DEPOSIT_ACCOUNT;
    const rawKey = process.env.HEDERA_OPERATOR_KEY || process.env.HBAR_HOT_WALLET_KEY;
    const depositAccount = process.env.HEDERA_DEPOSIT_ACCOUNT;

    if (rawId && rawKey && depositAccount) {
      let privateKeyString = typeof rawKey === 'object' ? (rawKey.key || rawKey.privateKey) : String(rawKey).trim();
      if (privateKeyString.startsWith('0x')) privateKeyString = privateKeyString.slice(2);

      const parsedKey = PrivateKey.fromStringECDSA(privateKeyString);
      const hederaClient = HederaClient.forMainnet().setOperator(String(rawId).trim(), parsedKey);

      const balance = await new AccountBalanceQuery()
        .setAccountId(depositAccount.trim())
        .execute(hederaClient);

      balances.HBAR = new Decimal(balance.hbars.to(HbarUnit.Tinybar).toString()).div(1e8);

      const tokenEntries = Object.entries(config.TOKENS).filter(([_, spec]) => spec.networks?.HBAR?.issuer);
      for (const [token, spec] of tokenEntries) {
        const tokenId = spec.networks.HBAR.issuer;
        const tokenBal = balance.tokens.get(tokenId);
        if (tokenBal) {
          const decimals = spec.networks.HBAR.decimals || 6;
          balances[token] = new Decimal(tokenBal.toString()).div(new Decimal(10).pow(decimals));
        }
      }
    }
  } catch (err) {
    errors.push({ chain: 'HBAR', error: err.message });
  }

  return { balances, errors };
}

async function sendDeficitAlert({ token, missing, owed, held }) {
  const webhook = process.env.SLACK_WEBHOOK_URL;
  if (!webhook) return;

  const text = `🚨 SOLVENCY DEFICIT DETECTED\nToken: ${token}\nMissing: ${missing}\nOwed (User DB): ${owed}\nHeld (On-Chain): ${held}\nTime: ${new Date().toISOString()}`;

  try {
    await axios.post(webhook, { text });
  } catch (err) {
    logger.error({ module: 'Reconciler', event: 'alert_failed', error: err.message });
  }
}

module.exports = { performFullAudit };
