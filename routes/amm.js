const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { ethers } = require('ethers');
const xrpl = require('xrpl');
const StellarSdk = require('@stellar/stellar-sdk');

// 🦅 THE TRUE TOKEN REGISTRY (Using the exact contracts you provided)
const TOKEN_REGISTRY = {
  XDC: '0xd38109f587bd0326cad60a18cf3c1ecd546809a6',
  FLARE: '0x495dafa49ed19f3bfc3ddeb7e048f20ff149778f',
  HEDERA: '0x00000000000000000000000000000000002f8a24'
};

const XRPL_ISSUERS = {
  XRPL_SGC: 'rnqiA8vuNriU9pqD1ZDGFH8ajQBL25Wkno',
  XRPL_SGH: 'rNHeGnj4kqGSVyFzDcoyi3gsp1bdPuGeNK'
};

const ROUTER_REGISTRY = {
  XDC_POOL: '0x1c55eba3bb492d2e3af4eb3a9308b8046d7e4ccb',
  FLR_POOL: '0x42ee196a26ffea3a66d6180fe84bbc43cfa63bb8',
  HBAR_POOL: '0.0.3116733'
};

const STELLAR_ISSUER = 'GABC123YOURISSUERACCOUNT'; // Replace with actual

const RPC_POOL = {
  XDC: 'https://rpc.xdc.org',
  FLARE: 'https://flare-api.flare.network/ext/C/rpc',
  HEDERA: 'https://mainnet.hashio.io/api'
};

function hederaIdToHex(idString) {
  const parts = idString.split('.');
  if (parts.length !== 3) return idString;
  const num = parseInt(parts[2], 10);
  const hex = num.toString(16).padStart(40, '0');
  return `0x${hex}`;
}

// 🔥 Resolves EVM address to correct native address via MongoDB
async function resolveNativeAddress(address, network) {
  try {
    const User = mongoose.models.User || mongoose.model('User');
    const user = await User.findOne({
      $or: [
        { publicAddress: address },
        { walletAddress: address },
        { 'wallets.evm': address },
        { 'wallets.xrpl': address },
        { 'wallets.stellar': address }
      ]
    });

    if (!user) return address;

    if (network.startsWith('XRPL') && user.wallets?.xrpl) return user.wallets.xrpl;
    if (network === 'STELLAR' && user.wallets?.stellar) return user.wallets.stellar;
    if (network === 'HEDERA' && user.wallets?.hedera) return user.wallets.hedera;
    if ((network === 'XDC' || network === 'FLARE') && user.wallets?.evm) return user.wallets.evm;

    return address;
  } catch (err) {
    return address;
  }
}

router.get('/balance', async (req, res) => {
  const { address, network } = req.query;

  if (!address) return res.status(400).json({ success: false, error: 'No address provided' });

  try {
    const targetAddress = await resolveNativeAddress(address, network);
    let balanceA = '0.0000';
    let balanceB = '0.0000';

    if (network && network.startsWith('XRPL')) {
      if (!targetAddress.startsWith('r')) throw new Error(`Resolved address ${targetAddress} is not valid for XRPL`);
      
      const client = new xrpl.Client('wss://xrplcluster.com');
      await client.connect();
      try {
        const accountInfo = await client.request({ command: 'account_info', account: targetAddress, ledger_index: 'validated' });
        balanceA = (parseInt(accountInfo.result.account_data.Balance, 10) / 1000000).toFixed(4);

        const linesResponse = await client.request({ command: 'account_lines', account: targetAddress });
        
        // 🦅 Check against actual Issuer, not the AMM Pool
        const targetIssuer = XRPL_ISSUERS[network];
        
        const targetLine = linesResponse.result.lines.find(l => l.account === targetIssuer);
        balanceB = targetLine ? parseFloat(targetLine.balance).toFixed(4) : '0.0000';
      } finally {
        await client.disconnect();
      }
    } 
    else if (network === 'STELLAR') {
      if (!targetAddress.startsWith('G')) throw new Error(`Resolved address ${targetAddress} is not valid for Stellar`);
      
      const server = new StellarSdk.Horizon.Server("https://horizon.stellar.org");
      const account = await server.loadAccount(targetAddress);
      
      const nativeBalance = account.balances.find(b => b.asset_type === 'native');
      balanceA = nativeBalance ? parseFloat(nativeBalance.balance).toFixed(4) : '0.0000';

      const customBalance = account.balances.find(b => b.asset_code === 'SGH' || b.asset_code === 'SGC');
      balanceB = customBalance ? parseFloat(customBalance.balance).toFixed(4) : '0.0000';
    }
    else {
      let rpcUrl = RPC_POOL.XDC;
      if (network === 'FLARE') rpcUrl = RPC_POOL.FLARE;
      if (network === 'HEDERA') rpcUrl = RPC_POOL.HEDERA;

      const provider = new ethers.JsonRpcProvider(rpcUrl);
      const rawBalance = await provider.getBalance(targetAddress);
      balanceA = ethers.formatEther(rawBalance);

      // 🦅 Check against actual Token Contracts, not the AMM Router
      const targetTokenAddress = TOKEN_REGISTRY[network];
      if (targetTokenAddress) {
        const ERC20_ABI = ["function balanceOf(address account) view returns (uint256)"];
        const tokenContract = new ethers.Contract(targetTokenAddress, ERC20_ABI, provider);
        try {
          const tokenBal = await tokenContract.balanceOf(targetAddress);
          balanceB = ethers.formatEther(tokenBal);
        } catch (tokErr) {
          balanceB = '0.0000';
        }
      }
    }

    return res.json({
      success: true,
      balanceA: parseFloat(balanceA).toFixed(4),
      balanceB: parseFloat(balanceB).toFixed(4)
    });

  } catch (err) {
    console.error(`[BALANCE FETCH FAULT] ${network}:`, err.message);
    return res.json({ success: true, balanceA: '0.0000', balanceB: '0.0000', error: err.message });
  }
});

router.post('/execute', async (req, res) => {
  const { network, action, fromAsset, toAsset, amount, userAddress } = req.body;

  if (!network || !action || !amount || !userAddress) {
    return res.status(400).json({ success: false, error: 'Missing required payload parameters' });
  }

  try {
    const targetAddress = await resolveNativeAddress(userAddress, network);
    console.log(`[AMM ACTION REQUEST] Chain: ${network} | Action: ${action} | Resolved User: ${targetAddress} | Amount: ${amount}`);

    // ==========================================
    // 1. XRPL TRUE AMM IMPLEMENTATION
    // ==========================================
    if (network.startsWith('XRPL')) {
      const issuer = XRPL_ISSUERS[network];
      const currencyHex = '53656167756C6C436F696E000000000000000000';

      const client = new xrpl.Client('wss://xrplcluster.com');
      await client.connect();
      
      let ammAccount = null;
      let lpCurrencyHex = null;
      
      try {
        const ammInfo = await client.request({
          command: 'amm_info',
          asset: { currency: "XRP" },
          asset2: { currency: currencyHex, issuer: issuer }
        });
        ammAccount = ammInfo.result.amm.account;
        lpCurrencyHex = ammInfo.result.amm.lp_token.currency;
      } catch (poolErr) {
        console.warn("[XRPL AMM INFO WARNING]:", poolErr.message);
      } finally {
        await client.disconnect();
      }

      let txType = 'Payment';
      let extraFields = {};

      if (action === 'DEPOSIT') {
        txType = 'AMMDeposit';
        extraFields = {
          Asset: { currency: "XRP" },
          Asset2: { currency: currencyHex, issuer: issuer },
          Amount: xrpl.xrpToDrops(amount),
          Flags: 0x00080000 
        };
      } else if (action === 'WITHDRAW') {
        if (!ammAccount) throw new Error("AMM Pool data not found.");
        txType = 'AMMWithdraw';
        extraFields = {
          Asset: { currency: "XRP" },
          Asset2: { currency: currencyHex, issuer: issuer },
          LPTokenIn: { currency: lpCurrencyHex, issuer: ammAccount, value: amount },
          Flags: 0x00010000 
        };
      } else { 
        txType = 'Payment';
        extraFields = {
          Destination: targetAddress, 
          Amount: { currency: currencyHex, issuer: issuer, value: amount },
          SendMax: xrpl.xrpToDrops(amount)
        };
      }

      return res.json({
        success: true,
        network: 'XRPL',
        payload: { TransactionType: txType, Account: targetAddress, ...extraFields }
      });
    }

    // ==========================================
    // 2. STELLAR TRUE AMM IMPLEMENTATION
    // ==========================================
    if (network === 'STELLAR') {
      const asset_xlm = StellarSdk.Asset.native();
      const asset_custom = new StellarSdk.Asset("SGH", STELLAR_ISSUER);
      
      const pool_id = StellarSdk.LiquidityPoolId.fromAssets(asset_xlm, asset_custom).toString();
      let opType = action === 'DEPOSIT' ? 'LiquidityPoolDeposit' : action === 'WITHDRAW' ? 'LiquidityPoolWithdraw' : 'PathPaymentStrictSend';

      return res.json({
        success: true,
        network: 'STELLAR',
        poolId: pool_id,
        operationType: opType,
        sourceAccount: targetAddress
      });
    }

    // ==========================================
    // 3. EVM ROUTER IMPLEMENTATION 
    // ==========================================
    let targetPool = ROUTER_REGISTRY.XDC_POOL;
    if (network === 'FLARE') targetPool = ROUTER_REGISTRY.FLR_POOL;
    if (network === 'HEDERA') targetPool = hederaIdToHex(ROUTER_REGISTRY.HBAR_POOL);

    return res.json({
      success: true,
      network: network,
      targetContract: targetPool,
      action: action,
      resolvedAccount: targetAddress
    });

  } catch (err) {
    console.error('[AMM EXECUTION FAULT]:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
