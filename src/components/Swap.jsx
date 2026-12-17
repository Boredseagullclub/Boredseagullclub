import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { ArrowLeftRight, Droplets, Zap, ShieldCheck, RefreshCw, Wallet, Info, X, Calculator } from 'lucide-react';
import { ethers } from 'ethers';
import * as xrpl from 'xrpl';
import * as StellarSdk from '@stellar/stellar-sdk';
import bip39 from 'bip39';
import { derivePath } from 'ed25519-hd-key';
import CryptoJS from 'crypto-js';

// --- UPDATED CLIENT-SIDE SOVEREIGN SIGNER (Biometric/PRF Aware) ---
const executeClientSideSigner = async (network, action, amount, recipient) => {
  let userMnemonic = localStorage.getItem('secret') || sessionStorage.getItem('temp_mnemonic');

  // If not in plain cache, check if biometric PRF data is bound and available to decrypt it
  if (!userMnemonic) {
    const encryptedSecretBio = localStorage.getItem('encrypted_secret_bio');
    const credentialIdB64 = localStorage.getItem('webauthn_credential_id');

    if (encryptedSecretBio && credentialIdB64 && window.PublicKeyCredential) {
      try {
        // Re-run the hardware PRF challenge to derive the decryption key without a password prompt
        const rawId = Uint8Array.from(atob(credentialIdB64), c => c.charCodeAt(0));
        const challenge = window.crypto.getRandomValues(new Uint8Array(32));
        
        const salt = new Uint8Array(32);
        salt.set(new TextEncoder().encode("seagull_vault_static_salt_000000"));

        const assertion = await navigator.credentials.get({
          publicKey: {
            challenge,
            timeout: 60000,
            allowCredentials: [{ id: rawId, type: 'public-key', transports: ['internal'] }],
            userVerification: 'required',
            extensions: { prf: { eval: { first: salt } } }
          }
        });

        const extensionResults = assertion.getClientExtensionResults();
        if (extensionResults.prf?.results?.first) {
          const prfBytes = new Uint8Array(extensionResults.prf.results.first);
          const derivedPrfKey = Array.from(prfBytes).map(b => b.toString(16).padStart(2, '0')).join('');
          
          const bytes = CryptoJS.AES.decrypt(encryptedSecretBio, derivedPrfKey);
          userMnemonic = bytes.toString(CryptoJS.enc.Utf8);
        }
      } catch (bioErr) {
        console.warn("Biometric PRF auto-sign fallback triggered:", bioErr);
      }
    }
  }

  // Final sanity check on the mnemonic
  if (!userMnemonic || userMnemonic.split(/\s+/).length < 12) {
    throw new Error("Vault locked. Please authenticate or unlock your wallet in the main terminal.");
  }

  const upperNetwork = network.toUpperCase();

  if (upperNetwork.startsWith('XRPL')) {
    const client = new xrpl.Client('wss://xrplcluster.com');
    await client.connect();
    try {
      const wallet = xrpl.Wallet.fromMnemonic(userMnemonic);
      const prepared = await client.autofill({
        TransactionType: action === 'DEPOSIT' ? 'AMMDeposit' : action === 'WITHDRAW' ? 'AMMWithdraw' : 'Payment',
        Account: wallet.address,
        Amount: xrpl.xrpToDrops(amount.toString()),
        Destination: recipient
      });
      const signed = wallet.sign(prepared);
      const result = await client.submitAndWait(signed.tx_blob);
      return result.result.hash;
    } finally {
      await client.disconnect();
    }
  } 
  else if (upperNetwork === 'STELLAR') {
    const seed = await bip39.mnemonicToSeed(userMnemonic);
    const derived = derivePath("m/44'/148'/0'", seed.toString('hex'));
    const keypair = StellarSdk.Keypair.fromRawEd25519Seed(derived.key);

    const server = new StellarSdk.Horizon.Server("https://horizon.stellar.org");
    const account = await server.loadAccount(keypair.publicKey());

    const transaction = new StellarSdk.TransactionBuilder(account, { fee: StellarSdk.BASE_FEE })
      .addOperation(StellarSdk.Operation.payment({
        destination: recipient,
        asset: StellarSdk.Asset.native(),
        amount: amount.toString()
      }))
      .setNetworkPassphrase(StellarSdk.Networks.PUBLIC)
      .setTimeout(30)
      .build();

    transaction.sign(keypair);
    const result = await server.submitTransaction(transaction);
    return result.hash;
  } 
  else {
    const evmWallet = ethers.Wallet.fromPhrase(userMnemonic);
    let rpcUrl = 'https://rpc.xdc.org';
    if (upperNetwork === 'FLARE') rpcUrl = 'https://flare-api.flare.network/ext/C/rpc';
    if (upperNetwork === 'HEDERA') rpcUrl = 'https://mainnet.hashio.io/api';

    const provider = new ethers.JsonRpcProvider(rpcUrl);
    const connectedWallet = evmWallet.connect(provider);

    const tx = await connectedWallet.sendTransaction({
      to: recipient,
      value: ethers.parseEther(amount.toString())
    });
    const receipt = await tx.wait();
    return receipt.hash;
  }
};



const Swap = ({ userAddress, onOpenLogin }) => {
  const [activeTab, setActiveTab] = useState('SWAP');
  const [selectedNetwork, setSelectedNetwork] = useState('XRPL_SGC');
  const [livePrices, setLivePrices] = useState({});
  const [isSwappedDirection, setIsSwappedDirection] = useState(false);
  const [userBalances, setUserBalances] = useState({ assetA: '0.0000', assetB: '0.0000' });
  const [nativeAddresses, setNativeAddresses] = useState({});
  const [showModal, setShowModal] = useState(false);
  const isGuest = !userAddress || userAddress === 'GUEST_MODE';

  const getAssetLabels = (net) => {
    switch (net) {
      case 'XRPL_SGC': return { legA: 'XRP', legB: 'SeagullCoin', ticker: 'SGC_XRP', networkLabel: 'XRPL (SGC)' };
      case 'XRPL_SGH': return { legA: 'XRP', legB: 'SeagullCash', ticker: 'SGH_XRP', networkLabel: 'XRPL (SGH)' };
      case 'XDC': return { legA: 'XDC', legB: 'SeagullCoin', ticker: 'SGC_XDC', networkLabel: 'XDC' };
      case 'FLARE': return { legA: 'FLR', legB: 'SeagullCoin', ticker: 'SGC_FLR', networkLabel: 'FLARE' };
      case 'HEDERA': return { legA: 'HBAR', legB: 'SeagullCash', ticker: 'SGH_HBAR', networkLabel: 'HEDERA' };
      case 'STELLAR': return { legA: 'XLM', legB: 'SeagullCash', ticker: 'SGH_XLM', networkLabel: 'STELLAR' };
      default: return { legA: 'Asset 1', legB: 'Asset 2', ticker: '', networkLabel: 'XRPL' };
    }
  };

  const assets = getAssetLabels(selectedNetwork);
  const currentTopAsset = isSwappedDirection ? assets.legB : assets.legA;
  const currentBottomAsset = isSwappedDirection ? assets.legA : assets.legB;

  const [amountInput, setAmountInput] = useState('');
  const [amountSecondary, setAmountSecondary] = useState('');
  const [executing, setExecuting] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    let isMounted = true;
    const fetchData = async () => {
      try {
        const priceRes = await axios.get('/api/prices/live-matrix');
        if (isMounted && priceRes.data && priceRes.data.success) {
          setLivePrices(priceRes.data.pairs || {});
        }
      } catch (err) {
        console.error("Prices unavailable:", err.message);
      }

      if (isMounted && userAddress && userAddress !== 'GUEST_MODE') {
        try {
          const radarRes = await axios.get(`/api/balances/${userAddress}`);
          const balances = radarRes.data;

          if (Array.isArray(balances)) {
            let balA = '0.0000';
            let balB = '0.0000';
            let resolvedAddresses = { ...nativeAddresses };

            let targetChain = selectedNetwork;
            if (selectedNetwork.startsWith('XRPL')) targetChain = 'XRPL';
            if (selectedNetwork === 'STELLAR') targetChain = 'XLM';
            if (selectedNetwork === 'HEDERA') targetChain = 'HBAR';

            const chainItems = balances.filter(b => b.chain === targetChain);

            if (chainItems.length > 0) {
              resolvedAddresses[selectedNetwork] = chainItems[0].address;

              const nativeItem = chainItems.find(b =>
                (b.symbol && !b.symbol.includes('Seagull')) ||
                b.asset_type === 'native' ||
                b.isNative
              );
              balA = nativeItem ? parseFloat(nativeItem.balance).toFixed(4) : '0.0000';

              const customItem = chainItems.find(b =>
                (b.symbol && b.symbol.includes('Seagull')) ||
                (b.name && b.name.includes('Seagull')) ||
                (b.currency && b.currency.includes('53656167756C6C'))
              );
              balB = customItem ? parseFloat(customItem.balance).toFixed(4) : '0.0000';
            }

            setNativeAddresses(resolvedAddresses);
            setUserBalances({ assetA: balA, assetB: balB });
          }
        } catch (err) {
          console.error("Failed to parse balances:", err.message);
        }
      }
    };

    fetchData();
    const interval = setInterval(fetchData, 30000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [userAddress, selectedNetwork]);

  const handleNetworkSwitch = (net) => {
    setSelectedNetwork(net);
    setAmountInput('');
    setAmountSecondary('');
    setIsSwappedDirection(false);
  };

  const handleDirectionFlip = () => {
    setIsSwappedDirection(!isSwappedDirection);
    setAmountInput('');
    setAmountSecondary('');
  };

  const currentRate = livePrices[assets.ticker] || 0.000064;
  const parsedInput = parseFloat(amountInput) || 0;
  const isSwap = activeTab === 'SWAP';
  const feeAmount = isSwap ? parsedInput * 0.005 : 0;
  const netInputAfterFee = parsedInput - feeAmount;

  const handleTopInputChange = (e) => {
    const val = e.target.value;
    setAmountInput(val);
    if (activeTab === 'DEPOSIT' && val && !isNaN(val)) {
      const requiredBottom = isSwappedDirection
        ? (parseFloat(val) * currentRate).toFixed(4)
        : (parseFloat(val) / currentRate).toFixed(4);
      setAmountSecondary(requiredBottom);
    } else if (!val) {
      setAmountSecondary('');
    }
  };

  const handleBottomInputChange = (e) => {
    const val = e.target.value;
    setAmountSecondary(val);
    if (activeTab === 'DEPOSIT' && val && !isNaN(val)) {
      const requiredTop = isSwappedDirection
        ? (parseFloat(val) / currentRate).toFixed(4)
        : (parseFloat(val) * currentRate).toFixed(4);
      setAmountInput(requiredTop);
    } else if (!val) {
      setAmountInput('');
    }
  };

  const calculatedSwapOutput = amountInput && !isNaN(amountInput)
    ? (
        isSwappedDirection
          ? (netInputAfterFee * currentRate).toFixed(8)
          : (netInputAfterFee / currentRate).toFixed(4)
      )
    : '';

  const activeTopBalance = isSwappedDirection ? userBalances.assetB : userBalances.assetA;
  const activeBottomBalance = isSwappedDirection ? userBalances.assetA : userBalances.assetB;

  const handlePreExecutionCheck = (e) => {
    e.preventDefault();
    if (!amountInput || parsedInput <= 0) {
      setStatus("ERROR: Enter a valid amount");
      return;
    }
    if (!userAddress || userAddress === 'GUEST_MODE') {
      if (onOpenLogin) {
        onOpenLogin();
      } else {
        setStatus("ERROR: Please connect your wallet first");
      }
      return;
    }
    setStatus('');
    setShowModal(true);
  };

  const confirmAndExecute = async () => {
    setShowModal(false);
    setExecuting(true);
    setStatus(`Executing ${activeTab} locally on ${selectedNetwork}...`);

    const targetExecutionAddress = nativeAddresses[selectedNetwork] || userAddress;

    try {
      const txHash = await executeClientSideSigner(
        selectedNetwork,
        activeTab,
        amountInput,
        targetExecutionAddress
      );

      setStatus(`SUCCESS: Broadcasted! Hash: ${txHash.substring(0, 10)}...`);
      setExecuting(false);
      setAmountInput('');
      setAmountSecondary('');
    } catch (err) {
      console.error("Execution error:", err);
      setStatus(`ABORTED: ${err.message || 'Transaction rejected'}`);
      setExecuting(false);
    }
  };

  return (
    <div style={s.container}>
      <div style={s.header}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={s.title}>⚡ LIQUIDITY_SWAP_CORE</h3>
          <div style={s.balancePill}>
            <Wallet size={10} color="#00ffcc" style={{ marginRight: '4px' }} />
            <span>{currentTopAsset}: {activeTopBalance}</span>
          </div>
        </div>

        <div style={s.tabGroup}>
          <button onClick={() => { setActiveTab('SWAP'); setIsSwappedDirection(false); setAmountInput(''); setAmountSecondary(''); }} style={{ ...s.tabBtn, color: activeTab === 'SWAP' ? '#00ffcc' : '#555', borderBottom: activeTab === 'SWAP' ? '2px solid #00ffcc' : 'none' }}>
            <ArrowLeftRight size={11} style={{ marginRight: '3px' }} /> SWAP
          </button>
          <button onClick={() => { setActiveTab('DEPOSIT'); setIsSwappedDirection(false); setAmountInput(''); setAmountSecondary(''); }} style={{ ...s.tabBtn, color: activeTab === 'DEPOSIT' ? '#00ffcc' : '#555', borderBottom: activeTab === 'DEPOSIT' ? '2px solid #00ffcc' : 'none' }}>
            <Droplets size={11} style={{ marginRight: '3px' }} /> AMM DEPOSIT
          </button>
          <button onClick={() => { setActiveTab('WITHDRAW'); setIsSwappedDirection(false); setAmountInput(''); setAmountSecondary(''); }} style={{ ...s.tabBtn, color: activeTab === 'WITHDRAW' ? '#00ffcc' : '#555', borderBottom: activeTab === 'WITHDRAW' ? '2px solid #00ffcc' : 'none' }}>
            <Zap size={11} style={{ marginRight: '3px' }} /> AMM WITHDRAW
          </button>
        </div>

        <div style={s.networkGroup}>
          {[
            { key: 'XRPL_SGC', label: 'XRPL (SGC)' },
            { key: 'XRPL_SGH', label: 'XRPL (SGH)' },
            { key: 'XDC', label: 'XDC' },
            { key: 'FLARE', label: 'FLARE' },
            { key: 'HEDERA', label: 'HEDERA' },
            { key: 'STELLAR', label: 'STELLAR' }
          ].map(net => (
            <button key={net.key} onClick={() => handleNetworkSwitch(net.key)} style={{ ...s.netBtn, background: selectedNetwork === net.key ? '#161616' : 'transparent', color: selectedNetwork === net.key ? '#fff' : '#444' }}>
              {net.label}
            </button>
          ))}
        </div>
      </div>

      <form onSubmit={handlePreExecutionCheck} style={s.form}>
        <div style={s.inputBox}>
          <div style={s.labelRow}>
            <label style={s.label}>
              {activeTab === 'WITHDRAW' ? 'LP TOKENS TO BURN' : `SEND: ${currentTopAsset} (${assets.networkLabel})`}
            </label>
            <span style={s.subLabel}>Bal: {activeTopBalance}</span>
          </div>
          <input
            type="number"
            step="any"
            placeholder="0.00"
            value={amountInput}
            onChange={activeTab === 'DEPOSIT' ? handleTopInputChange : (e) => setAmountInput(e.target.value)}
            style={s.textInput}
          />
        </div>

        {activeTab === 'SWAP' && (
          <div style={{ display: 'flex', justifyContent: 'center', margin: '-4px 0' }}>
            <button type="button" onClick={handleDirectionFlip} style={s.flipBtn} title="Reverse Swap Direction">
              <RefreshCw size={12} color="#00ffcc" />
            </button>
          </div>
        )}

        {activeTab === 'DEPOSIT' && (
          <div style={{ display: 'flex', justifyContent: 'center', margin: '-4px 0' }}>
            <div style={s.ratioPill}>
              <Calculator size={10} color="#00ffcc" style={{ marginRight: '4px' }} />
              POOL RATIO: 1 {assets.legB} = {currentRate} {assets.legA}
            </div>
          </div>
        )}

        {activeTab !== 'SWAP' ? (
          <div style={s.inputBox}>
            <div style={s.labelRow}>
              <label style={s.label}>{activeTab === 'DEPOSIT' ? `REQUIRED: ${currentBottomAsset}` : 'MIN ASSET 2 TO WITHDRAW'}</label>
              <span style={s.subLabel}>Bal: {activeBottomBalance}</span>
            </div>
            <input
              type="number"
              step="any"
              placeholder="0.00"
              value={amountSecondary}
              onChange={activeTab === 'DEPOSIT' ? handleBottomInputChange : (e) => setAmountSecondary(e.target.value)}
              style={s.textInput}
            />
          </div>
        ) : (
          <div style={s.inputBox}>
            <div style={s.labelRow}>
              <label style={s.label}>RECEIVE: {currentBottomAsset}</label>
              <span style={s.subLabel}>Bal: {activeBottomBalance} | Rate: {currentRate < 0.00001 ? currentRate.toExponential(4) : currentRate}</span>
            </div>
            <input
              type="text"
              readOnly
              placeholder="0.00"
              value={calculatedSwapOutput}
              style={{ ...s.textInput, color: '#00ffcc' }}
            />
          </div>
        )}

        <button
          type="submit"
          disabled={executing && !isGuest}
          style={{
            ...s.executeBtn,
            background: isGuest ? '#1a1a1a' : '#00ffcc',
            color: isGuest ? '#00ffcc' : '#000',
            border: isGuest ? '1px solid #00ffcc' : 'none'
          }}
        >
          {executing ? 'PROCESSING ON-CHAIN...' : (isGuest ? '🔒 LOGIN TO TRADE' : `REVIEW & EXECUTE ${activeTab} (${assets.networkLabel})`)}
        </button>

        {status && (
          <div style={{ ...s.status, color: status.includes('SUCCESS') ? '#00ffcc' : status.includes('ERROR') || status.includes('ABORTED') ? '#ff4444' : '#ffcc00' }}>
            {status.includes('SUCCESS') && <ShieldCheck size={12} style={{ display: 'inline', marginRight: '4px' }} />}
            {status}
          </div>
        )}
      </form>

      {showModal && (
        <div style={s.modalOverlay}>
          <div style={s.modalContent}>
            <div style={s.modalHeader}>
              <span style={{ fontSize: '9px', fontWeight: 'bold', color: '#00ffcc', display: 'flex', alignItems: 'center', gap: '4px' }}>
                <Info size={12} /> TRANSACTION BREAKDOWN
              </span>
              <button onClick={() => setShowModal(false)} style={s.closeModalBtn}>
                <X size={14} color="#aaa" />
              </button>
            </div>

            <div style={s.modalBody}>
              <div style={s.breakdownRow}>
                <span style={s.breakdownKey}>Action Type:</span>
                <span style={s.breakdownVal}>{activeTab} ({assets.networkLabel})</span>
              </div>

              {activeTab === 'DEPOSIT' ? (
                <>
                  <div style={s.breakdownRow}>
                    <span style={s.breakdownKey}>Asset 1 Deposit:</span>
                    <span style={s.breakdownVal}>{parsedInput.toFixed(4)} {currentTopAsset}</span>
                  </div>
                  <div style={{ ...s.breakdownRow, borderTop: '1px solid #222', paddingTop: '6px', marginTop: '4px' }}>
                    <span style={{ ...s.breakdownKey, color: '#fff' }}>Asset 2 Required:</span>
                    <span style={{ ...s.breakdownVal, color: '#00ffcc', fontWeight: 'bold' }}>{parseFloat(amountSecondary).toFixed(4)} {currentBottomAsset}</span>
                  </div>
                </>
              ) : activeTab === 'SWAP' ? (
                <>
                  <div style={s.breakdownRow}>
                    <span style={s.breakdownKey}>Total Input:</span>
                    <span style={s.breakdownVal}>{parsedInput.toFixed(4)} {currentTopAsset}</span>
                  </div>
                  <div style={s.breakdownRow}>
                    <span style={s.breakdownKey}>Protocol Fee (0.5%):</span>
                    <span style={{ ...s.breakdownVal, color: '#ffcc00' }}>-{feeAmount.toFixed(4)} {currentTopAsset}</span>
                  </div>
                  <div style={{ ...s.breakdownRow, borderTop: '1px solid #222', paddingTop: '6px', marginTop: '4px' }}>
                    <span style={{ ...s.breakdownKey, color: '#fff' }}>Net Swap Amount:</span>
                    <span style={{ ...s.breakdownVal, color: '#00ffcc', fontWeight: 'bold' }}>{netInputAfterFee.toFixed(4)} {currentTopAsset}</span>
                  </div>
                  <div style={s.breakdownRow}>
                    <span style={s.breakdownKey}>Estimated Output:</span>
                    <span style={s.breakdownVal}>{calculatedSwapOutput || '0.0000'} {currentBottomAsset}</span>
                  </div>
                </>
              ) : (
                <>
                  <div style={s.breakdownRow}>
                    <span style={s.breakdownKey}>LP Tokens Burning:</span>
                    <span style={s.breakdownVal}>{parsedInput.toFixed(4)} LP</span>
                  </div>
                  <div style={{ ...s.breakdownRow, borderTop: '1px solid #222', paddingTop: '6px', marginTop: '4px' }}>
                    <span style={{ ...s.breakdownKey, color: '#fff' }}>Min Output Selected:</span>
                    <span style={{ ...s.breakdownVal, color: '#00ffcc', fontWeight: 'bold' }}>{parseFloat(amountSecondary).toFixed(4)} {currentBottomAsset}</span>
                  </div>
                </>
              )}

              <div style={s.breakdownRow}>
                <span style={s.breakdownKey}>Execution Address:</span>
                <span style={{ ...s.breakdownVal, color: '#00ffcc', marginTop: '8px' }}>
                  {nativeAddresses[selectedNetwork] ? `${nativeAddresses[selectedNetwork].substring(0,6)}...${nativeAddresses[selectedNetwork].substring(nativeAddresses[selectedNetwork].length-4)}` : 'Resolving...'}
                </span>
              </div>
            </div>

            <div style={s.modalActions}>
              <button onClick={() => setShowModal(false)} style={s.cancelModalBtn}>CANCEL</button>
              <button onClick={confirmAndExecute} style={s.confirmModalBtn}>CONFIRM & SIGN</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const s = {
  container: { background: '#050505', border: '1px solid #1a1a1a', padding: '15px', borderRadius: '12px', color: '#fff', width: '100%', maxWidth: '440px', margin: '15px auto', boxSizing: 'border-box', fontFamily: 'monospace' },
  header: { display: 'flex', flexDirection: 'column', gap: '10px', borderBottom: '1px solid #141414', paddingBottom: '10px', marginBottom: '12px' },
  title: { margin: '0', fontSize: '11px', letterSpacing: '1px', color: '#00ffcc', fontWeight: '900' },
  balancePill: { background: '#111', border: '1px solid #222', borderRadius: '6px', padding: '2px 6px', fontSize: '7px', display: 'flex', alignItems: 'center', color: '#ccc' },
  tabGroup: { display: 'flex', gap: '8px' },
  tabBtn: { background: 'transparent', border: 'none', fontSize: '8px', fontWeight: 'bold', cursor: 'pointer', padding: '4px 6px', display: 'flex', alignItems: 'center' },
  networkGroup: { display: 'flex', gap: '4px', flexWrap: 'wrap', marginTop: '4px' },
  netBtn: { border: '1px solid #222', borderRadius: '4px', padding: '2px 6px', fontSize: '7px', fontWeight: 'bold', cursor: 'pointer' },
  form: { display: 'flex', flexDirection: 'column', gap: '10px' },
  inputBox: { background: '#070707', border: '1px solid #1c1c1c', borderRadius: '8px', padding: '8px 10px', display: 'flex', flexDirection: 'column' },
  labelRow: { display: 'flex', justifyContent: 'space-between', marginBottom: '4px' },
  label: { fontSize: '7px', color: '#00ffcc', fontWeight: 'bold' },
  subLabel: { fontSize: '7px', color: '#555' },
  textInput: { background: 'transparent', border: 'none', color: '#fff', fontSize: '11px', outline: 'none', width: '100%' },
  flipBtn: { background: '#111', border: '1px solid #222', borderRadius: '50%', width: '24px', height: '24px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', zIndex: 2 },
  ratioPill: { background: '#0a0a0a', border: '1px solid #222', borderRadius: '6px', padding: '2px 8px', fontSize: '7px', display: 'flex', alignItems: 'center', color: '#888', zIndex: 2 },
  executeBtn: { width: '100%', padding: '12px', background: '#00ffcc', border: 'none', borderRadius: '8px', color: '#000', fontWeight: '900', fontSize: '9px', cursor: 'pointer', marginTop: '4px' },
  status: { fontSize: '8px', textAlign: 'center', marginTop: '4px' },
  modalOverlay: { position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh', background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 },
  modalContent: { background: '#0a0a0a', border: '1px solid #00ffcc', borderRadius: '12px', padding: '15px', width: '100%', maxWidth: '380px', boxSizing: 'border-box' },
  modalHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #1c1c1c', paddingBottom: '8px', marginBottom: '10px' },
  closeModalBtn: { background: 'transparent', border: 'none', cursor: 'pointer' },
  modalBody: { display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '15px' },
  breakdownRow: { display: 'flex', justifyContent: 'space-between', fontSize: '8px' },
  breakdownKey: { color: '#888' },
  breakdownVal: { color: '#fff', fontWeight: 'bold' },
  modalActions: { display: 'flex', gap: '8px' },
  cancelModalBtn: { flex: 1, padding: '8px', background: 'transparent', border: '1px solid #333', borderRadius: '6px', color: '#aaa', fontWeight: 'bold', fontSize: '8px', cursor: 'pointer' },
  confirmModalBtn: { flex: 1, padding: '8px', background: '#00ffcc', border: 'none', borderRadius: '6px', color: '#000', fontWeight: '900', fontSize: '8px', cursor: 'pointer' }
};

export default Swap;
