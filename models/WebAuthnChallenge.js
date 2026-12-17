const mongoose = require('mongoose');

const challengeSchema = new mongoose.Schema({
  publicAddress: { type: String, required: true, lowercase: true, index: true },
  challenge: { type: String, required: true },
  createdAt: { type: Date, default: Date.now, expires: 60 } // Automatically deleted by MongoDB after 60 seconds!
});

module.exports = mongoose.model('WebAuthnChallenge', challengeSchema);
