const mongoose = require('mongoose');

const TransactionSchema = new mongoose.Schema({
    chain: { type: String, required: true, index: true }, 
    hash: { type: String, required: true, index: true }, 
    ledgerIndex: { type: mongoose.Schema.Types.Mixed, index: true }, 
    type: { type: String, required: true, index: true }, 
    status: { type: String, default: 'SUCCESS', index: true }, 
    timestamp: { type: Date, required: true, index: true },

    sender: { type: String, required: true, index: true },
    destination: { type: String, required: true, index: true },

    amount: { type: String, required: true }, 
    currency: { type: String, required: true, index: true }, 
    issuer: { type: String, index: true },

    uetr: { type: String, index: true }, 
    messageType: { type: String, default: 'pacs.008' }, 
    remittanceInfo: { type: String },

    rawPayload: { type: Object }
}, { timestamps: true });

TransactionSchema.index({ sender: 1, timestamp: -1 });
TransactionSchema.index({ destination: 1, timestamp: -1 });
TransactionSchema.index({ chain: 1, currency: 1 });

module.exports = mongoose.model('EnterpriseTransaction', TransactionSchema);
