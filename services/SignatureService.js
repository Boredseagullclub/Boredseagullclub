// services/SignatureService.js
const { ethers } = require('ethers');
let rippleKeypairs;
try {
  rippleKeypairs = require('ripple-keypairs');
} catch (e) {
  rippleKeypairs = null;
}
const StellarSdk = require('@stellar/stellar-sdk');
const { PublicKey } = require('@hashgraph/sdk');
const logger = require('../logger');

/**
 * Build a deterministic message for swap signing
 */
function buildSwapMessage({ walletAddress, fromToken, toToken, amount, chain, nonce, timestamp }) {
  return `SEAGULL_SWAP:
wallet:${walletAddress}
from:${fromToken}
to:${toToken}
amount:${amount}
chain:${chain}
nonce:${nonce}
timestamp:${timestamp}`;
}

/**
 * Verify a swap signature across multiple chains
 */
async function verifySwapSignature({
  walletAddress,
  publicKey,
  signature,
  fromToken,
  toToken,
  amount,
  nonce,
  timestamp,
  chain
}) {
  if (!signature || !chain) {
    return false;
  }
  const message = buildSwapMessage({ walletAddress, fromToken, toToken, amount, chain, nonce, timestamp });

  const upperChain = chain.toUpperCase();

  switch (upperChain) {
    case 'FLR':
    case 'XDC': {
      try {
        const recovered = ethers.verifyMessage(message, signature);
        return recovered.toLowerCase() === walletAddress.toLowerCase();
      } catch {
        return false;
      }
    }

    case 'XRPL': {
      if (!rippleKeypairs || !publicKey) {
        logger.warn({ event: 'xrpl_sig_verify_unavailable_or_missing_pubkey', walletAddress });
        return false;
      }
      try {
        const messageHex = Buffer.from(message).toString('hex');
        const isValid = rippleKeypairs.verify(messageHex, signature, publicKey);
        if (!isValid) return false;

        const derivedAddress = rippleKeypairs.deriveAddress(publicKey);
        if (derivedAddress !== walletAddress) {
          logger.warn({
            event: 'xrpl_pubkey_address_mismatch',
            claimed: walletAddress,
            derived: derivedAddress
          });
          return false;
        }
        return true;
      } catch (err) {
        logger.debug({
          event: 'xrpl_sig_verify_error',
          error: err.message,
          walletAddress
        });
        return false;
      }
    }

    case 'XLM': {
      try {
        const keypair = StellarSdk.Keypair.fromPublicKey(walletAddress);
        return keypair.verify(Buffer.from(message), Buffer.from(signature, 'hex'));
      } catch {
        return false;
      }
    }

    case 'HBAR': {
      try {
        const pubKey = PublicKey.fromString(walletAddress);
        return pubKey.verify(Buffer.from(message), Buffer.from(signature, 'hex'));
      } catch {
        return false;
      }
    }

    default:
      logger.warn({ event: 'unsupported_chain_for_sig_verify', chain: upperChain });
      return false;
  }
}

module.exports = { verifySwapSignature, buildSwapMessage };
