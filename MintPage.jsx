import React, { useState } from 'react';
import * as xrpl from 'xrpl';
import CryptoJS from 'crypto-js';

const TREASURY_ADDRESS = 'rL9qvc9KhW7fX6eYtiw8a5HUEtYzGTYZcf';
const TOKEN_ISSUER = 'rKjevbXgCs6sP8XTLz6SgcE5RKCLuiS1r3';
const XRPL_NODES = ['wss://xrplcluster.com', 'wss://s1.ripple.com', 'wss://s2.ripple.com'];

async function connectWithNodeFallback() {
  for (const nodeUrl of XRPL_NODES) {
    try {
      const client = new xrpl.Client(nodeUrl);
      await client.connect();
      return client;
    } catch (e) {}
  }
  throw new Error("XRPL connection failed.");
}

export default function MintPage({ userAddress, showNotification }) {
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');

  const handleSendTokenAndMint = async () => {
    if (!userAddress || userAddress === 'GUEST_MODE') {
      showNotification('WARNING', 'Please unlock or log into your sovereign wallet first.');
      return;
    }

    const manualPwd = prompt("🔒 Vault Locked. Enter your Vault Password to authorize sending 1 SeagullApartment token:");
    if (!manualPwd) return;

    try {
      setLoading(true);
      setStatus('CONNECTING TO LEDGER...');
      const client = await connectWithNodeFallback();

      const rawSecret = sessionStorage.getItem('encrypted_secret') || localStorage.getItem('encrypted_secret_pwd');
      const bytes = CryptoJS.AES.decrypt(rawSecret, manualPwd);
      const seed = bytes.toString(CryptoJS.enc.Utf8);
      if (!seed || seed.split(/\s+/).length < 12) {
        throw new Error("Invalid Vault Password.");
      }

      const wallet = xrpl.Wallet.fromMnemonic(seed);

      setStatus('SENDING 1 SEAGULLAPARTMENT TOKEN...');
      const tx = {
        TransactionType: "Payment",
        Account: wallet.address,
        Destination: TREASURY_ADDRESS,
        Amount: {
          currency: "SeagullApartment",
          issuer: TOKEN_ISSUER,
          value: "1"
        }
      };

      const prepared = await client.autofill(tx);
      const signed = wallet.sign(prepared);
      setStatus('SUBMITTING TRANSACTION...');
      const result = await client.submitAndWait(signed.tx_blob);

      if (result.result.meta.TransactionResult !== 'tesSUCCESS') {
        throw new Error(`Ledger error: ${result.result.meta.TransactionResult}`);
      }

      showNotification('SUCCESS', 'Token sent successfully! Your un-staked Apartment NFT is being dispatched to your wallet.');
      await client.disconnect();
    } catch (err) {
      showNotification('ERROR', `Transaction failed: ${err.message}`);
    } finally {
      setLoading(false);
      setStatus('');
    }
  };

  return (
    <div style={{ width: '100%', maxWidth: '600px', margin: '40px auto', background: '#0a0a0a', border: '1px solid #1a1a1a', borderRadius: '24px', padding: '30px', color: '#fff', fontFamily: 'monospace', boxSizing: 'border-box' }}>
      <h2 style={{ color: '#00d4ff', fontSize: '20px', fontWeight: '900', fontStyle: 'italic', marginBottom: '10px' }}>APARTMENT TOKEN MINT</h2>
      <p style={{ color: '#888', fontSize: '11px', marginBottom: '25px', lineHeight: '1.5' }}>
        Send <span style={{ color: '#00ffcc' }}>1 SeagullApartment token</span> to the treasury vault (<span style={{ color: '#00ffcc', wordBreak: 'break-all' }}>{TREASURY_ADDRESS}</span>) to automatically receive an un-staked SeagullApartment NFT.
      </p>

      <button
        onClick={handleSendTokenAndMint}
        disabled={loading}
        style={{ width: '100%', padding: '16px', background: 'linear-gradient(45deg, #00d4ff, #00ffcc)', color: '#000', border: 'none', borderRadius: '14px', fontWeight: '900', fontSize: '12px', cursor: loading ? 'wait' : 'pointer', letterSpacing: '1px' }}
      >
        {loading ? (status || 'PROCESSING...') : 'SEND TOKEN & MINT APARTMENT NFT'}
      </button>
    </div>
  );
}
