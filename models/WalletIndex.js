const mongoose = require('mongoose');

const WalletIndexSchema = new mongoose.Schema({
  address: { type: String, required: true, unique: true, index: true },
  chain: { type: String, default: 'XRPL' }, // XRPL, Stellar, EVM, etc.
  tokens: [{
    name: String,
    symbol: String,
    balance: String,
    issuer: String,
    image: String,
    chain: String
  }],
  nfts: [{
    nftId: { type: String, index: true },
    name: String,
    issuer: String,
    owner: String,
    uri: String,
    image: String,
    description: String,
    attributes: [{ trait_type: String, value: String }]
  }],
  lastUpdated: { type: Date, default: Date.now }
});

module.exports = mongoose.model('WalletIndex', WalletIndexSchema);
