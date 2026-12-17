const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const config = require('../config');
const { Client, Wallet, xrpToDrops } = require('xrpl');
const StellarSdk = require('@stellar/stellar-sdk');
const { ethers } = require('ethers');

const isoSchema = new mongoose.Schema({}, { strict: false });
const IsoMessage = mongoose.models.IsoMessage || mongoose.model('IsoMessage', isoSchema, 'iso_messages');

// 🦅 PRECISE LEDGER IDENTIFIERS FOR BOTH TOKENS
const SEAGULLCOIN_HEX = '53656167756C6C436F696E000000000000000000';
const SEAGULLCASH_HEX  = '53656167756C6C43617368000000000000000000'; // Added SeagullCash hex


// Real on-chain broadcast helper
async function broadcastOnChain(chain, fromToken, amount, recipient) {
    const upperChain = chain.toUpperCase();

    if (upperChain.includes('XRPL')) {
        const client = new Client(process.env.XRPL_RPC_URL || 'wss://s1.ripple.com');
        await client.connect();
        try {
            const wallet = Wallet.fromSeed(process.env.XRPL_HOT_WALLET_SEED);
            const prepared = await client.autofill({
                TransactionType: 'Payment',
                Account: wallet.address,
                Amount: xrpToDrops(amount.toString()),
                Destination: recipient
            });
            const signed = wallet.sign(prepared);
            const result = await client.submitAndWait(signed.tx_blob);
            return result.result.hash;
        } finally {
            await client.disconnect();
        }
    } else if (upperChain === 'STELLAR' || upperChain === 'XLM') {
        const server = new StellarSdk.Horizon.Server(process.env.STELLAR_HORIZON_URL || 'https://horizon.stellar.org');
        const sourceKeys = StellarSdk.Keypair.fromSecret(process.env.STELLAR_HOT_WALLET_SECRET);
        const account = await server.loadAccount(process.env.STELLAR_DEPOSIT_ADDRESS || "GD2VMYH62JD2ZGTMMWFCU5YNMASC5NWZ5FM5WN2GWLYAACYXP6BKG44I");
        const transaction = new StellarSdk.TransactionBuilder(account, { fee: StellarSdk.BASE_FEE })
            .addOperation(StellarSdk.Operation.payment({
                destination: recipient,
                asset: StellarSdk.Asset.native(),
                amount: amount.toString()
            }))
            .setNetworkPassphrase(StellarSdk.Networks.PUBLIC)
            .setTimeout(30)
            .build();
        transaction.sign(sourceKeys);
        const result = await server.submitTransaction(transaction);
        return result.hash;
    } else {
        // EVM chains (XDC, Flare) via provider/signer relay
        const rpcUrl = upperChain === 'XDC' ? process.env.XDC_RPC_URL : process.env.FLARE_RPC_URL;
        const provider = new ethers.JsonRpcProvider(rpcUrl);
        const wallet = new ethers.Wallet(process.env.EVM_HOT_WALLET_PRIVATE_KEY, provider);
        const tx = await wallet.sendTransaction({
            to: recipient,
            value: ethers.parseEther(amount.toString())
        });
        const receipt = await tx.wait();
        return receipt.hash;
    }
}

router.post('/execute', async (req, res) => {
  const { network, action, fromAsset, toAsset, amount, userAddress, slippageTolerance } = req.body;

  if (!network || !action || !amount || !userAddress) {
    return res.status(400).json({ success: false, message: "Missing required asset settlement parameters." });
  }

  try {
    const fromSymbol = String(fromAsset || 'NATIVE').toUpperCase();
    const toSymbol = String(toAsset || 'SEAGULLCOIN').toUpperCase();
    const payVolume = parseFloat(amount);

    const liveMatrix = { SEAGULLCOIN: 1.42, SEAGULLCASH: 1.00, NATIVE: 1.00 };
    const fromRate = liveMatrix[fromSymbol] || 1;
    const toRate = liveMatrix[toSymbol] || 1;
    const calculatedYield = parseFloat(((payVolume * fromRate) / toRate).toFixed(6));

    // 🚀 EXECUTE LIVE ON-CHAIN BROADCAST
    console.log(`[ON-CHAIN DISPATCH] Broadcasting ${payVolume} on ${network} for ${action}...`);
    const realTxHash = await broadcastOnChain(network, fromSymbol, calculatedYield, userAddress);
    console.log(`[ON-CHAIN SUCCESS] Broadcasted hash: ${realTxHash}`);

    let destinationAMMPool = null;
    const upperNetwork = network.toUpperCase();
    if (upperNetwork.includes('XRPL')) {
      destinationAMMPool = (toSymbol === 'SEAGULLCOIN') ? config.AMMS?.XRPL?.SGC_POOL : config.AMMS?.XRPL?.SGH_POOL;
    } else if (upperNetwork === 'XDC') {
      destinationAMMPool = config.AMMS?.XDC?.SGC_POOL;
    } else if (upperNetwork === 'FLARE') {
      destinationAMMPool = config.AMMS?.FLR?.SGC_POOL;
    } else if (upperNetwork === 'STELLAR') {
      destinationAMMPool = config.AMMS?.XLM?.SGH_POOL_ID;
    } else if (upperNetwork === 'HEDERA') {
      destinationAMMPool = config.AMMS?.HBAR?.SGH_NATIVE_POOL;
    }

    let isoCurrencyName = toSymbol.toLowerCase();
    let ledgerAssetId = toSymbol;
    if (toSymbol === 'SEAGULLCOIN') {
      isoCurrencyName = `seagullcoin_${upperNetwork.toLowerCase()}`;
      ledgerAssetId = SEAGULLCOIN_HEX;
    } else if (toSymbol === 'SEAGULLCASH') {
      isoCurrencyName = `seagullcash_${upperNetwork.toLowerCase()}`;
      ledgerAssetId = upperNetwork.includes('XRPL') ? SEAGULLCASH_HEX : toSymbol;
    }

    const uetrUuid = `00000000-0000-4000-b000-${Date.now().toString().slice(-12)}`;
    await IsoMessage.create({
        uetr: uetrUuid,
        amount: String(calculatedYield),
        currency: isoCurrencyName,
        ledgerAssetId: ledgerAssetId,
        sender: upperNetwork,
        receiver: upperNetwork,
        txHash: realTxHash,
        chain: upperNetwork,
        messageType: 'pacs.008',
        targetAMM: destinationAMMPool,
        remittanceInfo: `Live On-Chain ${action}: ${payVolume} ${fromSymbol} -> ${calculatedYield} ${isoCurrencyName}`,
        timestamp: new Date()
    });

    res.json({ success: true, message: "Transaction successfully settled and broadcasted on-chain.", txHash: realTxHash });

  } catch (err) {
    console.error("[SWAP EXECUTION ERROR]:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});


module.exports = router;
