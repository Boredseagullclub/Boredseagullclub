const mongoose = require('mongoose');
const axios = require('axios');
const xrpl = require('xrpl');
const { ethers } = require('ethers');
const WalletIndex = require('../models/WalletIndex');

// 🦅 ALL MULTI-CHAIN TOKEN FETCHERS
async function fetchXRPL(address) {
    if (!address || !address.startsWith('r')) return [];
    const client = new xrpl.Client(process.env.XRPL_RPC || "wss://s2.ripple.com");
    try {
        await client.connect();
        const accountInfo = await client.request({ command: "account_info", account: address });
        let assets = [{
            name: 'XRP Ledger',
            balance: xrpl.dropsToXrp(accountInfo.result.account_data.Balance),
            symbol: 'XRP',
            logo: '/assets/xrp.png',
            chain: 'XRPL'
        }];

        const lines = await client.request({ command: "account_lines", account: address });
        const HEX_MAP = {
            "53656167756C6C436F696E000000000000000000": { name: "SeagullCoin", symbol: "SGCN", logo: "/assets/sgc.webp", chain: 'XRPL' },
            "53656167756C6C43617368000000000000000000": { name: "SeagullCash", symbol: "SGCSH", logo: "/assets/sgh.webp", chain: 'XRPL' },
        };

        lines.result.lines.forEach(line => {
            const assetData = HEX_MAP[line.currency];
            if (assetData) {
                assets.push({
                    name: assetData.name,
                    balance: parseFloat(line.balance).toString(),
                    symbol: assetData.symbol,
                    logo: assetData.logo,
                    issuer: line.account,
                    chain: 'XRPL'
                });
            }
        });

        await client.disconnect();
        return assets;
    } catch (e) {
        return [];
    }
}

async function fetchStellar(address) {
    if (!address || !address.startsWith('G')) return [];
    try {
        const response = await axios.get(`https://horizon.stellar.org/accounts/${address}`);
        return response.data.balances.map(b => {
            const isNative = b.asset_type === 'native';
            const symbol = isNative ? 'XLM' : b.asset_code;
            const isSGH = (b.asset_code === 'SEAGULLCASH' || b.asset_code === 'SGH' || b.asset_code === 'SGCSH') 
                && b.asset_issuer === "GBC2VA3YMAIVB3A77VNRPKMQI3RAPDUDDP7JI2PE426MGKDDJFPRVWP7";

            return {
                name: isNative ? 'Stellar' : (isSGH ? 'SeagullCash (XLM)' : 'Stellar Asset'),
                balance: b.balance,
                symbol: symbol,
                logo: isNative ? '/assets/xlm.png' : '/assets/sgh.webp',
                chain: 'STELLAR'
            };
        });
    } catch (e) {
        return [];
    }
}

async function fetchXDC(address) {
    try {
        const provider = new ethers.JsonRpcProvider(process.env.XDC_RPC || "https://erpc.xinfin.network");
        const nativeBal = await provider.getBalance(address);
        return [{
            name: 'XDC Network',
            balance: ethers.formatEther(nativeBal),
            symbol: 'XDC',
            logo: '/assets/xdc.png',
            chain: 'XDC'
        }];
    } catch (e) {
        return [];
    }
}

async function fetchFlare(address) {
    try {
        const provider = new ethers.JsonRpcProvider(process.env.FLARE_RPC || "https://flare-api.flare.network/ext/C/rpc");
        const nativeBal = await provider.getBalance(address);
        return [{
            name: 'Flare Network',
            balance: ethers.formatEther(nativeBal),
            symbol: 'FLR',
            logo: '/assets/flr.png',
            chain: 'FLARE'
        }];
    } catch (e) {
        return [];
    }
}

async function fetchHedera(address) {
    try {
        const url = `https://mainnet-public.mirrornode.hedera.com/api/v1/accounts/${address}`;
        const response = await axios.get(url);
        const data = response.data;
        return [{
            name: 'Hedera',
            balance: (data.balance.balance / 100000000).toFixed(2),
            symbol: 'HBAR',
            logo: '/assets/hbar.png',
            chain: 'HBAR'
        }];
    } catch (e) {
        return [];
    }
}

// 🎯 THE COMPLETE INDEXER WORKER: Indexes BOTH Tokens and NFTs together
async function indexWallet(address) {
    const cleanAddress = address.trim();
    let tokens = [];
    let nfts = [];

    // 1. Fetch Tokens based on address prefix
    if (cleanAddress.startsWith('r')) {
        tokens = await fetchXRPL(cleanAddress);
    } else if (cleanAddress.startsWith('G')) {
        tokens = await fetchStellar(cleanAddress);
    } else if (cleanAddress.startsWith('0x')) {
        const evmFlare = await fetchFlare(cleanAddress);
        const evmXdc = await fetchXDC(cleanAddress);
        tokens = [...evmFlare, ...evmXdc];
    } else if (cleanAddress.startsWith('0.0.')) {
        tokens = await fetchHedera(cleanAddress);
    }

    // 2. Fetch NFTs (Specifically for XRPL addresses)
    if (cleanAddress.startsWith('r')) {
        try {
            const client = new xrpl.Client(process.env.XRPL_RPC || 'wss://xrplcluster.com');
            await client.connect();
            const nftResponse = await client.request({ command: "account_nfts", account: cleanAddress });
            
            nfts = (nftResponse.result.account_nfts || []).map(nft => {
                let decodedUri = nft.URI || '';
                if (/^[0-9A-Fa-f]+$/.test(decodedUri)) {
                    try {
                        decodedUri = new TextDecoder().decode(
                            new Uint8Array(nft.URI.match(/.{1,2}/g).map(byte => parseInt(byte, 16)))
                        );
                    } catch (e) {}
                }

                return {
                    name: `XRPL NFT #${nft.NFTokenID.slice(-6)}`,
                    balance: 1,
                    symbol: 'NFT',
                    issuer: nft.Issuer || 'XRPL Mint',
                    owner: nft.Owner || cleanAddress,
                    nftId: nft.NFTokenID,
                    uri: decodedUri,
                    chain: 'XRPL'
                };
            });
            await client.disconnect();
        } catch (nftErr) {
            console.error("⚠️ NFT background indexing warning:", nftErr.message);
        }
    }

    // 3. Save both tokens and NFTs into your WalletIndex model together
    await WalletIndex.findOneAndUpdate(
        { address: cleanAddress },
        { 
            address: cleanAddress, 
            tokens: tokens, 
            nfts: nfts, 
            lastUpdated: new Date() 
        },
        { upsert: true, new: true }
    );
}

module.exports = { indexWallet };
